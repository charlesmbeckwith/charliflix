# Changelog

## 0.3.28

- Added What’s new in Settings and on the desktop version number. Open a themed, scrollable view of the running version and recent feature highlights without leaving the player.
- Bundle release highlights with the app so hosted, desktop and Android editions show notes for their own version without a GitHub request. Back and Escape dismiss the notes before Settings, and opening notes preserves playback.

## 0.3.27

- Simplified the lineup introduction to “The Lineup” and “Pick a channel. Any channel”.
- Generate interface surfaces, borders, text and highlights from each theme's single accent color. The guide, programme cards, scheduled switches, live marker, scrollbars and notifications now follow the selected theme instead of retaining green or blue colors. White uses a neutral palette; older WebViews retain readable neutral fallbacks.
- Kept channel brand colors and warning/error states distinct. Saved theme choices continue to apply immediately without changing playback or saved data.

## 0.3.26

- Expanded Adult Swim Archive into a reviewed original-broadcast catalog, including additional 2002, 2003 and 2004 tapes. Known recreations, pre-Adult-Swim footage and sources without sufficient broadcast provenance are excluded instead of importing future remote additions automatically.
- Preserved each accepted file in full, including commercials, bumps, incomplete episodes and later recorded programming. Precise file durations keep manual seeking and rotation transitions aligned without trimming fractional endpoints.
- Added original-broadcast and known genre labels to block browsing, genre search and descriptions of mixed tapes. The local catalog loads without waiting for Spelunkr's schedule servers; video still plays directly from Internet Archive.

## 0.3.25

- Added an all-user viewing overview to the Umami Access password page, with combined watch time, channel/show rankings, session totals and separate counts for enabled access and recent active viewers. Click a person's name to open their individual stats.
- Added an Adult Swim controls toggle immediately before Fit when the advanced archive setting is enabled and Adult Swim is selected. Collapse or restore the overlay without changing playback, the selected block or the setting. The choice stays on the device, and the toggle stays beside Fit in the responsive More menu.

## 0.3.24

- Added persistent personal profiles for generated access passwords. Hosted favorites, watched episodes and viewing stats follow the person across signed-in browsers; replacing a password keeps the profile, and revocation retains its data.
- Added People and individual viewing stats in Umami Access, including total time, channel/show rankings, recent days and session details. Only the independently authenticated owner can administer access or view other profiles.
- Added an explicit one-time import choice for existing browser data and a profile sync status in Settings. Offline changes retry durably, concurrent devices merge viewing deltas without counting a retry twice, and clearing history/stats prevents older offline changes from restoring cleared data.
- Kept native/local installations and the shared viewing password device-local. Themes, audio, technical feed memory and advanced settings remain device preferences; recent channels and scheduled switches are isolated by personal profile on that browser.

## 0.3.23

- Added individually revocable guest passwords managed through the private Access app on Umami. Charliflix viewing passwords and sessions never grant management privileges.
- Stored only salted password hashes in a bounded persistent server file. Revocation invalidates that guest's existing sessions on the next request, and a hosted session check stops direct archive playback. Normal deployments preserve access records. A separate server-only bearer credential protects management; the existing shared viewing password remains unchanged.
- Moved the hosted player to charliflix.com; www and the previous address redirect to the root domain. Favorites, settings and viewing history remain local to each browser and origin.

## 0.3.22

- Added the separate, persistent **Advanced Adult Swim Playback Controls** setting, off by default. It reveals an archive-only overlay without resizing the video or adding a toolbar row.
- Added searchable block browsing, optional source descriptions/year, full trimmed-block scrubbing, Next block and Return to rotation. Block playback starts at the exact published beginning, keeps its selection on retry, preserves pauses during scrubbing and follows manifest order at the end. Return to rotation rejoins the current scheduled block/position.
- Kept guide scheduling on the rotation; manual-block viewing uses the actual selected title in Stats without guessing individual episodes. Block IDs resolve only against the bounded validated source catalog; query/cursor, origin and sign-in protections remain enforced.

## 0.3.21

- Preserved successful-feed qualification through duplicate media notifications, retried failed saves, and merged/refreshed stored choices across open player contexts. The ten-second advancing-playback requirement remains intact, and buffering breaks qualification even without a time update.
- Kept the archive programme loading message stable through its initial seek, waited for advancing video before dismissing startup loading, and coalesced short rebuffer events. Positioned each archive descriptor once and protected loading/seek transitions from delayed pause events.
- Recovered native fullscreen exits that pause before WebKit updates its presentation flags, and treated the fullscreen-ended notification as authoritative. Explicit app pauses and established native pauses stay paused. Native Pause followed by Done within 500 ms is indistinguishable from an exit-induced pause and follows the bounded recovery heuristic; iPhone device confirmation remains necessary.

## 0.3.20

- Sized the normal stacked portrait video frame at 4:3 instead of stretching it into unused vertical space. The Favorites/Networks scrolling area now receives the remaining height; landscape, Theater, fullscreen and picture-in-picture keep their existing sizing.

## 0.3.19

- Made portrait Favorites and Networks one sequential scroll surface with sticky section headers, reduced lineup spacing, and kept independent panes in landscape.
- Retained the player information strip behind a disabled markup feature flag. Simplified the idle slate to Your next watch, the Watch action, and the channel detail.
- Suppressed native text selection/callouts on favorite long presses and focused the dialog for pointer input while retaining actionable keyboard focus.
- Preserved playing/paused intent across fullscreen transitions without changing source or position. Healthy inline progress retires the bounded recovery guard; explicit pauses remain authoritative.
- Added separate persistent viewing statistics and a Settings → See stats panel with channel/show rankings, playback time, recent days, session details and confirmed clearing. Earlier viewing is not backfilled.
- Added an animated long rounded volume control while dragging or adjusting with keys. Release retracts it; cancel, resize, blur, backgrounding and PiP clean it up. The original slider and audio binding remain in use, with no press-time volume jump and no playback layout reflow.

## 0.3.18

- Reserved enough channel-list height on short portrait phones to read a complete card in each stacked pane. Landscape layout is unchanged.

## 0.3.17

- Moved hosted Sign out to a full-width red-text button at the bottom of Settings, with failures shown in the same dialog.
- Moved Search Channels above the independently scrolling channel lists, and added a persistent UI tweaks setting to place it beside playback status instead.
- Stacked Favorites and Networks at full width on narrow portrait screens. Tightened and top-aligned the player information row, split the Home Screen PiP hint into two lines, and hid unavailable video quality.
- Added Hide controls in Charliflix fullscreen and theater modes. Touch, pointer movement or keyboard/controller input restores controls. Native iPhone video fullscreen keeps its system controls.

## 0.3.16

- Replaced font-dependent 15-second seek symbols with matching SVG circular arrows and vector numerals.
- Made inline playback icon buttons square, standardized glyph sizes, and tightened spacing and vertical padding. Labels remain visible in the More menu.

## 0.3.15

- Added Search Channels with a reviewed English-language catalog across the US, UK, Canada, Australia and New Zealand, typo-tolerant channel/show/episode searches, now-and-next-three-hour matches, Sports only and automatic result pagination. Guide coverage and source availability vary by channel.
- Made Favorites personal and persistent, with seed-once initial channels, result toggles, confirmation on long press, and independent Favorites/Networks scrolling with fixed headings. Favorited networks remain in both sections.
- Added saved successful-feed preferences after ten seconds of advancing video, and Advanced settings for the optional manual feed selector. Automatic feed recovery remains enabled.
- Consolidated Guide into its top button with the guide icon. Moved LIVE/Go Live and quality above video, kept both seek buttons visible, and added responsive More and volume popovers that preserve the full slider whenever it fits.
- Updated dynamic guide/scheduler registries, duplicate channel labels, controller channel cycling and packaging manifests for the expanded catalog. Preserved existing local history, schedules and preferences.

## 0.3.13

- Changed overflowing channel, show, episode and guide text to loop continuously leftward, including the current channel heading. Short titles remain still and reduced-motion users can pan long rows manually.
- Tightened channel card vertical padding, the list gutter and sidebar spacing. Controller focus now follows the card outline without an outside gap.
- Added a remembered Fit toggle that fills any video surface by cropping excess edges, including 4:3 handheld and ultrawide screens. Toggle it off to see the whole image.
- Added 15-second backward/forward buttons and double taps on the left/right half of video. Live HLS retains up to five minutes of available media; seeking respects buffer gaps, browser eviction, first playback after tuning and the current live edge. Switching channels or feeds clears the buffer.
- Rewound archive playback stays in its current recording until its media endpoint; LIVE rejoins the current rotation. Paused seeks remain paused, and shifted playback does not miscredit the current episode as watched.
- Kept custom controls and gestures available in fullscreen and constrained Android controller focus to the fullscreen player. Added real WebView fit-preference, continuous-marquee and focus checks.

## 0.3.12

- Added Android picture-in-picture: playing video can remain visible when pressing Home or switching apps, with a native play/pause action and an optional setting. Fully hidden or dismissed playback still pauses.
- Fixed channel cards expanding over the player or neighboring portrait column. Long channel, show and episode text scrolls inside bounded rows, preserving the normal video surface size.
- Added episode names and season/episode numbers beneath show titles, plus guide details on long press, right-click, I or Shift+F10. Descriptions appear when provided by the guide.
- Added persistent local watched-episode history and badges, manual mark/unmark controls and automatic marks after roughly 80% unique playback coverage. Pauses, seeks and unplayed background time do not count; unidentified archive blocks are not inferred as episodes.
- Added Settings with teal, blue, purple, pink, orange and white accents, the Android PiP preference and confirmed history clearing. History and settings survive normal app updates.
- Added Android emulator PiP lifecycle, storage-recreation and portrait/landscape long-text layout checks, alongside playback/history regressions.

## 0.3.11

- Fixed a slow archive load immediately showing a playback error after video had started. First playback now starts a fresh progress deadline.
- Clear a recoverable archive timeout when video resumes, including recovery without another `playing` event, and restore automatic block transitions.
- Allow archive recordings up to two minutes for initial loading and seeking, and one minute for later buffering or resume. Live-feed fallback timings are unchanged.
- Keep invalid-recording errors visible and ignore late media events while Android playback is suspended.

## 0.3.10

- Added an initial Android ARM64 beta for Android 8 and newer, including Retroid Pocket Nova controls and larger touch targets. The signed APK includes its own local backend and needs no PC or hosted service.
- Added D-pad focus, A to select, B to go back, X to mute, Y for the guide, L1/R1 for channel changes and Start for theater mode. Android pauses playback and browser timers in the background; scheduled switches require the app in the foreground.
- Added Adult Swim Archive from Spelunkr channel 54's public recording list. Charliflix uses its own rotation, with timing different from Spelunkr's player, automatic trim-aware transitions, current titles, roughly 24 hours of guide listings and scheduled switches.
- Added bounded archive metadata parsing and media URL validation, with direct MP4 playback restricted to archive media hosts. Existing HLS feed choices and fallback remain available for live channels.
- Added repeatable Android signing, APK audits and an Android 13 emulator smoke-test workflow. Android updates use manual APK replacement with the same signing key. Retroid Nova device acceptance remains outstanding.

## 0.3.7

- Added CDNLiveTV as a third feed for ABC, CBS, NBC and FOX, using exact matches from its documented public free catalog.
- Kept the extra feed specific to those four networks; unmatched cable, CW and similarly named news/sports channels are not substituted.
- Added bounded literal-data parsing, exact public player/media routes, channel matching, redirect/DNS guards and isolated resource caches for the new provider.
- Limited automatic fallback startup to 15 seconds per source while retaining 35 seconds for a manual attempt, normal playback recovery and saved manual choices.
- Checked the original site's three extra player slots across all ten channels and documented the unavailable, verification-gated and stale results.

## 0.3.6

- Restored Cartoon Network Player 2 by saving its verified alternate address, avoiding a wrapper that now redirects to the provider's new website.
- Saved the verified alternate addresses for ABC, CBS, FOX and CW, and updated the fallback wrapper resolver to the current site.
- Restored Player 1 for the provider's newly observed edge while retaining exact-origin, redirect, DNS and token restrictions.
- Made automatic fallback explicit: the player names the failed feed and the next attempt, and an exhausted error lists the actual attempt order. Saved manual feed preferences remain unchanged.
- Added regressions for manual Cartoon Network Player 2 selection, fallback history, provider migration and authorization security.

## 0.3.5

- Added a channel guide with local times, current-show labels, and click-to-watch for airing programs.
- Added saved scheduled channel switches from upcoming shows, with cancellation and explicit conflict replacement. Charliflix must remain open; late starts beyond five minutes and ended shows are skipped.
- Added **G** to toggle the guide and **M** to toggle mute. Escape closes the guide before leaving theater mode.
- Added bounded, anonymous EPGTalk listing requests with caching and recovery. The five cable channels use Eastern reference schedules; unidentified network affiliates are explicitly unmatched.
- Kept the guide timeline and scheduled-switch list independently scrollable across narrow and short windows.

## 0.3.4

- Kept the player inside the app window instead of extending the page to fit the channel list.
- Added independent channel scrolling with keyboard access.
- Made the video area, spacing and controls adapt to the available window size while preserving video proportions.
- Added a bounded layout for narrow and short windows, with reachable controls and window-filling theater mode.

## 0.3.3

- Fixed Windows update connections by declaring the executable's .NET Framework 4.8 target, allowing the operating system's modern TLS defaults.
- Added native-process and installed-package checks for the target framework and update transport defaults.
- Windows versions 0.3.0 through 0.3.2 need this installer once because their update connection cannot download the repair. This version also includes the 0.3.2 playback repairs.

## 0.3.2

- Restored Player 1 after its provider introduced short-lived playlist tokens, including renewal during playback and one retry for an expired token.
- Restored Player 2 after its provider moved to a new embed domain.
- Kept playback tokens in memory and restricted their requests to the resolved provider edge.
- Added regression coverage for renewal, concurrent requests, response bounds and provider redirects.

## 0.3.1

- Fixed Windows startup when an older player or another application occupies the local player port.
- Remembered the desktop player's selected local port to keep its settings available across restarts.
- Preserved specific startup errors instead of replacing them with a generic failure message.
- Added an installed-package check that starts the backend, loads the player assets and verifies cleanup while another player remains open.

## 0.3.0

- Added a Windows installer with automatic update checks and background downloads from GitHub Releases.
- Added an explicit Restart to update action, so a download does not interrupt playback.
- Kept managed Windows settings outside versioned application folders.
- Added automatic Mac release notifications; installation remains manual until Apple signing is configured.
- Prevented a new Windows version from reusing an older or different installation's local server.

## 0.2.0

- Added independent Player 1 and Player 2 feed choices, remembered per channel.
- Added bounded fallback when a feed fails or stops delivering video.
- Added a version display and an explicit GitHub release update check.
- Added a portable Windows package with Node included and an Apple Silicon Mac package.
- Added repeatable release builds, checksums and GitHub Actions automation.

Channel availability still depends on the upstream providers. A software update cannot restore a stream that its provider has removed.
