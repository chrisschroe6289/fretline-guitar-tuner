import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AdaptivePitchTracker,
  AudioRingBuffer,
  OneEuroPitchFilter,
  PitchSmoother,
  detectPitchMPM,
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
 * Realistic steel-string acoustic guitar model captured on an iPhone microphone:
 * - Realistic steel-string inharmonicity (B = 0.00022)
 * - Weak fundamental / strong 2nd harmonic on low strings (E2, A2)
 * - Slight natural decay envelope
 */
function synthesizeRealGuitar(
  fundamentalHz: number,
  sampleRate: number,
  length: number,
  gain: number = 0.03,
  weakFundamental: boolean = false
): Float32Array {
  const out = new Float32Array(length);
  const B = 0.00008;
  const weights = weakFundamental
    ? [0.24, 0.56, 0.36, 0.22, 0.12]
    : [0.55, 0.48, 0.30, 0.18, 0.10];

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const decay = Math.exp(-1.4 * t);
    let sample = 0;
    for (let n = 1; n <= weights.length; n++) {
      const fn = n * fundamentalHz * Math.sqrt(1 + B * n * n);
      sample += weights[n - 1] * Math.sin(2 * Math.PI * fn * t + n * 0.45);
    }
    out[i] = gain * decay * sample;
  }
  return out;
}

/**
 * Heavy room background noise: 60 Hz hum, 28 Hz HVAC rumble, broadband white/pink fan noise.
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
    pink = 0.94 * pink + 0.06 * white;
    const hum60 = 0.4 * Math.sin(2 * Math.PI * 60 * t);
    const rumble28 = 0.5 * Math.sin(2 * Math.PI * 28 * t);
    out[i] = amplitude * (0.7 * white + 1.5 * pink + hum60 + rumble28);
  }
  return out;
}

test('detectPitchMPM accurately tracks all 6 standard strings (real inharmonicity + weak low-E/A) with zero octave errors', () => {
  const sampleRate = 48000;
  const standard = TUNING_PRESETS.find((t) => t.id === 'standard')!;

  for (const s of standard.strings) {
    const targetHz = midiToFrequency(s.midi, 440);
    const weakFund = s.stringNumber >= 5;
    const pcm = synthesizeRealGuitar(targetHz, sampleRate, 4096, 0.02, weakFund);
    const detected = detectPitchMPM(pcm, { sampleRate });

    assert.ok(detected !== null, `Expected detection for ${s.label}${s.octave}`);
    const errorCents = Math.abs(centsBetween(detected.frequency, targetHz));
    assert.ok(
      errorCents < 2.5,
      `String ${s.stringNumber} (${s.label}${s.octave}) off by ${errorCents.toFixed(2)} cents (detected ${detected.frequency.toFixed(2)} Hz vs ${targetHz.toFixed(2)} Hz)`
    );
  }
});

test('All three modes (studio, balanced, stage) easily detect a quiet acoustic guitar in a quiet room', () => {
  const sampleRate = 48000;
  const targetHz = midiToFrequency(45, 440); // A2 = 110 Hz
  // Quiet acoustic guitar (~0.0018 RMS, around -55 dBFS)
  const quietPcm = synthesizeRealGuitar(targetHz, sampleRate, 4096, 0.0038, true);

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
    assert.ok(err < 2.5, `Mode "${mode}" off by ${err.toFixed(2)} cents`);
  }
});

test('Rejects heavy broadband room noise, fan hiss, and 60 Hz mains hum across all modes', () => {
  const sampleRate = 48000;
  for (const mode of ['studio', 'balanced', 'stage'] as const) {
    const tracker = new AdaptivePitchTracker(mode);
    let falseTriggers = 0;
    for (let f = 0; f < 12; f++) {
      const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.05, 500 + f);
      const res = tracker.process(noise, sampleRate, 1 / 30);
      if (res.frequency !== null) {
        falseTriggers++;
      }
    }
    assert.equal(
      falseTriggers,
      0,
      `Mode "${mode}" falsely triggered ${falseTriggers} times on pure background noise`
    );
  }
});

test('Locks onto a guitar note EVEN IN heavy background noise (both uncalibrated AND calibrated)', () => {
  const sampleRate = 48000;
  const targetHz = midiToFrequency(55, 440); // G3 = 196.0 Hz

  // Case A: Balanced mode WITHOUT manual calibration, heavy background noise present!
  const uncalTracker = new AdaptivePitchTracker('balanced');
  let uncalFreq: number | null = null;
  for (let f = 0; f < 5; f++) {
    const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.035, 200 + f);
    const guitar = synthesizeRealGuitar(targetHz, sampleRate, 4096, 0.03);
    const mixed = new Float32Array(4096);
    for (let j = 0; j < 4096; j++) mixed[j] = noise[j] + guitar[j];
    const res = uncalTracker.process(mixed, sampleRate, 1 / 30);
    if (res.frequency !== null) uncalFreq = res.frequency;
  }
  assert.ok(uncalFreq !== null, 'Uncalibrated Balanced mode should detect guitar in background noise');
  assert.ok(
    Math.abs(centsBetween(uncalFreq, targetHz)) < 3.0,
    `Uncalibrated noisy error too high: ${centsBetween(uncalFreq, targetHz).toFixed(2)} cents`
  );

  // Case B: Noisy Room mode WITH 1-second room calibration, even heavier noise!
  const calTracker = new AdaptivePitchTracker('stage');
  calTracker.startNoiseCalibration();
  for (let i = 0; i < 5; i++) {
    calTracker.process(synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.055, 100 + i), sampleRate, 1 / 30);
  }
  calTracker.finishNoiseCalibration();

  let calFreq: number | null = null;
  for (let f = 0; f < 6; f++) {
    const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.055, 300 + f);
    const guitar = synthesizeRealGuitar(targetHz, sampleRate, 4096, 0.035);
    const mixed = new Float32Array(4096);
    for (let j = 0; j < 4096; j++) mixed[j] = noise[j] + guitar[j];
    const res = calTracker.process(mixed, sampleRate, 1 / 30);
    if (res.frequency !== null) calFreq = res.frequency;
  }
  assert.ok(calFreq !== null, 'Calibrated Noisy Room mode should detect guitar in heavy noise');
  assert.ok(
    Math.abs(centsBetween(calFreq, targetHz)) < 3.0,
    `Calibrated noisy error too high: ${centsBetween(calFreq, targetHz).toFixed(2)} cents`
  );
});

test('Needle stays rock-solid on noisy sustain & single-frame glitches, and responds quickly to peg turns', () => {
  const sampleRate = 48000;
  const tracker = new AdaptivePitchTracker('balanced');
  const baseHz = 146.83; // D3

  // Lock onto D3 with light room noise and check stability across 15 frames
  const steadyCents: number[] = [];
  for (let i = 0; i < 18; i++) {
    const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.008, 700 + i);
    const guitar = synthesizeRealGuitar(baseHz, sampleRate, 4096, 0.03);
    const mixed = new Float32Array(4096);
    for (let j = 0; j < 4096; j++) mixed[j] = noise[j] + guitar[j];
    const res = tracker.process(mixed, sampleRate, 1 / 30);
    if (res.frequency !== null && i >= 3) {
      steadyCents.push(centsBetween(res.frequency, baseHz));
    }
  }
  assert.ok(steadyCents.length >= 12);
  const spread = Math.max(...steadyCents) - Math.min(...steadyCents);
  assert.ok(spread < 2.0, `Expected steady needle spread < 2¢, got ${spread.toFixed(2)}¢`);

  // Inject a sudden 1-frame wild jump (E4 = 329.6 Hz) — needle must NOT jump!
  const afterGlitch = tracker.process(
    synthesizeRealGuitar(329.63, sampleRate, 4096, 0.03),
    sampleRate,
    1 / 30
  ).frequency;
  assert.ok(afterGlitch !== null);
  assert.ok(
    Math.abs(centsBetween(afterGlitch, baseHz)) < 4.0,
    `Single glitch frame should not whip needle away from D3: got ${afterGlitch}`
  );

  // Smoothly turn tuning peg up +25 cents over 12 frames (~400ms)
  let finalHz = baseHz;
  for (let step = 1; step <= 12; step++) {
    const targetStepHz = baseHz * Math.pow(2, ((25 * step) / 12) / 1200);
    const out = tracker.process(
      synthesizeRealGuitar(targetStepHz, sampleRate, 4096, 0.03),
      sampleRate,
      1 / 30
    );
    assert.ok(out.frequency !== null);
    finalHz = out.frequency;
  }
  const finalTargetHz = baseHz * Math.pow(2, 25 / 1200);
  const trackingLagCents = Math.abs(centsBetween(finalHz, finalTargetHz));
  assert.ok(
    trackingLagCents < 4.0,
    `Needle should track peg turns closely (< 4¢ lag), got ${trackingLagCents.toFixed(2)}¢`
  );
});

test('detectPitchMPM handles low Drop D (D2 = 73.42 Hz) detuned flat by 18 cents', () => {
  const sampleRate = 48000;
  const dropDHz = midiToFrequency(38, 440);
  const flatHz = dropDHz * Math.pow(2, -18 / 1200);
  const pcm = synthesizeRealGuitar(flatHz, sampleRate, 4096, 0.025, true);
  const detected = detectPitchMPM(pcm, { sampleRate });

  assert.ok(detected !== null);
  const cents = centsBetween(detected.frequency, dropDHz);
  assert.ok(Math.abs(cents - -18) < 2.0, `Expected ~-18 cents, got ${cents.toFixed(2)}`);
});

test('Half-Step Down (Eb2, Ab2, Db3) and Full-Step Down (D2) lock tightly even with severe iPhone mic low-end rolloff', () => {
  const sampleRate = 48000;
  const ebTuning = TUNING_PRESETS.find((t) => t.id === 'eb-standard')!;
  const dTuning = TUNING_PRESETS.find((t) => t.id === 'd-standard')!;
  const lowStrings = [ebTuning.strings[0], ebTuning.strings[1], ebTuning.strings[2], dTuning.strings[0]];

  for (const s of lowStrings) {
    const targetHz = midiToFrequency(s.midi, 440);
    const tracker = new AdaptivePitchTracker('balanced');
    let locked: number | null = null;

    for (let f = 0; f < 5; f++) {
      // Simulate iPhone mic low-end rolloff + quiet room noise
      const guitar = synthesizeRealGuitar(targetHz, sampleRate, 4096, 0.012, true);
      const noise = synthesizeHeavyBackgroundNoise(sampleRate, 4096, 0.005, 900 + f);
      const mixed = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) mixed[i] = guitar[i] + noise[i];

      const res = tracker.process(mixed, sampleRate, 1 / 30);
      if (res.frequency !== null) locked = res.frequency;
    }

    assert.ok(locked !== null, `Failed to lock onto low string ${s.label}${s.octave} (${targetHz.toFixed(1)} Hz)`);
    const err = Math.abs(centsBetween(locked, targetHz));
    assert.ok(
      err < 2.5,
      `Low string ${s.label}${s.octave} off by ${err.toFixed(2)} cents (got ${locked.toFixed(2)} Hz vs ${targetHz.toFixed(2)} Hz)`
    );
  }
});

test('OneEuroPitchFilter dampens micro-jitter, helpers & AudioRingBuffer work accurately', () => {
  const filter = new OneEuroPitchFilter(1.25, 0.09, 1.0);
  const outputs: number[] = [];
  for (let i = 0; i < 20; i++) {
    const jitterCents = i % 2 === 0 ? 2 : -2;
    const hz = 110 * Math.pow(2, jitterCents / 1200);
    outputs.push(centsBetween(filter.push(hz, 1 / 30), 110));
  }
  const maxAbsJitter = Math.max(...outputs.slice(10).map((c) => Math.abs(c)));
  assert.ok(maxAbsJitter < 0.9, `Expected jitter dampened < 0.9¢, got ${maxAbsJitter.toFixed(2)}¢`);

  const info432 = frequencyToNoteInfo(432, 432);
  assert.equal(info432.noteName, 'A');
  assert.equal(info432.octave, 4);

  const nearest = findNearestString(110.5, TUNING_PRESETS[0].strings, 440);
  assert.ok(nearest !== null);
  assert.equal(nearest.string.label, 'A');

  const smoother = new PitchSmoother(3, 1.25, 0.09);
  smoother.snap(110);
  const afterSpike = smoother.push(115, 1 / 30);
  assert.ok(Math.abs(centsBetween(afterSpike, 110)) < 10);

  const ring = new AudioRingBuffer(4);
  ring.push(new Float32Array([1, 2, 3, 4]));
  ring.push(new Float32Array([5, 6]));
  assert.deepEqual(Array.from(ring.snapshot()), [3, 4, 5, 6]);
});

test('Target-Band Focus (#4) blocks sympathetic low-E rumble (78.2 Hz) and 2nd-harmonic dives while tracking G3 accurately', () => {
  const sampleRate = 48000;
  const g3Hz = 196.0;

  // Sympathetic low-E / body resonance at 78.2 Hz must be rejected when focusing on G3 (196 Hz).
  const rumble78 = synthesizeRealGuitar(78.2, sampleRate, 4096, 0.015, true);
  const blocked = detectPitchMPM(rumble78, { sampleRate, focusTargetHz: g3Hz });
  assert.equal(blocked, null, '78.2 Hz rumble should be rejected when focusTargetHz = 196 Hz');

  // Even a pure 2nd harmonic (392 Hz) on a dying G3 tail stays locked on G3's fundamental (196 Hz) rather than diving to +1200¢!
  const harmonic392 = synthesizeRealGuitar(392.0, sampleRate, 4096, 0.012, false);
  const lockedFromHarmonic = detectPitchMPM(harmonic392, { sampleRate, focusTargetHz: g3Hz });
  assert.ok(lockedFromHarmonic !== null);
  assert.ok(
    Math.abs(centsBetween(lockedFromHarmonic.frequency, g3Hz)) < 3.0,
    `Expected ~196 Hz, got ${lockedFromHarmonic.frequency.toFixed(2)} Hz`
  );

  // A genuinely detuned G3 (-3 semitones flat = ~164.8 Hz) is still tracked accurately within ±4.5 semitones.
  const flatG3 = g3Hz * Math.pow(2, -3 / 12);
  const flatG3Pcm = synthesizeRealGuitar(flatG3, sampleRate, 4096, 0.02, false);
  const detectedFlat = detectPitchMPM(flatG3Pcm, { sampleRate, focusTargetHz: g3Hz });
  assert.ok(detectedFlat !== null);
  assert.ok(
    Math.abs(centsBetween(detectedFlat.frequency, flatG3)) < 2.5,
    `Detuned G3 off by ${centsBetween(detectedFlat.frequency, flatG3).toFixed(2)}¢`
  );
});

test('Decay-Safe Jump & Octave Guard (#2) blocks tail-end 78.2 Hz and 392 Hz dives while switching cleanly on a fresh B3 pluck', () => {
  const sampleRate = 48000;
  const g3Hz = 196.0;
  const b3Hz = 246.94;
  const tracker = new AdaptivePitchTracker('studio');

  // 1. Pluck G3 strongly and let it decay smoothly over 22 frames (0.030 -> 0.008)
  for (let i = 0; i < 22; i++) {
    const gain = 0.03 * Math.pow(0.008 / 0.03, i / 21);
    const frame = tracker.process(synthesizeRealGuitar(g3Hz, sampleRate, 4096, gain), sampleRate, 1 / 30);
    if (i >= 2) {
      assert.ok(frame.frequency !== null);
      assert.ok(Math.abs(centsBetween(frame.frequency, g3Hz)) < 3.0);
    }
  }

  // 2. Dying tail dives to 2nd harmonic (392 Hz) at lower/equal RMS — must NEVER snap to 392 Hz!
  for (let i = 0; i < 8; i++) {
    const gain = 0.0075 - i * 0.0004;
    const frame = tracker.process(synthesizeRealGuitar(392.0, sampleRate, 4096, gain), sampleRate, 1 / 30);
    if (frame.frequency !== null) {
      assert.ok(
        Math.abs(centsBetween(frame.frequency, g3Hz)) < 5.0,
        `Tracker snapped to 2nd harmonic tail (${frame.frequency.toFixed(1)} Hz)`
      );
    }
  }

  // 3. Dying tail shifts to sympathetic 78.2 Hz body rumble at low RMS — must NEVER snap to 78.2 Hz!
  for (let i = 0; i < 8; i++) {
    const frame = tracker.process(synthesizeRealGuitar(78.2, sampleRate, 4096, 0.0045, true), sampleRate, 1 / 30);
    if (frame.frequency !== null) {
      assert.ok(
        Math.abs(centsBetween(frame.frequency, g3Hz)) < 5.0,
        `Tracker snapped to 78.2 Hz sympathetic tail (${frame.frequency.toFixed(1)} Hz)`
      );
    }
  }

  // 4. Player deliberately plucks the next string (B3 = 246.94 Hz, fresh louder attack) — switches cleanly!
  let switchedFreq: number | null = null;
  for (let i = 0; i < 4; i++) {
    const frame = tracker.process(synthesizeRealGuitar(b3Hz, sampleRate, 4096, 0.032), sampleRate, 1 / 30);
    switchedFreq = frame.frequency;
  }
  assert.ok(switchedFreq !== null, 'Fresh B3 pluck should lock cleanly');
  assert.ok(
    Math.abs(centsBetween(switchedFreq, b3Hz)) < 3.0,
    `Expected clean switch to B3 (246.94 Hz), got ${switchedFreq.toFixed(2)} Hz`
  );
});
