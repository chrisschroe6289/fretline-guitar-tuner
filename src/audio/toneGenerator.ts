import { AudioContext } from 'react-native-audio-api';

class GuitarToneGenerator {
  private context: AudioContext | null = null;
  private activeStopTimer: ReturnType<typeof setTimeout> | null = null;
  private stopActiveNodes: (() => void) | null = null;

  private ensureContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
    }
    return this.context;
  }

  /**
   * Synthesizes a warm plucked guitar reference tone at `frequency` Hz.
   * Uses layered harmonics shaped by a low-pass filter sweep so it sounds
   * musical rather than a harsh sine beep.
   */
  async playReferenceTone(frequency: number, durationSec: number = 2.4): Promise<void> {
    this.stop();

    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const now = ctx.currentTime;
    const endTime = now + durationSec;

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.32, now + 0.014);
    masterGain.gain.exponentialRampToValueAtTime(0.14, now + 0.35);
    masterGain.gain.exponentialRampToValueAtTime(0.0001, endTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(1.1, now);
    filter.frequency.setValueAtTime(Math.min(5200, frequency * 9), now);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(420, frequency * 2.4),
      now + Math.min(1.4, durationSec * 0.7)
    );

    // Fundamental (triangle for warm body)
    const osc1 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(frequency, now);
    const gain1 = ctx.createGain();
    gain1.gain.setValueAtTime(0.7, now);

    // 2nd harmonic (octave shimmer)
    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(frequency * 2, now);
    const gain2 = ctx.createGain();
    gain2.gain.setValueAtTime(0.24, now);

    // 3rd harmonic (pluck brightness)
    const osc3 = ctx.createOscillator();
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(frequency * 3, now);
    const gain3 = ctx.createGain();
    gain3.gain.setValueAtTime(0.08, now);

    osc1.connect(gain1);
    osc2.connect(gain2);
    osc3.connect(gain3);

    gain1.connect(filter);
    gain2.connect(filter);
    gain3.connect(filter);

    filter.connect(masterGain);
    masterGain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc3.start(now);

    osc1.stop(endTime + 0.02);
    osc2.stop(endTime + 0.02);
    osc3.stop(endTime + 0.02);

    this.stopActiveNodes = () => {
      try {
        const stopAt = ctx.currentTime + 0.02;
        masterGain.gain.cancelScheduledValues(ctx.currentTime);
        masterGain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.01);
        osc1.stop(stopAt);
        osc2.stop(stopAt);
        osc3.stop(stopAt);
      } catch {
        // Oscillators may already be stopped.
      }
    };

    this.activeStopTimer = setTimeout(() => {
      this.stopActiveNodes = null;
      this.activeStopTimer = null;
    }, (durationSec + 0.05) * 1000);
  }

  stop(): void {
    if (this.activeStopTimer) {
      clearTimeout(this.activeStopTimer);
      this.activeStopTimer = null;
    }
    if (this.stopActiveNodes) {
      this.stopActiveNodes();
      this.stopActiveNodes = null;
    }
  }

  async dispose(): Promise<void> {
    this.stop();
    if (this.context) {
      const ctx = this.context;
      this.context = null;
      await ctx.close();
    }
  }
}

export const guitarToneGenerator = new GuitarToneGenerator();
