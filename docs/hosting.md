# Hosted web player

The same player can run behind an HTTPS reverse proxy. Desktop and Android keep
their local backend defaults. Hosted mode uses a shared viewing password and optional
individually revocable guest passwords managed through Umami Access. Generated
personal passwords can synchronize favorites, watched history and viewing stats.

## Coolify

1. Connect this public Git repository, choose the `main` branch, and select the
   Dockerfile build strategy with `/Dockerfile` at the repository root.
2. Set the application's domain to `https://charliflix.com`, internal
   port to `8767`, and leave host port mappings empty. Point that hostname's A
   record at the server first.
3. Add the following runtime environment variables. Do not make the password or
   session key build arguments or store them in Git.

   | Variable | Value |
   |---|---|
   | `CHANNEL_ROOM_HOST` | `0.0.0.0` |
   | `CHANNEL_ROOM_PORT` | `8767` |
   | `CHANNEL_ROOM_PUBLIC_ORIGIN` | `https://charliflix.com` |
   | `CHANNEL_ROOM_ACCESS_PASSWORD` | Shared viewing password, at least 16 characters; never grants management privileges |
   | `CHANNEL_ROOM_SESSION_SECRET` | Independent random signing key, at least 32 characters |
   | `CHANNEL_ROOM_ACCESS_PASSWORDS_FILE` | `/app/data/access-passwords.json` when guest access is enabled |
   | `CHANNEL_ROOM_ACCESS_ADMIN_TOKEN` | Independent random server-only bearer credential for Umami Access; at least 32 characters |
   | `CHANNEL_ROOM_PROFILES_DIR` | `/app/data/profiles` to enable persistent personal profiles |

4. Retain the same password and session key across deployments. Changing the
   signing key signs everyone out. Rotate both if they have been disclosed.
5. Use the Dockerfile's health check. It sends the configured public Host header
   to the local container's minimal `/api/health` endpoint. An arbitrary Host
   header is rejected. Run the container as its configured nonroot user; it needs
   no public host port. To enable guest passwords, bind-mount a private persistent
   host directory at `/app/data`; make it owned by the container's `node` user
   (UID 1000), mode `0700`. Explicitly initialize `access-passwords.json` once with
   `{"version":1,"passwords":[]}`, owner UID 1000 and mode `0600`. The rest of the
   container can remain read-only. An absent or invalid configured file fails
   closed; deployments must never replace it with an empty file.
   For profiles, also explicitly create the `profiles` directory, UID 1000 and
   mode `0700`, with `catalog.json` containing
   `{"version":1,"profiles":[],"bindings":[]}`, UID 1000 and mode `0600`.
   This is a separate catalog; preserve the version-1 credential file unchanged.
   Never reinitialize either live store during an update.
6. For automatic deployment, enable Coolify's automatic deployment setting and
   add a GitHub push webhook using Coolify's manual GitHub webhook URL and its
   generated secret. Keep HTTPS certificate verification enabled. A successful
   webhook ping alone does not prove deployment: confirm a new push creates a
   deployment for the expected commit.

The Docker build context is an allowlist. It excludes native builds, signing
material, local runtime state, test artifacts, and Git metadata. The official
Node.js base image is pinned to a reviewed digest; update that digest deliberately
as part of routine runtime maintenance.

## Individual access passwords

Sign in to **https://umami.rocks**, then open **Access** and choose **Charliflix**.
The existing Umami account and its two-factor sign-in protect administration.
The Access server independently authorizes each management request with Authelia
and requires user `charlie`; incoming identity headers alone never grant access.
Enter a person's name, choose **Generate password**, and copy the generated value
to share with that person. It is shown only once and is not saved in browser
storage. Each person enters their password in Charliflix's ordinary sign-in form.

The People list shows each person's name, passwords and last sign-in. **View
stats** shows that person's watch time, channel/show rankings, recent days and
session details. **Replace password** revokes their old passwords while keeping
the same profile and data. Revoked people remain in the list.

Click a person's name to open their stats on the password access page. Its
overview combines watch time, channel/show rankings and sessions across profiles.
People with enabled access and viewers active within the last seven days are
separate counts; recent activity is not a claim that someone is online now.
Choose **Revoke** to disable one password without affecting anyone else. Its
existing sessions fail on their next server request. The hosted player checks
access every 30 seconds and when the page resumes, detaches the video on an
explicit sign-out response, and returns to sign-in. Temporary network failures
do not sign out a viewer. Already delivered video and public Archive.org recordings
cannot be recalled. Keep the persistent hash file
in secure backups; it is separate from both application releases and media.

Charliflix viewing passwords and cookies, including the existing shared password,
never grant management access. The independent management bearer stays only on
the two servers; the Umami browser never receives it. It is accepted only for
bounded password/profile management routes. Missing token or persistence configuration
disables management. The shared password remains a general viewing credential;
revoke individual access by giving each person a generated guest password instead.

The canonical address is **https://charliflix.com**. Configure **www.charliflix.com**
and the previous **charliflix.beckwith.sh** address to redirect at the HTTPS proxy
before reaching the app. The app deliberately accepts only its configured public
host and origin. A domain change requires a fresh sign-in; browser-local data does
not automatically transfer between addresses.

## Playback and saved data

Archive recordings play directly from Archive.org. The existing live-feed
adapters fetch and rewrite playlists and relay adapted segments through this
backend. They do not record broadcasts on disk. Monitor the server's transfer,
memory and CPU usage as viewers are added. Upstream availability can differ
between a residential connection and a VPS.

Generated personal passwords identify a stable server profile. Favorites,
watched history and viewing stats synchronize between that person's hosted
browsers. The app discloses that the owner can view their stats. Each person,
including the owner, needs their own generated password for separate data.
Sharing a personal password shares its profile; the original shared viewing
password still uses local data.

Existing browser data is imported only after an explicit choice, once into an
untouched profile. Starting fresh preserves the original local source. Offline
changes queue durably; retries and concurrent viewing use server-side sequence
checks and deltas. Clear actions apply across the profile; stale offline changes
cannot restore data from before a clear. Profile files are private, bounded and
kept in the persistent volume, separate from application releases. Watched history
retains the newest entries, up to 2,000 episodes within a 2 MiB serialized budget,
so merged histories stay readable by the browser. Original import data is kept
on its source device.

Desktop/Android remain local. Themes, audio, Advanced settings and successful-feed
memory remain device preferences. Recent-channel and scheduled-switch data are
isolated by profile on each browser but do not sync. Scheduled switches require
the page to stay active; iOS can suspend background pages.

The player supports inline playback, explicit tap-to-play when Safari requires
it, and Safari's native video fullscreen API. Automated tests cannot establish
real iPhone playback, audio, or background behavior; test those on the device.

### Floating video on iPhone

Use a regular Safari tab for picture-in-picture. Start a channel, then use the
player's Picture-in-picture control before switching to another app. Its
availability is checked against the browser and the loaded video. Safari can
also expose its own control in native video fullscreen; automatic background
entry is controlled by iOS rather than guaranteed by this page.

Home Screen web apps and embedded browsers can restrict this capability even
when the same page works in Safari. An [open WebKit report](https://bugs.webkit.org/show_bug.cgi?id=303885)
documents that discrepancy. A website cannot override its container's PiP
restriction. If PiP is unavailable from a Home Screen icon, open
`https://charliflix.com` directly in Safari. The player does not try to
force a new floating window from a background visibility callback.

## Validation and recovery

Run `npm ci` and `npm test` before publishing changes. After deployment, verify
the unauthenticated sign-in gate, HTTPS cookie login, minimal health response,
channel/guide responses and actual playback. Confirm logout blocks access to the
player and media endpoints again. Then test a push and observe its deployment.

Keep the deployment platform's encryption configuration and database backed up
off-server using a secure restore plan, including the private access-password file and profiles directory
when enabled. The app has no persistent media volume. Coolify retains deployment history for
rolling back application code; that does not replace platform backups.
