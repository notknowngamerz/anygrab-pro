<div align="center">

<img src="public/icon.png" alt="AnyGrab Pro" width="120" />

# AnyGrab Pro

**Local-first universal video downloader for Windows.**
Paste a link, pick a quality, keep the file. No accounts, no cloud, no telemetry.

[![Release](https://img.shields.io/github/v/release/notknowngamerz/anygrab-pro?style=flat-square&color=2563eb)](https://github.com/notknowngamerz/anygrab-pro/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078d4?style=flat-square&logo=windows11&logoColor=white)](#installation)
[![Electron](https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

</div>

---

## Screenshots

| Discover | Analyze |
| --- | --- |
| ![Discover](docs/screenshots/discover.png) | ![Analyze](docs/screenshots/analyze.png) |
| **Downloads** | **History** |
| ![Downloads](docs/screenshots/downloads.png) | ![History](docs/screenshots/history.png) |
| **Settings** | |
| ![Settings](docs/screenshots/settings.png) | |

## Features

- **Universal site support** — powered by [yt-dlp](https://github.com/yt-dlp/yt-dlp) with automatic browser impersonation, covering YouTube, TikTok, Instagram, Facebook, X/Twitter, Reddit, Vimeo, Twitch, SoundCloud and thousands more.
- **Generic page discovery** — when a site has no dedicated extractor, AnyGrab scans the page HTML for embedded media (`<video>`, `<source>`, Open Graph, JSON-LD, HLS/DASH manifests) and downloads it with the correct referer.
- **Quality selection** — pick resolution and container (MP4, WebM, MKV) or extract audio-only (MP3, M4A) with size estimates before you download.
- **Fast downloads** — up to 32 parallel fragments via yt-dlp and optional multi-connection [aria2c](https://aria2.github.io/) acceleration for progressive files.
- **Concurrent queue** — up to 6 simultaneous downloads with per-item pause, resume, cancel, live speed and ETA.
- **Post-processing** — embed subtitles, chapters, metadata and cover art; remux or merge with the bundled ffmpeg.
- **Browser cookies** — read cookies from Chrome, Edge, Firefox, Brave, Opera, Vivaldi or Chromium so member-only or age-gated content resolves.
- **Clipboard detection** — copy a link and AnyGrab offers to analyze it automatically.
- **Download history** — persistent history with search, status filters, and open-file / open-folder actions.
- **Desktop-native** — system tray, minimize-to-tray, single-instance lock, native notifications and folder picker.
- **Local-only by design** — the engine binds to `127.0.0.1`, uses a per-launch auth token, and stores everything on your machine.

## Supported sites

Any site supported by yt-dlp works out of the box, including:

`YouTube` · `YouTube Shorts` · `TikTok` · `Instagram` · `Facebook` · `X (Twitter)` · `Reddit` · `Vimeo` · `Twitch` · `SoundCloud` · `Dailymotion` · `Bilibili` · `VK` · `Pinterest` · `LinkedIn` · `Streamable` · `Bandcamp` · `Mixcloud` · plus generic HTML5 media discovery for everything else.

> [!NOTE]
> Some sites change frequently or require a signed-in session. If analysis fails, select a browser in **Settings → Browser cookies** and retry. You can also update yt-dlp from the app.

## Installation

### Installer (recommended)

1. Download the latest **`AnyGrab-Pro-1.0.0-Setup.exe`** from the [Releases](https://github.com/notknowngamerz/anygrab-pro/releases/latest) page.
2. Run the installer and launch **AnyGrab Pro** from the Start Menu or Desktop.
3. Verify the download with the published SHA-256 checksum:

```powershell
Get-FileHash .\AnyGrab-Pro-1.0.0-Setup.exe -Algorithm SHA256
```

**System requirements:** Windows 10/11 x64, ~500 MB disk space (the installer bundles yt-dlp, ffmpeg and aria2c so first-run needs no downloads).

### Build from source

**Prerequisites:** Node.js 20+, [Inno Setup 6](https://jrsoftware.org/isinfo.php) (only for the installer step).

```powershell
git clone https://github.com/notknowngamerz/anygrab-pro.git
cd anygrab-pro
npm install
cd server; npm install; cd ..
npm run dist
```

`npm run dist` builds the renderer, bundles the engine, generates icons, packages the unpacked app and compiles the Inno Setup installer into `release/`.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server for the UI (proxies `/api` to `localhost:3001`) |
| `npm run build` | Renderer bundle → `dist/` |
| `npm run build:server` | Engine bundle → `server/dist/server.bundle.mjs` |
| `npm run dist:win` | Unpacked app → `release/pack/win-unpacked/` |
| `npm run installer` | Inno Setup installer (`.exe`) |
| `npm run dist` | Full pipeline |

For development, run the engine (`cd server && npm run dev`) and the UI (`npm run dev`) in separate terminals, then start Electron with `npm run electron`.

See [BUILDING.md](BUILDING.md) for the full build, branding and runtime-tuning guide.

## Architecture

```mermaid
flowchart LR
    subgraph Desktop["AnyGrab Pro (Electron)"]
        UI["React 19 + Tailwind UI<br/>src/"]
        Main["Electron main process<br/>electron/main.cjs"]
        Preload["Preload bridge<br/>electron/preload.cjs"]
        UI <--> Preload <--> Main
    end

    subgraph Engine["Local download engine (Node + Express)"]
        API["HTTP API on 127.0.0.1<br/>server/src/server.ts"]
        Queue["Download queue, SSE progress,<br/>cache, history"]
        API --> Queue
    end

    subgraph Binaries["Bundled tools"]
        YTDLP["yt-dlp.exe"]
        FFMPEG["ffmpeg.exe"]
        ARIA2["aria2c.exe"]
    end

    Main -- "spawns with per-launch token" --> API
    UI -- "fetch /api/* + EventSource" --> API
    Queue --> YTDLP
    Queue --> ARIA2
    YTDLP --> FFMPEG
    Queue --> FS["Local disk<br/>Downloads folder"]
```

The Electron main process spawns the engine on a free localhost port with a random per-launch token. The renderer talks to it over HTTP and Server-Sent Events; the engine wraps `yt-dlp`, `ffmpeg` and `aria2c` as child processes and streams structured progress back.

### Project structure

```text
anygrab-pro/
├─ electron/            # Electron main + preload bridge
├─ src/                 # React renderer (components, store, services, types)
│  ├─ components/       # Views and UI primitives
│  ├─ services/         # Engine client, notifications, platform helpers
│  ├─ store/            # Zustand app store
│  └─ utils/            # Formatting helpers
├─ server/              # Download engine (Express + yt-dlp orchestration)
│  └─ src/server.ts
├─ scripts/             # Build, installer, icon and smoke-test scripts
├─ installer/           # Inno Setup script and wizard artwork
├─ build/               # Windows icon resources
├─ docs/screenshots/    # README screenshots
└─ tools/               # Speed-test page
```

## Configuration

The engine is configured through environment variables (set by the Electron main process in production):

| Variable | Default | Description |
| --- | --- | --- |
| `ANYGRAB_HOST` | `127.0.0.1` | Bind address (keep on loopback) |
| `ANYGRAB_PORT` | `3001` | Engine port |
| `ANYGRAB_TOKEN` | *(empty)* | Per-launch bearer/cookie token for `/api/*` |
| `ANYGRAB_BIN_DIR` | `server/binaries` | Directory holding yt-dlp, ffmpeg, aria2c |
| `ANYGRAB_DOWNLOAD_DIR` | `server/downloads` | Default output folder |
| `ANYGRAB_RENDERER_DIR` | `dist` | Built UI directory served by the engine |
| `ANYGRAB_CACHE_DIR` | `<binaries>/_cache` | Probe/thumbnail cache |
| `ANYGRAB_FRAGMENTS` | `16` | Parallel fragments (1–32) |
| `ANYGRAB_IMPERSONATE` | `chrome` | Browser TLS impersonation target; `0` disables |
| `ANYGRAB_GEO_BYPASS` | `0` | Set to `1` to relax geo restrictions |
| `ANYGRAB_COOKIES_FILE` | *(empty)* | Path to a Netscape cookies file |
| `ANYGRAB_JS_RUNTIME` | *(auto)* | Explicit JS runtime for yt-dlp challenges |
| `ANYGRAB_USER_DATA` | OS default | Override Electron `userData` directory |

In the app, **Settings** exposes download folder, concurrency, default quality, clipboard detection, notifications, tray behaviour, browser cookie source, parallel fragments, aria2c acceleration, H.264 preference, subtitle/chapter/metadata/thumbnail embedding and a bandwidth cap.

## Privacy

- All processing happens locally on your machine.
- No analytics, no accounts, no remote servers owned by this project.
- The only network traffic is to the video sites you choose to download from, plus optional update checks for yt-dlp and aria2c binaries.
- Cookies are read locally from your browser profile only when you enable that setting; they are never transmitted anywhere except to the site being downloaded from.

## Downloading responsibly

AnyGrab Pro is a tool for downloading content you have the right to save — your own uploads, public-domain and Creative Commons media, or content whose license or platform terms permit downloading. Respect copyright law and the terms of service of the sites you use. The authors are not responsible for misuse.

## Contributing

Issues and pull requests are welcome. Before opening a PR:

1. Keep changes focused and match the existing TypeScript/React conventions.
2. Run `npm run build` and `npm run build:server` to confirm both bundles compile.
3. Test the affected flow in the Electron app (or the dev engine + Vite setup).

## License

[MIT](LICENSE) © 2026 AnyGrab Pro
