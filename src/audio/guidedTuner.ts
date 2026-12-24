import type { GuitarString } from '../data/tunings';

export type TunerFlowMode = 'guided' | 'free';

function midiToFrequency(midi: number, a4Hz: number): number {
  return a4Hz * Math.pow(2, (midi - 69) / 12);
}

function centsBetween(measuredHz: number, targetHz: number): number {
  if (measuredHz <= 0 || targetHz <= 0) {
    return 0;
  }
  return 1200 * Math.log2(measuredHz / targetHz);
}

export const GUIDED_GREEN_HOLD_MS = 500;
export const GUIDED_SWITCH_CONFIRM_MS = 260;
export const GUIDED_IN_TUNE_CENTS = 3;

export interface GuidedTunerState {
  currentStringNumber: number;
  tunedStrings: Record<number, boolean>;
  readyToAdvance: boolean;
  isLockedInTune: boolean;
  inTuneSinceMs: number | null;
  switchCandidateString: number | null;
  switchCandidateSinceMs: number | null;
  lastGoodCents: number;
  lastGoodFrequency: number | null;
}

export interface GuidedStepOutput {
  state: GuidedTunerState;
  activeString: GuitarString;
  targetFrequency: number;
  cents: number;
  displayFrequency: number | null;
  hasLivePitch: boolean;
  justLockedInTune: boolean;
  justSwitchedString: boolean;
}

export function createInitialGuidedState(strings: GuitarString[]): GuidedTunerState {
  const firstStringNumber = strings[0]?.stringNumber ?? 6;
  return {
    currentStringNumber: firstStringNumber,
    tunedStrings: {},
    readyToAdvance: false,
    isLockedInTune: false,
    inTuneSinceMs: null,
    switchCandidateString: null,
    switchCandidateSinceMs: null,
    lastGoodCents: 0,
    lastGoodFrequency: null,
  };
}

/**
 * Manually selects a string in Guided mode. Resets its ready-to-advance gate so the
 * player can tune or fine-tune that string without bouncing until it earns a 0.5s green lock.
 */
export function selectGuidedStringManually(
  state: GuidedTunerState,
  stringNumber: number
): GuidedTunerState {
  return {
    ...state,
    currentStringNumber: stringNumber,
    readyToAdvance: false,
    isLockedInTune: false,
    inTuneSinceMs: null,
    switchCandidateString: null,
    switchCandidateSinceMs: null,
    lastGoodCents: 0,
    lastGoodFrequency: null,
  };
}

export function findGuidedSwitchTarget(
  frequency: number,
  currentString: GuitarString,
  strings: GuitarString[],
  tunedStrings: Record<number, boolean>,
  a4Hz: number
): GuitarString | null {
  const currentTarget = midiToFrequency(currentString.midi, a4Hz);
  const distCurrent = Math.abs(centsBetween(frequency, currentTarget));

  // Never switch away while the player is still fine-tuning within ±1.15 semitones of the current string.
  if (distCurrent < 115) {
    return null;
  }

  let best: GuitarString | null = null;
  let bestDist = Infinity;

  for (const candidate of strings) {
    if (candidate.stringNumber === currentString.stringNumber) {
      continue;
    }
    const targetHz = midiToFrequency(candidate.midi, a4Hz);
    const dist = Math.abs(centsBetween(frequency, targetHz));

    // Must be decisively closer to the new string than to the current string,
    // and within ±2.4 semitones of that string (works for Standard, Drop D, Eb, Open D, and DADGAD).
    if (dist <= 240 && dist < distCurrent * 0.65) {
      const isClearlyCloser = dist < bestDist - 25;
      const isTieFavoringUntuned =
        Math.abs(dist - bestDist) <= 25 &&
        best !== null &&
        !tunedStrings[candidate.stringNumber] &&
        Boolean(tunedStrings[best.stringNumber]);

      if (best === null || isClearlyCloser || isTieFavoringUntuned) {
        best = candidate;
        bestDist = dist;
      }
    }
  }

  return best;
}

/**
 * Pure step transition for Guided Sequential tuning:
 * 1. Starts on String 6 (e.g. E6) and stays strictly calibrated to that string without bouncing.
 * 2. After holding within ±3 cents for 0.5s, marks the string tuned and unlocks progression,
 *    while continuing to display & read the current string for any further fine-tuning.
 * 3. Only moves to another string when a clear, sustained (~260ms) note from a different string is played.
 *    During the 260ms confirmation window, holds the needle steady on the current string's last reading
 *    so transient blips or tail-end resonances never whip the gauge to ±1200¢.
 */
export function stepGuidedTuner(
  prev: GuidedTunerState,
  frequency: number | null,
  nowMs: number,
  strings: GuitarString[],
  a4Hz: number
): GuidedStepOutput {
  const currentString =
    strings.find((s) => s.stringNumber === prev.currentStringNumber) ?? strings[0];
  const currentTarget = midiToFrequency(currentString.midi, a4Hz);

  if (frequency === null) {
    const nextState: GuidedTunerState = {
      ...prev,
      isLockedInTune: false,
      inTuneSinceMs: null,
      switchCandidateString: null,
      switchCandidateSinceMs: null,
      lastGoodCents: 0,
      lastGoodFrequency: null,
    };
    return {
      state: nextState,
      activeString: currentString,
      targetFrequency: currentTarget,
      cents: 0,
      displayFrequency: null,
      hasLivePitch: false,
      justLockedInTune: false,
      justSwitchedString: false,
    };
  }

  // If the current string has already earned its 0.5s green indicator, check if the player
  // has clearly moved to another string.
  if (prev.readyToAdvance) {
    const other = findGuidedSwitchTarget(frequency, currentString, strings, prev.tunedStrings, a4Hz);
    if (other) {
      if (prev.switchCandidateString === other.stringNumber && prev.switchCandidateSinceMs !== null) {
        if (nowMs - prev.switchCandidateSinceMs >= GUIDED_SWITCH_CONFIRM_MS) {
          const newTarget = midiToFrequency(other.midi, a4Hz);
          const newCents = centsBetween(frequency, newTarget);
          const nextState: GuidedTunerState = {
            ...prev,
            currentStringNumber: other.stringNumber,
            readyToAdvance: Boolean(prev.tunedStrings[other.stringNumber]),
            isLockedInTune: false,
            inTuneSinceMs: Math.abs(newCents) <= GUIDED_IN_TUNE_CENTS ? nowMs : null,
            switchCandidateString: null,
            switchCandidateSinceMs: null,
            lastGoodCents: newCents,
            lastGoodFrequency: frequency,
          };
          return {
            state: nextState,
            activeString: other,
            targetFrequency: newTarget,
            cents: newCents,
            displayFrequency: frequency,
            hasLivePitch: true,
            justLockedInTune: false,
            justSwitchedString: true,
          };
        }

        // Still confirming the deliberate switch — hold the needle steady on the current string's
        // last clean reading instead of slamming the gauge with the out-of-range candidate pitch.
        return {
          state: { ...prev, inTuneSinceMs: null },
          activeString: currentString,
          targetFrequency: currentTarget,
          cents: prev.lastGoodCents,
          displayFrequency: prev.lastGoodFrequency,
          hasLivePitch: prev.lastGoodFrequency !== null,
          justLockedInTune: false,
          justSwitchedString: false,
        };
      }

      // First frame of a potential switch to `other` — hold steady while confirming.
      return {
        state: {
          ...prev,
          inTuneSinceMs: null,
          switchCandidateString: other.stringNumber,
          switchCandidateSinceMs: nowMs,
        },
        activeString: currentString,
        targetFrequency: currentTarget,
        cents: prev.lastGoodCents,
        displayFrequency: prev.lastGoodFrequency,
        hasLivePitch: prev.lastGoodFrequency !== null,
        justLockedInTune: false,
        justSwitchedString: false,
      };
    }
  }

  // Evaluate tuning progress on the current string.
  const cents = centsBetween(frequency, currentTarget);
  const inGreen = Math.abs(cents) <= GUIDED_IN_TUNE_CENTS;

  let inTuneSinceMs = prev.inTuneSinceMs;
  let isLockedInTune = prev.isLockedInTune;
  let readyToAdvance = prev.readyToAdvance;
  let tunedStrings = prev.tunedStrings;
  let justLockedInTune = false;

  if (inGreen) {
    if (inTuneSinceMs === null) {
      inTuneSinceMs = nowMs;
      isLockedInTune = false;
    } else if (nowMs - inTuneSinceMs >= GUIDED_GREEN_HOLD_MS) {
      if (!isLockedInTune) {
        justLockedInTune = true;
      }
      isLockedInTune = true;
      readyToAdvance = true;
      if (!tunedStrings[currentString.stringNumber]) {
        tunedStrings = { ...tunedStrings, [currentString.stringNumber]: true };
      }
    }
  } else {
    inTuneSinceMs = null;
    isLockedInTune = false;
  }

  const nextState: GuidedTunerState = {
    ...prev,
    tunedStrings,
    readyToAdvance,
    isLockedInTune,
    inTuneSinceMs,
    switchCandidateString: null,
    switchCandidateSinceMs: null,
    lastGoodCents: cents,
    lastGoodFrequency: frequency,
  };

  return {
    state: nextState,
    activeString: currentString,
    targetFrequency: currentTarget,
    cents,
    displayFrequency: frequency,
    hasLivePitch: true,
    justLockedInTune,
    justSwitchedString: false,
  };
}
