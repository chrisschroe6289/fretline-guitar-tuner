import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import {
  GuidedTunerState,
  TunerFlowMode,
  createInitialGuidedState,
  findGuidedSwitchTarget,
  selectGuidedStringManually,
  stepGuidedTuner,
} from './src/audio/guidedTuner';
import { SensitivityMode } from './src/audio/pitchDetection';
import { guitarToneGenerator } from './src/audio/toneGenerator';
import { usePitchDetector } from './src/audio/usePitchDetector';
import { StringRack } from './src/components/StringRack';
import { TunerGauge } from './src/components/TunerGauge';
import { TuningPickerModal } from './src/components/TuningPickerModal';
import {
  DEFAULT_A4_HZ,
  GuitarString,
  TUNING_PRESETS,
  TuningPreset,
  centsBetween,
  findNearestString,
  frequencyToNoteInfo,
  midiToFrequency,
} from './src/data/tunings';
import { COLORS, IN_TUNE_CENTS_THRESHOLD } from './src/theme';

const FREE_LOCK_HOLD_MS = 500;

function TunerScreen() {
  useKeepAwake();

  const [tuning, setTuning] = useState<TuningPreset>(TUNING_PRESETS[0]);
  const [a4Hz, setA4Hz] = useState<number>(DEFAULT_A4_HZ);
  const [sensitivity, setSensitivity] = useState<SensitivityMode>('balanced');
  const [flowMode, setFlowMode] = useState<TunerFlowMode>('guided');

  // Guided mode state (starts on String 6, e.g. E6)
  const [guidedState, setGuidedState] = useState<GuidedTunerState>(() =>
    createInitialGuidedState(TUNING_PRESETS[0].strings)
  );
  const guidedStateRef = useRef<GuidedTunerState>(guidedState);
  guidedStateRef.current = guidedState;

  // Free mode state
  const [freeLockedStringNumber, setFreeLockedStringNumber] = useState<number | null>(null);
  const [freeTunedStrings, setFreeTunedStrings] = useState<Record<number, boolean>>({});
  const [freeLockedInTune, setFreeLockedInTune] = useState<boolean>(false);

  const [playingStringNumber, setPlayingStringNumber] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);

  const freeInTuneSinceRef = useRef<number | null>(null);
  const lastFreeHapticKeyRef = useRef<string | null>(null);
  const toneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isGuidedActive = flowMode === 'guided' && !tuning.isChromatic && tuning.strings.length > 0;

  const currentGuidedString = useMemo(
    () =>
      tuning.strings.find((s) => s.stringNumber === guidedState.currentStringNumber) ??
      tuning.strings[0] ??
      null,
    [tuning.strings, guidedState.currentStringNumber]
  );

  const freeLockedString = useMemo(
    () => tuning.strings.find((s) => s.stringNumber === freeLockedStringNumber) ?? null,
    [tuning.strings, freeLockedStringNumber]
  );

  // Target-Band Focus (#4): narrow MPM lag search to ±4.5 semitones around the target string
  // while tuning a string before green lock (or when a string is manually locked in Free mode).
  // Once green lock is earned in Guided mode (readyToAdvance = true), opens full range so playing the next string advances smoothly.
  const focusTargetHz = useMemo(() => {
    if (isGuidedActive && currentGuidedString && !guidedState.readyToAdvance) {
      return midiToFrequency(currentGuidedString.midi, a4Hz);
    }
    if (!isGuidedActive && freeLockedString) {
      return midiToFrequency(freeLockedString.midi, a4Hz);
    }
    return null;
  }, [isGuidedActive, currentGuidedString, guidedState.readyToAdvance, freeLockedString, a4Hz]);

  const {
    isListening,
    isCalibratingNoise,
    permission,
    frequency,
    rms,
    noiseFloorRms,
    error,
    start,
    stop,
    calibrateRoomNoise,
    openSettings,
  } = usePitchDetector(true, sensitivity, focusTargetHz);

  // Step Guided state machine on every pitch update.
  useEffect(() => {
    if (!isGuidedActive) {
      return;
    }

    const out = stepGuidedTuner(
      guidedStateRef.current,
      frequency,
      Date.now(),
      tuning.strings,
      a4Hz
    );
    guidedStateRef.current = out.state;
    setGuidedState(out.state);

    if (out.justLockedInTune && Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } else if (out.justSwitchedString && Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
  }, [frequency, isGuidedActive, tuning.strings, a4Hz]);

  // Derive gauge reading for either Guided or Free/Chromatic mode.
  const reading = useMemo(() => {
    if (isGuidedActive && currentGuidedString) {
      const targetFrequency = midiToFrequency(currentGuidedString.midi, a4Hz);
      if (frequency === null) {
        return {
          noteName: currentGuidedString.label,
          octave: currentGuidedString.octave,
          cents: 0,
          displayFrequency: null as number | null,
          targetFrequency,
          activeStringNumber: currentGuidedString.stringNumber,
          hasLivePitch: false,
          idlePrompt: guidedState.readyToAdvance
            ? `STRING ${currentGuidedString.stringNumber} TUNED ✓ • PLAY NEXT`
            : `PLUCK STRING ${currentGuidedString.stringNumber} (${currentGuidedString.label})`,
        };
      }

      // Hold Steady During Switch Confirmation (#3): never slam the needle to ±1200¢ while
      // waiting 260ms to confirm whether an out-of-range frequency is a deliberate string change.
      const isConfirmingSwitch =
        guidedState.switchCandidateString !== null ||
        (guidedState.readyToAdvance &&
          findGuidedSwitchTarget(
            frequency,
            currentGuidedString,
            tuning.strings,
            guidedState.tunedStrings,
            a4Hz
          ) !== null);

      if (isConfirmingSwitch) {
        return {
          noteName: currentGuidedString.label,
          octave: currentGuidedString.octave,
          cents: guidedState.lastGoodCents,
          displayFrequency: guidedState.lastGoodFrequency,
          targetFrequency,
          activeStringNumber: currentGuidedString.stringNumber,
          hasLivePitch: guidedState.lastGoodFrequency !== null,
          idlePrompt:
            guidedState.lastGoodFrequency === null
              ? `STRING ${currentGuidedString.stringNumber} TUNED ✓ • PLAY NEXT`
              : undefined,
        };
      }

      return {
        noteName: currentGuidedString.label,
        octave: currentGuidedString.octave,
        cents: centsBetween(frequency, targetFrequency),
        displayFrequency: frequency,
        targetFrequency,
        activeStringNumber: currentGuidedString.stringNumber,
        hasLivePitch: true,
        idlePrompt: undefined,
      };
    }

    // Free / Chromatic mode
    if (frequency === null) {
      if (freeLockedString) {
        return {
          noteName: freeLockedString.label,
          octave: freeLockedString.octave,
          cents: 0,
          displayFrequency: null as number | null,
          targetFrequency: midiToFrequency(freeLockedString.midi, a4Hz),
          activeStringNumber: freeLockedString.stringNumber,
          hasLivePitch: false,
          idlePrompt: `PLUCK STRING ${freeLockedString.stringNumber} (${freeLockedString.label})`,
        };
      }
      return {
        noteName: null,
        octave: null,
        cents: 0,
        displayFrequency: null as number | null,
        targetFrequency: null,
        activeStringNumber: null,
        hasLivePitch: false,
        idlePrompt: 'PLUCK A STRING',
      };
    }

    if (freeLockedString) {
      const targetFrequency = midiToFrequency(freeLockedString.midi, a4Hz);
      return {
        noteName: freeLockedString.label,
        octave: freeLockedString.octave,
        cents: centsBetween(frequency, targetFrequency),
        displayFrequency: frequency,
        targetFrequency,
        activeStringNumber: freeLockedString.stringNumber,
        hasLivePitch: true,
        idlePrompt: undefined,
      };
    }

    if (!tuning.isChromatic && tuning.strings.length > 0) {
      const nearest = findNearestString(frequency, tuning.strings, a4Hz);
      if (nearest && Math.abs(nearest.cents) <= 220) {
        return {
          noteName: nearest.string.label,
          octave: nearest.string.octave,
          cents: nearest.cents,
          displayFrequency: frequency,
          targetFrequency: nearest.targetFrequency,
          activeStringNumber: nearest.string.stringNumber,
          hasLivePitch: true,
          idlePrompt: undefined,
        };
      }
    }

    const chromatic = frequencyToNoteInfo(frequency, a4Hz);
    return {
      noteName: chromatic.noteName,
      octave: chromatic.octave,
      cents: chromatic.cents,
      displayFrequency: frequency,
      targetFrequency: chromatic.targetFrequency,
      activeStringNumber: null,
      hasLivePitch: true,
      idlePrompt: undefined,
    };
  }, [isGuidedActive, currentGuidedString, tuning, guidedState, frequency, a4Hz, freeLockedString]);

  // Free-mode green lock & haptic tracking.
  useEffect(() => {
    if (isGuidedActive) {
      return;
    }

    if (!reading.hasLivePitch || Math.abs(reading.cents) > IN_TUNE_CENTS_THRESHOLD) {
      freeInTuneSinceRef.current = null;
      setFreeLockedInTune(false);
      if (!reading.hasLivePitch) {
        lastFreeHapticKeyRef.current = null;
      }
      return;
    }

    const now = Date.now();
    if (freeInTuneSinceRef.current === null) {
      freeInTuneSinceRef.current = now;
      return;
    }

    if (now - freeInTuneSinceRef.current >= FREE_LOCK_HOLD_MS) {
      setFreeLockedInTune(true);

      const lockKey = `${tuning.id}-${reading.activeStringNumber ?? reading.noteName}`;
      if (lastFreeHapticKeyRef.current !== lockKey) {
        lastFreeHapticKeyRef.current = lockKey;
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
      }

      if (reading.activeStringNumber !== null) {
        const strNum = reading.activeStringNumber;
        setFreeTunedStrings((prev) => (prev[strNum] ? prev : { ...prev, [strNum]: true }));
      }
    }
  }, [isGuidedActive, reading, tuning.id]);

  useEffect(() => {
    return () => {
      if (toneTimerRef.current) {
        clearTimeout(toneTimerRef.current);
      }
      void guitarToneGenerator.dispose();
    };
  }, []);

  const handleSelectTuning = useCallback((nextTuning: TuningPreset) => {
    setTuning(nextTuning);
    const freshGuided = createInitialGuidedState(nextTuning.strings);
    guidedStateRef.current = freshGuided;
    setGuidedState(freshGuided);
    setFreeLockedStringNumber(null);
    setFreeTunedStrings({});
    lastFreeHapticKeyRef.current = null;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
  }, []);

  const handleChangeFlowMode = useCallback(
    (nextMode: TunerFlowMode) => {
      setFlowMode(nextMode);
      if (nextMode === 'guided') {
        const synced: GuidedTunerState = {
          ...createInitialGuidedState(tuning.strings),
          tunedStrings: { ...freeTunedStrings, ...guidedStateRef.current.tunedStrings },
        };
        guidedStateRef.current = synced;
        setGuidedState(synced);
      }
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
    },
    [freeTunedStrings, tuning.strings]
  );

  const handleSelectString = useCallback(
    (guitarString: GuitarString) => {
      if (isGuidedActive) {
        const next = selectGuidedStringManually(guidedStateRef.current, guitarString.stringNumber);
        guidedStateRef.current = next;
        setGuidedState(next);
      } else {
        setFreeLockedStringNumber((prev) =>
          prev === guitarString.stringNumber ? null : guitarString.stringNumber
        );
      }
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
    },
    [isGuidedActive]
  );

  const handlePlayTone = useCallback(
    async (guitarString: GuitarString) => {
      const freq = midiToFrequency(guitarString.midi, a4Hz);
      if (toneTimerRef.current) {
        clearTimeout(toneTimerRef.current);
      }
      setPlayingStringNumber(guitarString.stringNumber);
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      await guitarToneGenerator.playReferenceTone(freq, 2.2);
      toneTimerRef.current = setTimeout(() => {
        setPlayingStringNumber(null);
      }, 2200);
    },
    [a4Hz]
  );

  const handleToggleMic = useCallback(() => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    if (isListening) {
      void stop();
    } else {
      void start();
    }
  }, [isListening, start, stop]);

  const handleSelectSensitivity = useCallback(
    async (mode: SensitivityMode) => {
      setSensitivity(mode);
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      if (!isListening) {
        await start();
      }
      calibrateRoomNoise();
    },
    [calibrateRoomNoise, isListening, start]
  );

  const handleResetProgress = useCallback(() => {
    const freshGuided = createInitialGuidedState(tuning.strings);
    guidedStateRef.current = freshGuided;
    setGuidedState(freshGuided);
    setFreeLockedStringNumber(null);
    setFreeTunedStrings({});
  }, [tuning.strings]);

  const activeTunedStrings = isGuidedActive ? guidedState.tunedStrings : freeTunedStrings;
  const tunedCount = Object.values(activeTunedStrings).filter(Boolean).length;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <StatusBar style="light" />

      <View style={styles.container}>
        {/* Top Bar */}
        <View style={styles.topBar}>
          <View>
            <Text style={styles.brandTitle}>FRETLINE</Text>
            <Text style={styles.brandSubtitle}>PRECISION GUITAR TUNER</Text>
          </View>

          <Pressable
            onPress={handleToggleMic}
            style={({ pressed }) => [
              styles.micChip,
              isListening ? styles.micChipActive : styles.micChipPaused,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={isListening ? 'Pause tuner microphone' : 'Resume tuner microphone'}
          >
            <View
              style={[
                styles.micDot,
                { backgroundColor: isListening ? COLORS.inTune : COLORS.textMuted },
              ]}
            />
            <Text style={styles.micChipText}>
              {isListening ? 'LIVE' : 'PAUSED'}
            </Text>
          </Pressable>
        </View>

        {/* Active Tuning & A4 Selector Pill */}
        <Pressable
          onPress={() => setPickerOpen(true)}
          style={({ pressed }) => [styles.tuningSelector, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Select tuning, currently ${tuning.name}`}
        >
          <View style={styles.tuningSelectorLeft}>
            <Text style={styles.tuningName}>{tuning.name}</Text>
            <Text style={styles.tuningNotes}>{tuning.shortName}</Text>
          </View>

          <View style={styles.tuningSelectorRight}>
            <Text style={styles.a4Badge}>A4 {a4Hz}Hz</Text>
            <Text style={styles.chevron}>▾</Text>
          </View>
        </Pressable>

        {/* Permission or Audio Error Banner */}
        {(permission === 'denied' || error) && (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>
              {error ?? 'Microphone access is disabled.'}
            </Text>
            {permission === 'denied' && Platform.OS !== 'web' && (
              <Pressable onPress={openSettings} style={styles.settingsButton}>
                <Text style={styles.settingsButtonText}>Open Settings</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Center Precision Gauge */}
        <View style={styles.gaugeSection}>
          <TunerGauge
            noteName={reading.noteName}
            octave={reading.octave}
            cents={reading.cents}
            frequency={reading.hasLivePitch ? reading.displayFrequency : null}
            targetFrequency={reading.targetFrequency}
            isListening={isListening}
            isLockedInTune={isGuidedActive ? guidedState.isLockedInTune : freeLockedInTune}
            readyToAdvance={isGuidedActive ? guidedState.readyToAdvance : false}
            idlePrompt={reading.idlePrompt}
            signalRms={rms}
            noiseFloorRms={noiseFloorRms}
          />
        </View>

        {/* Bottom 6-String Rack & Controls */}
        <View style={styles.bottomSection}>
          <StringRack
            strings={tuning.strings}
            a4Hz={a4Hz}
            flowMode={flowMode}
            readyToAdvance={isGuidedActive ? guidedState.readyToAdvance : false}
            activeStringNumber={reading.activeStringNumber}
            lockedStringNumber={isGuidedActive ? null : freeLockedStringNumber}
            tunedStrings={activeTunedStrings}
            playingStringNumber={playingStringNumber}
            onChangeFlowMode={handleChangeFlowMode}
            onSelectString={handleSelectString}
            onPlayTone={handlePlayTone}
          />

          {!tuning.isChromatic && (
            <View style={styles.footerRow}>
              <Text style={styles.progressText}>
                {tunedCount === tuning.strings.length
                  ? 'All 6 strings tuned ✓'
                  : `${tunedCount} of ${tuning.strings.length} strings tuned`}
              </Text>

              {(tunedCount > 0 ||
                (isGuidedActive && guidedState.currentStringNumber !== tuning.strings[0]?.stringNumber) ||
                (!isGuidedActive && freeLockedStringNumber !== null)) && (
                <Pressable onPress={handleResetProgress}>
                  <Text style={styles.resetLink}>Reset</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </View>

      <TuningPickerModal
        visible={pickerOpen}
        selectedTuningId={tuning.id}
        a4Hz={a4Hz}
        sensitivity={sensitivity}
        isCalibratingNoise={isCalibratingNoise}
        onSelectTuning={handleSelectTuning}
        onChangeA4={setA4Hz}
        onChangeSensitivity={(mode) => {
          void handleSelectSensitivity(mode);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <TunerScreen />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 14,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  brandTitle: {
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 2.4,
    color: COLORS.textPrimary,
  },
  brandSubtitle: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.4,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  micChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  micChipActive: {
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
    borderColor: COLORS.inTune,
  },
  micChipPaused: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
  },
  micDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  micChipText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    color: COLORS.textPrimary,
  },
  tuningSelector: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  tuningSelectorLeft: {
    flex: 1,
  },
  tuningName: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  tuningNotes: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  tuningSelectorRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  a4Badge: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.accent,
    backgroundColor: 'rgba(56, 189, 248, 0.12)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    overflow: 'hidden',
    fontVariant: ['tabular-nums'],
  },
  chevron: {
    fontSize: 16,
    color: COLORS.textSecondary,
  },
  errorBanner: {
    marginTop: 10,
    backgroundColor: COLORS.farGlow,
    borderColor: COLORS.far,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.textPrimary,
    fontWeight: '600',
  },
  settingsButton: {
    backgroundColor: COLORS.far,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  settingsButtonText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  gaugeSection: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  bottomSection: {
    width: '100%',
    gap: 10,
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  progressText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  resetLink: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.accent,
  },
  pressed: {
    opacity: 0.78,
  },
});
