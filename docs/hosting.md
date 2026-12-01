# Hosted web player

The same player can run behind an HTTPS reverse proxy. Desktop and Android keep
their local backend defaults. Hosted mode uses a shared sign-in password for a
small group of friends; it is not a multi-user account system.

## Coolify

1. Connect this public Git repository, choose the `main` branch, and select the
   Dockerfile build strategy with `/Dockerfile` at the repository root.
2. Set the application's domain to `https://charliflix.beckwith.sh`, internal
   port to `8767`, and leave host port mappings empty. Point that hostname's A
   record at the server first.
3. Add the following runtime environment variables. Do not make the password or
   session key build arguments or store them in Git.

   | Variable | Value |
   |---|---|
   | `CHANNEL_ROOM_HOST` | `0.0.0.0` |
   | `CHANNEL_ROOM_PORT` | `8767` |
   | `CHANNEL_ROOM_PUBLIC_ORIGIN` | `https://charliflix.beckwith.sh` |
   | `CHANNEL_ROOM_ACCESS_PASSWORD` | Unique random password, at least 16 characters |
   | `CHANNEL_ROOM_SESSION_SECRET` | Independent random signing key, at least 32 characters |

4. Retain the same password and session key across deployments. Changing the
   signing key signs everyone out. Rotate both if they have been disclosed.
5. Use the Dockerfile's health check. It sends the configured public Host header
   to the local container's minimal `/api/health` endpoint. An arbitrary Host
   header is rejected. Run the container as its configured nonroot user; it needs
   no writable volume or public host port.
6. For automatic deployment, enable Coolify's automatic deployment setting and
   add a GitHub push webhook using Coolify's manual GitHub webhook URL and its
   generated secret. Keep HTTPS certificate verification enabled. A successful
   webhook ping alone does not prove deployment: confirm a new push creates a
   deployment for the expected commit.

The Docker build context is an allowlist. It excludes native builds, signing
material, local runtime state, test artifacts, and Git metadata. The official
Node.js base image is pinned to a reviewed digest; update that digest deliberately
as part of routine runtime maintenance.

## Playback and saved data

Archive recordings play directly from Archive.org. The existing live-feed
adapters fetch and rewrite playlists and relay adapted segments through this
backend. They do not record broadcasts on disk. Monitor the server's transfer,
memory and CPU usage as viewers are added. Upstream availability can differ
between a residential connection and a VPS.

Favorites, remembered working feeds, Advanced settings, guide schedules, watched history and themes stay in each browser's local storage.
They are separate from desktop/Android profiles and other browsers. Keeping the
same HTTPS origin preserves that browser profile across deployments; clearing
website data removes it. Scheduled switches require the page to stay active;
iOS can suspend background pages.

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
`https://charliflix.beckwith.sh` directly in Safari. The player does not try to
force a new floating window from a background visibility callback.

## Validation and recovery

Run `npm ci` and `npm test` before publishing changes. After deployment, verify
the unauthenticated sign-in gate, HTTPS cookie login, minimal health response,
channel/guide responses and actual playback. Confirm logout blocks access to the
player and media endpoints again. Then test a push and observe its deployment.

Keep the deployment platform's encryption configuration and database backed up
off-server using a secure restore plan. The app itself has no server-side user
database or persistent media volume. Coolify retains deployment history for
rolling back application code; that does not replace platform backups.
