# Fretline Guitar Tuner

An ultra-sensitive, background-noise-filtering iPhone guitar tuner built with **Expo (SDK 58) + React Native + TypeScript**, ready to build and submit to the Apple App Store without a Mac using **EAS Build** and **EAS Submit**.

## Live iPhone Safari Test Page

Open this HTTPS link in Safari on your iPhone (or tap **Share → Add to Home Screen**) to test the live microphone, sensitivity presets, and room noise filter immediately:

👉 **https://chrisschroe6289.github.io/fretline-guitar-tuner/**

## Key Features

- **Zero-Phase 24 dB/oct Guitar Band-Pass Filter (48–1350 Hz):** Removes HVAC rumble, handling thumps, mains hum, and high-frequency fan hiss with zero cents distortion.
- **Ultra-Sensitive YIN Pitch Engine:** Parabolic sub-sample interpolation tracks whisper-quiet guitar strings down to ~−58 dBFS with `< 1` cent accuracy.
- **Adaptive Room Noise Floor + 1-Second Calibration:** Continuously learns ambient non-tonal room noise and lets you lock your room floor with one tap.
- **8 Built-in Tunings + A4 Calibration:** Standard, Drop D, Half-Step Down (Eb), Full-Step Down (D), Open G, Open D, DADGAD, and Chromatic (`430–450 Hz`).
- **Plucked Reference Tones & iOS Taptic Feedback:** Hear warm synthesized guitar plucks for every string and feel an iPhone haptic pulse when a string locks into tune.

## Publish to the Apple App Store (No Mac Required)

See [`APP_STORE_GUIDE.md`](./APP_STORE_GUIDE.md) for the full step-by-step walkthrough using Expo's cloud iOS builders (`eas build --platform ios --profile production` and `eas submit --platform ios --latest`).

## Development & Tests

```bash
npm install
npm run typecheck
npm test
```
