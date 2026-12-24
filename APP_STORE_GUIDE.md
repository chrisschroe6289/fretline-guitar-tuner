# Publishing Fretline Tuner to the Apple App Store (No Mac Required)

This app is built with **Expo + React Native + `react-native-audio-api`**, which lets Expo's cloud macOS build servers (**EAS Build**) compile your iOS `.ipa` binary and **EAS Submit** upload it straight to App Store Connect — from Windows, Linux, or any computer.

## Prerequisites

1. **Apple Developer Program membership** (\$99/year) — enroll at https://developer.apple.com/programs/ (you can complete enrollment on your iPhone using the Apple Developer app or in any web browser).
2. **Free Expo account** — sign up at https://expo.dev.
3. **Node.js 20+** and **EAS CLI** installed on your computer:
   ```bash
   npm install -g eas-cli
   ```

## Step 1: Set Your Unique Bundle Identifier

Open `app.json` and change `com.yourname.fretlinetuner` under `expo.ios.bundleIdentifier` (and `expo.android.package`) to a unique reverse-domain identifier you own (for example `com.alexsmith.fretlinetuner`).

## Step 2: Log In & Link to EAS

```bash
cd guitar-tuner
npm install
eas login
eas build:configure
```

## Step 3: Build & Test on Your iPhone (TestFlight)

Run a cloud iOS production build (Expo compiles it on macOS in the cloud and manages your Apple certificates & provisioning profiles automatically when you sign in to your Apple ID):

```bash
eas build --platform ios --profile production
```

Once the cloud build finishes (~10–15 minutes), upload it directly to App Store Connect / TestFlight:

```bash
eas submit --platform ios --latest
```

Install Apple's free **TestFlight** app on your iPhone to test the real microphone pitch detection, haptic lock feedback, and reference tones on your physical iPhone before public release.

## Step 4: Submit for Apple App Review

In https://appstoreconnect.apple.com (works in any browser):
1. Open your app (**Fretline Tuner**).
2. Add App Store screenshots (you can take them directly on your iPhone running the TestFlight build!).
3. Fill in description, keywords, support URL, and a simple privacy policy URL (note: **Data Not Collected** — all microphone audio is processed locally on-device and never stored or transmitted).
4. Select the build you uploaded via `eas submit` and click **Add for Review**.

## Helpful App Store Compliance Details Already Configured

- `NSMicrophoneUsageDescription` clearly explains on-device pitch detection.
- `iosBackgroundMode` is explicitly `false` (prevents rejection for unused background audio).
- `ITSAppUsesNonExemptEncryption` is set to `false` (streamlines TestFlight & App Store export compliance).
- `supportsTablet` is `false` so you only need iPhone screenshots for review.
