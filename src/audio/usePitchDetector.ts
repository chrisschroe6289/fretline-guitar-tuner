import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus, Linking, Platform } from 'react-native';
import { AudioManager, AudioRecorder } from 'react-native-audio-api';

import {
  AdaptivePitchTracker,
  AudioRingBuffer,
  SensitivityMode,
} from './pitchDetection';

export type MicPermissionState = 'undetermined' | 'granted' | 'denied';

export interface LivePitchState {
  isListening: boolean;
  isCalibratingNoise: boolean;
  permission: MicPermissionState;
  frequency: number | null;
  clarity: number;
  rms: number;
  noiseFloorRms: number;
  snrDb: number;
  error: string | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  calibrateRoomNoise: () => void;
  openSettings: () => void;
}

const ANALYSIS_WINDOW = 4096;
const HOP_SIZE = 1024;
const SILENCE_HOLD_MS = 700;
const NOISE_CALIBRATION_MS = 1000;

let sharedRecorder: AudioRecorder | null = null;

function getRecorder(): AudioRecorder {
  if (!sharedRecorder) {
    sharedRecorder = new AudioRecorder({
      androidInputPreset: 'unprocessed',
      iosVoiceProcessing: false,
    });
  }
  return sharedRecorder;
}

export function usePitchDetector(
  autoStart: boolean = true,
  sensitivity: SensitivityMode = 'balanced',
  focusTargetHz: number | null = null
): LivePitchState {
  const [isListening, setIsListening] = useState(false);
  const [isCalibratingNoise, setIsCalibratingNoise] = useState(false);
  const [permission, setPermission] = useState<MicPermissionState>('undetermined');
  const [frequency, setFrequency] = useState<number | null>(null);
  const [clarity, setClarity] = useState(0);
  const [rms, setRms] = useState(0);
  const [noiseFloorRms, setNoiseFloorRms] = useState(0.0018);
  const [snrDb, setSnrDb] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const ringBufferRef = useRef(new AudioRingBuffer(ANALYSIS_WINDOW));
  const trackerRef = useRef(new AdaptivePitchTracker(sensitivity));
  const focusTargetHzRef = useRef<number | null>(focusTargetHz);
  focusTargetHzRef.current = focusTargetHz;
  const lastValidPitchTimeRef = useRef<number>(0);
  const lastFrameTimeRef = useRef<number>(0);
  const wantListeningRef = useRef<boolean>(autoStart);
  const isStartingRef = useRef<boolean>(false);
  const calibrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Web Audio refs (used only when running in a browser via `npm run web`)
  const webCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    trackerRef.current.setMode(sensitivity);
    setNoiseFloorRms(trackerRef.current.getNoiseFloor());
  }, [sensitivity]);

  const processPcmFrame = useCallback((samples: Float32Array, sampleRate: number) => {
    const ring = ringBufferRef.current;
    ring.push(samples);

    if (!ring.isFull()) {
      return;
    }

    const now = Date.now();
    const dtSeconds =
      lastFrameTimeRef.current > 0
        ? Math.max(0.01, Math.min(0.2, (now - lastFrameTimeRef.current) / 1000))
        : HOP_SIZE / sampleRate;
    lastFrameTimeRef.current = now;

    const windowSamples = ring.snapshot();
    const frame = trackerRef.current.process(
      windowSamples,
      sampleRate,
      dtSeconds,
      focusTargetHzRef.current
    );

    setRms(frame.rms);
    setNoiseFloorRms(frame.noiseFloorRms);
    setSnrDb(frame.snrDb);

    if (frame.frequency !== null) {
      lastValidPitchTimeRef.current = now;
      setFrequency(frame.frequency);
      setClarity(frame.clarity);
    } else if (now - lastValidPitchTimeRef.current > SILENCE_HOLD_MS) {
      setFrequency(null);
      setClarity(0);
    }
  }, []);

  const calibrateRoomNoise = useCallback(() => {
    if (calibrationTimerRef.current) {
      clearTimeout(calibrationTimerRef.current);
    }
    setIsCalibratingNoise(true);
    trackerRef.current.startNoiseCalibration();
    calibrationTimerRef.current = setTimeout(() => {
      const floor = trackerRef.current.finishNoiseCalibration();
      setNoiseFloorRms(floor);
      setIsCalibratingNoise(false);
      calibrationTimerRef.current = null;
    }, NOISE_CALIBRATION_MS);
  }, []);

  const stop = useCallback(async () => {
    wantListeningRef.current = false;

    if (calibrationTimerRef.current) {
      clearTimeout(calibrationTimerRef.current);
      calibrationTimerRef.current = null;
      setIsCalibratingNoise(false);
    }

    if (Platform.OS === 'web') {
      if (webCleanupRef.current) {
        webCleanupRef.current();
        webCleanupRef.current = null;
      }
      setIsListening(false);
      setFrequency(null);
      setClarity(0);
      setRms(0);
      return;
    }

    try {
      const recorder = getRecorder();
      recorder.clearOnAudioReady();
      recorder.clearOnError();
      if (recorder.isRecording()) {
        await recorder.stop();
      }
      await AudioManager.setAudioSessionActivity(false);
    } catch {
      // Safe teardown even if session was interrupted by iOS.
    } finally {
      ringBufferRef.current.clear();
      trackerRef.current.reset();
      setIsListening(false);
      setFrequency(null);
      setClarity(0);
      setRms(0);
    }
  }, []);

  const startWebMic = useCallback(async () => {
    try {
      const mediaDevices = (globalThis as unknown as { navigator?: Navigator }).navigator?.mediaDevices;
      if (!mediaDevices?.getUserMedia) {
        setError('Microphone capture is not available in this browser.');
        return;
      }

      let stream: MediaStream;
      try {
        stream = await mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      } catch {
        stream = await mediaDevices.getUserMedia({ audio: true });
      }
      setPermission('granted');

      const WebAudioContext =
        (globalThis as unknown as { AudioContext?: typeof globalThis.AudioContext }).AudioContext;
      if (!WebAudioContext) {
        setError('Web Audio API is unavailable.');
        return;
      }

      const ctx = new WebAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ANALYSIS_WINDOW;
      source.connect(analyser);

      const frameBuffer = new Float32Array(ANALYSIS_WINDOW);
      let rafId = 0;

      const tick = () => {
        analyser.getFloatTimeDomainData(frameBuffer);
        processPcmFrame(frameBuffer, ctx.sampleRate);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);

      webCleanupRef.current = () => {
        cancelAnimationFrame(rafId);
        source.disconnect();
        stream.getTracks().forEach((track) => track.stop());
        void ctx.close();
      };

      setError(null);
      setIsListening(true);
    } catch (err) {
      setPermission('denied');
      setError(err instanceof Error ? err.message : 'Microphone permission denied.');
    }
  }, [processPcmFrame]);

  const start = useCallback(async () => {
    if (isStartingRef.current) {
      return;
    }
    wantListeningRef.current = true;
    isStartingRef.current = true;
    setError(null);

    try {
      if (Platform.OS === 'web') {
        await startWebMic();
        return;
      }

      const status = await AudioManager.requestRecordingPermissions();
      if (status !== 'Granted') {
        setPermission('denied');
        setError('Microphone access is needed to hear your guitar.');
        return;
      }
      setPermission('granted');

      AudioManager.setSystemOptions({
        ios: {
          category: 'playAndRecord',
          mode: 'measurement',
          options: ['defaultToSpeaker', 'allowBluetoothA2DP'],
          allowHaptics: true,
          notifyOthersOnDeactivation: true,
        },
      });

      await AudioManager.setAudioSessionActivity(true);

      const recorder = getRecorder();
      const preferredRate = AudioManager.getDevicePreferredSampleRate() || 44100;
      const sampleRate = preferredRate >= 44100 ? preferredRate : 44100;

      ringBufferRef.current.clear();
      trackerRef.current.reset();

      recorder.clearOnAudioReady();
      recorder.clearOnError();

      recorder.onError((recorderErr) => {
        setError(recorderErr.message || 'Audio input error');
      });

      recorder.onAudioReady(
        {
          sampleRate,
          bufferLength: HOP_SIZE,
          channelCount: 1,
        },
        ({ buffer }) => {
          const channelData = buffer.getChannelData(0);
          processPcmFrame(channelData, buffer.sampleRate || sampleRate);
        }
      );

      const result = await recorder.start();
      if (result.status === 'error') {
        setError(result.message || 'Could not start microphone.');
        setIsListening(false);
        return;
      }

      setIsListening(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start audio input.');
      setIsListening(false);
    } finally {
      isStartingRef.current = false;
    }
  }, [processPcmFrame, startWebMic]);

  useEffect(() => {
    if (autoStart) {
      void start();
    }
    return () => {
      void stop();
    };
  }, [autoStart, start, stop]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    const handleAppState = (nextState: AppStateStatus) => {
      if (nextState === 'active' && wantListeningRef.current) {
        void start();
      } else if (nextState !== 'active') {
        const shouldResume = wantListeningRef.current;
        void stop().then(() => {
          wantListeningRef.current = shouldResume;
        });
      }
    };

    const subscription = AppState.addEventListener('change', handleAppState);
    return () => subscription.remove();
  }, [start, stop]);

  const openSettings = useCallback(() => {
    void Linking.openSettings();
  }, []);

  return {
    isListening,
    isCalibratingNoise,
    permission,
    frequency,
    clarity,
    rms,
    noiseFloorRms,
    snrDb,
    error,
    start,
    stop,
    calibrateRoomNoise,
    openSettings,
  };
}
