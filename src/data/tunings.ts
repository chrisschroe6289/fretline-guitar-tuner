export interface GuitarString {
  /** Guitar string number: 6 (lowest/thickest) down to 1 (highest/thinnest). */
  stringNumber: number;
  /** Display label such as "E", "D#", "Eb". */
  label: string;
  /** Canonical chromatic note index (0 = C, ..., 11 = B). */
  noteIndex: number;
  /** Scientific pitch octave (e.g. 2 for low E2). */
  octave: number;
  /** MIDI note number (A4 = 69). */
  midi: number;
}

export interface TuningPreset {
  id: string;
  name: string;
  shortName: string;
  description: string;
  isChromatic?: boolean;
  /** Ordered from string 6 (lowest) to string 1 (highest). Empty for chromatic mode. */
  strings: GuitarString[];
}

export interface DetectedNoteInfo {
  frequency: number;
  midi: number;
  noteName: string;
  octave: number;
  fullName: string;
  targetFrequency: number;
  /** Signed offset in cents (-50 to +50 relative to nearest semitone, or wider relative to a locked string). */
  cents: number;
}

export const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export const DEFAULT_A4_HZ = 440;
export const MIN_A4_HZ = 430;
export const MAX_A4_HZ = 450;

function makeString(
  stringNumber: number,
  label: string,
  noteIndex: number,
  octave: number
): GuitarString {
  const midi = (octave + 1) * 12 + noteIndex;
  return { stringNumber, label, noteIndex, octave, midi };
}

export const TUNING_PRESETS: TuningPreset[] = [
  {
    id: 'standard',
    name: 'Standard',
    shortName: 'E A D G B E',
    description: 'Classic 6-string guitar tuning',
    strings: [
      makeString(6, 'E', 4, 2),
      makeString(5, 'A', 9, 2),
      makeString(4, 'D', 2, 3),
      makeString(3, 'G', 7, 3),
      makeString(2, 'B', 11, 3),
      makeString(1, 'E', 4, 4),
    ],
  },
  {
    id: 'drop-d',
    name: 'Drop D',
    shortName: 'D A D G B E',
    description: 'Low E dropped a whole step to D',
    strings: [
      makeString(6, 'D', 2, 2),
      makeString(5, 'A', 9, 2),
      makeString(4, 'D', 2, 3),
      makeString(3, 'G', 7, 3),
      makeString(2, 'B', 11, 3),
      makeString(1, 'E', 4, 4),
    ],
  },
  {
    id: 'eb-standard',
    name: 'Half-Step Down',
    shortName: 'Eb Ab Db Gb Bb Eb',
    description: 'Every string tuned down 1 semitone',
    strings: [
      makeString(6, 'Eb', 3, 2),
      makeString(5, 'Ab', 8, 2),
      makeString(4, 'Db', 1, 3),
      makeString(3, 'Gb', 6, 3),
      makeString(2, 'Bb', 10, 3),
      makeString(1, 'Eb', 3, 4),
    ],
  },
  {
    id: 'd-standard',
    name: 'Full-Step Down',
    shortName: 'D G C F A D',
    description: 'Every string tuned down 2 semitones',
    strings: [
      makeString(6, 'D', 2, 2),
      makeString(5, 'G', 7, 2),
      makeString(4, 'C', 0, 3),
      makeString(3, 'F', 5, 3),
      makeString(2, 'A', 9, 3),
      makeString(1, 'D', 2, 4),
    ],
  },
  {
    id: 'open-g',
    name: 'Open G',
    shortName: 'D G D G B D',
    description: 'Strums an open G major chord',
    strings: [
      makeString(6, 'D', 2, 2),
      makeString(5, 'G', 7, 2),
      makeString(4, 'D', 2, 3),
      makeString(3, 'G', 7, 3),
      makeString(2, 'B', 11, 3),
      makeString(1, 'D', 2, 4),
    ],
  },
  {
    id: 'open-d',
    name: 'Open D',
    shortName: 'D A D F# A D',
    description: 'Strums an open D major chord',
    strings: [
      makeString(6, 'D', 2, 2),
      makeString(5, 'A', 9, 2),
      makeString(4, 'D', 2, 3),
      makeString(3, 'F#', 6, 3),
      makeString(2, 'A', 9, 3),
      makeString(1, 'D', 2, 4),
    ],
  },
  {
    id: 'dadgad',
    name: 'DADGAD',
    shortName: 'D A D G A D',
    description: 'Modal Celtic & fingerstyle tuning',
    strings: [
      makeString(6, 'D', 2, 2),
      makeString(5, 'A', 9, 2),
      makeString(4, 'D', 2, 3),
      makeString(3, 'G', 7, 3),
      makeString(2, 'A', 9, 3),
      makeString(1, 'D', 2, 4),
    ],
  },
  {
    id: 'chromatic',
    name: 'Chromatic',
    shortName: 'All 12 Notes',
    description: 'Free chromatic tuning for any instrument',
    isChromatic: true,
    strings: [],
  },
];

export function midiToFrequency(midi: number, a4Hz: number = DEFAULT_A4_HZ): number {
  return a4Hz * Math.pow(2, (midi - 69) / 12);
}

export function centsBetween(measuredHz: number, targetHz: number): number {
  if (measuredHz <= 0 || targetHz <= 0) {
    return 0;
  }
  return 1200 * Math.log2(measuredHz / targetHz);
}

export function frequencyToNoteInfo(
  frequency: number,
  a4Hz: number = DEFAULT_A4_HZ
): DetectedNoteInfo {
  const exactMidi = 69 + 12 * Math.log2(frequency / a4Hz);
  const nearestMidi = Math.round(exactMidi);
  const noteIndex = ((nearestMidi % 12) + 12) % 12;
  const octave = Math.floor(nearestMidi / 12) - 1;
  const noteName = NOTE_NAMES[noteIndex];
  const targetFrequency = midiToFrequency(nearestMidi, a4Hz);
  const cents = centsBetween(frequency, targetFrequency);

  return {
    frequency,
    midi: nearestMidi,
    noteName,
    octave,
    fullName: `${noteName}${octave}`,
    targetFrequency,
    cents,
  };
}

export function findNearestString(
  frequency: number,
  strings: GuitarString[],
  a4Hz: number = DEFAULT_A4_HZ
): { string: GuitarString; targetFrequency: number; cents: number } | null {
  if (strings.length === 0 || frequency <= 0) {
    return null;
  }

  let bestString = strings[0];
  let bestTarget = midiToFrequency(bestString.midi, a4Hz);
  let bestCents = centsBetween(frequency, bestTarget);

  for (let i = 1; i < strings.length; i++) {
    const candidate = strings[i];
    const target = midiToFrequency(candidate.midi, a4Hz);
    const cents = centsBetween(frequency, target);
    if (Math.abs(cents) < Math.abs(bestCents)) {
      bestString = candidate;
      bestTarget = target;
      bestCents = cents;
    }
  }

  return {
    string: bestString,
    targetFrequency: bestTarget,
    cents: bestCents,
  };
}
