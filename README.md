# Charliflix

A TV player for Windows, Apple Silicon Mac and Android, with its own playback controls, feed choices and window-filling theater mode. The player resolves media locally instead of loading third-party advertising pages or player scripts. Commercials encoded in a broadcast or archive recording remain.

For a web deployment behind HTTPS, see [hosted player setup](docs/hosting.md).
Hosted personal passwords sync Favorites, watched history and viewing stats across devices. Manage people, replace or revoke passwords, and view individual or combined stats in the private Umami Access app. Click a person's name on its password access page for individual stats; the overview shows all-user totals and recent activity. Desktop, Android and the shared viewing password keep local playback and data.

## Download

Get a package from [GitHub Releases](https://github.com/charlesmbeckwith/charliflix/releases/latest).

- **Windows x64:** use **Charliflix-Setup.exe** for automatic updates. Node is included; the installer checks the .NET Framework 4.8 and Microsoft WebView2 requirements. The portable ZIP remains available for manual installations.
- **Apple Silicon Mac:** requires an M1 or newer Mac and macOS 13 or newer. Unzip and move `Charliflix.app` to Applications. The app includes its own runtime. This personal test build is ad-hoc signed and unnotarized; actual Mac launch and playback still need verification, and macOS may block it.
- **Android ARM64 — beta:** install the latest **Android-arm64.apk** release asset on Android 8 or newer, including the Retroid Pocket Nova. The APK includes the player and local backend; no PC, server account or additional service is needed. It uses the device's Android System WebView. New PiP and layout behavior still need Nova device confirmation. See [Android installation and build notes](android/README.md).

The apps do not install a background service or add a login startup entry. The Windows installer creates the normal application shortcuts; the Android APK adds a normal launcher app.

## Watching

Choose a channel from **Favorites** or **Networks**. Favorites starts with Cartoon Network, Adult Swim Archive, Comedy Central, FX, FXX and AMC; **Search Channels** opens the larger English-language catalog from the US, UK, Canada, Australia and New Zealand. Type a channel, show, episode, sport or team name and optionally turn on **Sports only**. Programme matches include now and the next three hours where a verified guide mapping exists. More results load near the bottom. Tapping a search result adds or removes a favorite without changing the current video. Hold a favorite to confirm removal; network channels remain in both lists when favorited. In portrait, Favorites and Networks follow each other in one scrolling surface with sticky section headings. Landscape keeps independent list scrolling. Search Channels stays above both lists; Settings → UI tweaks can move it beside playback status. Portrait sections use their full available width. Hosted Sign out is at the bottom of Settings.

The player tries another available feed when a connection fails or video stalls, with a finite retry limit. After ten seconds of advancing playback it remembers the working feed for that channel and tries it first next time. **Settings → Advanced settings** exposes the manual Feed selector, useful when a feed has video but no sound. Manual selection applies immediately; automatic fallback continues with Advanced settings off. Existing channels keep their original feed choices; additional catalog channels use their verified provider entry. Working-feed memory and preferences remain device-local. Favorites, watched history and stats sync when using a generated personal password on the hosted web app; native/local apps and the shared viewing password keep local data. Updates preserve saved data.

**Guide** beside Settings includes the grid icon; **G** opens it and **M** toggles mute. LIVE/Go Live and video quality sit above the video. The seek buttons stay visible. On narrow screens PiP and Fit move into **More**, followed by Theater if needed. The full volume slider stays visible whenever it fits; only when it cannot fit does the volume icon open a popover with Mute and the slider. While you drag or use volume keys on the slider, it smoothly expands into a long rounded control, then retracts on release. Expansion preserves the video and toolbar geometry, retains the initial volume until you move, and respects reduced-motion settings.

Use **Fit** to fill the viewing rectangle, cropping the excess at either side or at the top and bottom as needed. Toggle it off to show the entire picture. This choice is remembered and works with normal, theater and fullscreen viewing; Android PiP keeps the full picture.

Double tap the **left half** of video to go back 15 seconds or the **right half** to advance up to 15 seconds, stopping at live. Mouse double clicks and the backward/forward buttons do the same. Live HLS retains up to **five minutes** of video, subject to the device's actual buffer and memory limits. You cannot seek before the first playback position after tuning; browser eviction, missing segments and source changes can shorten the available window. Channel/feed changes and app restarts discard it. Native HLS uses its available seekable window. This is temporary playback memory, not a recording saved to disk. **LIVE** rejoins the current broadcast position. Archive rewind is limited to the current recording and the same five-minute/session bounds; delayed archives continue to the recording's endpoint before joining the current rotation.

Live-feed manual attempts have up to 35 seconds to start. Automatic fallback attempts have 15 seconds each, so adding sources does not add another 35-second wait for every failed option. Archive recordings allow up to two minutes for the initial load and seek, then one minute without video progress before showing an error. If an archive recovers, its error clears automatically. Only the selected source is loaded.

**Theater** fills the app window. Press **T** to toggle it or **Escape** to leave. **M** toggles mute. Fullscreen fills the monitor. In Charliflix fullscreen and Theater, **Hide controls** dismisses the overlay immediately; touch, move the pointer or use the keyboard/controller to bring it back. Native iPhone fullscreen uses iOS controls. Fullscreen exit preserves the current playing/paused state and keeps the loaded feed and position. Browser-blocked recovery leaves Play available. Native iOS pause/exit events can be ambiguous, so actual iPhone behavior still needs device confirmation. Volume, mute and theater settings survive feed changes.

**Viewing stats:** Settings → **See stats** shows total playback time, most watched channels and guide-identified shows, recent viewing days, session counts, average/longest session and unique channels. Collection begins with this update; earlier viewing is not reconstructed from watched-episode marks. Pauses, buffering, seek jumps and gaps over five seconds do not earn time. A session means continuous measured playback on the same channel/source generation; replaying buffered content counts as additional time. Show credit is conservative when listings or playback-time mapping are unavailable. Stats have their own confirmed clear action and survive updates. Hosted personal-password stats follow the same profile across devices; the owner can view each person’s stats in Umami Access. Local/native and shared-password stats stay on each device. Daily details retain up to 730 calendar days; channel/show details are bounded while lifetime totals remain.

The player information strip below the toolbar is retained but hidden by default behind the `data-player-info="false"` flag on `public/index.html`. Set it to `true` in a development build to show its centered channel/status information and PiP hint again.

**Web picture-in-picture:** start a channel, then use **Picture-in-picture** beside Fullscreen or in **More** to watch in a floating video window where the browser supports it. On iPhone, use a regular Safari tab. Home Screen web apps and embedded browsers can block PiP even when Safari supports it; the player checks the loaded video's actual capability. Safari's native video fullscreen may also offer its own PiP control. Automatic entry when switching apps is controlled by iOS. Actual iPhone floating-window/background behavior still needs device confirmation.

The player fits the available window space while keeping the video's proportions. The channel area scrolls while keeping the video and controls in place: one sequential surface in portrait, independent panes in landscape. In narrow windows the lineup moves below the player and keeps its own scroll area.

The initial lineup includes Cartoon Network, Comedy Central, FX, FXX, AMC, Adult Swim Archive and generic ABC, CBS, NBC, FOX and CW feeds. Network feeds are not guaranteed to be your local affiliates. PBS is currently disabled.

**Adult Swim Archive** uses a [reviewed catalog of original broadcast recordings](docs/adult-swim-recordings.md) hosted on Internet Archive, including tapes discovered through Spelunkr and additional collections. Modern recreations and sources without sufficient off-air provenance are excluded. Accepted tapes play in full: commercials, bumps, incomplete episodes and later recorded programming remain. The browser labels known genres and years; search can match either. Descriptions identify mixed or multi-night tapes, with unknown details left unclassified. Originality is based on uploader evidence, not independent authentication of every recording.

Charliflix runs its **own rotation**, not the original broadcast schedule or Spelunkr's timing. It seeks to the current position and changes to the next recording automatically. Roughly 24 hours of archive listings appear in the guide. **LIVE** returns to the current rotation position. **Advanced Adult Swim Playback Controls → Browse blocks** opens the full recordings from their beginnings. Public availability and source credit do not establish redistribution rights or legal clearance.

**Settings → Advanced Adult Swim Playback Controls** is a separate option, off by default. Enable it to show an archive-only overlay with a full-block scrubber, **Browse blocks**, **Next block**, and **Return to rotation**. Browse searches titles, years and available descriptions; choosing a block starts at its published beginning. Scrubbing the current rotation detaches that loaded block without reloading, and preserves whether playback was paused. Selected blocks play in manifest order at their end, and retry keeps the selected block. **Return to rotation** rejoins whatever block and position Charliflix would play for a fresh channel join at that moment. New channel/guide tunes also use the rotation. A toolbar button immediately before Fit collapses or restores the archive overlay while leaving the advanced setting enabled. It appears only for Adult Swim, keeps the chosen block and playback state, and remembers its visibility on this device; on narrow screens it stays beside Fit in More. Turning the setting off hides its controls without interrupting playback. Manual viewing uses the selected block title in Stats and does not invent individual episode history. Settings stay on this device across normal updates. Native iPhone video fullscreen uses Apple's controls; leave fullscreen to open the block browser.

On Android, touch controls and channel scrolling work alongside the Nova's controller: **D-pad** moves focus, **A** selects, **B** goes back, **X** mutes, **Y** opens the guide, **L1/R1** change channel and **Start** toggles theater mode. Back leaves fullscreen, episode details, settings, the guide or theater before leaving the app. While video is playing, press Home or switch apps to keep watching in Android's floating **picture-in-picture** window. It is enabled by default in Settings and requires the device's PiP permission. Closing the floating player, or backgrounding without PiP, pauses playback and browser timers; tap Play after returning.

Open **Settings** for six saved accent colors: teal, blue, purple, pink, orange and white. Channel cards stay within the lineup column. Overflowing channel, show and episode labels scroll inside their text row; reduced-motion users can pan overflowing text manually.

### Guide and scheduled switches

Press **G** or choose **Guide** to open the program guide. Click a show airing now to tune immediately. Click an upcoming show to save an automatic channel change; click it again or use **Cancel switch** to remove it. If two shows start at the same time, the guide asks which switch to keep. **Escape** closes the guide before leaving theater mode.

Scheduled switches are saved on this device. **Keep Charliflix open** for a switch to run: desktop apps can be minimized, while **Android must remain visible in the app or its floating PiP window** because its playback and browser timers pause when fully backgrounded. The app does not start itself, wake a sleeping device or install a background scheduler. On wake or reopening, a start missed by up to five minutes can run while that show is still airing; older or ended shows are skipped. Scheduling requires app storage and a current WebView or browser with Web Locks support.

Episode names and season/episode numbers appear beneath show titles when supplied by the guide. **Long press** a guide episode, right-click it, or focus it and press **I** or **Shift+F10** to open details. Descriptions appear when supplied; the current source does not always provide them. Details also allow marking an identified episode watched or unwatched.

Watched episodes show **✓ Watched** in the lineup and guide. The player automatically marks an identified episode after roughly 80% of its listed runtime has played, counting unique portions rather than adding repeated viewing of the same portion. Pauses, seeks, buffering and unplayed background time earn no credit. This uses the guide's reference schedule, which can differ from the actual feed. Unidentified archive blocks are not guessed to be individual episodes. Hosted personal passwords sync watched history; Settings can explicitly clear it across the profile’s devices. Native/local and shared-password history stays on this device. Theme choices remain device-local. Existing browser favorites, history and stats are imported only when you explicitly choose; the original local data is preserved.

Live-feed listings come from [EPGTalk's public JSON guide](https://epgtalk.com/api.html), with a rolling window of roughly ten hours ahead. Adult Swim Archive listings describe Charliflix's own rotation. Times display in your local time zone. Current titles appear beneath the channel names and refresh automatically. The five cable channels use **Eastern reference schedules**, which may differ from the actual feed. ABC, CBS, NBC, FOX and CW are marked **Guide not matched** because these feeds do not identify their affiliates. No local-affiliate schedule is guessed.

The app refreshes listings every 30 minutes and keeps a covered last-good guide in memory when the source is temporarily unavailable. Schedules already saved on this device continue to work without a guide connection. Guide requests are anonymous and send no watch queue or playback history to EPGTalk.

**Availability:** third-party feeds can lose sound, stall or disappear, and multiple player choices can fail together. The original site has seven player buttons. Players 1, 3 and 7 share a source; Player 2 uses an independent provider. The remaining slots use different embedded providers depending on the channel. An October 28, 2026 check covered those three slots across all ten channels; errors, interactive verification or stale content prevented additional working sources from those slots. See the [channel-by-channel findings](docs/feed-availability.md).

CDNLiveTV supplies the expanded [reviewed catalog](docs/catalog.md), including the existing generic ABC/CBS/NBC/FOX alternatives. The app reads each selected public player's literal data without loading its page or scripts into the interface. Generic affiliates remain unidentified, so their listings stay unmatched; new catalog channels receive guide listings only through explicit mappings.

Version 0.3.6 follows the original site's move from dlive.sx to thedaddy.pk, saves verified alternate addresses, and recognizes the primary provider's newly observed edge. An update check can install an adapter repair, but availability still depends on the provider.

## Updates

**Windows installer:** the app checks automatically after startup and every four hours while open. It downloads an available update while you keep watching, then offers **Restart to update**. Installation happens only when you choose that action. Use **Check for updates** to check sooner. Settings and runtime data stay outside the versioned installation, under your local application data folder.

**One-time repair for Windows 0.3.0–0.3.2:** install **0.3.3 or newer** from a fresh download of Charliflix-Setup.exe. Those versions had an update connection bug and cannot download this repair through the app. Close Charliflix before running the fresh installer; reopening an older Setup saved in Downloads installs that older version.

If you have version 0.2.0 or an older portable copy, install the new Setup once to get this update system. The old portable folder is left intact. Portable ZIPs and browser sessions continue to use manual download links; they never replace the developer checkout automatically.

**Mac:** the app checks automatically and notifies you about new releases. Download the Mac ZIP, close the app and replace the whole `Charliflix.app`; preferences are kept separately. Automatic installation is not enabled in this ad-hoc build. It needs a Developer ID signed distribution, which requires an [Apple Developer Program membership](https://developer.apple.com/programs/whats-included/).

**Android:** choose **Check for updates**, open the release and download its **Android-arm64.apk**. Install it over the existing Charliflix app to preserve settings and scheduled switches; do not uninstall first. Android asks you to approve installation. Release APKs use the retained Charliflix signing key, so later releases can update the same app. Installation is manual in this beta; GitHub Releases hosts the APK without a paid update service.

Update checks use this public GitHub repository and send no account token or playback history. See [the changelog](CHANGELOG.md) for release changes.

## Run from source

Requires Node.js 22 or newer.

```sh
npm ci
npm test
npm start
```

Open `http://127.0.0.1:8767`. The server binds to loopback and accepts only local requests. On Windows, `Start-Channel-Room.cmd` and `Stop-Channel-Room.cmd` manage a verified local server; closing a browser tab alone leaves it running.

See [Windows packaging](desktop/README.md), [Mac packaging](mac/README.md), [Android packaging](android/README.md) and [release instructions](RELEASING.md). Runtime binaries, profiles, signing keys, build caches and diagnostic media are excluded from source control. Dependencies retain their own licenses in the release packages.

See [planned features](docs/roadmap.md) and [catalog metadata coverage](docs/catalog.md).
