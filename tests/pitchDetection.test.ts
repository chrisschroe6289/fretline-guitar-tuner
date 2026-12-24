import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AdaptivePitchTracker,
  AudioRingBuffer,
  PitchSmoother,
  detectPitchYIN,
} from '../src/audio/pitchDetection.ts';
import {
  TUNING_PRESETS,
  centsBetween,
  findNearestString,
  frequencyToNoteInfo,
  midiToFrequency,
} from '../src/data/tunings.ts';

/** Deterministic pseudo-random generator for repeatable noise tests. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

/**
 * Generates a realistic guitar-like waveform with strong 2nd & 3rd harmonics
 * (crucial for verifying YIN avoids octave-doubling bugs).
 */
function synthesizeGuitarSignal(
  fundamentalHz: number,
  sampleRate: number,
  length: number,
  gain: number = 0.5
): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const fundamental = 0.55 * Math.sin(2 * Math.PI * fundamentalHz * t);
    const secondHarmonic = 0.35 * Math.sin(2 * Math.PI * fundamentalHz * 2 * t + 0.4);
    const thirdHarmonic = 0.18 * Math.sin(2 * Math.PI * fundamentalHz * 3 * t + 0.9);
    const fourthHarmonic = 0.08 * Math.sin(2 * Math.PI * fundamentalHz * 4 * t + 1.3);
    out[i] = gain * (fundamental + secondHarmonic + thirdHarmonic + fourthHarmonic);
  }
  return out;
}

/**
 * Synthesizes realistic background room noise:
 * - Low HVAC/handling rumble (25 Hz)
 * - Broadband white room hiss / fan noise
 * - High-frequency hiss (4200 Hz)
 */
function synthesizeRoomNoise(
  sampleRate: number,
  length: number,
  noiseAmplitude: number,
  seed: number = 42
): Float32Array {
  const rng = makeRng(seed);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const rumble = noiseAmplitude * 1.4 * Math.sin(2 * Math.PI * 25 * t);
    const fanHiss = noiseAmplitude * 1.2 * Math.sin(2 * Math.PI * 4200 * t);
    const broadband = noiseAmplitude * rng();
    out[i] = rumble + fanHiss + broadband;
  }
  return out;
}

test('detectPitchYIN accurately tracks all 6 standard guitar strings within 1 cent', () => {
  const sampleRate = 44100;
  const standard = TUNING_PRESETS.find((t) => t.id === 'standard')!;

  for (const s of standard.strings) {
    const targetHz = midiToFrequency(s.midi, 440);
    const pcm = synthesizeGuitarSignal(targetHz, sampleRate, 4096);
    const detected = detectPitchYIN(pcm, { sampleRate });

    assert.ok(detected !== null, `Expected pitch detection for ${s.label}${s.octave}`);
    const errorCents = Math.abs(centsBetween(detected.frequency, targetHz));
    assert.ok(
      errorCents < 1.0,
      `String ${s.stringNumber} (${s.label}${s.octave}) off by ${errorCents.toFixed(2)} cents`
    );
    assert.ok(detected.clarity > 0.9, `Expected high clarity, got ${detected.clarity}`);
  }
});

test('detectPitchYIN detects whisper-quiet guitar string (~-50 dBFS) accurately', () => {
  const sampleRate = 44100;
  const targetHz = midiToFrequency(45, 440); // A2 = 110 Hz
  // Very quiet unamplified string (~0.003 RMS, around -50 dBFS)
  const quietPluck = synthesizeGuitarSignal(targetHz, sampleRate, 4096, 0.006);
  const detected = detectPitchYIN(quietPluck, { sampleRate, minRms: 0.0012 });

  assert.ok(detected !== null, 'Expected whisper-quiet guitar note to be detected');
  const errorCents = Math.abs(centsBetween(detected.frequency, targetHz));
  assert.ok(errorCents < 1.0, `Whisper-quiet note off by ${errorCents.toFixed(2)} cents`);
});

test('AdaptivePitchTracker rejects heavy room noise, rumble, and hiss without false triggers', () => {
  const sampleRate = 44100;
  const tracker = new AdaptivePitchTracker('studio');

  for (let frame = 0; frame < 10; frame++) {
    const noisy = synthesizeRoomNoise(sampleRate, 4096, 0.04, 100 + frame);
    const result = tracker.process(noisy, sampleRate);
    assert.equal(
      result.frequency,
      null,
      `Expected no false pitch on room noise frame ${frame}, got ${result.frequency}`
    );
  }
});

test('AdaptivePitchTracker locks onto a quiet guitar note inside strong room noise & rumble', () => {
  const sampleRate = 44100;
  const tracker = new AdaptivePitchTracker('balanced');

  // Calibrate ambient room noise floor first
  tracker.startNoiseCalibration();
  for (let i = 0; i < 4; i++) {
    tracker.process(synthesizeRoomNoise(sampleRate, 4096, 0.02, 200 + i), sampleRate);
  }
  const calibratedFloor = tracker.finishNoiseCalibration();
  assert.ok(calibratedFloor > 0.0018, 'Calibrated floor should reflect ambient room noise');

  // Now pluck a quiet D3 (146.83 Hz) on top of that same noisy room + rumble + hiss
  const targetHz = midiToFrequency(50, 440);
  let lockedFreq: number | null = null;

  for (let frame = 0; frame < 4; frame++) {
    const noise = synthesizeRoomNoise(sampleRate, 4096, 0.02, 300 + frame);
    const guitar = synthesizeGuitarSignal(targetHz, sampleRate, 4096, 0.045);
    const mixed = new Float32Array(4096);
    for (let j = 0; j < 4096; j++) {
      mixed[j] = noise[j] + guitar[j];
    }
    const res = tracker.process(mixed, sampleRate);
    if (res.frequency !== null) {
      lockedFreq = res.frequency;
    }
  }

  assert.ok(lockedFreq !== null, 'Expected tracker to lock onto guitar string in noisy room');
  const errorCents = Math.abs(centsBetween(lockedFreq, targetHz));
  assert.ok(errorCents < 2.0, `Expected < 2 cents error in noisy room, got ${errorCents.toFixed(2)}`);
});

test('detectPitchYIN handles low Drop D (D2 = 73.42 Hz) and detuned strings', () => {
  const sampleRate = 48000;
  const dropDHz = midiToFrequency(38, 440); // D2 = 73.416 Hz
  const flatHz = dropDHz * Math.pow(2, -18 / 1200);
  const pcm = synthesizeGuitarSignal(flatHz, sampleRate, 4096);
  const detected = detectPitchYIN(pcm, { sampleRate });

  assert.ok(detected !== null);
  const cents = centsBetween(detected.frequency, dropDHz);
  assert.ok(Math.abs(cents - -18) < 1.0, `Expected ~-18 cents, got ${cents.toFixed(2)}`);
});

test('detectPitchYIN rejects silence and very low ambient noise', () => {
  const silence = new Float32Array(4096);
  assert.equal(detectPitchYIN(silence, { sampleRate: 44100 }), null);

  const quietNoise = new Float32Array(4096);
  const rng = makeRng(7);
  for (let i = 0; i < quietNoise.length; i++) {
    quietNoise[i] = rng() * 0.001;
  }
  assert.equal(detectPitchYIN(quietNoise, { sampleRate: 44100 }), null);
});

test('frequencyToNoteInfo and findNearestString support custom A4 calibration', () => {
  const info432 = frequencyToNoteInfo(432, 432);
  assert.equal(info432.noteName, 'A');
  assert.equal(info432.octave, 4);
  assert.ok(Math.abs(info432.cents) < 0.01);

  const standard = TUNING_PRESETS[0];
  const nearest = findNearestString(110.5, standard.strings, 440);
  assert.ok(nearest !== null);
  assert.equal(nearest.string.label, 'A');
  assert.equal(nearest.string.stringNumber, 5);
  assert.ok(nearest.cents > 7 && nearest.cents < 9);
});

test('PitchSmoother absorbs 1-frame jitter and AudioRingBuffer preserves order', () => {
  const smoother = new PitchSmoother(5, 0.5);
  smoother.push(110);
  smoother.push(110);
  const afterJitter = smoother.push(114);
  assert.ok(Math.abs(afterJitter - 110) < 0.5, `Median filter should absorb 1-frame spike: ${afterJitter}`);

  const ring = new AudioRingBuffer(4);
  ring.push(new Float32Array([1, 2]));
  assert.equal(ring.isFull(), false);
  ring.push(new Float32Array([3, 4]));
  assert.equal(ring.isFull(), true);
  ring.push(new Float32Array([5, 6]));
  assert.deepEqual(Array.from(ring.snapshot()), [3, 4, 5, 6]);
});
