import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  SENSITIVITY_PROFILES,
  SensitivityMode,
} from '../audio/pitchDetection';
import {
  DEFAULT_A4_HZ,
  MAX_A4_HZ,
  MIN_A4_HZ,
  TUNING_PRESETS,
  TuningPreset,
} from '../data/tunings';
import { COLORS } from '../theme';

interface TuningPickerModalProps {
  visible: boolean;
  selectedTuningId: string;
  a4Hz: number;
  sensitivity: SensitivityMode;
  isCalibratingNoise: boolean;
  onSelectTuning: (preset: TuningPreset) => void;
  onChangeA4: (nextHz: number) => void;
  onChangeSensitivity: (mode: SensitivityMode) => void;
  onCalibrateNoise: () => void;
  onClose: () => void;
}

const SENSITIVITY_LIST: SensitivityMode[] = ['studio', 'balanced', 'stage'];

export const TuningPickerModal: React.FC<TuningPickerModalProps> = ({
  visible,
  selectedTuningId,
  a4Hz,
  sensitivity,
  isCalibratingNoise,
  onSelectTuning,
  onChangeA4,
  onChangeSensitivity,
  onCalibrateNoise,
  onClose,
}) => {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable style={styles.backdropDismiss} onPress={onClose} />

        <View style={styles.sheet}>
          <View style={styles.handle} />

          <View style={styles.header}>
            <Text style={styles.title}>Tunings & Mic Filter</Text>
            <Pressable onPress={onClose} style={styles.doneButton}>
              <Text style={styles.doneText}>Done</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
          >
            {/* Mic Sensitivity & Background Noise Filter */}
            <View style={styles.sectionBox}>
              <View style={styles.sectionTopRow}>
                <View style={styles.sectionHeaderLeft}>
                  <Text style={styles.calLabel}>MIC SENSITIVITY & NOISE FILTER</Text>
                  <Text style={styles.calSub}>
                    {SENSITIVITY_PROFILES[sensitivity].description}
                  </Text>
                </View>
              </View>

              <View style={styles.segmentRow}>
                {SENSITIVITY_LIST.map((mode) => {
                  const active = sensitivity === mode;
                  return (
                    <Pressable
                      key={mode}
                      onPress={() => onChangeSensitivity(mode)}
                      style={[
                        styles.segmentButton,
                        active && styles.segmentButtonActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentText,
                          active && styles.segmentTextActive,
                        ]}
                      >
                        {SENSITIVITY_PROFILES[mode].label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                onPress={onCalibrateNoise}
                disabled={isCalibratingNoise}
                style={[
                  styles.calibrateButton,
                  isCalibratingNoise && styles.calibrateButtonActive,
                ]}
              >
                <Text style={styles.calibrateText}>
                  {isCalibratingNoise
                    ? 'Listening to room noise (stay quiet 1s)...'
                    : 'Calibrate Room Noise Floor (1s)'}
                </Text>
              </Pressable>
            </View>

            {/* A4 Reference Pitch Calibration */}
            <View style={styles.calibrationBox}>
              <View>
                <Text style={styles.calLabel}>A4 REFERENCE PITCH</Text>
                <Text style={styles.calSub}>Standard concert pitch is 440 Hz</Text>
              </View>

              <View style={styles.stepper}>
                <Pressable
                  onPress={() => onChangeA4(Math.max(MIN_A4_HZ, a4Hz - 1))}
                  style={styles.stepButton}
                  accessibilityLabel="Decrease A4 reference frequency"
                >
                  <Text style={styles.stepSymbol}>−</Text>
                </Pressable>

                <Pressable
                  onPress={() => onChangeA4(DEFAULT_A4_HZ)}
                  accessibilityLabel="Reset A4 reference frequency to 440 Hz"
                >
                  <Text style={styles.calValue}>{a4Hz} Hz</Text>
                </Pressable>

                <Pressable
                  onPress={() => onChangeA4(Math.min(MAX_A4_HZ, a4Hz + 1))}
                  style={styles.stepButton}
                  accessibilityLabel="Increase A4 reference frequency"
                >
                  <Text style={styles.stepSymbol}>+</Text>
                </Pressable>
              </View>
            </View>

            <Text style={styles.listHeading}>GUITAR TUNINGS</Text>

            {TUNING_PRESETS.map((preset) => {
              const selected = preset.id === selectedTuningId;
              return (
                <Pressable
                  key={preset.id}
                  onPress={() => {
                    onSelectTuning(preset);
                    onClose();
                  }}
                  style={[
                    styles.presetRow,
                    selected && styles.presetRowSelected,
                  ]}
                >
                  <View style={styles.presetLeft}>
                    <Text
                      style={[
                        styles.presetName,
                        selected && styles.presetNameSelected,
                      ]}
                    >
                      {preset.name}
                    </Text>
                    <Text style={styles.presetDesc}>{preset.description}</Text>
                  </View>

                  <View style={styles.presetRight}>
                    <Text
                      style={[
                        styles.presetNotes,
                        selected && styles.presetNotesSelected,
                      ]}
                    >
                      {preset.shortName}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'flex-end',
  },
  backdropDismiss: {
    flex: 1,
  },
  sheet: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 34,
    maxHeight: '86%',
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.border,
    alignSelf: 'center',
    marginBottom: 14,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  doneButton: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: COLORS.surfaceElevated,
  },
  doneText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.accent,
  },
  sectionBox: {
    backgroundColor: COLORS.background,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  sectionTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionHeaderLeft: {
    flex: 1,
  },
  segmentRow: {
    flexDirection: 'row',
    gap: 6,
  },
  segmentButton: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
  },
  segmentButtonActive: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
  },
  segmentText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  segmentTextActive: {
    color: COLORS.accent,
  },
  calibrateButton: {
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
  },
  calibrateButtonActive: {
    borderColor: COLORS.close,
    backgroundColor: COLORS.closeGlow,
  },
  calibrateText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  calibrationBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.background,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
  },
  calLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    color: COLORS.textSecondary,
  },
  calSub: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepButton: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepSymbol: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.textPrimary,
    lineHeight: 22,
  },
  calValue: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.accent,
    fontVariant: ['tabular-nums'],
    minWidth: 58,
    textAlign: 'center',
  },
  list: {
    width: '100%',
  },
  listContent: {
    gap: 10,
    paddingBottom: 12,
  },
  listHeading: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    color: COLORS.textMuted,
    marginTop: 4,
    marginLeft: 2,
  },
  presetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    borderRadius: 14,
    backgroundColor: COLORS.background,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    gap: 10,
  },
  presetRowSelected: {
    borderColor: COLORS.inTune,
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
  },
  presetLeft: {
    flex: 1,
  },
  presetName: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  presetNameSelected: {
    color: COLORS.inTune,
  },
  presetDesc: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  presetRight: {
    alignItems: 'flex-end',
  },
  presetNotes: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  presetNotesSelected: {
    color: COLORS.textPrimary,
  },
});
