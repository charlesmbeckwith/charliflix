# Charliflix for Apple TV

Native tvOS prototype using SwiftUI, AVKit and the existing HTTPS service at `https://charliflix.com`. It does not run a local Node server or embed the website. Requires tvOS 17 or newer. This is separate from the published desktop and Android packages.

## Included

- Access-password sign-in, restored with a device-only Keychain session. The password itself is not saved.
- Favorites and Networks, channel/show search, Sports filter, paginated results and guide details.
- Personal-password Favorites sync with the hosted profile; shared-password Favorites stay on this TV.
- Native Apple TV playback controls, captions/audio tracks where available, fullscreen and Fit/Fill, with one player across presentations.
- Finite feed fallback and device-local memory of a feed after ten seconds of advancing playback.
- Adult Swim Archive rotation and optional advanced block browsing, next block and return to rotation.
- A read-only view of existing personal-profile statistics. **Apple TV viewing time and watched episodes are not recorded in this prototype.**

Source availability and codec support still depend on the feed. Simulator launch checks do not establish working live playback, physical Siri Remote behavior, Picture in Picture or fullscreen state preservation on an Apple TV. Those need device testing.

## Build and run

On a Mac with a current Xcode and an installed tvOS platform:

```sh
python3 tvos/generate_project.py --check
swift test --package-path tvos
open tvos/Charliflix.xcodeproj
```

Choose the **CharliflixTV** scheme and an Apple TV simulator, then Run. To install on a physical Apple TV, select your Apple developer Team under Signing & Capabilities, pair the TV in Xcode, select it as the destination and Run. Bundle identifier: `com.charliflix.tvOS`. Signing, device provisioning and TestFlight distribution have not been configured in this repository.

The **Apple TV** GitHub Actions workflow builds an unsigned simulator app, runs mocked API tests and captures the login screen and an offline channel-browser preview. Its `Apple-TV-Simulator` artifact includes screenshots, logs, a verification receipt and a simulator `.app` ZIP. **That ZIP cannot be installed on a physical Apple TV.** The DEBUG-only `--tvos-ui-smoke` and `--tvos-ui-smoke-home` launch arguments use empty in-memory sign-in storage and make no service requests; the home preview uses fictional channels and disables playback.

The generated Xcode project is committed. After adding/removing Swift files or changing the root package version, regenerate it with:

```sh
python3 tvos/generate_project.py
python3 -m unittest discover -s tvos -p 'test_*.py' -v
```

No production password, Apple signing secret or live media is needed for CI. The prototype does not change the hosted backend or deploy the web app.

## Storage and access

The existing service remains the authority for personal Favorites. Small session and sync-sequence records use Keychain; retry bodies use a bounded cache that tvOS can purge. Full profile snapshots stay in memory. Updates signed as the same app can retain Keychain and preferences; uninstalling, device resets or signing-identity changes can remove or make local data inaccessible. Personal Favorites can be fetched again after sign-in.

Requests and cookies are limited to the configured HTTPS service origin. Archive media receives no Charliflix session cookie. Sign-out stops the player and clears the session. While active, the app checks access periodically and stops playback when access is rejected; revocation is not an instantaneous push signal. The client contains no owner or access-management credential.

Native history/stats collection, artwork, device testing and distribution are follow-up work. The existing web, desktop and Android clients keep their current behavior.
