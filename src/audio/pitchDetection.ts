export type SensitivityMode = 'studio' | 'balanced' | 'stage';

export interface SensitivityProfile {
  id: SensitivityMode;
  label: string;
  description: string;
  /** Absolute minimum filtered RMS amplitude (-58 dBFS for studio). */
  minRms: number;
  /** Signal-to-noise ratio multiplier over the adaptive room noise floor. */
  snrMultiplier: number;
  /** Minimum YIN clarity (1 - CMNDF) required to accept a pitch. */
  minClarity: number;
  /**
   * When a musical string has exceptionally high periodicity (clarity >= this),
   * allow tracking even when the note sits near or slightly below broadband room noise.
   */
  highClarityBypass: number;
  /** Consecutive consistent frames required to confirm a brand-new note onset. */
  confirmFrames: number;
}

export const SENSITIVITY_PROFILES: Record<SensitivityMode, SensitivityProfile> = {
  studio: {
    id: 'studio',
    label: 'Ultra Sensitive',
    description: 'Picks up whisper-quiet acoustic & unamplified electric strings',
    minRms: 0.0012,
    snrMultiplier: 1.35,
    minClarity: 0.8,
    highClarityBypass: 0.89,
    confirmFrames: 2,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'High sensitivity with active ambient noise rejection',
    minRms: 0.0018,
    snrMultiplier: 1.65,
    minClarity: 0.83,
    highClarityBypass: 0.91,
    confirmFrames: 2,
  },
  stage: {
    id: 'stage',
    label: 'Noisy Room',
    description: 'Strong filtering for loud fans, chatter, or live stages',
    minRms: 0.0045,
    snrMultiplier: 2.35,
    minClarity: 0.87,
    highClarityBypass: 0.94,
    confirmFrames: 3,
  },
};

export interface PitchDetectionOptions {
  /** Sample rate in Hz (e.g. 44100 or 48000). */
  sampleRate: number;
  /** Minimum RMS energy required before analyzing pitch. */
  minRms?: number;
  /** YIN CMNDF threshold; lower is stricter (default 0.16). */
  threshold?: number;
  /** Minimum detectable frequency in Hz (default 58 Hz, covers low B1/D2/E2). */
  minFrequency?: number;
  /** Maximum detectable frequency in Hz (default 1200 Hz). */
  maxFrequency?: number;
  /** Whether to run the guitar band-pass pre-filter before YIN (default true). */
  applyBandpass?: boolean;
}

export interface PitchResult {
  frequency: number;
  /** Periodicity confidence in [0, 1], derived as 1 - cmndf(tau). */
  clarity: number;
  /** Root-mean-square amplitude of the guitar-band signal in [0, 1]. */
  rms: number;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeHighPassCoeffs(cutoffHz: number, sampleRate: number, q: number = Math.SQRT1_2): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;

  return {
    b0: (1 + cosW0) / (2 * a0),
    b1: -(1 + cosW0) / a0,
    b2: (1 + cosW0) / (2 * a0),
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeLowPassCoeffs(cutoffHz: number, sampleRate: number, q: number = Math.SQRT1_2): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;

  return {
    b0: (1 - cosW0) / (2 * a0),
    b1: (1 - cosW0) / a0,
    b2: (1 - cosW0) / (2 * a0),
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBiquadForwardBackward(
  input: Float32Array,
  coeffs: BiquadCoeffs,
  padLen: number
): Float32Array {
  const n = input.length;
  const pad = Math.min(padLen, n - 1);
  const totalLen = n + pad * 2;
  const padded = new Float32Array(totalLen);

  // Odd-symmetric edge reflection minimizes edge slope discontinuity.
  const first = input[0];
  const last = input[n - 1];
  for (let i = 0; i < pad; i++) {
    padded[i] = 2 * first - input[pad - i];
  }
  padded.set(input, pad);
  for (let i = 0; i < pad; i++) {
    padded[pad + n + i] = 2 * last - input[n - 2 - i];
  }

  const { b0, b1, b2, a1, a2 } = coeffs;

  // Forward pass
  const fwd = new Float32Array(totalLen);
  let x1 = padded[0];
  let x2 = padded[0];
  let y1 = padded[0];
  let y2 = padded[0];
  for (let i = 0; i < totalLen; i++) {
    const x0 = padded[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    fwd[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  // Backward pass (cancels phase distortion & doubles stopband slope to 24 dB/oct)
  const bwd = new Float32Array(totalLen);
  x1 = fwd[totalLen - 1];
  x2 = fwd[totalLen - 1];
  y1 = fwd[totalLen - 1];
  y2 = fwd[totalLen - 1];
  for (let i = totalLen - 1; i >= 0; i--) {
    const x0 = fwd[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    bwd[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  return bwd.subarray(pad, pad + n);
}

/**
 * Applies a zero-phase 4th-order (24 dB/oct) band-pass filter tailored for guitar
 * fundamentals and lower harmonics (48 Hz – 1350 Hz). Strips sub-bass HVAC/handling
 * rumble and high-frequency fan hiss / room chatter without distorting pitch timing.
 */
export function applyGuitarBandpass(
  samples: Float32Array,
  sampleRate: number
): Float32Array {
  const n = samples.length;
  if (n < 32 || sampleRate <= 0) {
    return samples;
  }

  let mean = 0;
  for (let i = 0; i < n; i++) {
    mean += samples[i];
  }
  mean /= n;

  const centered = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    centered[i] = samples[i] - mean;
  }

  const padLen = Math.min(512, Math.floor(n / 4));
  const hp = makeHighPassCoeffs(48, sampleRate);
  const lp = makeLowPassCoeffs(Math.min(1350, sampleRate * 0.4), sampleRate);

  const highPassed = runBiquadForwardBackward(centered, hp, padLen);
  return runBiquadForwardBackward(highPassed, lp, padLen);
}

export function computeRms(samples: Float32Array, startIndex: number = 0): number {
  const len = samples.length - startIndex;
  if (len <= 0) {
    return 0;
  }
  let energy = 0;
  for (let i = startIndex; i < samples.length; i++) {
    const v = samples[i];
    energy += v * v;
  }
  return Math.sqrt(energy / len);
}

/**
 * Detects fundamental frequency from a mono PCM Float32 buffer using a guitar
 * band-pass pre-filter + YIN algorithm (de Cheveigne & Kawahara, 2002) with
 * parabolic sub-sample interpolation.
 */
export function detectPitchYIN(
  samples: Float32Array,
  options: PitchDetectionOptions
): PitchResult | null {
  const {
    sampleRate,
    minRms = 0.0012,
    threshold = 0.16,
    minFrequency = 58,
    maxFrequency = 1200,
    applyBandpass = true,
  } = options;

  const n = samples.length;
  if (n < 512 || sampleRate <= 0) {
    return null;
  }

  let signal: Float32Array;
  const offset = 0;

  if (applyBandpass) {
    signal = applyGuitarBandpass(samples, sampleRate);
  } else {
    let mean = 0;
    for (let i = 0; i < n; i++) {
      mean += samples[i];
    }
    mean /= n;
    signal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      signal[i] = samples[i] - mean;
    }
  }

  const rms = computeRms(signal, offset);
  if (rms < minRms) {
    return null;
  }

  const usableLength = n - offset;
  const halfN = Math.floor(usableLength / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / maxFrequency));
  const maxTau = Math.min(halfN - 1, Math.ceil(sampleRate / minFrequency));

  if (maxTau <= minTau) {
    return null;
  }

  // Step 1 & 2: Difference function d(tau) and Cumulative Mean Normalized Difference d'(tau).
  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau++) {
    let diffSum = 0;
    for (let j = 0; j < halfN; j++) {
      const delta = signal[offset + j] - signal[offset + j + tau];
      diffSum += delta * delta;
    }
    runningSum += diffSum;
    cmndf[tau] = runningSum > 0 ? (diffSum * tau) / runningSum : 1;
  }

  // Step 3: Absolute threshold - pick the first local dip below threshold.
  let tauEstimate = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      tauEstimate = tau;
      break;
    }
  }

  // Fallback for quiet notes in moderate noise: accept a clean global minimum (< 0.23).
  if (tauEstimate === -1) {
    let bestTau = -1;
    let bestVal = 0.23;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmndf[tau] < bestVal) {
        bestVal = cmndf[tau];
        bestTau = tau;
      }
    }
    tauEstimate = bestTau;
  }

  if (tauEstimate === -1) {
    return null;
  }

  // Step 4: Parabolic interpolation for sub-cent precision.
  let refinedTau = tauEstimate;
  if (tauEstimate > 1 && tauEstimate < maxTau) {
    const s0 = cmndf[tauEstimate - 1];
    const s1 = cmndf[tauEstimate];
    const s2 = cmndf[tauEstimate + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-12) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) < 1) {
        refinedTau = tauEstimate + shift;
      }
    }
  }

  const frequency = sampleRate / refinedTau;
  if (!Number.isFinite(frequency) || frequency < minFrequency || frequency > maxFrequency) {
    return null;
  }

  const clarity = Math.max(0, Math.min(1, 1 - cmndf[tauEstimate]));
  return { frequency, clarity, rms };
}

/**
 * Combines a rolling median filter (eliminates single-frame octave glitches)
 * with exponential smoothing so the needle moves fluidly without jitter.
 */
export class PitchSmoother {
  private readonly windowSize: number;
  private readonly alpha: number;
  private readonly history: number[] = [];
  private smoothedFrequency: number | null = null;

  constructor(windowSize: number = 5, alpha: number = 0.35) {
    this.windowSize = Math.max(1, windowSize);
    this.alpha = alpha;
  }

  push(frequency: number): number {
    if (this.smoothedFrequency !== null) {
      const semitoneJump = Math.abs(12 * Math.log2(frequency / this.smoothedFrequency));
      if (semitoneJump > 1.8) {
        this.history.length = 0;
        this.smoothedFrequency = frequency;
      }
    }

    this.history.push(frequency);
    if (this.history.length > this.windowSize) {
      this.history.shift();
    }

    const sorted = [...this.history].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];

    if (this.smoothedFrequency === null) {
      this.smoothedFrequency = median;
    } else {
      this.smoothedFrequency =
        this.alpha * median + (1 - this.alpha) * this.smoothedFrequency;
    }

    return this.smoothedFrequency;
  }

  reset(): void {
    this.history.length = 0;
    this.smoothedFrequency = null;
  }
}

export interface AdaptiveTrackFrame {
  frequency: number | null;
  clarity: number;
  rms: number;
  noiseFloorRms: number;
  snrDb: number;
}

/**
 * High-sensitivity, noise-rejecting pitch tracker.
 *
 * - Runs guitar band-pass filtering before analysis to strip rumble & fan hiss
 * - Tracks an adaptive room noise floor from non-tonal frames (or manual calibration)
 * - Uses harmonicity/clarity gating + 2-frame onset confirmation to ignore bangs/chatter
 * - Relaxes the RMS threshold during sustain once locked onto a ringing guitar string
 */
export class AdaptivePitchTracker {
  private profile: SensitivityProfile;
  private readonly smoother = new PitchSmoother(5, 0.34);
  private noiseFloorRms: number;
  private lastConfirmedFreq: number | null = null;
  private pendingFreq: number | null = null;
  private pendingStreak = 0;
  private missStreak = 0;
  private isCalibrating = false;
  private calibrationSamples: number[] = [];

  constructor(mode: SensitivityMode = 'balanced') {
    this.profile = SENSITIVITY_PROFILES[mode];
    this.noiseFloorRms = this.profile.minRms;
  }

  setMode(mode: SensitivityMode): void {
    this.profile = SENSITIVITY_PROFILES[mode];
    this.noiseFloorRms = Math.max(this.profile.minRms, Math.min(this.noiseFloorRms, 0.08));
  }

  getNoiseFloor(): number {
    return this.noiseFloorRms;
  }

  startNoiseCalibration(): void {
    this.isCalibrating = true;
    this.calibrationSamples = [];
  }

  finishNoiseCalibration(): number {
    this.isCalibrating = false;
    if (this.calibrationSamples.length > 0) {
      const sorted = [...this.calibrationSamples].sort((a, b) => a - b);
      // 75th percentile of ambient room noise gives a stable, realistic floor
      const p75 = sorted[Math.floor(sorted.length * 0.75)];
      this.noiseFloorRms = Math.max(this.profile.minRms, p75);
    }
    this.calibrationSamples = [];
    return this.noiseFloorRms;
  }

  reset(): void {
    this.smoother.reset();
    this.lastConfirmedFreq = null;
    this.pendingFreq = null;
    this.pendingStreak = 0;
    this.missStreak = 0;
  }

  process(rawSamples: Float32Array, sampleRate: number): AdaptiveTrackFrame {
    const filtered = applyGuitarBandpass(rawSamples, sampleRate);
    const offset = filtered.length >= 1024 ? 64 : 0;
    const rms = computeRms(filtered, offset);

    if (this.isCalibrating) {
      this.calibrationSamples.push(rms);
      const runningNoise = Math.max(this.profile.minRms, rms);
      return {
        frequency: null,
        clarity: 0,
        rms,
        noiseFloorRms: runningNoise,
        snrDb: 0,
      };
    }

    // Run YIN with an ultra-low floor so we can separate tonal guitar strings from broadband noise.
    const sustainFloor = this.lastConfirmedFreq !== null
      ? this.profile.minRms * 0.65
      : this.profile.minRms;

    const rawPitch = detectPitchYIN(filtered, {
      sampleRate,
      minRms: sustainFloor,
      threshold: 0.16,
      minFrequency: 58,
      maxFrequency: 1200,
      applyBandpass: false, // already band-pass filtered above
    });

    const isClearlyTonal = rawPitch !== null && rawPitch.clarity >= this.profile.minClarity;

    // Update adaptive background noise floor ONLY on non-tonal frames so ringing
    // guitar strings never raise the noise floor.
    if (!isClearlyTonal) {
      if (rms < this.noiseFloorRms) {
        // Track downward relatively quickly when the room quiets down.
        this.noiseFloorRms = Math.max(
          this.profile.minRms,
          this.noiseFloorRms * 0.88 + rms * 0.12
        );
      } else if (rms < this.noiseFloorRms * 4) {
        // Track steady broadband noise (fans, AC) upward gently.
        this.noiseFloorRms = this.noiseFloorRms * 0.96 + rms * 0.04;
      }
    }

    const snrRatio = rms / Math.max(1e-6, this.noiseFloorRms);
    const snrDb = 20 * Math.log10(Math.max(1e-4, snrRatio));

    if (!rawPitch || rawPitch.clarity < this.profile.minClarity) {
      this.pendingStreak = 0;
      this.pendingFreq = null;
      this.missStreak++;
      if (this.missStreak > 6) {
        this.lastConfirmedFreq = null;
        this.smoother.reset();
      }
      return {
        frequency: null,
        clarity: rawPitch?.clarity ?? 0,
        rms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb,
      };
    }

    // Dynamic gate: accept if above SNR gate, OR if locked onto a sustaining string,
    // OR if periodicity is unmistakably musical (harmonic guitar tone in steady noise).
    const isSustainContinuation =
      this.lastConfirmedFreq !== null &&
      Math.abs(12 * Math.log2(rawPitch.frequency / this.lastConfirmedFreq)) < 1.2;

    const passesEnergyGate =
      snrRatio >= this.profile.snrMultiplier ||
      (isSustainContinuation && snrRatio >= this.profile.snrMultiplier * 0.6) ||
      rawPitch.clarity >= this.profile.highClarityBypass;

    if (!passesEnergyGate) {
      this.pendingStreak = 0;
      this.pendingFreq = null;
      this.missStreak++;
      return {
        frequency: null,
        clarity: rawPitch.clarity,
        rms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb,
      };
    }

    // Require consecutive consistent frames on new note onset to eliminate transient false triggers
    // (door clicks, voices, mic taps), while staying instant on strong clear plucks.
    if (!isSustainContinuation && this.profile.confirmFrames > 1) {
      const strongClearPluck = snrRatio >= this.profile.snrMultiplier * 2.5 && rawPitch.clarity >= 0.93;
      if (!strongClearPluck) {
        if (
          this.pendingFreq !== null &&
          Math.abs(1200 * Math.log2(rawPitch.frequency / this.pendingFreq)) < 45
        ) {
          this.pendingStreak++;
        } else {
          this.pendingFreq = rawPitch.frequency;
          this.pendingStreak = 1;
        }

        if (this.pendingStreak < this.profile.confirmFrames) {
          return {
            frequency: null,
            clarity: rawPitch.clarity,
            rms,
            noiseFloorRms: this.noiseFloorRms,
            snrDb,
          };
        }
      }
    }

    this.missStreak = 0;
    this.pendingStreak = 0;
    this.pendingFreq = null;

    const smoothed = this.smoother.push(rawPitch.frequency);
    this.lastConfirmedFreq = smoothed;

    return {
      frequency: smoothed,
      clarity: rawPitch.clarity,
      rms,
      noiseFloorRms: this.noiseFloorRms,
      snrDb,
    };
  }
}

/**
 * Circular ring buffer for accumulating incoming audio chunks into an analysis
 * window (e.g. 4096 samples at 44.1 kHz = ~93 ms window for accurate low E2).
 */
export class AudioRingBuffer {
  readonly size: number;
  private readonly buffer: Float32Array;
  private writeIndex = 0;
  private filled = 0;

  constructor(size: number) {
    this.size = size;
    this.buffer = new Float32Array(size);
  }

  push(samples: Float32Array): void {
    const len = samples.length;
    if (len >= this.size) {
      this.buffer.set(samples.subarray(len - this.size));
      this.writeIndex = 0;
      this.filled = this.size;
      return;
    }

    const firstPart = Math.min(len, this.size - this.writeIndex);
    this.buffer.set(samples.subarray(0, firstPart), this.writeIndex);
    const remaining = len - firstPart;
    if (remaining > 0) {
      this.buffer.set(samples.subarray(firstPart), 0);
    }

    this.writeIndex = (this.writeIndex + len) % this.size;
    this.filled = Math.min(this.size, this.filled + len);
  }

  isFull(): boolean {
    return this.filled >= this.size;
  }

  snapshot(): Float32Array {
    const out = new Float32Array(this.size);
    const tailLen = this.size - this.writeIndex;
    out.set(this.buffer.subarray(this.writeIndex), 0);
    out.set(this.buffer.subarray(0, this.writeIndex), tailLen);
    return out;
  }

  clear(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.filled = 0;
  }
}
