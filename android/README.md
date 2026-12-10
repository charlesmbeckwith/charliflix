# Charliflix for Android

The initial Android release is an **ARM64 beta**, intended to include the Retroid Pocket Nova. It requires Android 8/API 26 or newer and uses Android System WebView for the interface and video. The APK bundles the existing player, stream adapters and a local Node backend; it does not require a PC, Termux, a server account or a paid service.

Actual launch, sound, playback and controller behavior on the Nova still need device verification. The APK's build and emulator checks do not establish that acceptance.

## Install and update

1. On the Nova, open [Charliflix Releases](https://github.com/charlesmbeckwith/charliflix/releases/latest) and download **Charliflix-v0.3.25-Android-arm64.apk**.
2. Open the downloaded APK. If Android asks, allow this browser or file manager to install the downloaded app, then approve installation.
3. Open **Charliflix** from the launcher and choose a channel.

For future versions, use **Check for updates** in Charliflix, download the release's **Android-arm64.apk**, and install it over the existing app. **Do not uninstall first**; an update with the same package ID and signing key preserves app settings and scheduled switches. Android asks you to approve installation. This beta does not silently install updates or use a background updater service.

## Controls and background behavior

| Nova control | Action |
| --- | --- |
| D-pad | Move focus between channels and controls |
| A | Select the focused button or link |
| B | Leave fullscreen, close the guide, leave theater, then leave the app |
| X | Toggle mute |
| Y | Open or close the guide |
| L1 / R1 | Previous / next channel, while the guide is closed |
| Start | Toggle theater mode |

Touch controls remain available. Portrait uses one scroll surface with Favorites followed by Networks and sticky section headers; landscape keeps independent list scrolling. Search Channels adds or removes favorites without starting playback; hold a favorite to confirm removal. Favorites, Advanced settings and remembered working feeds survive normal updates. Manual feed selection is off by default in Settings → Advanced settings. Seek buttons stay visible; PiP, Fit and then Theater move into More as space requires. The full volume slider remains inline whenever it fits, with a volume popover only on narrower surfaces. Adjusting the slider expands a long rounded volume control until release. Settings → See stats keeps playback-time rankings and session details in separate device-local storage across normal updates.

While video plays, pressing Home or switching apps opens Android's floating picture-in-picture player on supported devices. PiP starts enabled; Settings can disable it, and Android's app permissions must allow PiP. The floating player has a play/pause action. Returning to Charliflix restores the ordinary layout without overwriting the saved theater setting.

Closing PiP, or fully backgrounding without it, pauses playback and browser timers. **Keep Charliflix visible in the app or its PiP window for scheduled channel changes.** It does not wake the device or start itself. On returning after suspension, tap Play; an expired archive block resumes at the current rotation rather than replaying the missed block. The existing five-minute late-start rule applies to scheduled switches after resuming.

Settings includes six saved accent colors and watched-history management. Identified episodes can be marked watched from guide details (long press), and roughly 80% unique playback coverage marks them automatically. History stays in this app's WebView storage across normal APK updates with the same package and signer. Install over the existing app; uninstalling or clearing app data removes history and preferences. Reference guide listings may differ from the feed; unidentified archive blocks are not treated as individual episodes.

Adult Swim Archive uses a [reviewed catalog of original broadcast recordings](../docs/adult-swim-recordings.md) and **Charliflix's own rotation**. Accepted tapes remain intact, with commercials and later recorded programming; recreations and insufficiently evidenced sources are excluded. Current titles, approximately 24 hours of archive listings and scheduled switches describe this rotation, not the original broadcast schedule or Spelunkr's timing. Source availability and technical checks are not rights clearance.

## Runtime and application boundaries

The native shell is a Java Activity with Android WebView and a small JNI bridge. It embeds [fogtape/nodejs-mobile](https://github.com/fogtape/nodejs-mobile), pinned to **24.22.1-0**, based on Node 24.22.1. This maintained mobile fork is an upstream prerelease, so the first Android distribution remains a beta. The runtime archive and Gradle distribution are pinned by SHA-256 in `build.py`.

The backend binds to loopback inside the app. The shell permits the local player, bounded archive MP4 playback and approved attribution/release links; provider advertising pages are not embedded. The APK requests Internet access. It does not install a background service. Android permits cleartext only for the local player connection; upstream sources use HTTPS. Dependency licenses are included in the APK assets.

## Build from source

Use a full **JDK 17**, Python 3, Node 22 or newer for the build tools, and an Android SDK exposed through `ANDROID_HOME` (or the supported `ANDROID_SDK_ROOT` fallback). The release workflow uses Ubuntu 24.04. Required SDK components are:

- Platform and build tools **35 / 35.0.0**; the app targets API 35 and has minimum API 26.
- NDK **28.0.13004108**.
- CMake **3.22.1**.
- For CI smoke tests: Android emulator and `system-images;android-33;google_apis;x86_64`.

The build helper downloads SHA-256-checked Node mobile and Gradle **8.11.1** archives with `--fetch`. Android Gradle Plugin is pinned in `build.gradle`. Install the listed SDK components and accept their licenses before building.

From the repository root:

```sh
npm ci
npm test
python3 android/build.py --fetch
python3 android/audit.py
```

A release build requires the retained Charliflix signing key through these environment variables. Supply their values through the local secret mechanism, without placing passwords in source or command examples.

| Variable | Purpose |
| --- | --- |
| `CHARLIFLIX_ANDROID_KEYSTORE` | Absolute path to the retained local keystore |
| `CHARLIFLIX_ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `CHARLIFLIX_ANDROID_KEY_ALIAS` | Signing key alias |
| `CHARLIFLIX_ANDROID_KEY_PASSWORD` | Signing key password |

The owner's local signing material is kept under ignored `android/.signing/`. Keep a secure backup of both the key and its credentials. Release CI receives the same key through the encrypted `CHARLIFLIX_ANDROID_KEYSTORE_BASE64` secret plus the three credential secrets above; that base64 secret is not needed for an ordinary local build. Never publish the private key, generated payload directories or signing credentials.

The version comes from the root `package.json`; generated `version.properties` maps `X.Y.Z` to Android version code `X * 1000000 + Y * 1000 + Z`. Outputs are under `dist/`:

- `Charliflix-vX.Y.Z-Android-arm64.apk`
- `Charliflix-vX.Y.Z-Android-arm64.verification.json`
- `Charliflix-vX.Y.Z-Android-arm64.apk.sha256`

The audit checks the signature, non-debuggable package identity, ARM64 native payload, 16 KiB ZIP alignment and hashes of embedded player files. The [release workflow](../.github/workflows/release.yml) includes these assets and combines checksums into `SHA256SUMS` after all platform jobs pass.

For development without the release signer:

```sh
python3 android/build.py --fetch --debug
```

This creates the separate `com.charliflix.player.debug` app. Never distribute it as the normal release or use its certificate for release updates. `--abi x86_64 --debug` builds the separate emulator test edition; it is not the Nova APK.

## Verification limits

The [Android workflow](../.github/workflows/android.yml) is configured to build and lint the signed ARM64 APK, audit its contents, and run an x86-64 debug edition in an Android 13 emulator. Tests check native Node startup, local HTTP assets, WebView loading, navigation policy, activity recreation, PiP lifecycle and long-text bounds in landscape and portrait. Screenshots and layout JSON are uploaded as CI evidence. A successful workflow is recorded in the release verification JSON; inspect that result before claiming a particular release passed. The PiP lifecycle test uses a controlled eligibility fixture, not an actual TV feed.

The emulator check does not test actual ARM64 Nova playback, physical buttons, audio output or sustained streaming. Those remain device checks. Independent archive media inspection verified H.264 video with AAC audio; feed availability can still change after a release.

Fit fills the viewing area by cropping excess edges and remembers your preference. Double tap the left/right video halves to seek backward/forward by up to 15 seconds. Up to five minutes of live media can remain available, bounded by the actual retained buffer and the first playback position after tuning. Channel/feed changes clear it. LIVE returns to the current position. Continuous marquee text moves left and repeats within its row; reduced-motion disables animation.
