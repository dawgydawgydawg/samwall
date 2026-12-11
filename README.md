# Samwall - Samsung TV Camera Wall

**See all your security cameras on your Samsung TV, with nothing more than the TV remote.**

Samwall is a free app for Samsung smart TVs. Tell it where your camera recorder (NVR) lives, log in once, and it finds every camera by itself. You get a grid of all your cameras; pick one and press OK to watch it full screen and live. No extra box, no cloud account, no subscription: the TV talks straight to the NVR on your home network.

<p align="center">
  <img src="docs/samwall-tv.jpg" width="820" alt="Samwall on a Samsung TV: a grid of four cameras named Front Door, Backyard, Driveway and Garage">
</p>

<p align="center">
  <a href="https://github.com/dawgydawgydawg/samwall/releases/latest/download/Samwall.wgt"><img alt="Download Samwall.wgt" src="https://img.shields.io/badge/Download-Samwall.wgt-1f6feb?style=for-the-badge"></a>
  &nbsp;
  <a href="https://github.com/dawgydawgydawg/samwall/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/dawgydawgydawg/samwall?style=for-the-badge&label=latest"></a>
</p>

## What you get

- **All cameras at a glance:** a grid of live pictures from every camera your NVR knows about.
- **One camera big, the rest around it:** from three cameras the grid shows one camera large and packs the others into the space beside and under it, each at its real picture shape (portrait phone cameras get a tall tile). Highlight any camera and press **B** (green) to make it the big one, or press **D** (blue) on a camera, move to another with the arrows and press **OK** to swap the two (the sizes refit to their shapes; **Auto arrange** undoes it); the **Layout** button switches to an even grid and back. A private build's `provision.json` can preset `"layout": "feature"` and `"feature": "<camera id>"`.
- **Full screen in one press:** highlight a camera and press OK. Use ◀ ▶ to flip to the next camera, Back to return to the grid.
- **Works with what you have:** Frigate, Blue Iris, Agent DVR / iSpy, go2rtc, Shinobi, ZoneMinder and Home Assistant (details [below](#supported-nvrs)).
- **Set up once:** it remembers your NVRs, and it can show cameras from several NVRs together.
- **Kind to OLED screens:** after a minute without a button press it goes full screen and moves through all your cameras, so nothing sits still long enough to mark the panel. While it does, the TV's own screen saver stays away (the picture keeps changing anyway), and the whole picture drifts a few pixels every couple of minutes. Choose 15 s, 30 s or 60 s per camera, or off, with the **Screen care** button at the top of the grid. With it off, the TV's screen saver works as normal. Cycling shows just the picture; **Names on** adds each camera's name for a few seconds.
- **Just the cameras:** the wall opens with every camera fitted as large as the screen allows, and nothing else. Press any button and the menu and camera names appear (that first press does nothing else, except Back, which still closes Samwall); they hide again after 10 seconds. The version and build show under the Samwall logo.
- **Zoom with the remote:** on a full-screen camera press ▲ to zoom in. Then the arrows ◀ ▲ ▼ ▶ move around the picture, CH+ zooms in further, OK (the middle button) or CH− zooms out a step, and Back goes straight back to the whole picture.
- **Keeps up with your NVR:** cameras you add or remove on the NVR show up on the TV within five minutes, no restart needed.
- **Stays private:** your logins stay on the TV, and video goes from the NVR to the TV without leaving your network.

## Get it on your TV in 3 steps

Samsung's app store doesn't carry Samwall, so it is installed from a computer, once. It takes about 15 minutes.

1. **Download** [`Samwall.wgt`](https://github.com/dawgydawgydawg/samwall/releases/latest/download/Samwall.wgt) to a Windows, Mac or Linux computer on the same network as the TV.
2. **Turn on Developer Mode** on the TV: open **Apps**, press **1 2 3 4 5** on the remote, switch Developer mode **On**, type your computer's IP address, and restart the TV.
3. **Install it** with the free [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung) tool: sign in with a free Samsung account when it asks, pick `Samwall.wgt`, and press install.

Then open **Samwall** from the TV's Apps list and enter your NVR's address and login. The [full guide](#install-on-your-tv) below has every click, plus fixes if something goes wrong.

## Install on your TV

Samwall is not in Samsung's app store, so it is installed ("sideloaded") from a computer on the same network as the TV. This takes about 15 minutes the first time. It has been tested on a 2023 Samsung S90C; other Tizen TVs from 2017 onwards should work the same way.

### What you need

- A Samsung smart TV (Tizen) and a Windows, macOS or Linux computer on the same network.
- A free [Samsung account](https://account.samsung.com/). Samsung TVs only run sideloaded apps that are signed with a certificate made for that specific TV, and Samsung issues those certificates to account holders.
- `Samwall.wgt`: **[download it here](https://github.com/dawgydawgydawg/samwall/releases/latest/download/Samwall.wgt)** (always the newest version), or build it yourself (see [Building from source](#building-from-source)).

### 1. Turn on Developer Mode on the TV

1. Find your computer's IP address on the local network (for example `192.168.1.20`).
2. On the TV, open **Apps** from the home screen.
3. On the remote, press **1 2 3 4 5** (with the on-screen number pad if your remote has no number keys). A Developer Mode window opens.
4. Switch **Developer mode** to **On**, enter your computer's IP address as **Host PC IP**, and press **OK**.
5. Restart the TV fully: hold the power button on the remote until the Samsung logo appears, or unplug it for 30 seconds. Back in **Apps**, "Developer Mode" now shows at the top.

### 2. Install with Apps2Samsung (easiest)

[Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung) is a free, open-source installer that makes the TV certificate for you.

1. Install Apps2Samsung on the computer and open it.
2. It finds the TV on the network. Sign in with your Samsung account when it asks: this creates the signing certificate for your TV, once.
3. Choose to install a local `.wgt` file, pick `Samwall.wgt`, and install.

Samwall then appears in the TV's **Apps** list. Install updates the same way; the app keeps its settings.

### 2 (alternative). Install with Samsung's Tizen Studio

For developers who already use Samsung's tools:

1. Install [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html) with the TV extensions and the Samsung Certificate Extension.
2. In **Certificate Manager**, create a **Samsung** certificate profile (not a Tizen one). When asked for devices, connect the TV first so its DUID is added to the distributor certificate.
3. Connect and install:
   ```sh
   sdb connect <tv-ip>
   tizen package -t wgt -s <your-profile> -- path/to/unpacked-samwall
   tizen install -n Samwall.wgt -t <tv-name-from-sdb-devices>
   ```

### 3. First start

1. Open **Samwall** on the TV.
2. On the first start it opens **Connect an NVR**. Enter the NVR's address (for example `https://frigate.example.lan:8971`), leave **Type** on **Auto-detect** or pick your NVR, enter user and password, and press **Connect**. Use a view-only account where your NVR has one. Press the red **A** button later to add or remove NVRs.
3. Samwall finds the cameras and shows them as a grid. **OK** opens a camera full screen, **◀ ▶** change camera, **Back** returns.

To skip typing passwords with the remote, build a private copy with your sources baked in (see `provision.json` below).

### Troubleshooting

- **Apps2Samsung or `sdb` cannot find the TV:** check that Developer Mode shows in **Apps**, that the Host PC IP is your computer's current address, and that the TV was fully restarted after changing it.
- **"Author certificate not match" when updating:** the app on the TV was signed with a different certificate. Uninstall Samwall from the TV and install again (its sources then have to be added again).
- **Cameras list but live video stays black (Frigate):** WebRTC needs the go2rtc settings in [Frigate notes](#frigate-notes) and port 8555 reachable from the TV. Samwall falls back to MJPEG on its own; press **OK** in full screen to cycle playback modes.
- **Anything else:** open **Diagnostics** (yellow **C** button) on the TV, and include what it shows in an [issue](https://github.com/dawgydawgydawg/samwall/issues).

Developer Mode can stay on. If you also use other sideloaded apps that need a different Host PC IP, change it back afterwards; Samwall keeps working.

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

## Store version vs. sideloaded version

Samsung lets only partner companies ship a background service, so the version in the Samsung TV app store has
no helper service. Compared with the sideloaded build from this page, the store version:

- **can't use Frigate's own login (port 8971).** Frigate keeps its login in a cookie a TV app can't read.
  Use one of these instead: Frigate's port 5000 on your home network (no login), go2rtc (port 1984), or Frigate behind
  a reverse proxy with basic auth (Samwall sends the user and password with every request).
- **can't open NVRs with self-signed HTTPS certificates.** Use http on your network or a real certificate.
- shows grid tiles as snapshots refreshed every few seconds, not low-fps live tiles. Fullscreen uses WebRTC.

Everything else (all NVR types, fullscreen, Screen care, Diagnostics) is the same.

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

## For developers

### How it works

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

Remote: arrows move, OK opens/activates, Back returns; in fullscreen ◀ ▶ (or CH +/-) change camera, ▲ zooms (see
above), ▼ changes stream (main/sub), OK tries the next playback mode. Red (A) = sources, yellow (C) = diagnostics; both are
also buttons at the top of the grid.

Screen care (OLED): after 60 s without a key press on the grid or a camera, the app opens fullscreen and steps to
the next camera every `careSec` seconds (default 30, saved with the sources; the grid's **Screen care** button
steps 30 → 60 → 15 → off). Any key stops it and restarts the 60 s wait. The fullscreen name bar fades after 4 s
and is drawn a few pixels off each time it appears; while cycling it stays hidden unless `careNames` is on (grid
**Names** button). While cycling, the app turns the TV's screen saver off with `webapis.appcommon.setScreenSaver`
after every camera change and every 20 s (a 2023 S90C turns it back on by itself when a stream stops; the call
reports success either way), and back on at the next key press, so the TV's normal rules apply whenever someone
is using it. A camera that fails to play while cycling is skipped after 3 s. Zoomed in, cycling waits 5 minutes
instead of 1. Every screen also walks a ±4 px orbit, one step every 2 minutes.

Camera lists: every source is re-read every 5 minutes (sooner for Home Assistant and ZoneMinder, whose logins
expire). New and removed cameras show up with a short notice; fullscreen and cycling stay on the camera being
shown. A source that was down at start is retried the same way.

### Debugging on the TV

Set `"debug": true` in `provision.json` and rebuild: the app forwards its log to the helper, which serves it
read-only at `http://<tv-ip>:8096/log`. Add `"selftest": true` to also run Diagnostics on launch and then open
camera 1 fullscreen once.
`sdb shell 0 debug` (Web Inspector) is refused on retail TVs for this app. Turn debug off for normal use.

### Building from source

```sh
tools/build.sh                    # Samwall.wgt (public) and, if provision.json exists, Samwall-private.wgt
apps2samsung-cli install ./Samwall-private.wgt --tv <tv-ip> --yes
```
`tools/build.sh` needs `zip`. The TV needs Developer Mode on with this machine as the host PC (see above). `provision.json` (git-ignored, never in the
public build) seeds sources on first launch so nobody types passwords with a remote:
`{"sources":[{"type":"frigate","url":"https://…","user":"…","pass":"…"}]}`

Samsung TV app store package: `tools/build-store.sh` signs `Samwall-store.wgt` with a Tizen Studio security profile
(`SAMWALL_PROFILE`, default `samwall-store`) holding the Samsung author and distributor certificates. Every store
update must use the same author certificate as the first upload. The store package leaves out the helper service
(`<tizen:service>`, the `web.service` feature, the `application.launch` privilege and `service/`) and sets
`js/edition.js` to `store`, because Samsung's pre-test rejects services from non-partner sellers.

### Desktop test

```sh
cd tools && npm install            # playwright-core only; uses the cached Playwright Chromium
node ../service/service.js &       # optional: the helper, as on the TV
node desktop-test.mjs <nvr-url> <cred-file> [bearer|cookie] [outdir]
```
Chromium runs with web security off to match a Tizen widget (no CORS for `<access origin="*">`).

## Privacy

Samwall collects nothing and talks only to the NVRs you enter. See [docs/PRIVACY.md](docs/PRIVACY.md).

## License

GPL-3.0. See [LICENSE](LICENSE).

Samwall is an independent project and is not affiliated with Samsung or with any of the NVR projects it supports.
