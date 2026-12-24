import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';

import {
  CLOSE_CENTS_THRESHOLD,
  COLORS,
  IN_TUNE_CENTS_THRESHOLD,
} from '../theme';

interface TunerGaugeProps {
  noteName: string | null;
  octave: number | null;
  cents: number;
  frequency: number | null;
  targetFrequency: number | null;
  isListening: boolean;
  isLockedInTune: boolean;
  readyToAdvance?: boolean;
  idlePrompt?: string;
  signalRms: number;
  noiseFloorRms?: number;
}

const WIDTH = 320;
const HEIGHT = 188;
const CX = WIDTH / 2;
const CY = 166;
const RADIUS = 132;
const START_ANGLE = -64; // degrees from vertical
const END_ANGLE = 64;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 0 ${end.x} ${end.y}`;
}

export const TunerGauge: React.FC<TunerGaugeProps> = ({
  noteName,
  octave,
  cents,
  frequency,
  targetFrequency,
  isListening,
  isLockedInTune,
  readyToAdvance = false,
  idlePrompt,
  signalRms,
  noiseFloorRms = 0.0018,
}) => {
  const clampedCents = Math.max(-50, Math.min(50, cents));
  const hasNote = noteName !== null && frequency !== null;

  const animatedAngle = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const targetDeg = hasNote ? (clampedCents / 50) * END_ANGLE : 0;
    Animated.spring(animatedAngle, {
      toValue: targetDeg,
      damping: 26,
      stiffness: 260,
      mass: 0.55,
      useNativeDriver: true,
    }).start();
  }, [animatedAngle, clampedCents, hasNote]);

  const absCents = Math.abs(cents);
  let statusColor: string = readyToAdvance ? COLORS.inTune : COLORS.textMuted;
  let statusBg: string = readyToAdvance ? COLORS.inTuneGlow : COLORS.surfaceElevated;
  let statusLabel = isListening
    ? idlePrompt ?? 'PLUCK A STRING'
    : 'TUNER PAUSED';

  if (hasNote) {
    if (absCents <= IN_TUNE_CENTS_THRESHOLD) {
      statusColor = COLORS.inTune;
      statusBg = COLORS.inTuneGlow;
      statusLabel =
        isLockedInTune && readyToAdvance
          ? 'IN TUNE ✓  •  PLAY NEXT'
          : isLockedInTune
            ? 'IN TUNE ✓'
            : 'HOLD STEADY...';
    } else if (absCents <= CLOSE_CENTS_THRESHOLD) {
      statusColor = COLORS.close;
      statusBg = COLORS.closeGlow;
      statusLabel = cents < 0 ? 'TUNE UP  ▲' : 'TUNE DOWN  ▼';
    } else {
      statusColor = COLORS.far;
      statusBg = COLORS.farGlow;
      statusLabel = cents < 0 ? 'TOO FLAT  ▲' : 'TOO SHARP  ▼';
    }
  }

  const needleRotate = animatedAngle.interpolate({
    inputRange: [START_ANGLE, END_ANGLE],
    outputRange: [`${START_ANGLE}deg`, `${END_ANGLE}deg`],
  });

  // Build tick marks from -50 to +50 every 5 cents
  const ticks: {
    centsValue: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    isMajor: boolean;
    isCenter: boolean;
  }[] = [];

  for (let c = -50; c <= 50; c += 5) {
    const angle = (c / 50) * END_ANGLE;
    const isCenter = c === 0;
    const isMajor = c % 25 === 0;
    const innerR = isCenter ? RADIUS - 20 : isMajor ? RADIUS - 15 : RADIUS - 9;
    const outerR = RADIUS;
    const p1 = polarToCartesian(CX, CY, innerR, angle);
    const p2 = polarToCartesian(CX, CY, outerR, angle);
    ticks.push({
      centsValue: c,
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      isMajor,
      isCenter,
    });
  }

  const formattedCents = hasNote
    ? `${cents >= 0 ? '+' : ''}${Math.round(cents)}¢`
    : '—';

  const rmsToMeterPct = (val: number) => {
    const db = 20 * Math.log10(Math.max(1e-5, val));
    return Math.max(0, Math.min(100, ((db + 64) / 56) * 100));
  };
  const signalPct = rmsToMeterPct(signalRms);
  const noiseFloorPct = rmsToMeterPct(noiseFloorRms);

  return (
    <View style={styles.container}>
      <View style={styles.gaugeWrapper}>
        <Svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
          {/* Base track arc */}
          <Path
            d={describeArc(CX, CY, RADIUS, START_ANGLE, END_ANGLE)}
            stroke={COLORS.border}
            strokeWidth={5}
            strokeLinecap="round"
            fill="none"
          />

          {/* Center in-tune sweet spot arc (-3 to +3 cents) */}
          <Path
            d={describeArc(CX, CY, RADIUS, -5, 5)}
            stroke={COLORS.inTune}
            strokeWidth={7}
            strokeLinecap="round"
            fill="none"
            opacity={hasNote && absCents <= IN_TUNE_CENTS_THRESHOLD ? 1 : 0.45}
          />

          {/* Tick marks */}
          <G>
            {ticks.map((tick) => (
              <Line
                key={tick.centsValue}
                x1={tick.x1}
                y1={tick.y1}
                x2={tick.x2}
                y2={tick.y2}
                stroke={
                  tick.isCenter
                    ? COLORS.inTune
                    : tick.isMajor
                      ? COLORS.textSecondary
                      : COLORS.border
                }
                strokeWidth={tick.isCenter ? 3 : tick.isMajor ? 2 : 1.25}
                strokeLinecap="round"
              />
            ))}
          </G>

          {/* Flat / Sharp / Center labels */}
          <SvgText
            x={28}
            y={128}
            fill={hasNote && cents < -IN_TUNE_CENTS_THRESHOLD ? statusColor : COLORS.textMuted}
            fontSize={18}
            fontWeight="700"
            textAnchor="middle"
          >
            ♭
          </SvgText>
          <SvgText
            x={WIDTH - 28}
            y={128}
            fill={hasNote && cents > IN_TUNE_CENTS_THRESHOLD ? statusColor : COLORS.textMuted}
            fontSize={18}
            fontWeight="700"
            textAnchor="middle"
          >
            ♯
          </SvgText>
          <SvgText
            x={CX}
            y={22}
            fill={hasNote && absCents <= IN_TUNE_CENTS_THRESHOLD ? COLORS.inTune : COLORS.textMuted}
            fontSize={11}
            fontWeight="700"
            textAnchor="middle"
          >
            0¢
          </SvgText>

          {/* Pivot cap */}
          <Circle
            cx={CX}
            cy={CY}
            r={8}
            fill={COLORS.surfaceElevated}
            stroke={hasNote ? statusColor : COLORS.border}
            strokeWidth={2.5}
          />
        </Svg>

        {/* Animated Needle overlay centered on pivot (CX, CY) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.needleAnchor,
            {
              transform: [{ rotate: needleRotate }],
            },
          ]}
        >
          <View
            style={[
              styles.needleShaft,
              {
                backgroundColor: hasNote ? statusColor : COLORS.textMuted,
                opacity: hasNote ? 1 : 0.35,
              },
            ]}
          />
        </Animated.View>
      </View>

      {/* Big Note Readout */}
      <View style={styles.noteRow}>
        <Text
          style={[
            styles.noteLetter,
            { color: hasNote ? (absCents <= IN_TUNE_CENTS_THRESHOLD ? COLORS.inTune : COLORS.textPrimary) : COLORS.textMuted },
          ]}
        >
          {noteName ?? '—'}
        </Text>
        {octave !== null && (
          <Text style={styles.octaveText}>{octave}</Text>
        )}
      </View>

      {/* Status Pill */}
      <View style={[styles.statusPill, { backgroundColor: statusBg, borderColor: statusColor }]}>
        <Text style={[styles.statusPillText, { color: statusColor }]}>
          {statusLabel}
        </Text>
      </View>

      {/* Telemetry Row: Cents + Measured Hz + Target Hz */}
      <View style={styles.telemetryRow}>
        <View style={styles.telemetryItem}>
          <Text style={styles.telemetryLabel}>OFFSET</Text>
          <Text style={[styles.telemetryValue, { color: hasNote ? statusColor : COLORS.textMuted }]}>
            {formattedCents}
          </Text>
        </View>

        <View style={styles.telemetryDivider} />

        <View style={styles.telemetryItem}>
          <Text style={styles.telemetryLabel}>DETECTED</Text>
          <Text style={styles.telemetryValue}>
            {frequency ? `${frequency.toFixed(1)} Hz` : '— Hz'}
          </Text>
        </View>

        <View style={styles.telemetryDivider} />

        <View style={styles.telemetryItem}>
          <Text style={styles.telemetryLabel}>TARGET</Text>
          <Text style={styles.telemetryValue}>
            {targetFrequency ? `${targetFrequency.toFixed(1)} Hz` : '— Hz'}
          </Text>
        </View>
      </View>

      {/* Logarithmic Live Mic Signal Bar + Adaptive Noise Floor Marker */}
      <View style={styles.signalTrack}>
        <View
          style={[
            styles.signalFill,
            {
              width: `${Math.round(signalPct)}%`,
              backgroundColor:
                hasNote && absCents <= IN_TUNE_CENTS_THRESHOLD
                  ? COLORS.inTune
                  : COLORS.accent,
            },
          ]}
        />
        <View
          style={[
            styles.noiseMarker,
            {
              left: `${Math.round(noiseFloorPct)}%`,
            },
          ]}
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    width: '100%',
  },
  gaugeWrapper: {
    width: WIDTH,
    height: HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  needleAnchor: {
    position: 'absolute',
    left: CX - 2,
    top: CY - 122,
    width: 4,
    height: 244, // pivot sits exactly at center (CY)
    alignItems: 'center',
  },
  needleShaft: {
    width: 3.5,
    height: 118,
    borderRadius: 2,
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    marginTop: -12,
    minHeight: 84,
  },
  noteLetter: {
    fontSize: 72,
    fontWeight: '800',
    letterSpacing: -2,
    fontVariant: ['tabular-nums'],
  },
  octaveText: {
    fontSize: 28,
    fontWeight: '700',
    color: COLORS.textSecondary,
    marginBottom: 12,
    marginLeft: 4,
  },
  statusPill: {
    marginTop: 6,
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  telemetryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
    width: '100%',
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  telemetryItem: {
    flex: 1,
    alignItems: 'center',
  },
  telemetryDivider: {
    width: 1,
    height: 28,
    backgroundColor: COLORS.border,
  },
  telemetryLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
    color: COLORS.textMuted,
    marginBottom: 4,
  },
  telemetryValue: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  signalTrack: {
    marginTop: 10,
    width: '100%',
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.surfaceElevated,
    overflow: 'hidden',
    position: 'relative',
  },
  signalFill: {
    height: '100%',
    borderRadius: 3,
  },
  noiseMarker: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: COLORS.close,
    opacity: 0.9,
  },
});
