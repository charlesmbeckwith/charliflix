# Channel catalog and metadata

The searchable catalog merges the existing seed lineup with reviewed English-language entries from the US, UK, Canada, Australia and New Zealand. A versioned manifest keeps application channel IDs stable and binds them to provider identities. Catalog listings describe offered channels; they are not a guarantee that every source is currently playable. Searching does not fetch hundreds of player pages or open media connections.

The [CDNLiveTV public catalog](https://api.cdnlivetv.tv/api/v1/channels/?user=cdnlivetv&plan=free) is refreshed at most every six hours, with a bundled reviewed snapshot available when the upstream source fails. New providers and channel bindings require review; clients cannot supply arbitrary stream URLs. The pre-existing numeric channel IDs and legacy channel-list API are retained.

[EPGTalk](https://epgtalk.com/api.html) provides programme titles, some episode subtitles and episode numbers, and coarse sports/movie/news/kids types. Charliflix caches listings for 30 minutes and matches channels through explicit guide identities. Search matches currently airing programmes and programmes starting within the next three hours, displaying local start times. Generic network feeds without a known affiliate, feed/time-zone variants without an explicit mapping, and channels with no listings remain searchable by channel name. Missing guide coverage does not mean a stream is unavailable.

Sport, league and team names can be found when they occur in mapped listing text or reviewed channel aliases. Sports only includes dedicated sports channels and channels with identified sporting events in the search window. Complete team-to-broadcast discovery is not promised: public event metadata frequently lacks usable playback-channel links.

## Genre feasibility

The current guide has coarse programme types, but no reliable comedy/drama/horror genre taxonomy. Detailed genres would require another metadata source, title/episode matching and treatment of ambiguous programmes. This release does not add genre enrichment or send viewing history to a metadata service.

## Local persistence

Favorites, Advanced settings and remembered successful feeds use versioned local storage. The initial Favorites seed is written only when the setting is absent, so an intentionally empty list stays empty. Temporary catalog outages do not erase saved IDs. Watched history, scheduled switches, themes and audio retain their existing keys. A normal Android update must retain the package identity and signing certificate and increase the version code so updated embedded player files are extracted.

Browser and Home Screen storage may be separate. Generated personal passwords synchronize hosted Favorites, watched history and viewing stats through a persistent profile; the shared viewing password and native/local apps remain local. Themes, audio, advanced settings and remembered feeds remain device preferences. See [hosting](hosting.md) for profile setup and the [roadmap](roadmap.md) for named lists and native sign-in.
