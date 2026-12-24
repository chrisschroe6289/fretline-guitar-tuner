import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AdaptivePitchTracker,
  AudioRingBuffer,
  OneEuroPitchFilter,
  PitchSmoother,
  detectPitchSpectral,
} from '../src/audio/pitchDetection.ts';
import {
  TUNING_PRESETS,
  centsBetween,
  findNearestString,
  frequencyToNoteInfo,
  midiToFrequency,
} from '../src/data/tunings.ts';

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

/**
 * Generates a realistic acoustic guitar signal as captured by an iPhone mic:
 * 2nd harmonic is often stronger than fundamental on low strings (E2/A2).
 */
function synthesizeAcousticGuitar(
  fundamentalHz: number,
  sampleRate: number,
  length: number,
  gain: number = 0.05,
  weakFundamental: boolean = false
): Float32Array {
  const out = new Float32Array(length);
  const h1 = weakFundamental ? 0.25 : 0.55;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const val =
      h1 * Math.sin(2 * Math.PI * fundamentalHz * t) +
      0.5 * Math.sin(2 * Math.PI * fundamentalHz * 2 * t + 0.4) +
      0.32 * Math.sin(2 * Math.PI * fundamentalHz * 3 * t + 0.9) +
      0.16 * Math.sin(2 * Math.PI * fundamentalHz * 4 * t + 1.3);
    out[i] = gain * val;
  }
  return out;
}

/**
 * Generates heavy background room noise:
 * 60 Hz mains hum, 25 Hz HVAC rumble, broadband white/pink room noise, and TV/fan spectrum.
 */
function synthesizeHeavyBackgroundNoise(
  sampleRate: number,
  length: number,
  amplitude: number,
  seed: number
): Float32Array {
  const rng = makeRng(seed);
  const out = new Float32Array(length);
  let pink = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const white = rng();
    pink = 0.95 * pink + 0.05 * white;
    const hum = 0.35 * Math.sin(2 * Math.PI * 60 * t);
    const rumble = 0.45 * Math.sin(2 * Math.PI * 28 * t);
    out[i] = amplitude * (0.65 * white + 1.4 * pink + hum + rumble);
  }
  return out;
}

test('detectPitchSpectral tracks all 6 standard strings (even with weak low-E fundamental) within 1 cent', () => {
  const sampleRate = 48000;
  const standard = TUNING_PRESETS.find((t) => t.id === 'standard')!;

  for (const s of standard.strings) {
    const targetHz = midiToFrequency(s.midi, 440);
    const weakFund = s.stringNumber >= 5;
    const pcm = synthesizeAcousticGuitar(targetHz, sampleRate, 4096, 0.02, weakFund);
    const detected = detectPitchSpectral(pcm, { sampleRate });

    assert.ok(detected !== null, `Expected detection for ${s.label}${s.octave}`);
    const errorCents = Math.abs(centsBetween(detected.frequency, targetHz));
    assert.ok(
      errorCents < 1.0,
      `String ${s.stringNumber} (${s.label}${s.octave}) off by ${errorCents.toFixed(2)} cents`
    );
  }
});

test('All three sensitivity modes (studio, balanced, stage) easily pick up a quiet guitar in a quiet room', () => {
  const sampleRate = 48000;
  const targetHz = midiToFrequency(45, 440); // A2 = 110 Hz
  // Quiet acoustic guitar (~0.002 RMS, around -54 dBFS — realistic iPhone mic distance!)
  const quietPcm = synthesizeAcousticGuitar(targetHz, sampleRate, 4096, 0.0035, true);

  for (const mode of ['studio', 'balanced', 'stage'] as const) {
    const tracker = new AdaptivePitchTracker(mode);
    let locked: number | null = null;
    for (let f = 0; f < 4; f++) {
      const res = tracker.process(quietPcm, sampleRate, 1 / 30);
      if (res.frequency !== null) {
        locked = res.frequency;
      }
    }
    assert.ok(locked !== null, `Mode "${mode}" failed to pick up quiet guitar`);
    const err = Math.abs(centsBetween(locked, targetHz));
    assert.ok(err < 1.0, `Mode "${mode}" error too high: ${err.toFixed(2)} cents`);
  }
});

test('Rejects heavy broadband noise + 60 Hz mains hum with zero false triggers', () => {
  const sampleRate = 48000;
  for (const mode of ['balanced', 'stage'] as const) {
    const tracker = new AdaptivePitchTracker(mode);
    for (let f = 0; f < 10; f++) {
      const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.06, 500 + f);
      const res = tracker.process(noise, sampleRate, 1 / 30);
      assert.equal(
        res.frequency,
        null,
        `Mode "${mode}" falsely triggered on noise frame ${f}: ${res.frequency}`
      );
    }
  }
});

test('Tracks a guitar note EVEN WHEN background noise is louder in total RMS than the guitar', () => {
  const sampleRate = 48000;
  const tracker = new AdaptivePitchTracker('balanced');

  // Calibrate room with heavy fan + 60 Hz hum + broadband noise (noise amplitude 0.05)
  tracker.startNoiseCalibration();
  for (let i = 0; i < 5; i++) {
    tracker.process(synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.05, 100 + i), sampleRate, 1 / 30);
  }
  tracker.finishNoiseCalibration();

  // Pluck G3 (196 Hz) quieter in total RMS than the heavy background noise!
  const targetHz = midiToFrequency(55, 440); // G3 = 196.0 Hz
  let lockedFreq: number | null = null;

  for (let f = 0; f < 5; f++) {
    const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.05, 200 + f);
    const guitar = synthesizeAcousticGuitar(targetHz, sampleRate, 4096, 0.028);
    const mixed = new Float32Array(4096);
    for (let j = 0; j < 4096; j++) {
      mixed[j] = noise[j] + guitar[j];
    }
    const res = tracker.process(mixed, sampleRate, 1 / 30);
    if (res.frequency !== null) {
      lockedFreq = res.frequency;
    }
  }

  assert.ok(lockedFreq !== null, 'Expected tracker to detect guitar inside loud room noise');
  const err = Math.abs(centsBetween(lockedFreq, targetHz));
  assert.ok(err < 2.0, `Expected < 2 cents error inside heavy noise, got ${err.toFixed(2)}`);
});

test('Needle stays rock-solid on single-frame glitches and tracks tuning peg sweep quickly', () => {
  const sampleRate = 48000;
  const tracker = new AdaptivePitchTracker('balanced');
  const baseHz = 146.83; // D3

  // Lock onto D3
  let freq: number | null = null;
  for (let i = 0; i < 4; i++) {
    freq = tracker.process(synthesizeAcousticGuitar(baseHz, sampleRate, 4096, 0.03), sampleRate, 1 / 30).frequency;
  }
  assert.ok(freq !== null);
  assert.ok(Math.abs(centsBetween(freq, baseHz)) < 1.0);

  // Inject a sudden 1-frame wild octave glitch (E4 = 329.6 Hz) — needle must NOT jump!
  const afterGlitch = tracker.process(
    synthesizeAcousticGuitar(329.63, sampleRate, 4096, 0.03),
    sampleRate,
    1 / 30
  ).frequency;
  assert.ok(afterGlitch !== null);
  assert.ok(
    Math.abs(centsBetween(afterGlitch, baseHz)) < 5.0,
    `Single glitch frame should not whip needle away from D3: got ${afterGlitch}`
  );

  // Now simulate smoothly turning the tuning peg up by +25 cents over 12 frames (~400ms)
  let finalHz = baseHz;
  for (let step = 1; step <= 12; step++) {
    const targetStepHz = baseHz * Math.pow(2, ((25 * step) / 12) / 1200);
    const out = tracker.process(
      synthesizeAcousticGuitar(targetStepHz, sampleRate, 4096, 0.03),
      sampleRate,
      1 / 30
    );
    assert.ok(out.frequency !== null);
    finalHz = out.frequency;
  }
  const finalTargetHz = baseHz * Math.pow(2, 25 / 1200);
  const trackingLagCents = Math.abs(centsBetween(finalHz, finalTargetHz));
  assert.ok(
    trackingLagCents < 3.5,
    `Needle should track peg turns closely (< 3.5¢ lag), got ${trackingLagCents.toFixed(2)}¢`
  );
});

test('OneEuroPitchFilter dampens micro-jitter while reacting fast to real pitch changes', () => {
  const filter = new OneEuroPitchFilter(1.15, 0.055, 1.0);
  // Feed +/- 2 cents jitter around 110 Hz
  const outputs: number[] = [];
  for (let i = 0; i < 20; i++) {
    const jitterCents = i % 2 === 0 ? 2 : -2;
    const hz = 110 * Math.pow(2, jitterCents / 1200);
    outputs.push(centsBetween(filter.push(hz, 1 / 30), 110));
  }
  const steadyTail = outputs.slice(10);
  const maxAbsJitter = Math.max(...steadyTail.map((c) => Math.abs(c)));
  assert.ok(maxAbsJitter < 0.8, `Expected jitter dampened < 0.8¢, got ${maxAbsJitter.toFixed(2)}¢`);
});

test('detectPitchSpectral handles low Drop D (D2 = 73.42 Hz) detuned flat by 18 cents', () => {
  const sampleRate = 48000;
  const dropDHz = midiToFrequency(38, 440);
  const flatHz = dropDHz * Math.pow(2, -18 / 1200);
  const pcm = synthesizeAcousticGuitar(flatHz, sampleRate, 4096, 0.03, true);
  const detected = detectPitchSpectral(pcm, { sampleRate });

  assert.ok(detected !== null);
  const cents = centsBetween(detected.frequency, dropDHz);
  assert.ok(Math.abs(cents - -18) < 1.0, `Expected ~-18 cents, got ${cents.toFixed(2)}`);
});

test('frequencyToNoteInfo, findNearestString, PitchSmoother, and AudioRingBuffer work accurately', () => {
  const info432 = frequencyToNoteInfo(432, 432);
  assert.equal(info432.noteName, 'A');
  assert.equal(info432.octave, 4);
  assert.ok(Math.abs(info432.cents) < 0.01);

  const standard = TUNING_PRESETS[0];
  const nearest = findNearestString(110.5, standard.strings, 440);
  assert.ok(nearest !== null);
  assert.equal(nearest.string.label, 'A');
  assert.equal(nearest.string.stringNumber, 5);

  const smoother = new PitchSmoother(3, 1.15, 0.055);
  smoother.snap(110);
  const afterSpike = smoother.push(115, 1 / 30);
  assert.ok(Math.abs(centsBetween(afterSpike, 110)) < 15);

  const ring = new AudioRingBuffer(4);
  ring.push(new Float32Array([1, 2]));
  assert.equal(ring.isFull(), false);
  ring.push(new Float32Array([3, 4]));
  assert.equal(ring.isFull(), true);
  ring.push(new Float32Array([5, 6]));
  assert.deepEqual(Array.from(ring.snapshot()), [3, 4, 5, 6]);
});
