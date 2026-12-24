import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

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

const LOCK_HOLD_MS = 450;

function TunerScreen() {
  useKeepAwake();

  const [tuning, setTuning] = useState<TuningPreset>(TUNING_PRESETS[0]);
  const [a4Hz, setA4Hz] = useState<number>(DEFAULT_A4_HZ);
  const [sensitivity, setSensitivity] = useState<SensitivityMode>('balanced');
  const [lockedStringNumber, setLockedStringNumber] = useState<number | null>(null);
  const [tunedStrings, setTunedStrings] = useState<Record<number, boolean>>({});
  const [playingStringNumber, setPlayingStringNumber] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [isLockedInTune, setIsLockedInTune] = useState<boolean>(false);

  const inTuneSinceRef = useRef<number | null>(null);
  const lastHapticKeyRef = useRef<string | null>(null);
  const toneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
  } = usePitchDetector(true, sensitivity);

  const lockedString = useMemo(
    () => tuning.strings.find((s) => s.stringNumber === lockedStringNumber) ?? null,
    [tuning.strings, lockedStringNumber]
  );

  // Derive note name, octave, target frequency, cents offset, and active string.
  const reading = useMemo(() => {
    if (frequency === null) {
      if (lockedString) {
        return {
          noteName: lockedString.label,
          octave: lockedString.octave,
          cents: 0,
          targetFrequency: midiToFrequency(lockedString.midi, a4Hz),
          activeStringNumber: lockedString.stringNumber,
          hasLivePitch: false,
        };
      }
      return {
        noteName: null,
        octave: null,
        cents: 0,
        targetFrequency: null,
        activeStringNumber: null,
        hasLivePitch: false,
      };
    }

    if (lockedString) {
      const targetFrequency = midiToFrequency(lockedString.midi, a4Hz);
      const cents = centsBetween(frequency, targetFrequency);
      return {
        noteName: lockedString.label,
        octave: lockedString.octave,
        cents,
        targetFrequency,
        activeStringNumber: lockedString.stringNumber,
        hasLivePitch: true,
      };
    }

    if (!tuning.isChromatic && tuning.strings.length > 0) {
      const nearest = findNearestString(frequency, tuning.strings, a4Hz);
      if (nearest && Math.abs(nearest.cents) <= 220) {
        return {
          noteName: nearest.string.label,
          octave: nearest.string.octave,
          cents: nearest.cents,
          targetFrequency: nearest.targetFrequency,
          activeStringNumber: nearest.string.stringNumber,
          hasLivePitch: true,
        };
      }
    }

    const chromatic = frequencyToNoteInfo(frequency, a4Hz);
    return {
      noteName: chromatic.noteName,
      octave: chromatic.octave,
      cents: chromatic.cents,
      targetFrequency: chromatic.targetFrequency,
      activeStringNumber: null,
      hasLivePitch: true,
    };
  }, [frequency, lockedString, tuning, a4Hz]);

  // Track sustained in-tune stability to fire Taptic Engine lock feedback & mark tuned string.
  useEffect(() => {
    if (!reading.hasLivePitch || Math.abs(reading.cents) > IN_TUNE_CENTS_THRESHOLD) {
      inTuneSinceRef.current = null;
      setIsLockedInTune(false);
      return;
    }

    const now = Date.now();
    if (inTuneSinceRef.current === null) {
      inTuneSinceRef.current = now;
      return;
    }

    if (now - inTuneSinceRef.current >= LOCK_HOLD_MS) {
      setIsLockedInTune(true);

      const lockKey = `${tuning.id}-${reading.activeStringNumber ?? reading.noteName}`;
      if (lastHapticKeyRef.current !== lockKey) {
        lastHapticKeyRef.current = lockKey;
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
      }

      if (reading.activeStringNumber !== null) {
        const strNum = reading.activeStringNumber;
        setTunedStrings((prev) => (prev[strNum] ? prev : { ...prev, [strNum]: true }));
      }
    }
  }, [reading, tuning.id]);

  // Reset haptic latch once pitch drops out so retuning the same string fires haptics again.
  useEffect(() => {
    if (!reading.hasLivePitch) {
      lastHapticKeyRef.current = null;
    }
  }, [reading.hasLivePitch]);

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
    setLockedStringNumber(null);
    setTunedStrings({});
    lastHapticKeyRef.current = null;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
  }, []);

  const handleSelectString = useCallback((guitarString: GuitarString) => {
    setLockedStringNumber((prev) =>
      prev === guitarString.stringNumber ? null : guitarString.stringNumber
    );
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  }, []);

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

  const tunedCount = Object.values(tunedStrings).filter(Boolean).length;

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
            frequency={reading.hasLivePitch ? frequency : null}
            targetFrequency={reading.targetFrequency}
            isListening={isListening}
            isLockedInTune={isLockedInTune}
            signalRms={rms}
            noiseFloorRms={noiseFloorRms}
          />
        </View>

        {/* Bottom 6-String Rack & Controls */}
        <View style={styles.bottomSection}>
          <StringRack
            strings={tuning.strings}
            a4Hz={a4Hz}
            activeStringNumber={reading.activeStringNumber}
            lockedStringNumber={lockedStringNumber}
            tunedStrings={tunedStrings}
            playingStringNumber={playingStringNumber}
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

              {(lockedStringNumber !== null || tunedCount > 0) && (
                <Pressable
                  onPress={() => {
                    setLockedStringNumber(null);
                    setTunedStrings({});
                  }}
                >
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
