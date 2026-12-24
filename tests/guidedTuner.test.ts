import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GUIDED_GREEN_HOLD_MS,
  GUIDED_SWITCH_CONFIRM_MS,
  createInitialGuidedState,
  selectGuidedStringManually,
  stepGuidedTuner,
} from '../src/audio/guidedTuner.ts';
import { TUNING_PRESETS, midiToFrequency } from '../src/data/tunings.ts';

const standardStrings = TUNING_PRESETS.find((t) => t.id === 'standard')!.strings;
const dadgadStrings = TUNING_PRESETS.find((t) => t.id === 'dadgad')!.strings;

test('Guided mode starts on E6 and refuses to bounce to A5 before E6 holds green for 0.5s', () => {
  let state = createInitialGuidedState(standardStrings);
  assert.equal(state.currentStringNumber, 6);

  const a5Hz = midiToFrequency(standardStrings[1].midi, 440); // A2 = 110 Hz
  // Even if player plays A5 for 1 full second before E6 is tuned, stays strictly locked on E6.
  for (let t = 0; t <= 1000; t += 50) {
    const out = stepGuidedTuner(state, a5Hz, t, standardStrings, 440);
    state = out.state;
    assert.equal(out.activeString.stringNumber, 6);
    assert.equal(out.justSwitchedString, false);
  }
  assert.equal(state.readyToAdvance, false);
});

test('Holding E6 green for 0.5s marks E6 tuned, keeps reading E6 for fine tuning, and advances only on clear string change', () => {
  let state = createInitialGuidedState(standardStrings);
  const e6Hz = midiToFrequency(standardStrings[0].midi, 440); // 82.41 Hz
  const a5Hz = midiToFrequency(standardStrings[1].midi, 440); // 110.00 Hz

  // 1. Pluck E6 at +1 cent for 450ms -> not locked yet
  let out = stepGuidedTuner(state, e6Hz * Math.pow(2, 1 / 1200), 1000, standardStrings, 440);
  state = out.state;
  out = stepGuidedTuner(state, e6Hz * Math.pow(2, 1 / 1200), 1450, standardStrings, 440);
  state = out.state;
  assert.equal(state.isLockedInTune, false);
  assert.equal(state.readyToAdvance, false);

  // 2. Reach 500ms hold -> marks E6 tuned and readyToAdvance, still reading E6!
  out = stepGuidedTuner(state, e6Hz * Math.pow(2, 1 / 1200), 1000 + GUIDED_GREEN_HOLD_MS, standardStrings, 440);
  state = out.state;
  assert.equal(out.justLockedInTune, true);
  assert.equal(state.tunedStrings[6], true);
  assert.equal(state.readyToAdvance, true);
  assert.equal(out.activeString.stringNumber, 6);

  // 3. Player keeps fine-tuning E6 (-12 cents to +15 cents) -> MUST stay on E6!
  out = stepGuidedTuner(state, e6Hz * Math.pow(2, -12 / 1200), 1700, standardStrings, 440);
  state = out.state;
  assert.equal(out.activeString.stringNumber, 6);
  out = stepGuidedTuner(state, e6Hz * Math.pow(2, 15 / 1200), 2100, standardStrings, 440);
  state = out.state;
  assert.equal(out.activeString.stringNumber, 6);

  // 4. Brief stray blip at A5 (< 260ms) -> does NOT switch prematurely!
  out = stepGuidedTuner(state, a5Hz, 2200, standardStrings, 440);
  state = out.state;
  out = stepGuidedTuner(state, a5Hz, 2350, standardStrings, 440);
  state = out.state;
  assert.equal(out.activeString.stringNumber, 6);

  // 5. Sustained play on A5 (>= 260ms) -> cleanly advances to A5!
  out = stepGuidedTuner(state, a5Hz, 2200 + GUIDED_SWITCH_CONFIRM_MS, standardStrings, 440);
  state = out.state;
  assert.equal(out.justSwitchedString, true);
  assert.equal(out.activeString.stringNumber, 5);
  assert.equal(state.currentStringNumber, 5);
  assert.equal(state.readyToAdvance, false); // locked on A5 until A5 turns green for 0.5s!
});

test('After E6 turns green, player can also jump directly to any other clearly played string (e.g. D4)', () => {
  let state = createInitialGuidedState(standardStrings);
  const e6Hz = midiToFrequency(standardStrings[0].midi, 440);
  const d4Hz = midiToFrequency(standardStrings[2].midi, 440); // D3 = 146.83 Hz

  // Earn 0.5s green on E6
  state = stepGuidedTuner(state, e6Hz, 0, standardStrings, 440).state;
  state = stepGuidedTuner(state, e6Hz, 520, standardStrings, 440).state;
  assert.equal(state.readyToAdvance, true);

  // Play D4 (1.2 semitones flat, still clearly D4!) for 300ms
  const flatD4 = d4Hz * Math.pow(2, -120 / 1200);
  state = stepGuidedTuner(state, flatD4, 700, standardStrings, 440).state;
  const out = stepGuidedTuner(state, flatD4, 1000, standardStrings, 440);
  assert.equal(out.justSwitchedString, true);
  assert.equal(out.activeString.stringNumber, 4);
});

test('Manual string selection overrides current string immediately and locks until tuned', () => {
  let state = createInitialGuidedState(standardStrings);
  state = selectGuidedStringManually(state, 3); // jump manually to G3
  assert.equal(state.currentStringNumber, 3);
  assert.equal(state.readyToAdvance, false);

  // Playing E6 will not bounce away from manually selected G3
  const e6Hz = midiToFrequency(standardStrings[0].midi, 440);
  const out = stepGuidedTuner(state, e6Hz, 500, standardStrings, 440);
  assert.equal(out.activeString.stringNumber, 3);
});

test('Works on tight-interval tunings like DADGAD (G3 to A3 = 200 cents apart)', () => {
  let state = createInitialGuidedState(dadgadStrings);
  state = selectGuidedStringManually(state, 3); // G3 (196 Hz)
  const g3Hz = midiToFrequency(dadgadStrings[3].midi, 440);
  const a3Hz = midiToFrequency(dadgadStrings[4].midi, 440); // A3 (220 Hz)

  // Tune G3 green for 0.5s
  state = stepGuidedTuner(state, g3Hz, 0, dadgadStrings, 440).state;
  state = stepGuidedTuner(state, g3Hz, 550, dadgadStrings, 440).state;
  assert.equal(state.readyToAdvance, true);

  // Play A3 (200 cents above G3) for 300ms -> advances cleanly to string 2 (A3)!
  state = stepGuidedTuner(state, a3Hz, 700, dadgadStrings, 440).state;
  const out = stepGuidedTuner(state, a3Hz, 1000, dadgadStrings, 440);
  assert.equal(out.justSwitchedString, true);
  assert.equal(out.activeString.stringNumber, 2);
});

test('Holds needle & frequency steady during 260ms switch confirmation window (#3) instead of slamming to -1592¢', () => {
  let state = createInitialGuidedState(standardStrings);
  state = selectGuidedStringManually(state, 3); // G3 (196.0 Hz)
  const g3Hz = midiToFrequency(standardStrings[3].midi, 440);
  const g3SlightlyFlat = g3Hz * Math.pow(2, -1 / 1200); // -1¢ (in tune)

  // Hold G3 green for 500ms -> readyToAdvance = true
  state = stepGuidedTuner(state, g3SlightlyFlat, 0, standardStrings, 440).state;
  const locked = stepGuidedTuner(state, g3SlightlyFlat, GUIDED_GREEN_HOLD_MS, standardStrings, 440);
  state = locked.state;
  assert.equal(state.readyToAdvance, true);
  assert.ok(Math.abs(locked.cents - -1) < 0.2);

  // Brief stray 78.2 Hz (close to E6 = 82.4 Hz) arrives for 150ms (< 260ms confirmation)
  const blip1 = stepGuidedTuner(state, 78.2, 600, standardStrings, 440);
  state = blip1.state;
  const blip2 = stepGuidedTuner(state, 78.2, 750, standardStrings, 440);
  state = blip2.state;

  // Must stay on G3 AND hold steady at -1¢ / ~195.9 Hz (NEVER slam to -1592¢!)
  assert.equal(blip1.activeString.stringNumber, 3);
  assert.equal(blip2.activeString.stringNumber, 3);
  assert.ok(Math.abs(blip1.cents - -1) < 0.5, `Expected needle held at -1¢, got ${blip1.cents.toFixed(1)}¢`);
  assert.ok(Math.abs(blip2.cents - -1) < 0.5, `Expected needle held at -1¢, got ${blip2.cents.toFixed(1)}¢`);
  assert.ok(blip2.displayFrequency !== null && Math.abs(blip2.displayFrequency - g3SlightlyFlat) < 0.2);
});
