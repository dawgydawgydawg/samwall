# Samwall - Samsung TV Camera Wall

Samsung TV widget for monitoring cameras: it pulls the camera list from Frigate, Blue Iris, iSpy and other NVRs, and you watch them on your TV.

A camera wall for Samsung (Tizen) TVs. Point it at an NVR you already run, log in once, and it finds
the cameras by itself: grid of live snapshots, OK for fullscreen live video, D-pad to move between cameras.

## Supported NVRs

| NVR | Finds cameras via | Live video | Tested |
|---|---|---|---|
| Frigate 0.14+ | `/api/config` | WebRTC (go2rtc), MJPEG fallback | **yes, 0.18.2** |
| go2rtc (also Scrypted) | `/api/streams` | WebRTC, MJPEG | no |
| Agent DVR / iSpy | `/command/getObjects` | MJPEG | no |
| Blue Iris | `/json` camlist | HLS, MJPEG | no |
| Shinobi | `/<key>/monitor/<group>` | HLS, MJPEG | no |
| ZoneMinder | `/api/monitors.json` | MJPEG | no |
| Home Assistant | `/api/states` (`camera.*`) | MJPEG | no |

"No" means written from the product's API docs but never run against a real install. Each adapter is one
file in `js/adapters/`; the header comment lists the exact endpoints it uses.

Plain RTSP/ONVIF cameras with no NVR are out of scope: a TV web app can't play RTSP or run ONVIF discovery.
Put go2rtc in front of them and use the go2rtc adapter.

## How it works

- `js/adapters/*.js`: one adapter per NVR: `probe` (auto-detect from the front page), `connect` (login),
  `cameras` (list with snapshot URL and an ordered list of live "modes").
- `js/players.js`: turns a mode into pixels: WebRTC (non-trickle HTTP offer/answer), MJPEG (plain `<img>`,
  or fetch-and-split when a login header/cookie must go along), HLS (native `<video>` on Tizen).
  Fullscreen tries the modes in order and falls back on failure; OK on the remote cycles modes.
- `service/service.js`: helper service that runs on the TV (Node runtime, 127.0.0.1:8095):
  - `/login`: performs a login and returns an HTTP-only cookie value. Frigate keeps its JWT in an
    HTTP-only `SameSite=Lax` cookie that a web app on another origin never gets back, so the app logs
    in through the helper and uses the token as `Authorization: Bearer`.
  - `/p/<origin>/<path>`: relay used automatically when an NVR can't be reached directly (self-signed TLS).
- Grid: tiles with a `gridLive` URL (Frigate via the helper: 360p 5 fps MJPEG) play live as a plain `<img>`;
  others poll snapshots, round-robin, one request at a time per NVR.
- `js/nav.js`: D-pad spatial navigation; `js/app.js`: screens, keys, grid snapshots, fullscreen, diagnostics.

Remote: arrows move, OK opens/activates, Back returns; in fullscreen ◀ ▶ (or CH +/-) change camera, ▲ ▼ change
stream (main/sub), OK tries the next playback mode. Red (A) = sources, yellow (C) = diagnostics; both are
also buttons at the top of the grid.

## Frigate notes

- Use a **viewer** account (Frigate Settings → Users).
- WebRTC needs go2rtc to advertise an address the TV can reach, and that port open from the TV's network:
  ```yaml
  go2rtc:
    webrtc:
      candidates: [<frigate-host-ip>:8555, stun:8555]
  ```
- The token lasts Frigate's `auth.session_length` (default 24 h); the app logs in again every 12 h.
- Playback order for Frigate: WebRTC → MJPEG (through the helper relay as a plain `<img>`) → MSE. On the S90C
  (Tizen 8.0, Chromium 108) WebRTC plays 1080p in <1 s; MSE never fires `sourceopen`, so it is tried last and
  skipped for the rest of the session after one failure. Reading MJPEG with `fetch()` stalls on Tizen, hence the relay.

## Debugging on the TV

Set `"debug": true` in `provision.json` and rebuild: the app forwards its log to the helper, which serves it
read-only at `http://<tv-ip>:8096/log`. Add `"selftest": true` to also run Diagnostics on launch and then open
camera 1 fullscreen once.
`sdb shell 0 debug` (Web Inspector) is refused on retail TVs for this app. Turn debug off for normal use.

## Build and install

```sh
tools/build.sh                    # Samwall.wgt (public) and, if provision.json exists, Samwall-private.wgt
apps2samsung-cli install ./Samwall-private.wgt --tv <tv-ip> --yes
```
TV needs Developer Mode on with this machine as the host PC. `provision.json` (git-ignored, never in the
public build) seeds sources on first launch so nobody types passwords with a remote:
`{"sources":[{"type":"frigate","url":"https://…","user":"…","pass":"…"}]}`

## Desktop test

```sh
cd tools && npm install            # playwright-core only; uses the cached Playwright Chromium
node ../service/service.js &       # optional: the helper, as on the TV
node desktop-test.mjs <nvr-url> <cred-file> [bearer|cookie] [outdir]
```
Chromium runs with web security off to match a Tizen widget (no CORS for `<access origin="*">`).

## License

GPL-3.0. See [LICENSE](LICENSE).

Samwall is an independent project and is not affiliated with Samsung or with any of the NVR projects it supports.
