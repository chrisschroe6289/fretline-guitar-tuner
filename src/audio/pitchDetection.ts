export type SensitivityMode = 'studio' | 'balanced' | 'stage';

export interface SensitivityProfile {
  id: SensitivityMode;
  label: string;
  description: string;
  /** Very low absolute floor so quiet acoustic/electric guitars are always heard. */
  minRms: number;
  /** Minimum per-bin spectral SNR (dB above local/ambient noise floor) for a peak. */
  peakMinSnrDb: number;
  /** Minimum combined harmonic comb SNR score required to lock onto a pitch. */
  minCombScore: number;
  /** Multiplier applied to the learned per-bin ambient noise profile. */
  floorWeight: number;
  /** Consecutive consistent frames required before switching to a new note. */
  confirmFrames: number;
}

export const SENSITIVITY_PROFILES: Record<SensitivityMode, SensitivityProfile> = {
  studio: {
    id: 'studio',
    label: 'Ultra Sensitive',
    description: 'Maximum sensitivity (~−70 dBFS) for soft acoustic or unamplified electric guitars',
    minRms: 0.0003,
    peakMinSnrDb: 6.5,
    minCombScore: 14,
    floorWeight: 1.0,
    confirmFrames: 2,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'High sensitivity with spectral background-noise rejection (recommended)',
    minRms: 0.0005,
    peakMinSnrDb: 8.5,
    minCombScore: 20,
    floorWeight: 1.25,
    confirmFrames: 2,
  },
  stage: {
    id: 'stage',
    label: 'Noisy Room',
    description: 'Filters out TV, fans, AC, and chatter while staying sensitive to guitar harmonics',
    minRms: 0.0008,
    peakMinSnrDb: 11.0,
    minCombScore: 28,
    floorWeight: 1.6,
    confirmFrames: 3,
  },
};

export interface PitchDetectionOptions {
  /** Sample rate in Hz (e.g. 44100 or 48000). */
  sampleRate: number;
  /** Minimum RMS energy required before analyzing pitch. */
  minRms?: number;
  /** Minimum detectable fundamental frequency in Hz (default 58 Hz). */
  minFrequency?: number;
  /** Maximum detectable fundamental frequency in Hz (default 1100 Hz). */
  maxFrequency?: number;
  /** Minimum spectral peak SNR in dB above local noise floor (default 7.5 dB). */
  peakMinSnrDb?: number;
  /** Minimum harmonic comb score (default 16). */
  minCombScore?: number;
  /** Optional learned per-bin ambient noise floor (length >= maxAnalysisBin). */
  ambientBinFloor?: Float32Array;
  /** Multiplier on ambientBinFloor (default 1.2). */
  floorWeight?: number;
  /** Optional previously locked frequency for sustain hysteresis. */
  hintFrequency?: number | null;
}

export interface PitchResult {
  frequency: number;
  /** Normalized harmonic confidence in [0, 1]. */
  clarity: number;
  /** RMS amplitude of the raw input signal in [0, 1]. */
  rms: number;
  /** Dominant spectral SNR in dB above the noise floor. */
  snrDb: number;
}

// --- Cached Radix-2 FFT Tables & Hann Windows ---
interface FftPlan {
  size: number;
  bitRev: Uint32Array;
  cosTable: Float32Array;
  sinTable: Float32Array;
}

const fftPlanCache = new Map<number, FftPlan>();
const hannCache = new Map<number, Float32Array>();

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
  const cosTable = new Float32Array(half);
  const sinTable = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    const angle = (-2 * Math.PI * i) / size;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  const plan: FftPlan = { size, bitRev, cosTable, sinTable };
  fftPlanCache.set(size, plan);
  return plan;
}

function getHannWindow(length: number): Float32Array {
  const cached = hannCache.get(length);
  if (cached) {
    return cached;
  }
  const win = new Float32Array(length);
  const denom = Math.max(1, length - 1);
  for (let i = 0; i < length; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  hannCache.set(length, win);
  return win;
}

function fftInPlace(re: Float32Array, im: Float32Array, plan: FftPlan): void {
  const { size, bitRev, cosTable, sinTable } = plan;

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
      let twiddleIdx = 0;
      for (let j = 0; j < halfStep; j++) {
        const k = i + j;
        const l = k + halfStep;
        const wr = cosTable[twiddleIdx];
        const wi = sinTable[twiddleIdx];
        const tr = wr * re[l] - wi * im[l];
        const ti = wr * im[l] + wi * re[l];
        re[l] = re[k] - tr;
        im[l] = im[k] - ti;
        re[k] += tr;
        im[k] += ti;
        twiddleIdx += tableStep;
      }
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

interface SpectralAnalysis {
  mag: Float32Array;
  snrDb: Float32Array;
  binHz: number;
  maxBin: number;
  rms: number;
  fftSize: number;
}

function computeNormalizedSpectrum(
  samples: Float32Array,
  sampleRate: number,
  ambientBinFloor?: Float32Array,
  floorWeight: number = 1.2
): SpectralAnalysis {
  const n = samples.length;

  // Choose 4x zero-padded FFT size (e.g. 4096 samples -> 16384 FFT = ~2.7 Hz/bin)
  // for crisp sub-cent parabolic peak interpolation while keeping latency low (~85 ms).
  let fftSize = 1;
  while (fftSize < n * 4) {
    fftSize <<= 1;
  }
  fftSize = Math.max(4096, Math.min(16384, fftSize));

  let mean = 0;
  for (let i = 0; i < n; i++) {
    mean += samples[i];
  }
  mean /= n;

  const win = getHannWindow(n);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  let energy = 0;

  for (let i = 0; i < n; i++) {
    const v = samples[i] - mean;
    energy += v * v;
    re[i] = v * win[i];
  }

  const rms = Math.sqrt(energy / n);
  const plan = getFftPlan(fftSize);
  fftInPlace(re, im, plan);

  const binHz = sampleRate / fftSize;
  const maxBin = Math.min(fftSize >> 1, Math.ceil(2600 / binHz) + 24);
  const mag = new Float32Array(maxBin + 1);
  const norm = 2 / n;

  for (let k = 0; k <= maxBin; k++) {
    mag[k] = Math.hypot(re[k], im[k]) * norm;
  }

  // Compute local spectral noise floor around each bin using prefix sums:
  // compares each bin against its sidebands (±18 Hz to ±75 Hz away),
  // separating razor-sharp guitar harmonics from broadband room noise/TV/fans.
  const prefix = new Float64Array(maxBin + 2);
  for (let k = 0; k <= maxBin; k++) {
    prefix[k + 1] = prefix[k] + mag[k];
  }

  const innerGuard = Math.max(3, Math.round(18 / binHz));
  const outerSpan = Math.max(innerGuard + 6, Math.round(75 / binHz));
  const snrDb = new Float32Array(maxBin + 1);
  const absBinFloor = 1e-6;

  for (let k = 2; k < maxBin; k++) {
    const leftStart = Math.max(1, k - outerSpan);
    const leftEnd = Math.max(leftStart, k - innerGuard);
    const rightStart = Math.min(maxBin, k + innerGuard + 1);
    const rightEnd = Math.min(maxBin + 1, k + outerSpan + 1);

    const leftSum = prefix[leftEnd] - prefix[leftStart];
    const leftCount = leftEnd - leftStart;
    const rightSum = prefix[rightEnd] - prefix[rightStart];
    const rightCount = rightEnd - rightStart;
    const totalCount = leftCount + rightCount;

    const localMean = totalCount > 0 ? (leftSum + rightSum) / totalCount : absBinFloor;
    const learnedFloor =
      ambientBinFloor && k < ambientBinFloor.length
        ? ambientBinFloor[k] * floorWeight
        : 0;

    const effectiveFloor = Math.max(localMean, learnedFloor, absBinFloor);
    const ratio = mag[k] / effectiveFloor;
    snrDb[k] = ratio > 1 ? 20 * Math.log10(ratio) : 0;
  }

  return { mag, snrDb, binHz, maxBin, rms, fftSize };
}

function interpolatePeakFrequency(
  mag: Float32Array,
  bin: number,
  binHz: number
): number {
  if (bin <= 1 || bin >= mag.length - 1) {
    return bin * binHz;
  }
  const m0 = Math.log(Math.max(1e-12, mag[bin - 1]));
  const m1 = Math.log(Math.max(1e-12, mag[bin]));
  const m2 = Math.log(Math.max(1e-12, mag[bin + 1]));
  const denom = m0 - 2 * m1 + m2;
  if (Math.abs(denom) < 1e-12) {
    return bin * binHz;
  }
  const delta = 0.5 * ((m0 - m2) / denom);
  const clampedDelta = Math.max(-0.5, Math.min(0.5, delta));
  return (bin + clampedDelta) * binHz;
}

interface SpectralPeak {
  bin: number;
  freq: number;
  snrDb: number;
  mag: number;
}

function analyzePitchFromSpectrum(
  spec: SpectralAnalysis,
  options: PitchDetectionOptions
): PitchResult | null {
  const {
    minRms = 0.0003,
    minFrequency = 58,
    maxFrequency = 1100,
    peakMinSnrDb = 7.5,
    minCombScore = 16,
    hintFrequency = null,
  } = options;

  if (spec.rms < minRms) {
    return null;
  }

  const { mag, snrDb, binHz, maxBin } = spec;
  const minPeakBin = Math.max(2, Math.floor(minFrequency / binHz));
  const maxPeakBin = Math.min(maxBin - 2, Math.ceil(Math.min(2200, maxFrequency * 4) / binHz));

  // 1. Collect strong local spectral peaks above the noise floor.
  const peaks: SpectralPeak[] = [];
  for (let k = minPeakBin; k <= maxPeakBin; k++) {
    if (
      snrDb[k] >= peakMinSnrDb &&
      mag[k] >= mag[k - 1] &&
      mag[k] >= mag[k + 1]
    ) {
      peaks.push({
        bin: k,
        freq: interpolatePeakFrequency(mag, k, binHz),
        snrDb: snrDb[k],
        mag: mag[k],
      });
    }
  }

  if (peaks.length === 0) {
    return null;
  }

  peaks.sort((a, b) => b.snrDb - a.snrDb);
  const topPeaks = peaks.slice(0, 14);

  // 2. Propose fundamental candidates from top spectral peaks divided by harmonics 1..4.
  const candidates: number[] = [];
  const addCandidate = (freq: number) => {
    if (freq < minFrequency || freq > maxFrequency) {
      return;
    }
    for (let i = 0; i < candidates.length; i++) {
      if (Math.abs(freq - candidates[i]) / candidates[i] < 0.012) {
        return;
      }
    }
    candidates.push(freq);
  };

  if (hintFrequency !== null) {
    addCandidate(hintFrequency);
  }
  for (const peak of topPeaks) {
    for (let h = 1; h <= 4; h++) {
      addCandidate(peak.freq / h);
    }
  }

  // 3. Score each candidate fundamental using Harmonic Comb SNR summation.
  const harmonicWeights = [1.0, 0.92, 0.78, 0.62, 0.45, 0.30];
  let bestFreq = 0;
  let bestScore = -1;
  let bestPeakSnr = 0;

  for (const f0 of candidates) {
    let score = 0;
    let matchedHarmonics = 0;
    let oddMatched = 0;
    let h1Snr = 0;
    let maxHarmonicSnr = 0;

    // Collect refined frequency estimates from harmonics 1..3 for sub-cent precision.
    let weightedFreqSum = 0;
    let weightSum = 0;

    for (let h = 1; h <= harmonicWeights.length; h++) {
      const expectedFreq = f0 * h;
      if (expectedFreq > 2500) {
        break;
      }
      const centerBin = Math.round(expectedFreq / binHz);
      const tolBins = Math.max(2, Math.round((expectedFreq * 0.015) / binHz));
      const start = Math.max(2, centerBin - tolBins);
      const end = Math.min(maxBin - 2, centerBin + tolBins);

      let localBestBin = -1;
      let localBestSnr = 0;
      for (let b = start; b <= end; b++) {
        if (snrDb[b] > localBestSnr && mag[b] >= mag[b - 1] && mag[b] >= mag[b + 1]) {
          localBestSnr = snrDb[b];
          localBestBin = b;
        }
      }

      if (localBestBin !== -1 && localBestSnr >= peakMinSnrDb * 0.65) {
        const contribution = Math.min(34, localBestSnr) * harmonicWeights[h - 1];
        score += contribution;
        matchedHarmonics++;
        if (h % 2 === 1) {
          oddMatched++;
        }
        if (h === 1) {
          h1Snr = localBestSnr;
        }
        if (localBestSnr > maxHarmonicSnr) {
          maxHarmonicSnr = localBestSnr;
        }

        // Refine fundamental using harmonics 1..3 (higher harmonics cut Hz->cents variance by h).
        if (h <= 3) {
          const estF0 = interpolatePeakFrequency(mag, localBestBin, binHz) / h;
          const centsDiff = Math.abs(1200 * Math.log2(estF0 / f0));
          if (centsDiff < 35) {
            const w = localBestSnr * (h === 1 ? 1.0 : h === 2 ? 2.0 : 1.6);
            weightedFreqSum += estF0 * w;
            weightSum += w;
          }
        }
      }
    }

    // Reject false subharmonics (e.g., f0/2 where only even harmonics 2, 4, 6 exist).
    if (h1Snr < peakMinSnrDb * 0.55 && oddMatched === 0) {
      score *= 0.2;
    } else if (h1Snr < 3 && oddMatched < 2) {
      score *= 0.45;
    }

    // Low notes (< 350 Hz) on a guitar always radiate at least 2 harmonics (e.g. 1+2 or 2+3).
    // Requiring >= 2 harmonics below 350 Hz crushes single-frequency room hum & fan tones!
    if (f0 < 350 && matchedHarmonics < 2) {
      score *= 0.35;
    }

    // Gentle hysteresis favors the currently ringing string during decay so the needle won't jump.
    if (hintFrequency !== null) {
      const centsFromHint = Math.abs(1200 * Math.log2(f0 / hintFrequency));
      if (centsFromHint < 85) {
        score *= 1.14;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestFreq = weightSum > 0 ? weightedFreqSum / weightSum : f0;
      bestPeakSnr = maxHarmonicSnr;
    }
  }

  if (bestScore < minCombScore || bestFreq < minFrequency || bestFreq > maxFrequency) {
    return null;
  }

  const clarity = Math.max(0, Math.min(1, bestScore / 65));
  return {
    frequency: bestFreq,
    clarity,
    rms: spec.rms,
    snrDb: bestPeakSnr,
  };
}

/**
 * Detects fundamental frequency from a mono PCM Float32 buffer using a zero-padded
 * Hann FFT + Noise-Whitened Harmonic Comb with parabolic sub-cent refinement.
 *
 * Exported as `detectPitchYIN` as well for backwards compatibility with existing callers.
 */
export function detectPitchSpectral(
  samples: Float32Array,
  options: PitchDetectionOptions
): PitchResult | null {
  if (samples.length < 512 || options.sampleRate <= 0) {
    return null;
  }
  const spec = computeNormalizedSpectrum(
    samples,
    options.sampleRate,
    options.ambientBinFloor,
    options.floorWeight ?? 1.2
  );
  return analyzePitchFromSpectrum(spec, options);
}

export const detectPitchYIN = detectPitchSpectral;

/**
 * One-Euro adaptive low-pass filter (Casiez et al., CHI 2012) operating in log-frequency
 * (cents) space: rock-solid needle when steady, near-zero lag when turning a tuning peg.
 */
export class OneEuroPitchFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private xPrev: number | null = null;
  private dxPrev = 0;

  constructor(
    minCutoff: number = 1.15,
    beta: number = 0.085,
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
    // Operate in cents relative to A4=440 so velocity & smoothing are uniform across all strings.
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
 * Rolling median + One-Euro smoother with strict glitch immunity.
 * Never wipes history on a single outlier frame.
 */
export class PitchSmoother {
  private readonly windowSize: number;
  private readonly history: number[] = [];
  private readonly euro: OneEuroPitchFilter;
  private lastOutput: number | null = null;

  constructor(windowSize: number = 3, minCutoff: number = 1.15, beta: number = 0.085) {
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
    this.lastOutput = this.euro.push(median, dtSeconds);
    return this.lastOutput;
  }

  snap(frequency: number): number {
    this.history.length = 0;
    this.history.push(frequency, frequency);
    this.euro.reset(frequency);
    this.lastOutput = frequency;
    return frequency;
  }

  reset(): void {
    this.history.length = 0;
    this.euro.reset();
    this.lastOutput = null;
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
 * Studio-grade noise-resistant pitch tracker:
 * - Zero-padded Hann FFT + Harmonic Comb separates guitar strings from loud fans/TV/chatter
 * - Per-bin adaptive ambient noise floor notches out steady mains hum & room drone
 * - Strict multi-frame note-change guard prevents sporadic needle jumps on transient noise
 * - One-Euro filter keeps the needle dead-steady when holding a note and instant when tuning
 */
export class AdaptivePitchTracker {
  private profile: SensitivityProfile;
  private readonly smoother = new PitchSmoother(3, 1.15, 0.085);
  private ambientBinFloor: Float32Array | null = null;
  private calibrationBins: Float32Array | null = null;
  private calibrationCount = 0;
  private isCalibrating = false;
  private noiseFloorRms: number;

  private lockedFreq: number | null = null;
  private pendingFreq: number | null = null;
  private pendingStreak = 0;
  private missStreak = 0;

  constructor(mode: SensitivityMode = 'balanced') {
    this.profile = SENSITIVITY_PROFILES[mode];
    this.noiseFloorRms = this.profile.minRms;
  }

  setMode(mode: SensitivityMode): void {
    this.profile = SENSITIVITY_PROFILES[mode];
  }

  getNoiseFloor(): number {
    return this.noiseFloorRms;
  }

  startNoiseCalibration(): void {
    this.isCalibrating = true;
    this.calibrationBins = null;
    this.calibrationCount = 0;
  }

  finishNoiseCalibration(): number {
    this.isCalibrating = false;
    if (this.calibrationBins && this.calibrationCount > 0) {
      this.ambientBinFloor = this.calibrationBins;
    }
    this.calibrationBins = null;
    this.calibrationCount = 0;
    return this.noiseFloorRms;
  }

  reset(): void {
    this.smoother.reset();
    this.lockedFreq = null;
    this.pendingFreq = null;
    this.pendingStreak = 0;
    this.missStreak = 0;
  }

  process(
    rawSamples: Float32Array,
    sampleRate: number,
    dtSeconds: number = 1 / 30
  ): AdaptiveTrackFrame {
    const spec = computeNormalizedSpectrum(
      rawSamples,
      sampleRate,
      this.ambientBinFloor ?? undefined,
      this.profile.floorWeight
    );

    if (this.isCalibrating) {
      if (!this.calibrationBins || this.calibrationBins.length !== spec.mag.length) {
        this.calibrationBins = new Float32Array(spec.mag);
      } else {
        // Track upper envelope of room noise per bin so steady hum & noise spikes are masked.
        for (let k = 0; k < spec.mag.length; k++) {
          this.calibrationBins[k] = Math.max(
            this.calibrationBins[k] * 0.92 + spec.mag[k] * 0.08,
            spec.mag[k] * 0.85
          );
        }
      }
      this.calibrationCount++;
      this.noiseFloorRms = Math.max(
        this.profile.minRms,
        this.noiseFloorRms * 0.7 + spec.rms * 0.3
      );
      return {
        frequency: null,
        clarity: 0,
        rms: spec.rms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: 0,
      };
    }

    const result = analyzePitchFromSpectrum(spec, {
      sampleRate,
      minRms: this.profile.minRms,
      peakMinSnrDb: this.profile.peakMinSnrDb,
      minCombScore: this.profile.minCombScore,
      ambientBinFloor: this.ambientBinFloor ?? undefined,
      floorWeight: this.profile.floorWeight,
      hintFrequency: this.lockedFreq,
    });

    if (!result) {
      // Gently adapt the per-bin ambient noise floor on non-guitar frames.
      if (!this.ambientBinFloor || this.ambientBinFloor.length !== spec.mag.length) {
        this.ambientBinFloor = new Float32Array(spec.mag);
      } else {
        for (let k = 0; k < spec.mag.length; k++) {
          const rate = spec.mag[k] < this.ambientBinFloor[k] ? 0.12 : 0.03;
          this.ambientBinFloor[k] =
            this.ambientBinFloor[k] * (1 - rate) + spec.mag[k] * rate;
        }
      }

      const rmsRate = spec.rms < this.noiseFloorRms ? 0.15 : 0.04;
      this.noiseFloorRms = Math.max(
        this.profile.minRms,
        this.noiseFloorRms * (1 - rmsRate) + spec.rms * rmsRate
      );

      this.pendingFreq = null;
      this.pendingStreak = 0;
      this.missStreak++;
      if (this.missStreak > 8) {
        this.lockedFreq = null;
        this.smoother.reset();
      }

      return {
        frequency: null,
        clarity: 0,
        rms: spec.rms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: 0,
      };
    }

    // Check whether this detection continues the locked string (within ±85 cents: tuning peg / vibrato)
    // or represents a brand-new string/note (requires consecutive confirmation frames so glitches never whip the needle).
    const isNearLocked =
      this.lockedFreq !== null &&
      Math.abs(1200 * Math.log2(result.frequency / this.lockedFreq)) <= 85;

    if (isNearLocked) {
      this.missStreak = 0;
      this.pendingFreq = null;
      this.pendingStreak = 0;
      const smoothFreq = this.smoother.push(result.frequency, dtSeconds);
      this.lockedFreq = smoothFreq;
      return {
        frequency: smoothFreq,
        clarity: result.clarity,
        rms: spec.rms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: result.snrDb,
      };
    }

    // New note / string switch candidate: require consecutive agreeing frames.
    if (
      this.pendingFreq !== null &&
      Math.abs(1200 * Math.log2(result.frequency / this.pendingFreq)) <= 50
    ) {
      this.pendingStreak++;
      // Average pending frequency slightly for crisp lock-in.
      this.pendingFreq = 0.5 * this.pendingFreq + 0.5 * result.frequency;
    } else {
      this.pendingFreq = result.frequency;
      this.pendingStreak = 1;
    }

    if (this.pendingStreak >= this.profile.confirmFrames) {
      const snapped = this.smoother.snap(this.pendingFreq);
      this.lockedFreq = snapped;
      this.pendingFreq = null;
      this.pendingStreak = 0;
      this.missStreak = 0;
      return {
        frequency: snapped,
        clarity: result.clarity,
        rms: spec.rms,
        noiseFloorRms: this.noiseFloorRms,
        snrDb: result.snrDb,
      };
    }

    // Still confirming the jump — hold the previously locked pitch smoothly rather than jumping wildly!
    return {
      frequency: this.lockedFreq,
      clarity: result.clarity,
      rms: spec.rms,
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
