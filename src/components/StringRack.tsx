import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { TunerFlowMode } from '../audio/guidedTuner';
import { GuitarString, midiToFrequency } from '../data/tunings';
import { COLORS } from '../theme';

interface StringRackProps {
  strings: GuitarString[];
  a4Hz: number;
  flowMode: TunerFlowMode;
  readyToAdvance: boolean;
  activeStringNumber: number | null;
  lockedStringNumber: number | null;
  tunedStrings: Record<number, boolean>;
  playingStringNumber: number | null;
  onChangeFlowMode: (mode: TunerFlowMode) => void;
  onSelectString: (guitarString: GuitarString) => void;
  onPlayTone: (guitarString: GuitarString) => void;
}

const GAUGE_WIDTHS: Record<number, number> = {
  6: 3.8,
  5: 3.1,
  4: 2.5,
  3: 2.0,
  2: 1.5,
  1: 1.1,
};

export const StringRack: React.FC<StringRackProps> = ({
  strings,
  a4Hz,
  flowMode,
  readyToAdvance,
  activeStringNumber,
  lockedStringNumber,
  tunedStrings,
  playingStringNumber,
  onChangeFlowMode,
  onSelectString,
  onPlayTone,
}) => {
  if (strings.length === 0) {
    return (
      <View style={styles.chromaticCard}>
        <Text style={styles.chromaticTitle}>Chromatic Mode</Text>
        <Text style={styles.chromaticSubtitle}>
          Automatically detects all 12 semitones across guitar, bass, ukulele, and other instruments.
        </Text>
      </View>
    );
  }

  const activeStringObj = strings.find((s) => s.stringNumber === activeStringNumber) ?? null;

  let headerText = 'AUTO-DETECT STRINGS';
  if (flowMode === 'guided') {
    if (activeStringObj && readyToAdvance) {
      headerText = `STRING ${activeStringObj.stringNumber} TUNED ✓ • PLAY NEXT`;
    } else if (activeStringObj) {
      headerText = `GUIDED: STRING ${activeStringObj.stringNumber} (${activeStringObj.label})`;
    } else {
      headerText = 'GUIDED TUNING';
    }
  } else if (lockedStringNumber !== null) {
    headerText = `LOCKED ON STRING ${lockedStringNumber}`;
  }

  return (
    <View style={styles.wrapper}>
      <View style={styles.headerRow}>
        <Text
          style={[
            styles.sectionLabel,
            flowMode === 'guided' && readyToAdvance && styles.sectionLabelReady,
          ]}
          numberOfLines={1}
        >
          {headerText}
        </Text>

        <View style={styles.modeToggle}>
          <Pressable
            onPress={() => onChangeFlowMode('guided')}
            style={[
              styles.modePill,
              flowMode === 'guided' && styles.modePillActive,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Guided string-by-string tuning mode"
          >
            <Text
              style={[
                styles.modePillText,
                flowMode === 'guided' && styles.modePillTextActive,
              ]}
            >
              Guided
            </Text>
          </Pressable>

          <Pressable
            onPress={() => onChangeFlowMode('free')}
            style={[
              styles.modePill,
              flowMode === 'free' && styles.modePillActive,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Free auto-detect tuning mode"
          >
            <Text
              style={[
                styles.modePillText,
                flowMode === 'free' && styles.modePillTextActive,
              ]}
            >
              Free
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.grid}>
        {strings.map((s) => {
          const isLocked = flowMode === 'free' && lockedStringNumber === s.stringNumber;
          const isActive = activeStringNumber === s.stringNumber;
          const isTuned = Boolean(tunedStrings[s.stringNumber]);
          const isPlaying = playingStringNumber === s.stringNumber;
          const freq = midiToFrequency(s.midi, a4Hz);

          return (
            <View key={s.stringNumber} style={styles.column}>
              <Pressable
                onPress={() => onSelectString(s)}
                style={({ pressed }) => [
                  styles.pegButton,
                  isActive && styles.pegButtonActive,
                  isLocked && styles.pegButtonLocked,
                  isTuned && !isLocked && !isActive && styles.pegButtonTuned,
                  isActive && isTuned && styles.pegButtonActiveTuned,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`String ${s.stringNumber}, ${s.label}${s.octave}`}
              >
                <View style={styles.pegTopRow}>
                  <Text style={styles.stringIndex}>{s.stringNumber}</Text>
                  {isTuned && <View style={styles.tunedDot} />}
                </View>

                <Text
                  style={[
                    styles.pegNote,
                    isTuned && styles.pegNoteTuned,
                    (isLocked || (flowMode === 'guided' && isActive && !isTuned)) &&
                      styles.pegNoteLocked,
                  ]}
                >
                  {s.label}
                </Text>

                <Text style={styles.pegFreq}>{freq.toFixed(0)} Hz</Text>

                <View
                  style={[
                    styles.stringLine,
                    {
                      height: GAUGE_WIDTHS[s.stringNumber] ?? 2,
                      backgroundColor: isTuned
                        ? COLORS.inTune
                        : isLocked || isActive
                          ? COLORS.accent
                          : COLORS.brass,
                    },
                  ]}
                />
              </Pressable>

              <Pressable
                onPress={() => onPlayTone(s)}
                style={({ pressed }) => [
                  styles.toneButton,
                  isPlaying && styles.toneButtonPlaying,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Play reference tone for ${s.label}${s.octave}`}
              >
                <Text
                  style={[
                    styles.toneButtonText,
                    isPlaying && styles.toneButtonTextPlaying,
                  ]}
                >
                  ♪
                </Text>
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
    paddingHorizontal: 2,
    gap: 8,
  },
  sectionLabel: {
    flex: 1,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.9,
    color: COLORS.textSecondary,
  },
  sectionLabelReady: {
    color: COLORS.inTune,
  },
  modeToggle: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 2,
    gap: 2,
  },
  modePill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  modePillActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.18)',
  },
  modePillText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
  },
  modePillTextActive: {
    color: COLORS.accent,
  },
  grid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 6,
  },
  column: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
  },
  pegButton: {
    width: '100%',
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  pegButtonActive: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
  },
  pegButtonLocked: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
  },
  pegButtonTuned: {
    borderColor: COLORS.inTune,
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
  },
  pegButtonActiveTuned: {
    borderColor: COLORS.inTune,
    backgroundColor: 'rgba(16, 185, 129, 0.2)',
  },
  pegTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    marginBottom: 2,
  },
  stringIndex: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
  },
  tunedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.inTune,
  },
  pegNote: {
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  pegNoteTuned: {
    color: COLORS.inTune,
  },
  pegNoteLocked: {
    color: COLORS.accent,
  },
  pegFreq: {
    fontSize: 10,
    color: COLORS.textMuted,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  stringLine: {
    width: '72%',
    borderRadius: 2,
    marginTop: 8,
    opacity: 0.9,
  },
  toneButton: {
    width: '100%',
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
  },
  toneButtonPlaying: {
    borderColor: COLORS.close,
    backgroundColor: COLORS.closeGlow,
  },
  toneButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  toneButtonTextPlaying: {
    color: COLORS.close,
  },
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.97 }],
  },
  chromaticCard: {
    width: '100%',
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
    alignItems: 'center',
  },
  chromaticTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 4,
  },
  chromaticSubtitle: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 19,
  },
});
