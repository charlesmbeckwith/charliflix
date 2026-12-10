# Adult Swim original broadcast recordings

The [reviewed catalog](../config/adult-swim-recordings.json) selects original-era broadcast tapes rather than modern recreations, newly assembled episode marathons or bootleg mixes. Sources are reviewed before being added; future upstream additions do not automatically qualify as original broadcasts.

Each selected video plays from its beginning through its full recorded duration. Charliflix does not cut commercials, bumps, partial episodes, tape defects or programming from other networks that remains on the tape. A recording can be an original broadcast capture without containing one complete, uninterrupted Adult Swim night.

The December 9 review contains **58 whole-file selections from 39 Internet Archive items**, totaling **183:07:06.570**. This combines 55 eligible recordings from the existing Spelunkr selection with the three reviewed sources below. Nine other upstream file selections were excluded or held for the reasons recorded below. These are selected-file counts, not counts of independently authenticated nights or individual episodes.

## Newly reviewed source selections, December 9, 2026

| Recording | Full selected-file duration | Uploader-described contents |
| --- | --- | --- |
| [November 3, 2002](https://archive.org/details/adult-swim-recording-november-3rd-2002) | 4:17:47.370 | Adult Swim comedy with commercials, followed by O Canada and Boomerang/Merrie Melodies. |
| [January-February 2003 VHS tape](https://archive.org/details/6-hours-of-adult-swim-jan-feb-2003) | 6:13:03.250 | Uncut thrift-store VHS capture, apparently spanning four nights. Exact nights and lineup remain unverified. |
| [2004 TV tape with April Fools broadcast](https://archive.org/details/2004-adult-swim-april-fools-prank-roughly-2-hours-of-origional-block_202610) | 8:38:14.160 | Mixed television tape with original commercials. The uploader places roughly two hours of the prank broadcast at 5:18:18; the rest of the tape is also retained. |

These are whole-file source selections, not episode-level programme guides or a claim that every upload contains previously unseen footage. Dates and contents come from uploader descriptions and titles. No episode boundaries, schedule timestamps or missing descriptions are invented.

The November 3 source has the same precise duration and a similar programme tail to the older generic [AS 2002 WOC upload](https://archive.org/details/2022-04-24-23-12-29). Their file hashes and encode sizes differ. Treat them as a probable recording duplicate pending visual comparison, rather than counting both as distinct broadcast nights.

## Excluded and held source selections

| Source | Review decision |
| --- | --- |
| [Winter 2001 late-night Cartoon Network](https://archive.org/details/2001-winter-late-night-cartoon-network.-converted_202210) | The uploader dates the tape to January/February 2001, before Adult Swim launched. It is an original Cartoon Network tape outside this channel's scope. |
| [August 11, 2013](https://archive.org/details/august-11-2013-c) | The uploader explicitly describes assembling episodes, advertisements and bumps later and replacing missing material. Excluded as a recreation. |
| [Smoke's tape 1113](https://archive.org/details/SmokesVHSTape1113) | The selected whole file mixes On-Demand, broadcast material and a bootleg film. Excluded because the entire file does not meet the original-broadcast-only policy. |
| [Generic AS 2002 WOC tape](https://archive.org/details/2022-04-24-23-12-29) | Held as the probable duplicate of the more descriptive November 3 source noted above. |
| [June 16, 2008 block](https://archive.org/details/adult-swim-block-june-16-2008_202610) | An episode list is supplied, but the description does not establish an off-air recording or tape provenance. Held for review. |
| [November 4, 2001 WOC](https://archive.org/details/adult-swim-woc-november-4th-2001) | The title says WOC, but the description gives no recording provenance. Held for review. |
| [Toonami + Adult Swim, January 2008](https://archive.org/details/toonami-adult-swim-2008.01.05-06) | The uploader is unsure of the original owner and supplies no recording provenance beyond a WOC title. Held for review. |
| [Old AS Broadcasts](https://archive.org/details/zzAdultSwimBroadcasts), two selected files | The collection credits previous uploaders without source provenance for the individual recordings. Both selected files are held for file-level review. |

Held recordings can be reconsidered when stronger source evidence is available. The catalog does not infer original-broadcast status from a plausible programme lineup alone.

## Provenance and technical checks

Each entry stores its Internet Archive identifier, exact MP4 filename, full duration in integer milliseconds, original item URL, review date and the evidence supporting its original-broadcast classification. A video tagged `original-broadcast` has a source description identifying an off-air tape or original recording, including credited recording collections; this is an uploader claim, not independent authentication of the entire recording. Unknown genres remain unset, and multi-year tapes have no single guessed year. `mixed` identifies known combinations of content rather than guessing a show's genre.

Only one MP4 is selected per recording. Where Internet Archive lists both an original container and a browser-oriented H.264 derivative, the catalog chooses one playback copy instead of listing the same tape twice. `durationMs` describes that selected file precisely; no start/end edit is applied.

For the three selections above, public metadata listed H.264 MP4 files and a bounded request for bytes 0-63 returned HTTP 206, `video/mp4`, a valid `Content-Range` and an MP4 `ftyp` header on December 9, 2026. Only 64 bytes per recording were read for that check; no video file was downloaded or saved. This verifies basic range access and container identification, not full playback, audio, seeking or the historical authenticity of every frame.

The 55 retained upstream recordings were reviewed through current public descriptions and exact file metadata. Some files have only a generic MPEG4 container label; their codec support and playback need device verification. They were not all subjected to a range probe or watched end to end during this metadata review.

Before adding another entry, review its source description for an original off-air recording, reject recreations, preserve the whole chosen file, avoid duplicate encodes, and record uncertainty about dates or partial/mixed tapes. Preserve filename spelling and case; Internet Archive paths can be case-sensitive.
