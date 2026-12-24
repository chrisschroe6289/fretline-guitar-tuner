export type SensitivityMode = 'studio' | 'balanced' | 'stage';

export interface SensitivityProfile {
  id: SensitivityMode;
  label: string;
  description: string;
  /** Minimum guitar-band RMS required to analyze (kept very low so quiet guitars work in all modes). */
  minBandRms: number;
  /** Multiplier on per-frame median spectral power subtracted before autocorrelation. */
  medianSubtractFactor: number;
  /** Multiplier on user-calibrated ambient power spectrum. */
  calSubtractFactor: number;
  /** Minimum normalized autocorrelation peak clarity in [0, 1]. */
  minClarity: number;
  /** Minimum fraction of band power that rises above the spectral median floor (tonality gate). */
  minTonality: number;
  /** Consecutive agreeing frames required before locking onto a brand-new note. */
  confirmFrames: number;
}

export const SENSITIVITY_PROFILES: Record<SensitivityMode, SensitivityProfile> = {
  studio: {
    id: 'studio',
    label: 'Ultra Sensitive',
    description: 'Maximum sensitivity (~−68 dBFS) for soft acoustic or unamplified electric guitars',
    minBandRms: 0.00035,
    medianSubtractFactor: 1.55,
    calSubtractFactor: 1.0,
    minClarity: 0.62,
    minTonality: 0.30,
    confirmFrames: 2,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'High sensitivity with spectral noise subtraction for everyday rooms (recommended)',
    minBandRms: 0.0005,
    medianSubtractFactor: 2.1,
    calSubtractFactor: 1.35,
    minClarity: 0.64,
    minTonality: 0.30,
    confirmFrames: 2,
  },
  stage: {
    id: 'stage',
    label: 'Noisy Room',
    description: 'Strong spectral denoising for TV, fans, AC, and room chatter while still hearing guitar',
    minBandRms: 0.00075,
    medianSubtractFactor: 3.4,
    calSubtractFactor: 1.85,
    minClarity: 0.72,
    minTonality: 0.38,
    confirmFrames: 3,
  },
};

export interface PitchDetectionOptions {
  /** Sample rate in Hz (e.g. 44100 or 48000). */
  sampleRate: number;
  /** Minimum guitar-band RMS energy (default 0.00035). */
  minBandRms?: number;
  /** Minimum detectable fundamental frequency in Hz (default 66 Hz — passes Drop D / Drop C, blocks 60 Hz hum). */
  minFrequency?: number;
  /** Maximum detectable fundamental frequency in Hz (default 1050 Hz). */
  maxFrequency?: number;
  /** Multiplier for per-frame median spectral power subtraction (default 1.5). */
  medianSubtractFactor?: number;
  /** Multiplier for calibrated ambient power spectrum (default 1.2). */
  calSubtractFactor?: number;
  /** Minimum MPM normalized autocorrelation peak height (default 0.60). */
  minClarity?: number;
  /** Minimum tonal power ratio above spectral median (default 0.25). */
  minTonality?: number;
  /** Optional calibrated ambient power spectrum (length = fftSize/2 + 1). */
  calibratedPowerFloor?: Float32Array;
  /** Optional target fundamental Hz to focus MPM lag search within ±4.5 semitones (blocks sympathetic rumble & 2nd-harmonic dives). */
  focusTargetHz?: number | null;
}

export interface PitchResult {
  frequency: number;
  /** MPM normalized autocorrelation peak clarity in [0, 1]. */
  clarity: number;
  /** Guitar-band RMS amplitude in [0, 1]. */
  rms: number;
  /** Estimated spectral signal-to-noise ratio in dB. */
  snrDb: number;
}

// --- Cached Radix-2 FFT Plans ---
interface FftPlan {
  size: number;
  bitRev: Uint32Array;
  cosFwd: Float32Array;
  sinFwd: Float32Array;
  cosInv: Float32Array;
  sinInv: Float32Array;
}

const fftPlanCache = new Map<number, FftPlan>();
const hannDataCache = new Map<number, { win: Float32Array; autoNorm: Float32Array }>();

function getHannData(length: number): { win: Float32Array; autoNorm: Float32Array } {
  const cached = hannDataCache.get(length);
  if (cached) {
    return cached;
  }

  const win = new Float32Array(length);
  const denom = Math.max(1, length - 1);
  for (let i = 0; i < length; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }

  // Compute exact normalized autocorrelation of the Hann window via FFT once.
  let fftSize = 1;
  while (fftSize < length * 2) {
    fftSize <<= 1;
  }
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  re.set(win);
  const plan = getFftPlan(fftSize);
  fftInPlace(re, im, plan, false);
  for (let k = 0; k < fftSize; k++) {
    re[k] = re[k] * re[k] + im[k] * im[k];
    im[k] = 0;
  }
  fftInPlace(re, im, plan, true);

  const r0 = Math.max(1e-12, re[0]);
  const autoNorm = new Float32Array(length);
  for (let tau = 0; tau < length; tau++) {
    autoNorm[tau] = Math.max(0.08, re[tau] / r0);
  }

  const data = { win, autoNorm };
  hannDataCache.set(length, data);
  return data;
}

function getFftPlan(size: number): FftPlan {
  const cached = fftPlanCache.get(size);
  if (cached) {
    return cached;
  }

  const levels = Math.log2(size);
  const bitRev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < levels; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = size >> 1;
  const cosFwd = new Float32Array(half);
  const sinFwd = new Float32Array(half);
  const cosInv = new Float32Array(half);
  const sinInv = new Float32Array(half);

  for (let i = 0; i < half; i++) {
    const angle = (-2 * Math.PI * i) / size;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    cosFwd[i] = c;
    sinFwd[i] = s;
    cosInv[i] = c;
    sinInv[i] = -s;
  }

  const plan: FftPlan = { size, bitRev, cosFwd, sinFwd, cosInv, sinInv };
  fftPlanCache.set(size, plan);
  return plan;
}

function fftInPlace(
  re: Float32Array,
  im: Float32Array,
  plan: FftPlan,
  inverse: boolean = false
): void {
  const { size, bitRev } = plan;
  const cosTable = inverse ? plan.cosInv : plan.cosFwd;
  const sinTable = inverse ? plan.sinInv : plan.sinFwd;

  for (let i = 0; i < size; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let step = 2; step <= size; step <<= 1) {
    const halfStep = step >> 1;
    const tableStep = size / step;

    for (let i = 0; i < size; i += step) {
      let tw = 0;
      for (let j = 0; j < halfStep; j++) {
        const k = i + j;
        const l = k + halfStep;
        const wr = cosTable[tw];
        const wi = sinTable[tw];
        const tr = wr * re[l] - wi * im[l];
        const ti = wr * im[l] + wi * re[l];
        re[l] = re[k] - tr;
        im[l] = im[k] - ti;
        re[k] += tr;
        im[k] += ti;
        tw += tableStep;
      }
    }
  }

  if (inverse) {
    const invN = 1 / size;
    for (let i = 0; i < size; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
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

interface PowerSpectrumResult {
  power: Float32Array;
  fftSize: number;
  binHz: number;
  bandStartBin: number;
  bandEndBin: number;
  bandRms: number;
  lowMedianPower: number;
  midMedianPower: number;
  highMedianPower: number;
}

function noiseFloorQuantile(arr: number[]): number {
  if (arr.length === 0) {
    return 0;
  }
  arr.sort((a, b) => a - b);
  // 30th percentile stays in the quiet spectral valleys between low-string harmonics
  // instead of getting inflated by Eb2/D2/E2 mainlobes. Dividing by 0.515 (ln(1/0.7)/ln(2))
  // normalizes it to the exact equivalent median for exponential/broadband room noise.
  const q30 = arr[Math.floor(arr.length * 0.30)];
  return q30 / 0.515;
}

function computeGuitarBandPowerSpectrum(
  samples: Float32Array,
  sampleRate: number
): PowerSpectrumResult {
  const n = samples.length;
  // Next power of 2 >= 2*n for zero-padded linear autocorrelation (e.g. 4096 -> 8192).
  let fftSize = 1;
  while (fftSize < n * 2) {
    fftSize <<= 1;
  }

  let mean = 0;
  for (let i = 0; i < n; i++) {
    mean += samples[i];
  }
  mean /= n;

  const { win } = getHannData(n);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  for (let i = 0; i < n; i++) {
    re[i] = (samples[i] - mean) * win[i];
  }

  const plan = getFftPlan(fftSize);
  fftInPlace(re, im, plan, false);

  const half = fftSize >> 1;
  const binHz = sampleRate / fftSize;
  const power = new Float32Array(half + 1);

  // Brick-wall guitar band: 64 Hz – 1300 Hz (smooth cosine taper 61..66 Hz and 1250..1380 Hz).
  // Passes Drop C (65.4 Hz), Full-Step Down D2 (73.4 Hz), Half-Step Down Eb2 (77.8 Hz),
  // and Standard E2 (82.4 Hz) cleanly while stripping 50/60 Hz hum skirt and fan hiss.
  const lowCutStart = 61;
  const lowCutEnd = 66;
  const highCutStart = 1250;
  const highCutEnd = 1380;

  const bandStartBin = Math.max(2, Math.ceil(lowCutStart / binHz));
  const bandEndBin = Math.min(half - 1, Math.ceil(highCutEnd / binHz));

  // Suppress monotonic falling skirt of strong sub-62 Hz energy (50/60 Hz mains hum
  // Hann mainlobe leaking upward) without touching real guitar peaks like D2 (73.4 Hz) or Eb2 (77.8 Hz).
  const skirtLimitBin = Math.min(bandEndBin, Math.ceil(80 / binHz));
  const rawLowPow = new Float32Array(skirtLimitBin + 2);
  for (let k = Math.max(1, bandStartBin - 2); k <= skirtLimitBin + 1; k++) {
    rawLowPow[k] = re[k] * re[k] + im[k] * im[k];
  }
  let skirtEndBin = bandStartBin - 1;
  for (let k = bandStartBin; k <= skirtLimitBin; k++) {
    if (rawLowPow[k] <= rawLowPow[k - 1] * 1.02) {
      skirtEndBin = k;
    } else {
      break;
    }
  }

  let bandPowerSum = 0;
  const lowVals: number[] = [];
  const midVals: number[] = [];
  const highVals: number[] = [];

  for (let k = bandStartBin; k <= bandEndBin; k++) {
    if (k <= skirtEndBin) {
      power[k] = 0;
      continue;
    }
    const f = k * binHz;
    let weight = 1;
    if (f < lowCutEnd) {
      const t = Math.max(0, (f - lowCutStart) / (lowCutEnd - lowCutStart));
      weight = 0.5 * (1 - Math.cos(Math.PI * t));
    } else if (f > highCutStart) {
      const t = Math.min(1, (f - highCutStart) / (highCutEnd - highCutStart));
      weight = 0.5 * (1 + Math.cos(Math.PI * t));
    }

    const p = (re[k] * re[k] + im[k] * im[k]) * weight * weight;
    power[k] = p;
    bandPowerSum += p;

    if (f >= lowCutEnd && f < 320) {
      lowVals.push(p);
    } else if (f >= 320 && f < 650) {
      midVals.push(p);
    } else if (f >= 650 && f <= highCutStart) {
      highVals.push(p);
    }
  }

  // Parseval's theorem for Hann-windowed guitar-band RMS (Hann window power gain = 3/8 -> multiply by sqrt(8/3)).
  const bandRms = Math.sqrt(((2 * bandPowerSum) / (fftSize * n)) * (8 / 3));

  return {
    power,
    fftSize,
    binHz,
    bandStartBin,
    bandEndBin,
    bandRms,
    lowMedianPower: noiseFloorQuantile(lowVals),
    midMedianPower: noiseFloorQuantile(midVals),
    highMedianPower: noiseFloorQuantile(highVals),
  };
}

function detectFromPowerSpectrum(
  spec: PowerSpectrumResult,
  n: number,
  options: PitchDetectionOptions
): PitchResult | null {
  const {
    sampleRate,
    minBandRms = 0.00035,
    minFrequency = 64,
    maxFrequency = 1050,
    medianSubtractFactor = 1.8,
    calSubtractFactor = 1.2,
    minClarity = 0.64,
    minTonality = 0.28,
    calibratedPowerFloor,
    focusTargetHz = null,
  } = options;

  if (spec.bandRms < minBandRms) {
    return null;
  }

  const {
    power,
    fftSize,
    binHz,
    bandStartBin,
    bandEndBin,
    lowMedianPower,
    midMedianPower,
    highMedianPower,
  } = spec;
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  let rawBandSum = 0;
  let cleanBandSum = 0;
  let bestPeakSnrRatio = 0;

  for (let k = bandStartBin; k <= bandEndBin; k++) {
    const p = power[k];
    rawBandSum += p;

    const f = k * binHz;
    const subBandMedian =
      f < 320 ? lowMedianPower : f < 650 ? midMedianPower : highMedianPower;

    const calNoise =
      calibratedPowerFloor && k < calibratedPowerFloor.length
        ? calibratedPowerFloor[k] * calSubtractFactor
        : 0;
    const floor = Math.max(subBandMedian * medianSubtractFactor, calNoise);
    const clean = p > floor ? p - floor : 0;

    if (clean > 0) {
      cleanBandSum += clean;
      const ratio = clean / Math.max(1e-12, subBandMedian);
      if (ratio > bestPeakSnrRatio) {
        bestPeakSnrRatio = ratio;
      }
      // Low-end emphasis tilt (300 Hz corner) compensates for iPhone mic roll-off below 130 Hz
      // and minimizes upper-partial steel-string inharmonicity sharpness on Eb2/D2/E2.
      const tiltPow = 1 / (1 + (f / 300) * (f / 300));
      const weighted = clean * tiltPow;
      re[k] = weighted;
      re[fftSize - k] = weighted;
    }
  }

  if (rawBandSum <= 0 || cleanBandSum <= 0) {
    return null;
  }

  // Tonality gate: broadband room noise has low energy excess above the spectral floor;
  // guitar strings concentrate energy into sharp harmonic peaks well above the floor.
  const tonality = cleanBandSum / rawBandSum;
  if (tonality < minTonality) {
    return null;
  }

  // Inverse FFT of cleaned power spectrum -> exact noise-free linear autocorrelation r(tau).
  const plan = getFftPlan(fftSize);
  fftInPlace(re, im, plan, true);

  const r0 = re[0];
  if (r0 <= 0) {
    return null;
  }

  const fullMinTau = Math.max(2, Math.floor(sampleRate / maxFrequency));
  const fullMaxTau = Math.min(Math.floor(n * 0.55), Math.ceil(sampleRate / minFrequency));
  if (fullMaxTau <= fullMinTau + 2) {
    return null;
  }

  // Optional Guided target-band focus (±4.5 semitones around target string).
  // Keeps full 64–1300 Hz spectrum for correlation while blocking sympathetic rumble & 2nd-harmonic dives.
  const hasFocus = focusTargetHz !== null && focusTargetHz > 0;
  const effectiveMinFreq = hasFocus
    ? Math.max(minFrequency, focusTargetHz * Math.pow(2, -4.5 / 12))
    : minFrequency;
  const effectiveMaxFreq = hasFocus
    ? Math.min(maxFrequency, focusTargetHz * Math.pow(2, 4.5 / 12))
    : maxFrequency;
  const focusMinTau = Math.max(fullMinTau, Math.floor(sampleRate / effectiveMaxFreq));
  const focusMaxTau = Math.min(fullMaxTau, Math.ceil(sampleRate / effectiveMinFreq));
  if (focusMaxTau <= focusMinTau + 2) {
    return null;
  }

  // Exact unbiased normalized autocorrelation using cached Hann window autocorrelation.
  const { autoNorm } = getHannData(n);
  const nsdf = new Float32Array(fullMaxTau + 2);
  for (let tau = 0; tau <= fullMaxTau + 1; tau++) {
    nsdf[tau] = re[tau] / (r0 * autoNorm[tau]);
  }

  // MPM Key-Maximum picking:
  // 1. Move past the initial zero-lag positive lobe until nsdf drops <= 0.
  let startTau = 1;
  while (startTau < fullMaxTau && nsdf[startTau] > 0) {
    startTau++;
  }
  startTau = Math.max(startTau, fullMinTau);

  // 2. Collect the maximum of every positive lobe inside [startTau, fullMaxTau].
  interface KeyMax {
    tau: number;
    val: number;
  }
  const keyMaxima: KeyMax[] = [];
  let inPositive = false;
  let lobeBestTau = -1;
  let lobeBestVal = -Infinity;

  for (let tau = startTau; tau <= fullMaxTau; tau++) {
    const v = nsdf[tau];
    if (v > 0) {
      if (!inPositive) {
        inPositive = true;
        lobeBestTau = tau;
        lobeBestVal = v;
      } else if (v > lobeBestVal) {
        lobeBestVal = v;
        lobeBestTau = tau;
      }
    } else if (inPositive) {
      if (lobeBestTau >= fullMinTau) {
        keyMaxima.push({ tau: lobeBestTau, val: lobeBestVal });
      }
      inPositive = false;
      lobeBestTau = -1;
      lobeBestVal = -Infinity;
    }
  }
  if (inPositive && lobeBestTau >= fullMinTau) {
    keyMaxima.push({ tau: lobeBestTau, val: lobeBestVal });
  }

  if (keyMaxima.length === 0) {
    return null;
  }

  let globalMax = 0;
  for (const km of keyMaxima) {
    if (km.val > globalMax) {
      globalMax = km.val;
    }
  }

  if (globalMax < minClarity) {
    return null;
  }

  // 3. MPM rule: pick the FIRST key maximum inside the active focus band >= 0.80 * globalMax.
  // Checking against full-range globalMax rejects T/2 sub-lobes of out-of-band low strings,
  // while a decaying 2nd harmonic (2*T inside focus band) still matches globalMax and stays locked on f0.
  const pickThreshold = Math.max(minClarity, globalMax * 0.80);
  let chosen: KeyMax | null = null;
  for (const km of keyMaxima) {
    if (km.tau < focusMinTau || km.tau > focusMaxTau) {
      continue;
    }
    if (km.val >= pickThreshold) {
      chosen = km;
      break;
    }
  }

  if (!chosen) {
    return null;
  }

  // 4. Parabolic sub-sample interpolation around chosen.tau for < 0.3 cent accuracy.
  let refinedTau = chosen.tau;
  if (chosen.tau > 1 && chosen.tau <= fullMaxTau) {
    const y0 = nsdf[chosen.tau - 1];
    const y1 = nsdf[chosen.tau];
    const y2 = nsdf[chosen.tau + 1];
    const denom = 2 * (2 * y1 - y2 - y0);
    if (Math.abs(denom) > 1e-12) {
      const shift = (y2 - y0) / denom;
      if (Math.abs(shift) < 1) {
        refinedTau = chosen.tau + shift;
      }
    }
  }

  const frequency = sampleRate / refinedTau;
  if (!Number.isFinite(frequency) || frequency < effectiveMinFreq || frequency > effectiveMaxFreq) {
    return null;
  }

  const snrDb = bestPeakSnrRatio > 1 ? 10 * Math.log10(bestPeakSnrRatio) : 0;

  return {
    frequency,
    clarity: Math.min(1, chosen.val),
    rms: spec.bandRms,
    snrDb,
  };
}

/**
 * Detects fundamental frequency from a mono PCM Float32 buffer using
 * Wiener-denoised FFT Autocorrelation (McLeod Pitch Method / NSDF).
 */
export function detectPitchMPM(
  samples: Float32Array,
  options: PitchDetectionOptions
): PitchResult | null {
  if (samples.length < 512 || options.sampleRate <= 0) {
    return null;
  }
  const spec = computeGuitarBandPowerSpectrum(samples, options.sampleRate);
  return detectFromPowerSpectrum(spec, samples.length, options);
}

// Backwards-compatible aliases
export const detectPitchSpectral = detectPitchMPM;
export const detectPitchYIN = detectPitchMPM;

/**
 * One-Euro adaptive low-pass filter (Casiez et al., CHI 2012) in cents space:
 * dead-steady needle when holding a note, near-zero lag when turning a tuning peg.
 */
export class OneEuroPitchFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private xPrev: number | null = null;
  private dxPrev = 0;

  constructor(
    minCutoff: number = 1.25,
    beta: number = 0.09,
    dCutoff: number = 1.0
  ) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  push(frequency: number, dtSeconds: number = 1 / 30): number {
    const dt = Math.max(0.005, Math.min(0.25, dtSeconds));
    const x = 1200 * Math.log2(frequency / 440);

    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return frequency;
    }

    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;

    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const aX = this.alpha(cutoff, dt);
    const xHat = aX * x + (1 - aX) * this.xPrev;

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return 440 * Math.pow(2, xHat / 1200);
  }

  reset(initialFrequency?: number): void {
    this.xPrev =
      initialFrequency !== undefined
        ? 1200 * Math.log2(initialFrequency / 440)
        : null;
    this.dxPrev = 0;
  }
}

/**
 * Rolling median + One-Euro smoother that absorbs 1-frame spikes without losing lock.
 */
export class PitchSmoother {
  private readonly windowSize: number;
  private readonly history: number[] = [];
  private readonly euro: OneEuroPitchFilter;

  constructor(windowSize: number = 3, minCutoff: number = 1.25, beta: number = 0.09) {
    this.windowSize = Math.max(1, windowSize);
    this.euro = new OneEuroPitchFilter(minCutoff, beta);
  }

  push(frequency: number, dtSeconds: number = 1 / 30): number {
    this.history.push(frequency);
    if (this.history.length > this.windowSize) {
      this.history.shift();
    }
    const sorted = [...this.history].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    return this.euro.push(median, dtSeconds);
  }

  snap(frequency: number): number {
    this.history.length = 0;
    this.history.push(frequency, frequency);
    this.euro.reset(frequency);
    return frequency;
  }

  reset(): void {
    this.history.length = 0;
    this.euro.reset();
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
 * Production guitar pitch tracker combining:
 * - Brick-wall 64–1300 Hz FFT band-pass (kills 50/60 Hz hum, rumble, fan hiss)
 * - Per-frame median spectral subtraction + optional 1-second calibrated room profile
 * - McLeod Pitch Method (MPM) linear autocorrelation (zero octave jumps, < 0.3 cent precision)
 * - Multi-frame string-switch guard + One-Euro adaptive filter for a smooth, responsive needle
 */
export class AdaptivePitchTracker {
  private profile: SensitivityProfile;
  private readonly smoother = new PitchSmoother(3, 1.25, 0.09);
  private calibratedPowerFloor: Float32Array | null = null;
  private calAccum: Float32Array | null = null;
  private calCount = 0;
  private isCalibrating = false;
  private noiseFloorRms: number;

  private lockedFreq: number | null = null;
  private pendingFreq: number | null = null;
  private pendingStreak = 0;
  private silenceStreak = 0;
  private tailRejectStreak = 0;
  private prevRms = 0;
  private minRmsSincePeak = 0;
  private freshPluckFrames = 0;

  constructor(mode: SensitivityMode = 'balanced') {
    this.profile = SENSITIVITY_PROFILES[mode];
    this.noiseFloorRms = this.profile.minBandRms;
  }

  setMode(mode: SensitivityMode): void {
    this.profile = SENSITIVITY_PROFILES[mode];
  }

  getNoiseFloor(): number {
    return this.noiseFloorRms;
  }

  startNoiseCalibration(): void {
    this.isCalibrating = true;
    this.calAccum = null;
    this.calCount = 0;
  }

  finishNoiseCalibration(): number {
    this.isCalibrating = false;
    if (this.calAccum && this.calCount > 0) {
      this.calibratedPowerFloor = this.calAccum;
    }
    this.calAccum = null;
    this.calCount = 0;
    return this.noiseFloorRms;
  }

  clearNoiseCalibration(): void {
    this.calibratedPowerFloor = null;
  }

  reset(): void {
    this.smoother.reset();
    this.lockedFreq = null;
    this.pendingFreq = null;
    this.pendingStreak = 0;
    this.silenceStreak = 0;
    this.tailRejectStreak = 0;
    this.prevRms = 0;
    this.minRmsSincePeak = 0;
    this.freshPluckFrames = 0;
  }

  process(
    rawSamples: Float32Array,
    sampleRate: number,
    dtSeconds: number = 1 / 30,
    focusTargetHz: number | null = null
  ): AdaptiveTrackFrame {
    const spec = computeGuitarBandPowerSpectrum(rawSamples, sampleRate);

    if (this.isCalibrating) {
      if (!this.calAccum || this.calAccum.length !== spec.power.length) {
        this.calAccum = new Float32Array(spec.power);
      } else {
        for (let k = 0; k < spec.power.length; k++) {
          // Track smoothed upper envelope of room noise per frequency bin
          this.calAccum[k] = Math.max(
            this.calAccum[k] * 0.85 + spec.power[k] * 0.15,
            spec.power[k] * 0.75
          );
        }
      }
      this.calCount++;
      this.noiseFloorRms = Math.max(
        this.profile.minBandRms,
        this.noiseFloorRms * 0.7 + spec.bandRms * 0.3
      );
      return {
        frequency: null,
        clarity: 0,
        rms: spec.bandRms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: 0,
      };
    }

    // Track pluck onset vs. decaying tail so tail-end sympathetic resonances or
    // 2nd-harmonic overtones can never snap the tuner away from a sustaining note.
    const isRisingPluck =
      this.prevRms > 0 &&
      (spec.bandRms >= this.prevRms * 1.28 ||
        (this.minRmsSincePeak > 0 && spec.bandRms >= this.minRmsSincePeak * 1.55));
    const isStrongPluck =
      this.prevRms > 0 &&
      (spec.bandRms >= this.prevRms * 1.45 ||
        (this.minRmsSincePeak > 0 && spec.bandRms >= this.minRmsSincePeak * 1.8));
    const hadSilenceGap = this.silenceStreak >= 3;

    if (isRisingPluck || this.lockedFreq === null || hadSilenceGap) {
      this.freshPluckFrames = 16;
      this.minRmsSincePeak = spec.bandRms;
      if (isRisingPluck) {
        this.tailRejectStreak = 0;
      }
    } else {
      this.freshPluckFrames = Math.max(0, this.freshPluckFrames - 1);
      this.minRmsSincePeak =
        this.minRmsSincePeak > 0 ? Math.min(this.minRmsSincePeak, spec.bandRms) : spec.bandRms;
    }
    this.prevRms = spec.bandRms;

    const result = detectFromPowerSpectrum(spec, rawSamples.length, {
      sampleRate,
      minBandRms: this.profile.minBandRms,
      medianSubtractFactor: this.profile.medianSubtractFactor,
      calSubtractFactor: this.profile.calSubtractFactor,
      minClarity: this.profile.minClarity,
      minTonality: this.profile.minTonality,
      calibratedPowerFloor: this.calibratedPowerFloor ?? undefined,
      focusTargetHz,
    });

    if (!result) {
      const rr = spec.bandRms < this.noiseFloorRms ? 0.15 : 0.04;
      this.noiseFloorRms = Math.max(
        this.profile.minBandRms,
        this.noiseFloorRms * (1 - rr) + spec.bandRms * rr
      );
      this.pendingFreq = null;
      this.pendingStreak = 0;
      this.silenceStreak++;
      if (this.silenceStreak > 8) {
        this.lockedFreq = null;
        this.tailRejectStreak = 0;
        this.smoother.reset();
      }
      return {
        frequency: null,
        clarity: 0,
        rms: spec.bandRms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: 0,
      };
    }

    this.silenceStreak = 0;

    // Continuing on the locked string (tuning peg turn / vibrato within ±90 cents)
    const centsJump =
      this.lockedFreq !== null ? 1200 * Math.log2(result.frequency / this.lockedFreq) : 0;
    const isNearLocked = this.lockedFreq !== null && Math.abs(centsJump) <= 90;

    if (isNearLocked) {
      this.tailRejectStreak = 0;
      this.pendingFreq = null;
      this.pendingStreak = 0;
      const smoothFreq = this.smoother.push(result.frequency, dtSeconds);
      this.lockedFreq = smoothFreq;
      return {
        frequency: smoothFreq,
        clarity: result.clarity,
        rms: spec.bandRms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: result.snrDb,
      };
    }

    // Decay-Safe Jump & Octave Guard (#2):
    // While locked onto a sustaining note, reject sudden large pitch jumps during the
    // decaying tail (e.g. sympathetic body resonance at 78 Hz or 2nd harmonic at +1200¢)
    // unless a fresh pluck onset or silence gap occurred.
    if (this.lockedFreq !== null) {
      const isOctaveJump = Math.abs(Math.abs(centsJump) - 1200) < 85;
      const blockOctave = isOctaveJump && !isStrongPluck && !hadSilenceGap;
      const blockDecayJump = this.freshPluckFrames === 0;

      if (blockOctave || blockDecayJump) {
        this.pendingFreq = null;
        this.pendingStreak = 0;
        this.tailRejectStreak++;
        // Hold lockedFreq for up to 3 glitch frames; if the dying tail persists,
        // return null (so UI gently fades to idle) while keeping lockedFreq armed
        // against the decaying artifact until true silence or a fresh pluck arrives.
        if (this.tailRejectStreak > 3) {
          return {
            frequency: null,
            clarity: 0,
            rms: spec.bandRms,
            noiseFloorRms: this.noiseFloorRms,
            snrDb: 0,
          };
        }
        return {
          frequency: this.lockedFreq,
          clarity: result.clarity,
          rms: spec.bandRms,
          noiseFloorRms: this.noiseFloorRms,
          snrDb: result.snrDb,
        };
      }
    }

    // Switching to a new note/string: require consecutive consistent frames so
    // background glitches or pick attacks never whip the needle around.
    if (
      this.pendingFreq !== null &&
      Math.abs(1200 * Math.log2(result.frequency / this.pendingFreq)) <= 50
    ) {
      this.pendingStreak++;
      this.pendingFreq = 0.5 * this.pendingFreq + 0.5 * result.frequency;
    } else {
      this.pendingFreq = result.frequency;
      this.pendingStreak = 1;
    }

    const requiredFrames =
      this.lockedFreq !== null && Math.abs(Math.abs(centsJump) - 1200) < 85
        ? this.profile.confirmFrames + 1
        : this.profile.confirmFrames;

    if (this.pendingStreak >= requiredFrames) {
      const snapped = this.smoother.snap(this.pendingFreq);
      this.lockedFreq = snapped;
      this.pendingFreq = null;
      this.pendingStreak = 0;
      this.tailRejectStreak = 0;
      this.minRmsSincePeak = spec.bandRms;
      return {
        frequency: snapped,
        clarity: result.clarity,
        rms: spec.bandRms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: result.snrDb,
      };
    }

    return {
      frequency: this.lockedFreq,
      clarity: result.clarity,
      rms: spec.bandRms,
      noiseFloorRms: this.noiseFloorRms,
      snrDb: result.snrDb,
    };
  }
}

/**
 * Circular ring buffer for accumulating incoming audio chunks into an analysis
 * window (e.g. 4096 samples at 44.1 kHz = ~93 ms window).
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
