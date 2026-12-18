# Building AnyGrab Pro

The desktop app is a thin Electron shell around the local download engine
(Express + yt-dlp + ffmpeg). The engine also serves the built React UI, so the
installed app runs entirely on `127.0.0.1` with no separate process to start.

## Prerequisites

- Windows 10/11 x64
- Node.js 20+
- [Inno Setup 6](https://jrsoftware.org/isinfo.php) (for the installer step)

## One-shot build

```bash
npm install
npm run dist
```

`npm run dist` does the following:

1. `vite build` → `dist/` (renderer)
2. `scripts/build-server.mjs` → single-file engine bundle
3. `scripts/make-icon.mjs` → `build/icon.ico` + `build/icon.png`
4. `electron-builder --win --x64 --dir` → `release/pack/win-unpacked/`
5. `scripts/build-installer.mjs` → `release/AnyGrab-Pro-<version>-Setup.exe`

## Individual steps

| Command | Result |
| --- | --- |
| `npm run build` | Renderer only (`dist/`) |
| `npm run build:server` | Bundled engine (`server/dist/server.bundle.mjs`) |
| `npm run build:icon` | Windows icons (`build/`) |
| `npm run dist:win` | Unpacked app (`release/pack/win-unpacked/`) |
| `npm run installer` | Inno Setup installer (`.exe`) |
| `npm run installer:fast` | Quick dev installer (larger file, ~6× faster) |
| `npm run release:clean` | Delete `release/` build output, keep setup EXEs |

## Development

```bash
# terminal 1 - engine
cd server && npm install && npm run dev

# terminal 2 - UI (proxies /api to localhost:3001)
npm run dev
```

The Vite dev server listens on `http://localhost:5173` and proxies `/api` to the
engine, matching the packaged app's same-origin setup.

## Speed test

Double-click `tools/speed-test.html` (or open it in any browser) to measure
download throughput. It shows live MB/s and Mbps, peak/average, a gauge and a
throughput graph. Choose a Cloudflare preset for a clean internet benchmark, or
paste any direct file/video URL to measure that CDN.

## What ships

- `resources/renderer` – compiled UI
- `resources/server/server.mjs` – engine bundle
- `resources/binaries/yt-dlp.exe`, `ffmpeg.exe` and `aria2c.exe` – pre-bundled,
  so first-run downloads are not required
- `resources/icon.ico` + `resources/icon.png` – window, taskbar and tray icons

Downloads default to `%USERPROFILE%\Downloads\AnyGrab`. Engine logs are written
to `%APPDATA%\AnyGrab Pro\logs\engine.log`; history, queue and settings live in
`%APPDATA%\AnyGrab Pro\app-state.json` (a file, not localStorage, because the
engine's random port would otherwise reset the page origin on every launch).

## Installer branding

`installer\wizard-large*.bmp` and `installer\wizard-small*.bmp` are generated
from `public/icon.png` (100%, 150% and 200% DPI variants). `npm run installer`
regenerates them automatically; run `npm run build:installer-art` to refresh
them by hand. The setup EXE icon comes from `build/icon.ico`.

## Faster installer iteration

Inno Setup's `lzma2/ultra64` gives the smallest installer but spends most of its
time recompressing the ~390 MB unpacked app. For local testing use:

```bash
npm run installer:fast
```

That swaps in `lzma2/fast` (about 38 s instead of ~220 s; the installer grows
from ~170 MB to ~209 MB). Release builds should keep the default. You can also
set `ANYGRAB_FAST_SETUP=1` when invoking the installer script.

The largest payload is `ffmpeg.exe` (165 MB). Replacing it with a smaller
essentials build would shrink both the installer and compile time far more than
any compression setting.

## Runtime tuning

The engine reads these environment variables before launch:

| Variable | Default | Purpose |
| --- | --- | --- |
| `ANYGRAB_PORT` | `3001` | Engine port (the desktop shell picks a free one) |
| `ANYGRAB_HOST` | `127.0.0.1` | Bind address; keep loopback-only |
| `ANYGRAB_BIN_DIR` | `server/binaries` | yt-dlp / ffmpeg location |
| `ANYGRAB_CACHE_DIR` | `<binaries>/_cache` | Writable cache folder (strategy/info/probe/thumbnails). Falls back to `os.tmpdir()/anygrab-cache` if the folder cannot be created; the packaged shell sets `%APPDATA%\AnyGrab Pro\cache` because `Program Files` is read-only |
| `ANYGRAB_DOWNLOAD_DIR` | `server/downloads` | Default save folder |
| `ANYGRAB_RENDERER_DIR` | `dist` | Compiled UI served by the engine |
| `ANYGRAB_FRAGMENTS` | `16` | Default parallel fragments per download (1–32) |
| `ANYGRAB_IMPERSONATE` | `chrome` | TLS impersonation target; `0` disables it |
| `ANYGRAB_GEO_BYPASS` | off | `1` adds `--geo-bypass` (spoofed forwarding header) |
| `ANYGRAB_COOKIES_FILE` | – | Netscape `cookies.txt` used for every request |
| `ANYGRAB_JS_RUNTIME` | auto | JS runtime for yt-dlp challenges: `deno`, `node`, `bun`, `quickjs`, `name:path`, or `off`. Auto-detects on `PATH` |
| `ANYGRAB_TOKEN` | – | Per-launch API token (the desktop shell generates it). When set, `/api/*` except `/api/health` requires the token, checked in this order: `x-anygrab-token` header, `?token=` query, then the `anygrab_token` cookie the renderer boot URL receives |

The Electron shell also honors:

| Variable | Purpose |
| --- | --- |
| `ANYGRAB_USER_DATA` | Override the userData folder (portable installs, tests) |
| `ANYGRAB_DEV_URL` | Load the UI from a dev server instead of the bundled engine |

## Speed and site compatibility

- **Fragments** – the engine passes `--concurrent-fragments N` for HLS/DASH
  sources. The Settings screen sets `N` (4/8/16/24/32; default 16). When several
  downloads run at once the budget is divided between them so the link is shared
  instead of oversubscribed.
- **aria2c** – plain HTTP(S) files are routed to `aria2c.exe`
  (`--downloader http,https:aria2c`) with `-xN -sN -k1M
  --max-connection-per-server=16`. Fragmented streams stay on yt-dlp's native
  downloader, where aria2c would spawn one process per fragment. Toggle in
  Settings → Download engine → Multi-connection transfers. If `aria2c.exe` is
  missing the engine fetches release 1.37.0 once on startup.
- **`--http-chunk-size` and `--throttled-rate` are intentionally absent.** Chunked
  range requests are sequential and break some CDNs; throttled-rate restarts
  loop forever on servers that shape per-connection speed.
- **TLS impersonation** – the bundled yt-dlp carries curl_cffi. The engine probes
  `--list-impersonate-targets` once and, when available, passes `--impersonate
  chrome` to extraction and downloads. Sites that reject the default Python
  handshake with a 403 resolve with this on.
- **Cookies** – Settings → Site access → Browser cookies. `Auto-detect` (the
  default) tries the link anonymously first and then walks whichever browser
  cookie stores exist on the machine (Chrome, Edge, Brave, Vivaldi, Chromium,
  Opera, Firefox) via `--cookies-from-browser`. Naming a browser puts that
  profile first; `Off` disables browser cookies. A `cookies.txt` dropped in the
  binaries folder (or named by `ANYGRAB_COOKIES_FILE`) wins over every browser
  profile, and yt-dlp rejects both flags together. `GET /api/config` lists
  usable stores under `browsers`. A cached probe (8 s cap) skips stores yt-dlp
  cannot read on this machine — recent Chrome/Edge builds encrypt cookies with
  app-bound DPAPI keys, which can stall extraction for minutes before failing —
  so `auto` does not waste a rung on them. Downloads reuse the session that
  resolved the link (`cookieSource`) instead of repeating the ladder.
- **Retry ladder** – analysis runs rungs in order until one returns JSON:
  primary fingerprint + chosen cookie source, then the primary fingerprint with
  the other cookie sources. Alternate fingerprints (`firefox`, `safari`) are
  queued lazily — only after a retryable, non-session failure — and a relaxed-TLS
  retry (`--no-check-certificates`) is inserted whenever a rung fails on a
  certificate error. Each rung gets 45 s inside the 120 s overall budget. Errors
  that no other jar can fix (video removed, 404, login walls / private video via
  the session-error pattern) stop the ladder early, as does a page plan that
  already yielded playable candidates. All rungs send
  `Accept-Language: en-US,en;q=0.9` so regional redirects resolve predictably.
- **Analysis speed** – `buildInfoArgs` deliberately omits `--js-runtimes`:
  the YouTube extractor spends ~4 s solving JS challenges for a few extra
  formats while the resolution ladder stays identical (144p–2160p); downloads
  still pass `--js-runtimes`. For hosts with no remembered strategy, the page
  plan (HTML fetch + harvest + iframe harvest, no yt-dlp process) is prefetched
  concurrently with the first ladder rung; if it finishes with candidates the
  ladder breaks and resolves them immediately. Once a host succeeds through the
  page plan, `{mode:"page"}` is saved so later analyses go page-first.
- **Page fallback** – when every rung fails, the engine fetches the page like a
  browser (`fetchPageHtml`: Chrome UA, gzip/deflate/br decoding, 4 MB cap, five
  redirects, 15 s timeout) and looks for media the page points at: `og:video*`,
  `twitter:player:stream`, `contentUrl`, `<video|source|embed>` `src`/`data-src`
  attributes, absolute/protocol-relative URLs ending in `.m3u8/.mp4/.webm/.mov/.m4v`
  (including JSON-escaped `https:\/\/…` forms), and root-relative media paths.
  Candidates are scored (HLS masters highest), the top three are retried through
  yt-dlp with `--referer <page origin>/`, and the winner overrides the title and
  thumbnail from the page's meta tags. `/api/info` returns the media URL as
  `sourceUrl` plus `referer`, and `/api/download` forwards that referer so the
  CDN sees the page origin on every request.
- **Format selection** – downloads use `-f bv*+ba/b` with
  `-S res:<height>,ext:mp4:m4a` for a resolution pick, and
  `--merge-output-format mp4/mkv` so VP9/Opus and AV1/Opus sources do not
  hard-fail on an mp4-only merge. The star in `bv*` is what makes muxed-only
  sites resolve.
- **Thumbnails** – the UI loads remote thumbnails through `GET /api/thumbnail`
  so the engine can attach the source origin as referer. The proxy validates
  every hop (initial URL and redirects): http(s) only, ports 80/443, no
  credentials, IP literals rejected if private/loopback/link-local, and DNS
  answers resolved with `dns.promises.lookup(all:true)` must all be public. The
  socket is pinned to the validated address via a custom `lookup` so a second
  DNS answer cannot redirect the connection locally. Successful images are
  cached on disk for 7 days in `<binaries>/_cache/thumbs/` (SHA-1 of URL +
  referer, content type in `_index.json`, 300-entry cap); a cache hit answers
  with `X-Thumb-Cache: hit` without touching the network.

## Hardening and caching pass

All caches live under `<binaries>/_cache/` (or `ANYGRAB_CACHE_DIR` when set;
the packaged app uses `%APPDATA%\AnyGrab Pro\cache`; if the preferred folder is
unwritable the engine falls back to `os.tmpdir()/anygrab-cache`):

- `strategy-cache.json` – per-host analysis strategy, 12 h TTL. A ladder success
  stores `{mode:"ladder", impersonate, browser, relaxedTls}` and the matching
  rung is moved to the front next time that host is analyzed. A page-fallback
  success stores `{mode:"page"}` and the HTML fallback runs before the ladder
  next time. Bounded to 400 hosts.
- `cookie-probe.json` – cookie-store probe results persist for 24 h so restarts
  do not re-pay the 8 s probe. Chromium stores whose `Local State` contains
  `os_crypt.app_bound_encrypted_key` are marked unreadable instantly without
  spawning yt-dlp. Probes are warmed at engine startup.
- `info-cache.json` – last 100 `/api/info` results for 60 min keyed by
  `cookieMode|normalizedUrl`. `POST /api/info` with `{refresh:true}` bypasses
  both the memory cache and the disk cache; the preview card's Refresh button
  uses it and re-analyzes `pageUrl || sourceUrl`. Results include `pageUrl`
  (the analyzed page) alongside `sourceUrl` (the resolved media URL).
- `thumbs/` – thumbnail proxy cache (see above).

URL normalization runs before analysis: `youtu.be/<id>`, YouTube
`/embed/`, `/shorts/`, `/live/`, `/v/` links become
`https://www.youtube.com/watch?v=<id>`; Vimeo `/channels/…/ID`,
`/groups/…/videos/ID`, `/showcase/…/video/ID` links become
`https://vimeo.com/<ID>`.

Page fallback additions: when the outer page yields no candidates, up to two
same-host-first `<iframe src>` documents are fetched one level deep and
harvested. If an `.m3u8` candidate fails through yt-dlp and its body is an HLS
master (`#EXT-X-STREAM-INF`), the highest-`BANDWIDTH` variant is retried and
becomes `sourceUrl` when it resolves.

### Output options

Settings → Output toggles map to yt-dlp flags at download time:

| Setting | yt-dlp flag |
| --- | --- |
| Prefer H.264 (MP4) | `-S res[:H],vcodec:h264,ext:mp4:m4a` (or `-S res,vcodec:h264,ext:mp4:m4a` for `best`) |
| Embed metadata | `--embed-metadata` |
| Embed thumbnail | `--embed-thumbnail` |
| Embed chapters | `--embed-chapters` |
| Embed subtitles | `--embed-subs --sub-langs "en.*,en"` (skipped for audio-only qualities) |

Settings → Download engine → Speed limit maps to `--limit-rate <K>K` and, when
aria2c is active, `--max-download-limit=<K>K` in its downloader args (0 =
unlimited). aria2c's `--max-connection-per-server` now tracks the chosen
fragment count capped at 16 (`Math.min(fragments, 16)`).

### Structured progress and diagnostics

Downloads pass `--progress-template "download:anygrab:<status>|<downloaded>|
<total>|<total_estimate>|<speed>|<eta>|<frag_index>|<frag_count>"`. The
engine's progress parser reads `anygrab:` lines first (fragment counter wins
when present; `finished` reports 100% processing) and keeps the old
`[download]` regex as a fallback for lines without the prefix. SSE `error`
events now include `stderrTail` (last 12 stderr lines); the UI stores them on
the failed row and both the error row and its action button copy a full
diagnostics block (title, URLs, platform, quality, error, engine output).

### Localhost hardening

When the engine binds a loopback address it rejects non-loopback `Host`
headers, non-loopback `Origin` values, and requests with
`Sec-Fetch-Site: cross-site` and no `Origin`. When `ANYGRAB_TOKEN` is set, all
`/api/*` routes except `/api/health` require the token through
`x-anygrab-token`, the `anygrab_token` cookie, or `?token=` (precedence:
header, then query, then cookie — the per-launch query token beats a stale
cookie from a previous run; rejected auth logs an `[auth] 401` line in
`engine.log`). The Electron shell
generates a 24-byte random token per launch, passes it to the engine, and loads
`http://127.0.0.1:<port>/?token=…`; the engine exchanges it for an HttpOnly,
SameSite=Strict cookie when serving the renderer document, so fetch, images and
EventSource authenticate without any script handling the token. `ANYGRAB_DEV_URL`
skips the token because the engine is not spawned by the shell in that mode.

### Dependency freshness

- `GET /api/health` adds `versions: {ytDlp, ffmpeg, aria2c, jsRuntime}`
  collected in the background (yt-dlp `--version`, ffmpeg `-version` first
  line, aria2c `--version`, detected JS runtime `--version`), cached 10 min.
- JS runtime auto-detection walks `PATH` for `deno`, `node`, `bun`, `quickjs`
  (or honors `ANYGRAB_JS_RUNTIME`); once yt-dlp confirms `--js-runtimes` in its
  help output, `--js-runtimes name:path` is appended to download arguments
  (analysis skips it — see Analysis speed).
- `POST /api/update/yt-dlp` runs `yt-dlp.exe -U` (180 s cap) and returns
  `{ok, output}`; on success the version, impersonation and JS-runtime probes
  are invalidated and re-collected. Settings → About shows live versions,
  **Update yt-dlp**, and **Copy diagnostics**.

If everything in a fresh checkout builds but `/api/info` fails on one site, run
`server/binaries/yt-dlp.exe -J --ignore-config --impersonate chrome <url>` by
hand first — the engine turns the same stderr into a single sentence.
