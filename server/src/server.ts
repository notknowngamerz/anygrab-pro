import crypto from "crypto";
import dns from "dns";
import express from "express";
import { spawn, type ChildProcess } from "child_process";
import { EventEmitter } from "events";
import fs from "fs";
import http from "http";
import https from "https";
import net from "net";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import zlib from "zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The desktop shell overrides these so the engine is read/write correct when it
// runs from a read-only install directory. Standalone/dev keeps the old layout.
function envPath(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() ? path.resolve(value.trim()) : fallback;
}

const PORT = Number(process.env.ANYGRAB_PORT) || 3001;
const HOST = process.env.ANYGRAB_HOST || "127.0.0.1";
const ROOT = path.resolve(__dirname, "..");
const BINARIES_DIR = envPath("ANYGRAB_BIN_DIR", path.join(ROOT, "binaries"));
const DOWNLOADS_DIR = envPath("ANYGRAB_DOWNLOAD_DIR", path.join(ROOT, "downloads"));
const RENDERER_DIR = envPath("ANYGRAB_RENDERER_DIR", path.join(ROOT, "..", "dist"));
const YTDLP_PATH = path.join(BINARIES_DIR, "yt-dlp.exe");
const FFMPEG_PATH = path.join(BINARIES_DIR, "ffmpeg.exe");
// Optional accelerator: if the user drops aria2c.exe next to yt-dlp, use it for
// plain HTTP(S) transfers (multi-connection, better resume).
const ARIA2C_PATH = path.join(BINARIES_DIR, "aria2c.exe");
const YTDLP_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const FFMPEG_URL = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip";
const ARIA2C_URL =
  "https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip";

const MAX_CONCURRENT = 6;
const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const MAX_FRAGMENTS = 32;
// Parallel fragment fetches are the single biggest download-speed lever for
// segmented sources (YouTube, HLS, DASH). 16 saturates most home connections;
// allow tuning without a rebuild.
const FRAGMENT_COUNT = (() => {
  const raw = Number(process.env.ANYGRAB_FRAGMENTS);
  if (!Number.isFinite(raw) || raw <= 0) return 16;
  return Math.min(MAX_FRAGMENTS, Math.max(1, Math.round(raw)));
})();

// yt-dlp ships curl_cffi in its standalone build, so it can present a real
// browser TLS fingerprint. Several large sites reject the default Python
// handshake with a 403 before any extractor runs; impersonation fixes that.
// Set ANYGRAB_IMPERSONATE=0 to turn it off, or to a target name to pin one.
const IMPERSONATE_TARGET =
  process.env.ANYGRAB_IMPERSONATE === "0"
    ? ""
    : (process.env.ANYGRAB_IMPERSONATE || "chrome").trim();
// Region-block workarounds send a spoofed X-Forwarded-For. Some CDNs treat that
// as abuse, so it stays opt-in.
const GEO_BYPASS = process.env.ANYGRAB_GEO_BYPASS === "1";

const COOKIE_BROWSERS = new Set([
  "chrome",
  "edge",
  "firefox",
  "brave",
  "opera",
  "vivaldi",
  "chromium",
  "safari",
]);

function ensureDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

// Installed builds keep the binaries under Program Files, which is read-only;
// pre-shipped files need no mkdir, and failures here must not abort startup.
ensureDir(BINARIES_DIR);
ensureDir(DOWNLOADS_DIR);

// Per-machine caches live next to the binaries (or in ANYGRAB_CACHE_DIR, which
// the desktop shell points at userData for installed builds): host strategies,
// probe results, info results and thumbnails survive restarts but never
// pollute the downloads folder.
const CACHE_DIR = (() => {
  const preferred = envPath("ANYGRAB_CACHE_DIR", path.join(BINARIES_DIR, "_cache"));
  if (ensureDir(path.join(preferred, "thumbs"))) return preferred;
  const fallback = path.join(os.tmpdir(), "anygrab-cache");
  ensureDir(path.join(fallback, "thumbs"));
  return fallback;
})();
const THUMB_CACHE_DIR = path.join(CACHE_DIR, "thumbs");

// The desktop shell hands us a per-launch token so random pages on the
// machine (or the web) cannot drive the engine's API.
const ENGINE_TOKEN = (process.env.ANYGRAB_TOKEN || "").trim();

function readJsonFile<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

// Writes land through a temp file + rename so a crash never leaves half a
// JSON document behind for the next launch to trip over.
function writeJsonFile(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFile(tmp, JSON.stringify(data), (err) => {
    if (err) {
      fs.rm(tmp, { force: true }, () => {});
      return;
    }
    fs.rename(tmp, file, () => fs.rm(tmp, { force: true }, () => {}));
  });
}

// Canonical watch pages for the URL shapes people actually paste; the ladder
// then starts on the extractor that owns the link instead of burning a rung.
function normalizeMediaUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  const host = parsed.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, "");
  if (host === "youtu.be") {
    const id = parsed.pathname.split("/").filter(Boolean)[0];
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }
  if (host === "youtube.com" || host === "music.youtube.com") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    const id =
      parsed.searchParams.get("v") ||
      (["embed", "shorts", "live", "v"].includes(parts[0] || "") ? parts[1] : "");
    if (id && (parsed.searchParams.get("v") || ["embed", "shorts", "live", "v"].includes(parts[0] || ""))) {
      return `https://www.youtube.com/watch?v=${id}`;
    }
  }
  if (host === "vimeo.com") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    // /channels/staff/ID, /groups/name/videos/ID, /showcase/ID/video/ID
    const last = parts[parts.length - 1] || "";
    const idIdx = parts.indexOf("video");
    const numeric =
      idIdx >= 0 && /^\d+$/.test(parts[idIdx + 1] || "")
        ? parts[idIdx + 1]
        : /^\d+$/.test(last)
          ? last
          : "";
    if (numeric && parts.length > 1) return `https://vimeo.com/${numeric}`;
  }
  return raw;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Per-host strategy cache: which rung of the analysis path actually works for
// a site on this machine. "page" means the HTML fallback resolved it and is
// tried first next time; "ladder" remembers the exact fingerprint/cookie rung
// that succeeded so it moves to the front of the queue.
// ---------------------------------------------------------------------------
const STRATEGY_TTL_MS = 12 * 60 * 60 * 1000;
const STRATEGY_FILE = path.join(CACHE_DIR, "strategy-cache.json");
const STRATEGY_MAX = 400;

interface HostStrategy {
  mode: "page" | "ladder";
  impersonate?: string;
  browser?: string;
  relaxedTls?: boolean;
  ts: number;
}

let strategyDisk: Record<string, HostStrategy> | null = null;

function loadStrategies(): Record<string, HostStrategy> {
  if (strategyDisk) return strategyDisk;
  const raw = readJsonFile<Record<string, HostStrategy>>(STRATEGY_FILE, {});
  const now = Date.now();
  const clean: Record<string, HostStrategy> = {};
  if (raw && typeof raw === "object") {
    for (const [host, entry] of Object.entries(raw)) {
      if (
        entry &&
        (entry.mode === "page" || entry.mode === "ladder") &&
        typeof entry.ts === "number" &&
        now - entry.ts < STRATEGY_TTL_MS
      ) {
        clean[host] = entry;
      }
    }
  }
  strategyDisk = clean;
  return clean;
}

function getStrategy(url: string): HostStrategy | null {
  const host = hostOf(url);
  if (!host) return null;
  const disk = loadStrategies();
  const entry = disk[host];
  if (!entry) return null;
  if (Date.now() - entry.ts >= STRATEGY_TTL_MS) {
    delete disk[host];
    writeJsonFile(STRATEGY_FILE, disk);
    return null;
  }
  return entry;
}

function saveStrategy(
  url: string,
  patch: { mode: HostStrategy["mode"]; impersonate?: string; browser?: string; relaxedTls?: boolean },
): void {
  const host = hostOf(url);
  if (!host) return;
  const disk = loadStrategies();
  disk[host] = { ...patch, ts: Date.now() };
  const entries = Object.entries(disk);
  if (entries.length > STRATEGY_MAX) {
    entries.sort((a, b) => b[1].ts - a[1].ts);
    for (const [key] of entries.slice(STRATEGY_MAX)) delete disk[key];
  }
  writeJsonFile(STRATEGY_FILE, disk);
}

// ---------------------------------------------------------------------------
// JavaScript runtime for yt-dlp's YouTube challenge solving. yt-dlp only
// enables deno by default; node and bun are everywhere on dev boxes, so pass
// whichever exists once, after confirming the binary understands the flag.
// ---------------------------------------------------------------------------
interface JsRuntime {
  name: string;
  path: string;
}

let jsRuntimeResolved: JsRuntime | null | undefined;
let jsRuntimeArgsCache: string[] | undefined;
let jsRuntimeArgsJob: Promise<string[]> | null = null;

function findExecutableOnPath(exe: string): string {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir.replace(/^"|"$/g, ""), exe + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* keep walking PATH */
      }
    }
  }
  return "";
}

function detectJsRuntime(): JsRuntime | null {
  if (jsRuntimeResolved !== undefined) return jsRuntimeResolved;
  jsRuntimeResolved = null;
  const supported = ["deno", "node", "quickjs", "bun"];
  const configured = (process.env.ANYGRAB_JS_RUNTIME || "").trim();
  if (/^(?:0|off|none|false)$/i.test(configured)) return null;
  if (configured) {
    const colon = configured.indexOf(":");
    const name = (colon >= 0 ? configured.slice(0, colon) : configured).trim().toLowerCase();
    const explicitPath = colon >= 0 ? configured.slice(colon + 1).trim() : "";
    if (supported.includes(name)) {
      const resolved =
        explicitPath && fs.existsSync(explicitPath) ? explicitPath : findExecutableOnPath(name);
      if (resolved) {
        jsRuntimeResolved = { name, path: resolved };
        return jsRuntimeResolved;
      }
    }
  }
  for (const name of ["deno", "node", "bun", "quickjs"]) {
    const found = findExecutableOnPath(name);
    if (found) {
      jsRuntimeResolved = { name, path: found };
      return jsRuntimeResolved;
    }
  }
  return null;
}

function jsRuntimeSupportArgs(): Promise<string[]> {
  if (jsRuntimeArgsCache !== undefined) return Promise.resolve(jsRuntimeArgsCache);
  if (jsRuntimeArgsJob) return jsRuntimeArgsJob;
  const runtime = detectJsRuntime();
  if (!runtime) {
    jsRuntimeArgsCache = [];
    return Promise.resolve(jsRuntimeArgsCache);
  }
  jsRuntimeArgsJob = runCmd(YTDLP_PATH, ["--help"])
    .then(({ stdout, stderr }) => {
      const help = `${stdout}\n${stderr}`;
      jsRuntimeArgsCache = help.includes("--js-runtimes")
        ? ["--js-runtimes", `${runtime.name}:${runtime.path}`]
        : [];
      return jsRuntimeArgsCache;
    })
    .catch(() => [] as string[])
    .finally(() => {
      jsRuntimeArgsJob = null;
    });
  return jsRuntimeArgsJob;
}

// ---------------------------------------------------------------------------
// Tool versions for the Settings "About" panel. Probes run once in the
// background and are cached; /api/health never blocks on them.
// ---------------------------------------------------------------------------
interface VersionInfo {
  ytDlp: string;
  ffmpeg: string;
  aria2c: string;
  jsRuntime: string;
}

const VERSION_TTL_MS = 10 * 60 * 1000;
const EMPTY_VERSIONS: VersionInfo = { ytDlp: "", ffmpeg: "", aria2c: "", jsRuntime: "" };
let versionsCache: { at: number; data: VersionInfo } | null = null;
let versionsJob: Promise<VersionInfo> | null = null;

function firstOutputLine(text: string): string {
  return (
    stripAnsi(text)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || ""
  );
}

const EMPTY_RUN = Promise.resolve({ stdout: "", stderr: "", code: 1 });

function collectVersions(force = false): Promise<VersionInfo> {
  if (!force && versionsCache && Date.now() - versionsCache.at < VERSION_TTL_MS) {
    return Promise.resolve(versionsCache.data);
  }
  if (versionsJob) return versionsJob;
  versionsJob = (async () => {
    const runtime = detectJsRuntime();
    const [yt, ff, aria, js] = await Promise.all([
      fs.existsSync(YTDLP_PATH) ? runCmd(YTDLP_PATH, ["--version"]) : EMPTY_RUN,
      fs.existsSync(FFMPEG_PATH) ? runCmd(FFMPEG_PATH, ["-version"]) : EMPTY_RUN,
      aria2cOnDisk() ? runCmd(ARIA2C_PATH, ["--version"]) : EMPTY_RUN,
      runtime ? runCmd(runtime.path, ["--version"]) : EMPTY_RUN,
    ]);
    const ffLine = ff.code === 0 ? firstOutputLine(ff.stdout) : "";
    const data: VersionInfo = {
      ytDlp: yt.code === 0 ? firstOutputLine(yt.stdout) : "",
      ffmpeg: ffLine.match(/ffmpeg version\s+(\S+)/i)?.[1] ?? (ffLine.includes("ffmpeg") ? ffLine : ""),
      aria2c:
        aria.code === 0
          ? firstOutputLine(aria.stdout).replace(/^aria2 version\s+/i, "")
          : "",
      jsRuntime: runtime
        ? js.code === 0
          ? `${runtime.name} ${firstOutputLine(js.stdout)}`.trim()
          : runtime.name
        : "",
    };
    versionsCache = { at: Date.now(), data };
    return data;
  })().finally(() => {
    versionsJob = null;
  });
  return versionsJob;
}

interface DownloadProgress {
  progress: number;
  speedKbps: number;
  etaSec: number;
  status: string;
  file?: string;
}

interface ActiveDownload {
  id: string;
  process: ChildProcess | null;
  emitter: EventEmitter;
  startTime: number;
  timer: NodeJS.Timeout | null;
  lastProgress: DownloadProgress | null;
  storedError: Error | null;
  url: string;
  title: string;
  qualityId: string;
  destFolder: string;
  fragments: number;
  cookiesBrowser: string;
  accelerate: boolean;
  // Page origin for media links discovered from HTML; sent as --referer.
  referer: string;
  // Output options chosen at queue time.
  preferH264: boolean;
  embedSubs: boolean;
  embedChapters: boolean;
  embedMetadata: boolean;
  embedThumbnail: boolean;
  speedLimitKbps: number;
  // Last stderr lines from yt-dlp, used to explain a failure instead of
  // reporting a bare exit code.
  stderrTail: string[];
  paused: boolean;
  // Held so a resume can wait for the paused process to actually exit.
  pausedProcess: ChildProcess | null;
  done: boolean;
  doneFile: string | null;
  generation: number;
}

const downloads = new Map<string, ActiveDownload>();
const infoCache = new Map<string, { data: any; ts: number }>();
interface InfoJob {
  promise: Promise<any>;
  proc: ChildProcess | null;
  waiters: number;
  aborted: boolean;
}
const infoJobs = new Map<string, InfoJob>();
const CACHE_TTL = 10 * 60 * 1000;
const CACHE_MAX = 200;
const INFO_TIMEOUT_MS = 120_000;

function downloadFile(url: string, dest: string, redirects = 0): Promise<void> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https:") ? https : http;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = lib.get(url, (res) => {
      const status = res.statusCode ?? 0;
      // GitHub release URLs redirect to a CDN; follow them instead of failing.
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) {
          fail(new Error("Too many redirects while downloading"));
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        downloadFile(next, dest, redirects + 1).then(
          () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          },
          fail,
        );
        return;
      }
      if (status !== 200) {
        res.resume();
        fail(new Error(`Failed to download: HTTP ${status}`));
        return;
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on("finish", () => file.close(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }));
      file.on("error", fail);
      res.on("error", (err) => {
        file.destroy();
        fail(err);
      });
    });
    req.on("error", fail);
    req.setTimeout(30000, () => {
      req.destroy(new Error("Download timed out"));
    });
  });
}

// Download to a temp file and only move it into place once it is complete, so a
// failed/partial download can never be mistaken for a working binary.
async function downloadBinary(url: string, dest: string): Promise<void> {
  const tmp = `${dest}.download`;
  await fs.promises.rm(tmp, { force: true }).catch(() => {});
  try {
    await downloadFile(url, tmp);
    const stat = await fs.promises.stat(tmp);
    if (stat.size < 1024 * 1024) {
      throw new Error(`Downloaded file is unexpectedly small (${stat.size} bytes)`);
    }
    await fs.promises.rm(dest, { force: true }).catch(() => {});
    await fs.promises.rename(tmp, dest);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

let ytDlpJob: Promise<void> | null = null;

// Touch the executable once at startup so the OS loads it into the file cache.
// Without this, the very first Analyze click pays the cold-start cost (which
// can be many seconds on machines with real-time antivirus scanning).
function warmYtDlp() {
  if (!fs.existsSync(YTDLP_PATH)) return;
  try {
    const proc = spawn(YTDLP_PATH, ["--version"], {
      stdio: "ignore",
      windowsHide: true,
    });
    proc.on("error", () => {});
    proc.unref();
  } catch {
    /* warm-up is best-effort */
  }
}

function ensureYtDlp(): Promise<void> {
  if (fs.existsSync(YTDLP_PATH) && fs.statSync(YTDLP_PATH).size > 1024 * 1024) {
    return Promise.resolve();
  }
  ytDlpJob ??= (async () => {
    console.log("Downloading yt-dlp...");
    await downloadBinary(YTDLP_URL, YTDLP_PATH);
    console.log("yt-dlp ready.");
  })().finally(() => {
    ytDlpJob = null;
  });
  return ytDlpJob;
}

let ffmpegReady = false;
let ffmpegJob: Promise<boolean> | null = null;

function ffmpegOnDisk(): boolean {
  try {
    return fs.statSync(FFMPEG_PATH).size > 1024 * 1024;
  } catch {
    return false;
  }
}

function ensureFfmpeg(): Promise<boolean> {
  ffmpegJob ??= (async () => {
    if (ffmpegOnDisk()) return true;
    const { code } = await runCmd("where", ["ffmpeg"]);
    if (code === 0) return true;
    console.log("ffmpeg not found; downloading it (one time only)...");
    try {
      await installFfmpeg();
      return true;
    } catch (err: any) {
      console.warn(
        `ffmpeg is unavailable (${err?.message ?? err}); video+audio merges may fail.`,
      );
      return false;
    }
  })()
    .catch(() => false)
    .finally(() => {
      ffmpegJob = null;
    });
  return ffmpegJob.then((ok) => {
    ffmpegReady = ok;
    return ok;
  });
}

function findFileRecursive(dir: string, fileName: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFileRecursive(full, fileName);
      if (nested) return nested;
    } else if (entry.name.toLowerCase() === fileName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

async function installFfmpeg(): Promise<void> {
  const zipPath = path.join(BINARIES_DIR, "ffmpeg.zip");
  const extractDir = path.join(BINARIES_DIR, "_ffmpeg_extract");
  await downloadBinary(FFMPEG_URL, zipPath);
  await fs.promises.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  await fs.promises.mkdir(extractDir, { recursive: true });
  try {
    const tar = await runCmd("tar", ["-xf", zipPath, "-C", extractDir]);
    if (tar.code !== 0) throw new Error(tar.stderr.trim() || "tar failed");
  } catch {
    // Fall back to PowerShell's Expand-Archive when bsdtar is unavailable.
    const script = `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${extractDir}' -Force`;
    const { code, stderr } = await runCmd("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    if (code !== 0) throw new Error(stderr.trim() || "Failed to extract ffmpeg archive");
  }
  const extracted = findFileRecursive(extractDir, "ffmpeg.exe");
  if (!extracted) throw new Error("ffmpeg.exe not found in the downloaded archive");
  await fs.promises.copyFile(extracted, FFMPEG_PATH);
  await fs.promises.rm(zipPath, { force: true }).catch(() => {});
  await fs.promises.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  console.log("ffmpeg ready.");
}

function runCmd(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: { stdout: string; stderr: string; code: number }) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    proc.stdout?.on("data", (d) => (out += d.toString()));
    proc.stderr?.on("data", (d) => (err += d.toString()));
    proc.on("error", (e) => finish({ stdout: out, stderr: e.message, code: 1 }));
    proc.on("close", (code) => finish({ stdout: out, stderr: err, code: code ?? 1 }));
  });
}

let impersonateCache: boolean | null = null;
let impersonateJob: Promise<boolean> | null = null;

// Probe once per run. Not every yt-dlp build carries curl_cffi, and passing
// --impersonate to a build without it makes every request fail.
function impersonationSupported(): Promise<boolean> {
  if (!IMPERSONATE_TARGET) return Promise.resolve(false);
  if (impersonateCache !== null) return Promise.resolve(impersonateCache);
  impersonateJob ??= (async () => {
    if (!fs.existsSync(YTDLP_PATH)) return false;
    const { stdout, stderr, code } = await runCmd(YTDLP_PATH, [
      "--ignore-config",
      "--list-impersonate-targets",
    ]);
    return code === 0 && /curl_cffi/i.test(`${stdout}\n${stderr}`);
  })()
    .then((ok) => {
      impersonateCache = ok;
      return ok;
    })
    .catch(() => {
      impersonateCache = false;
      return false;
    })
    .finally(() => {
      impersonateJob = null;
    });
  return impersonateJob;
}

let aria2Cache: boolean | null = null;
let aria2Job: Promise<boolean> | null = null;

function aria2cOnDisk(): boolean {
  try {
    return fs.statSync(ARIA2C_PATH).size > 512 * 1024;
  } catch {
    return false;
  }
}

// aria2c turns a single-connection progressive download into 16 ranged
// connections. Only plain http(s) is routed to it; fragmented streams stay on
// yt-dlp's native downloader where --concurrent-fragments is the right lever.
function ensureAria2c(): Promise<boolean> {
  if (aria2cOnDisk()) return Promise.resolve(true);
  if (aria2Cache === false) return Promise.resolve(false);
  aria2Job ??= (async () => {
    const zipPath = path.join(BINARIES_DIR, "aria2.zip");
    const extractDir = path.join(BINARIES_DIR, "_aria2_extract");
    try {
      console.log("Downloading aria2c...");
      await downloadBinary(ARIA2C_URL, zipPath);
      await fs.promises.rm(extractDir, { recursive: true, force: true }).catch(() => {});
      await fs.promises.mkdir(extractDir, { recursive: true });
      const tar = await runCmd("tar", ["-xf", zipPath, "-C", extractDir]);
      if (tar.code !== 0) throw new Error(tar.stderr.trim() || "tar failed");
      const found = findFileRecursive(extractDir, "aria2c.exe");
      if (!found) throw new Error("aria2c.exe not found in the downloaded archive");
      await fs.promises.copyFile(found, ARIA2C_PATH);
      await fs.promises.rm(zipPath, { force: true }).catch(() => {});
      await fs.promises.rm(extractDir, { recursive: true, force: true }).catch(() => {});
      console.log("aria2c ready.");
      return true;
    } catch (err: any) {
      console.warn(`aria2c unavailable (${err?.message ?? err}); using the built-in downloader.`);
      return false;
    } finally {
      await fs.promises.rm(zipPath, { force: true }).catch(() => {});
    }
  })()
    .then((ok) => {
      aria2Cache = ok;
      return ok;
    })
    .finally(() => {
      aria2Job = null;
    });
  return aria2Job;
}

// "auto" is the default: try without cookies first, then each browser whose
// cookie store exists on this machine. An explicit browser gets that rung
// first. "none" disables browser cookies entirely. A spec may carry a profile
// ("chrome:Profile 1"); only the name before the colon is validated.
function cookieBrowserBase(spec: string): string {
  return spec.split(":")[0].trim().toLowerCase();
}

function cookieMode(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  const lower = value.toLowerCase();
  if (lower === "none" || lower === "auto") return lower;
  if (value && COOKIE_BROWSERS.has(cookieBrowserBase(value))) return value;
  return "auto";
}

// A Netscape cookies.txt beats a live browser profile: no locked database, no
// profile guessing, and it survives browser updates. Drop one in the binaries
// folder (or point ANYGRAB_COOKIES_FILE at it) and it is used automatically.
function cookieFile(): string | null {
  const candidates = [
    process.env.ANYGRAB_COOKIES_FILE?.trim() || "",
    path.join(BINARIES_DIR, "cookies.txt"),
    path.join(DOWNLOADS_DIR, "cookies.txt"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).size > 0) return candidate;
    } catch {
      /* try the next location */
    }
  }
  return null;
}

function chromiumUserDataDir(browser: string): string | null {
  const local =
    process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), "AppData", "Local");
  switch (browser) {
    case "chrome":
      return path.join(local, "Google", "Chrome", "User Data");
    case "edge":
      return path.join(local, "Microsoft", "Edge", "User Data");
    case "brave":
      return path.join(local, "BraveSoftware", "Brave-Browser", "User Data");
    case "vivaldi":
      return path.join(local, "Vivaldi", "User Data");
    case "chromium":
      return path.join(local, "Chromium", "User Data");
    default:
      return null;
  }
}

// Current Chrome/Edge builds wrap the cookie key with an app-bound DPAPI layer
// that yt-dlp cannot unlock from a normal user token; the Local State file
// carries the marker, so we can skip probing (and stall on) such stores.
function chromeAppBoundEncrypted(browser: string): boolean {
  const dir = chromiumUserDataDir(browser);
  if (!dir) return false;
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dir, "Local State"), "utf8"));
    const key = state?.os_crypt?.app_bound_encrypted_key;
    return typeof key === "string" && key.length > 0;
  } catch {
    return false;
  }
}

function browserCookieStore(browser: string): boolean {
  const roaming =
    process.env.APPDATA?.trim() || path.join(os.homedir(), "AppData", "Roaming");
  const chromiumDir = chromiumUserDataDir(browser);
  if (chromiumDir) {
    for (const rel of [
      path.join("Default", "Network", "Cookies"),
      path.join("Default", "Cookies"),
    ]) {
      try {
        if (fs.statSync(path.join(chromiumDir, rel)).size > 0) return true;
      } catch {
        /* keep looking */
      }
    }
    return false;
  }
  switch (browser) {
    case "opera": {
      const base = path.join(roaming, "Opera Software", "Opera Stable");
      for (const rel of [path.join("Network", "Cookies"), "Cookies"]) {
        try {
          if (fs.statSync(path.join(base, rel)).size > 0) return true;
        } catch {
          /* keep looking */
        }
      }
      return false;
    }
    case "firefox": {
      const profiles = path.join(roaming, "Mozilla", "Firefox", "Profiles");
      try {
        return fs
          .readdirSync(profiles, { withFileTypes: true })
          .some(
            (entry) =>
              entry.isDirectory() &&
              fs.existsSync(path.join(profiles, entry.name, "cookies.sqlite")),
          );
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

// Probing the filesystem tells the retry ladder which cookie sources are worth
// trying. Stat calls are cheap, but a short cache keeps repeat analyses free.
const DETECT_TTL_MS = 60_000;
let detectedCache: { at: number; list: string[] } | null = null;

function detectedBrowsers(): string[] {
  if (detectedCache && Date.now() - detectedCache.at < DETECT_TTL_MS) {
    return detectedCache.list;
  }
  const list = [...COOKIE_BROWSERS].filter(browserCookieStore);
  detectedCache = { at: Date.now(), list };
  return list;
}

async function cookieCandidates(mode: string): Promise<string[]> {
  if (mode === "none") return [];
  // Explicit choices may be "chrome:Profile 1"; the profile rides along to
  // --cookies-from-browser while probes stay keyed by browser name.
  const list =
    mode === "auto"
      ? detectedBrowsers()
      : COOKIE_BROWSERS.has(cookieBrowserBase(mode))
        ? [mode]
        : [];
  if (cookieFile()) return list;
  const readable: string[] = [];
  for (const spec of list) {
    if (await cookieStoreReadable(spec)) readable.push(spec);
  }
  return readable;
}

function cookieArgs(browser: string): string[] {
  const file = cookieFile();
  if (file) return ["--cookies", file];
  return browser ? ["--cookies-from-browser", browser] : [];
}

// Recent Chrome/Edge builds on Windows encrypt cookies with app-bound DPAPI
// keys. yt-dlp can sit for minutes trying to decrypt them and then fail. The
// Local State marker catches those stores without a subprocess; everything
// else gets one cached probe per browser, capped at a few seconds, persisted
// for a day so restarts do not pay for it again.
const COOKIE_PROBE_TIMEOUT_MS = 8_000;
const COOKIE_PROBE_DISK_TTL_MS = 24 * 60 * 60 * 1000;
const PROBE_FILE = path.join(CACHE_DIR, "cookie-probe.json");
const cookieProbeCache = new Map<string, { at: number; ok: boolean }>();
const cookieProbeJobs = new Map<string, Promise<boolean>>();
let cookieProbeDisk: Record<string, { at: number; ok: boolean }> | null = null;

function loadProbeDisk(): Record<string, { at: number; ok: boolean }> {
  if (!cookieProbeDisk) {
    const stored = readJsonFile<Record<string, { at: number; ok: boolean }>>(PROBE_FILE, {});
    cookieProbeDisk = stored && typeof stored === "object" ? stored : {};
  }
  return cookieProbeDisk;
}

function rememberProbe(browser: string, ok: boolean): void {
  cookieProbeCache.set(browser, { at: Date.now(), ok });
  const disk = loadProbeDisk();
  disk[browser] = { at: Date.now(), ok };
  writeJsonFile(PROBE_FILE, disk);
}

function cookieStoreReadable(spec: string): Promise<boolean> {
  if (cookieFile()) return Promise.resolve(true);
  const browser = cookieBrowserBase(spec);
  const cached = cookieProbeCache.get(browser);
  if (cached && Date.now() - cached.at < DETECT_TTL_MS) {
    return Promise.resolve(cached.ok);
  }
  const diskEntry = loadProbeDisk()[browser];
  if (diskEntry && Date.now() - diskEntry.at < COOKIE_PROBE_DISK_TTL_MS) {
    cookieProbeCache.set(browser, { at: Date.now(), ok: diskEntry.ok });
    return Promise.resolve(diskEntry.ok);
  }
  if (chromeAppBoundEncrypted(browser)) {
    rememberProbe(browser, false);
    return Promise.resolve(false);
  }
  const pending = cookieProbeJobs.get(browser);
  if (pending) return pending;

  const job = (async () => {
    let ok = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      ok = await new Promise<boolean>((resolve) => {
        const proc = spawn(
          YTDLP_PATH,
          [
            "--ignore-config",
            "--simulate",
            "--no-warnings",
            "--no-playlist",
            "--cookies-from-browser",
            browser,
            // Port 9 refuses instantly on every platform; whether yt-dlp
            // reaches the connection error or dies while reading the store is
            // what the probe measures.
            "http://127.0.0.1:9/",
          ],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
        let stderr = "";
        let resolved = false;
        const done = (value: boolean) => {
          if (resolved) return;
          resolved = true;
          if (timer) clearTimeout(timer);
          resolve(value);
        };
        timer = setTimeout(() => {
          killTree(proc);
          done(false);
        }, COOKIE_PROBE_TIMEOUT_MS);
        timer.unref?.();
        proc.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        proc.on("error", () => done(false));
        proc.on("close", () => {
          // A cookie-store failure names cookies/decryption; anything else
          // (unsupported URL, connection refused) means the store loaded.
          const storeFailure =
            /\b(cookie|cookies|dpapi|decrypt|decryption|keyring|keychain|nss)\b/i.test(stderr) &&
            /\b(failed|error|could not|unable|unsupported|cannot)\b/i.test(stderr);
          done(!storeFailure);
        });
      });
    } catch {
      ok = false;
    }
    rememberProbe(browser, ok);
    cookieProbeJobs.delete(browser);
    return ok;
  })();
  cookieProbeJobs.set(browser, job);
  return job;
}

// Run at startup so the first /api/config and the first gated analysis find
// probe answers ready instead of waiting out the timeout.
function warmCookieProbes(): void {
  if (cookieFile()) return;
  for (const browser of detectedBrowsers()) void cookieStoreReadable(browser);
}

// A download gets one attempt, while analysis gets a ladder. So "auto" stays
// anonymous here unless analysis reported the browser session that resolved
// the link (cookieSource); that avoids failing on a locked public profile.
function downloadCookieArgs(mode: string): string[] {
  if (mode === "none" || mode === "auto") return cookieArgs("");
  return cookieArgs(mode);
}

function lastErrorLine(raw: string): string {
  const lines = stripAnsi(raw || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const errors = lines.filter((line) => /^ERROR:/i.test(line));
  const line = (errors.length ? errors[errors.length - 1] : lines[lines.length - 1]) ?? "";
  return line.replace(/^ERROR:\s*/i, "").slice(0, 300);
}

// Turn yt-dlp's stderr into one actionable sentence. Raw stderr is a wall of
// Python noise that tells a user nothing about what to actually change.
function explainFailure(raw: string, browser: string): string {
  const text = stripAnsi(raw || "");
  const lower = text.toLowerCase();
  if (/could not copy.*cookie database|failed to decrypt|cookie database.*locked/i.test(lower)) {
    const name = browser ? browser[0].toUpperCase() + browser.slice(1) : "The browser";
    return `Close ${name} completely and retry — its cookie database is locked while it runs.`;
  }
  if (/sign in to confirm|confirm you.{0,3}re not a bot/i.test(lower)) {
    return "The site is asking for human verification. Turn on browser cookies in Settings and retry.";
  }
  if (/login required|requires authentication|only works when logged|use --cookies|provide account credentials|private video|this video is private|members-only|sign in to/i.test(lower)) {
    return "This video needs a signed-in session. Turn on browser cookies in Settings and retry.";
  }
  if (/unsupported url/i.test(lower)) {
    return "This site is not supported by the current extractor. Try a direct video link.";
  }
  if (/http error 403|403 forbidden/i.test(lower)) {
    return "The site refused the request (403). Turn on browser cookies in Settings and retry.";
  }
  if (/http error 429|too many requests/i.test(lower)) {
    return "The site is rate limiting this connection. Wait a minute and retry.";
  }
  if (/unable to extract|no video formats found|no formats found|no suitable formats/i.test(lower)) {
    return "The site changed its player and the extractor needs an update.";
  }
  if (/timed out|timeout/i.test(lower)) {
    return "The site took too long to respond. Check the link and try again.";
  }
  return lastErrorLine(text) || "The download engine could not read this link.";
}

// Some extractors print a banner line before the JSON document; -J guarantees
// one object, this just makes the read tolerant of anything around it.
function parseJsonLoose(raw: string): any {
  const text = raw.trim();
  if (!text) throw new Error("The engine returned no video data.");
  try {
    return JSON.parse(text);
  } catch {
    /* fall through */
  }
  const start = text.indexOf("{");
  if (start >= 0) {
    try {
      return JSON.parse(text.slice(start));
    } catch {
      /* fall through */
    }
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith("{"));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* try the previous line */
    }
  }
  throw new Error("Could not parse the video info returned by the engine.");
}

function pickHeight(format: any): number {
  const direct = Number(format?.height);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  // Plenty of extractors leave height null but fill resolution or format_note.
  const resolution = typeof format?.resolution === "string" ? format.resolution : "";
  const dims = resolution.match(/(\d{2,4})\s*[x×]\s*(\d{2,4})/i);
  if (dims) {
    const h = Number(dims[2]);
    if (Number.isFinite(h) && h > 0) return h;
  }
  const note = typeof format?.format_note === "string" ? format.format_note : "";
  const fromNote = note.match(/(\d{3,4})\s*p/i);
  if (fromNote) return Number(fromNote[1]);
  return 0;
}

function mediaFormat(ext: unknown): "mp4" | "webm" | "mkv" {
  const value = typeof ext === "string" ? ext.toLowerCase() : "";
  return value === "webm" || value === "mkv" ? value : "mp4";
}

// bv*+ba/b is yt-dlp's own "best" expression. The star is what makes it work
// beyond YouTube: it accepts muxed-only formats, so a site with no separate
// audio stream still resolves instead of failing every alternative.
function formatArgs(qualityId: string, preferH264 = false): string[] {
  if (qualityId === "mp3-320") {
    return ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "320K"];
  }
  if (qualityId === "m4a-best") {
    return ["-f", "ba[ext=m4a]/ba/b", "-x", "--audio-format", "m4a", "--audio-quality", "0"];
  }
  const height = qualityId.match(/^(\d+)p$/);
  const args = ["-f", "bv*+ba/b"];
  // Compatibility sort: prefer H.264 within the chosen resolution so the mp4
  // plays everywhere (phones, TVs, editors) instead of landing AV1/VP9.
  if (height) {
    args.push(
      "-S",
      preferH264
        ? `res:${height[1]},vcodec:h264,ext:mp4:m4a`
        : `res:${height[1]},ext:mp4:m4a`,
    );
  } else if (preferH264) {
    args.push("-S", "res,vcodec:h264,ext:mp4:m4a");
  }
  // mp4/mkv means "whichever container the codecs actually fit". Forcing mp4
  // alone hard-fails on VP9/Opus and AV1/Opus sources.
  args.push("--merge-output-format", "mp4/mkv");
  return args;
}

function shortId(id: string): string {
  return id.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "download";
}

// yt-dlp treats '%' as the start of an output template token and Windows rejects
// several characters in file names, so strip everything problematic.
function safeFileName(input: string): string {
  const cleaned = String(input || "")
    .replace(/[<>:"/\\|?*%\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  return cleaned.slice(0, 100).trim() || "video";
}

function outputBase(title: string, id: string): string {
  return `${safeFileName(title)} [${shortId(id)}]`;
}

// Give a lone download every parallel slot; when several run at once, share the
// connection budget instead of oversubscribing the link.
function fragmentCountForLoad(requested: number, active: number): number {
  const base = Math.min(MAX_FRAGMENTS, Math.max(1, Math.round(requested)));
  if (active <= 1) return base;
  if (active <= 3) return Math.max(4, Math.round(base / 2));
  return Math.max(2, Math.round(base / 4));
}

async function ytdlpArgs(entry: ActiveDownload): Promise<string[]> {
  const {
    id,
    title,
    url,
    qualityId,
    destFolder,
    fragments,
    cookiesBrowser,
    accelerate,
    referer,
    speedLimitKbps,
  } = entry;
  const audioOnly = qualityId === "mp3-320" || qualityId === "m4a-best";
  const args = [
    "--ignore-config",
    ...formatArgs(qualityId, entry.preferH264),
    "-o", path.join(destFolder, `${outputBase(title, id)}.%(ext)s`),
    "--newline",
    "--progress",
    // One machine-readable line per tick; the UI parser reads these instead of
    // scraping the human progress bar.
    "--progress-template",
    "download:anygrab:%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s",
    "--no-colors",
    "--no-warnings",
    "--no-playlist",
    "--continue",
    // Fragment concurrency is the main throughput lever for HLS/DASH sources.
    "--concurrent-fragments", String(fragments),
    "--buffer-size", "16M",
    "--socket-timeout", "20",
    "--retries", "10",
    "--fragment-retries", "10",
    "--extractor-retries", "3",
    "--no-mtime",
    "--add-header", "Accept-Language: en-US,en;q=0.9",
  ];
  if (GEO_BYPASS) args.push("--geo-bypass");
  if (await impersonationSupported()) args.push("--impersonate", IMPERSONATE_TARGET);
  args.push(...(await jsRuntimeSupportArgs()));
  // Media discovered from a page needs the page origin as referer or the CDN
  // answers 403.
  if (referer) args.push("--referer", referer);
  args.push(...downloadCookieArgs(cookiesBrowser));
  // Post-processing embeds. Subtitles only make sense on video containers.
  if (entry.embedSubs && !audioOnly) {
    args.push("--embed-subs", "--sub-langs", "en.*,en");
  }
  if (entry.embedChapters) args.push("--embed-chapters");
  if (entry.embedMetadata) args.push("--embed-metadata");
  if (entry.embedThumbnail) args.push("--embed-thumbnail");
  if (speedLimitKbps > 0) args.push("--limit-rate", `${speedLimitKbps}K`);
  // Scoped to plain http(s) on purpose: handing HLS/DASH fragments to aria2c
  // spawns one process per fragment and is slower than the native downloader.
  if (accelerate && (await ensureAria2c())) {
    const perServer = Math.min(16, Math.max(1, fragments));
    const ariaArgs =
      `aria2c:-x${fragments} -s${fragments} -k1M --min-split-size=1M ` +
      `--max-connection-per-server=${perServer} --file-allocation=none --continue=true` +
      (speedLimitKbps > 0 ? ` --max-download-limit=${speedLimitKbps}K` : "");
    args.push(
      "--downloader", "http,https:aria2c",
      "--downloader-args", ariaArgs,
    );
  }
  if (fs.existsSync(FFMPEG_PATH)) args.push("--ffmpeg-location", FFMPEG_PATH);
  args.push(url);
  return args;
}

function stripAnsi(value: string): string {
  return value.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
}

// Only real progress lines should move the bar. Returning an object for every
// stderr line (like "Destination: ...") used to reset progress to 0%.
function parseProgressLine(raw: string): DownloadProgress | null {
  const line = stripAnsi(raw).trim();
  if (!line) return null;

  // Structured tick from --progress-template:
  //   anygrab:status|downloaded|total|total_estimate|speed|eta|frag_index|frag_count
  // Missing numbers arrive as "NA" or "None"; every field is optional.
  if (line.startsWith("anygrab:")) {
    const parts = line.slice("anygrab:".length).split("|");
    const num = (value: string | undefined): number => {
      if (value === undefined) return NaN;
      const trimmed = value.trim();
      if (!trimmed || /^(?:na|none|null)$/i.test(trimmed)) return NaN;
      return Number(trimmed);
    };
    const statusRaw = (parts[0] || "").trim().toLowerCase();
    if (statusRaw === "error") return null;
    if (statusRaw === "finished") {
      return { progress: 100, speedKbps: 0, etaSec: 0, status: "processing" };
    }
    const downloaded = num(parts[1]);
    const totalBytes = num(parts[2]);
    const totalEstimate = num(parts[3]);
    const total = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : totalEstimate;
    let progress = 0;
    if (Number.isFinite(downloaded) && downloaded >= 0 && Number.isFinite(total) && total > 0) {
      progress = (downloaded / total) * 100;
    }
    const fragIndex = num(parts[6]);
    const fragCount = num(parts[7]);
    if (Number.isFinite(fragIndex) && Number.isFinite(fragCount) && fragCount > 0) {
      progress = (Math.min(fragIndex, fragCount) / fragCount) * 100;
    }
    const speed = num(parts[4]);
    const speedKbps = Number.isFinite(speed) && speed > 0 ? speed / 1024 : 0;
    const eta = num(parts[5]);
    const etaSec = Number.isFinite(eta) && eta > 0 ? eta : 0;
    return {
      progress: Math.min(100, Math.max(0, progress)),
      speedKbps,
      etaSec,
      status: "downloading",
    };
  }

  const merging =
    /\[Merger\]|Merging formats|\[ExtractAudio\]|\[VideoConvertor\]|\[FixupM/i.test(line);
  const already = /has already been downloaded/i.test(line);
  if (!line.includes("[download]") && !merging && !already) return null;

  const pctMatch = line.match(/(\d{1,3}(?:\.\d+)?)%/);
  if (!pctMatch && !merging && !already) return null;

  let progress = pctMatch ? parseFloat(pctMatch[1]) : 100;

  // With --concurrent-fragments the reported percentage jitters because the
  // size estimate changes per fragment. The fragment counter is stable.
  const fragMatch = line.match(/\(frag\s+(\d+)\/(\d+)\)/i);
  if (fragMatch) {
    const index = parseInt(fragMatch[1], 10);
    const count = parseInt(fragMatch[2], 10);
    if (count > 0) progress = (Math.min(index, count) / count) * 100;
  }

  progress = Math.min(100, Math.max(0, progress));

  let speedKbps = 0;
  const speedMatch = line.match(/at\s+([\d.]+)\s*([KMG]?)i?B\/s/i);
  if (speedMatch) {
    const val = parseFloat(speedMatch[1]);
    const unit = speedMatch[2].toUpperCase();
    speedKbps = unit === "M" ? val * 1024 : unit === "G" ? val * 1024 * 1024 : val;
  }

  let etaSec = 0;
  const etaMatch = line.match(/ETA\s+(\d+):(\d+)(?::(\d+))?/i);
  if (etaMatch) {
    etaSec = etaMatch[3]
      ? parseInt(etaMatch[1], 10) * 3600 + parseInt(etaMatch[2], 10) * 60 + parseInt(etaMatch[3], 10)
      : parseInt(etaMatch[1], 10) * 60 + parseInt(etaMatch[2], 10);
  }

  // Video and audio streams report their own 100%, so only real post-processing
  // lines switch the phase. The client shows "finishing" for a full bar.
  const status = merging || already ? "processing" : "downloading";
  return { progress, speedKbps, etaSec, status };
}

function infoAbortError(): Error {
  const err = new Error("Analysis canceled");
  err.name = "AbortError";
  return err;
}

const INFO_ATTEMPT_TIMEOUT_MS = 45_000;

// Errors that a different cookie jar, TLS handshake or fingerprint might fix.
// Anything else (video removed, bad URL) stops the ladder early.
const RETRYABLE_INFO_ERROR =
  /http error (?:403|429|5\d\d)|forbidden|too many requests|sign in to confirm|confirm you.{0,3}re not a bot|login required|requires authentication|only works when logged|provide account credentials|private video|members-only|use --cookies|cookie database|could not copy.*cookie|failed to decrypt|eof occurred|connection (?:reset|refused|aborted|error)|unable to download webpage|timed out|timeout|network is unreachable|getaddrinfo|failed to resolve|unable to extract|no video formats found|no formats found|no suitable formats|requested format is not available|unsupported url/i;

const CERT_ERROR_RE = /certificate|ssl|self[- ]signed|unable to get local issuer|CERT_/i;

// "This video needs a login" is not a fingerprint problem: another curl_cffi
// impersonation asks the same site the same question and gets the same answer,
// so the ladder breaks to the page fallback instead of burning two more runs.
const SESSION_ERROR_RE =
  /only works when logged|provide account credentials|use --cookies|login required|requires authentication|private video|members-only|this video is private|create an account|sign in to view/i;

interface InfoAttempt {
  impersonate: string;
  browser: string;
  referer?: string;
  relaxedTls?: boolean;
}

async function buildInfoArgs(url: string, attempt: InfoAttempt): Promise<string[]> {
  const args = [
    // -J (dump-single-json) is the important one: -j emits one document per
    // entry, so any multi-entry page produced unparseable output.
    "-J",
    "--ignore-config",
    "--no-playlist",
    "--no-warnings",
    "--socket-timeout", "20",
    "--retries", "5",
    "--extractor-retries", "3",
    "--add-header", "Accept-Language: en-US,en;q=0.9",
  ];
  if (attempt.impersonate) args.push("--impersonate", attempt.impersonate);
  if (attempt.relaxedTls) args.push("--no-check-certificates");
  if (attempt.referer) args.push("--referer", attempt.referer);
  // Analysis deliberately skips --js-runtimes: the YouTube extractor spends
  // ~4 s solving JS challenges that only affect some extra formats; the
  // resolution ladder is identical without it, and downloads still pass it.
  args.push(...cookieArgs(attempt.browser), url);
  return args;
}

interface RawRun {
  stdout: string;
  stderr: string;
  code: number;
  timedOut: boolean;
}

// One yt-dlp -J invocation with its own timeout. Client aborts are tracked on
// the shared job so killing the process mid-rung is still a cancel.
function runYtDlpJson(args: string[], timeoutMs: number, job: InfoJob): Promise<RawRun> {
  return new Promise((resolve, reject) => {
    const proc = spawn(YTDLP_PATH, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    job.proc = proc;
    let out = "";
    let err = "";
    let settled = false;
    let timer: NodeJS.Timeout;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (job.proc === proc) job.proc = null;
      fn();
    };

    timer = setTimeout(() => {
      if (settled) return;
      killTree(proc);
      finish(() => resolve({ stdout: out, stderr: err, code: 1, timedOut: true }));
    }, timeoutMs);
    timer.unref?.();

    proc.on("error", (spawnErr) => finish(() => reject(spawnErr)));
    proc.stdout.on("data", (d) => (out += d.toString()));
    proc.stderr.on("data", (d) => (err += d.toString()));
    proc.on("close", (c) => {
      finish(() => resolve({ stdout: out, stderr: err, code: c ?? 1, timedOut: false }));
    });

    if (job.aborted) killTree(proc);
  });
}

async function runInfoProcess(url: string, cookiesBrowser: string, job: InfoJob): Promise<any> {
  await ensureYtDlp();
  if (job.aborted) throw infoAbortError();

  const started = Date.now();
  const primary = (await impersonationSupported()) ? IMPERSONATE_TARGET : "";
  const alternates = primary
    ? ["firefox", "safari"].filter((target) => target !== primary.toLowerCase())
    : [];
  const browsers = cookieFile() ? [] : await cookieCandidates(cookiesBrowser);
  const strategy = getStrategy(url);

  const attempts: InfoAttempt[] = [];
  const add = (attempt: InfoAttempt) => {
    const exists = attempts.some(
      (a) =>
        a.impersonate === attempt.impersonate &&
        a.browser === attempt.browser &&
        Boolean(a.relaxedTls) === Boolean(attempt.relaxedTls),
    );
    if (!exists) attempts.push(attempt);
  };

  if (cookiesBrowser === "auto") {
    // Public sites answer fastest without touching a browser profile; the
    // cookie rungs exist for the ones that say "log in" or "not a bot".
    add({ impersonate: primary, browser: "" });
    for (const browser of browsers) add({ impersonate: primary, browser });
  } else if (cookiesBrowser === "none") {
    add({ impersonate: primary, browser: "" });
  } else {
    // Explicit choice goes first; an anonymous rung stays as a safety net in
    // case that profile is locked or its session is stale.
    add({ impersonate: primary, browser: cookiesBrowser });
    add({ impersonate: primary, browser: "" });
  }
  // fingerprint alternates are queued on demand (see the failure branch below).

  // A host that needed a particular rung last time starts on that rung today.
  if (strategy?.mode === "ladder") {
    const wantImpersonate = strategy.impersonate || "";
    const wantBrowser = strategy.browser || "";
    const wantRelaxed = Boolean(strategy.relaxedTls);
    const match = attempts.findIndex(
      (a) =>
        a.impersonate === wantImpersonate &&
        a.browser === wantBrowser &&
        Boolean(a.relaxedTls) === wantRelaxed,
    );
    if (match > 0) {
      const [rung] = attempts.splice(match, 1);
      attempts.unshift(rung);
    } else if (match < 0 && wantRelaxed) {
      const base = attempts.findIndex(
        (a) => a.impersonate === wantImpersonate && a.browser === wantBrowser,
      );
      if (base >= 0) attempts.unshift({ ...attempts[base], relaxedTls: true });
    }
  }

  // Hosts that only answered through the HTML fallback skip the ladder first.
  let pageAttempted = false;
  const tryPage = async (): Promise<any | null> => {
    if (job.aborted || Date.now() - started >= INFO_TIMEOUT_MS - 8000) return null;
    pageAttempted = true;
    try {
      return await discoverMedia(url, primary, job);
    } catch (err: any) {
      if (err?.name === "AbortError" || job.aborted) throw infoAbortError();
      return null;
    }
  };
  if (strategy?.mode === "page") {
    const discovered = await tryPage();
    if (discovered) return discovered;
  }

  // For a host with no ladder history, read the page HTML in parallel with
  // the first extractor rung. It is one cheap GET (no yt-dlp process), so a
  // site that needs the HTML fallback pays only the first rung's timeout and
  // skips the rest of the ladder; a successful rung discards the plan.
  let prefetchedPlanValue: PagePlan | null = null;
  let prefetchedPlanDone = false;
  const prefetchedPlan: Promise<PagePlan | null> | null =
    !pageAttempted && strategy?.mode !== "ladder"
      ? buildPagePlan(url, job)
          .catch(() => null)
          .then((plan) => {
            prefetchedPlanValue = plan;
            prefetchedPlanDone = true;
            return plan;
          })
      : null;
  // Once the page has been read and actually lists playable media, another
  // fingerprint rung is unlikely to beat a ready candidate list.
  const pageHasCandidates = () =>
    prefetchedPlanDone && (prefetchedPlanValue?.sources.length ?? 0) > 0;

  let lastStderr = "";
  let lastTimedOut = false;

  for (let i = 0; i < attempts.length; i += 1) {
    if (job.aborted) throw infoAbortError();
    const remaining = INFO_TIMEOUT_MS - (Date.now() - started);
    if (remaining < 5000) break;
    const attempt = attempts[i];
    const run = await runYtDlpJson(
      await buildInfoArgs(url, attempt),
      Math.min(INFO_ATTEMPT_TIMEOUT_MS, remaining),
      job,
    );
    if (job.aborted) throw infoAbortError();

    if (run.code === 0) {
      try {
        const info = parseJsonLoose(run.stdout);
        // Remember which browser session resolved this link so /api/download
        // can use the same jar without repeating the whole ladder.
        info.__cookieSource = attempt.browser || "";
        saveStrategy(url, {
          mode: "ladder",
          impersonate: attempt.impersonate,
          browser: attempt.browser,
          relaxedTls: Boolean(attempt.relaxedTls),
        });
        return info;
      } catch (err: any) {
        lastStderr = `${run.stderr}\n${err?.message ?? ""}`;
        lastTimedOut = false;
      }
    } else {
      lastStderr = run.stderr;
      lastTimedOut = run.timedOut;
    }

    // A rejected certificate is fixed by retrying the same rung with relaxed
    // TLS verification before trying anything else.
    if (!attempt.relaxedTls && CERT_ERROR_RE.test(run.stderr)) {
      attempts.splice(i + 1, 0, { ...attempt, relaxedTls: true });
      continue;
    }
    // Login walls and private videos answer the same for every fingerprint;
    // go straight to the page fallback instead of burning two more runs.
    if (SESSION_ERROR_RE.test(run.stderr)) break;
    // The page already gave us media URLs; try those before more rungs.
    if (pageHasCandidates()) break;
    // Anything that is not a transport/session problem will not improve with
    // another cookie jar or fingerprint; stop laddering and try the page.
    if (run.code === 0 || (!run.timedOut && !RETRYABLE_INFO_ERROR.test(run.stderr))) break;
    // The block may be fingerprint-specific: queue the remaining impersonation
    // targets now instead of paying for them on every cold start.
    for (const target of alternates) {
      if (target !== attempt.impersonate.toLowerCase()) add({ impersonate: target, browser: "" });
    }
  }

  // Every extractor rung failed. Pages with no yt-dlp extractor (news, blogs,
  // self-hosted players) still expose their media in the HTML, so read the
  // page the way a browser would before giving up.
  if (!job.aborted && !pageAttempted) {
    pageAttempted = true;
    let discovered: any | null = null;
    if (prefetchedPlan) {
      const plan = await prefetchedPlan;
      if (job.aborted) throw infoAbortError();
      discovered = await resolvePagePlan(plan, primary, job);
    } else {
      discovered = await tryPage();
    }
    if (discovered) {
      saveStrategy(url, { mode: "page" });
      return discovered;
    }
  }
  if (job.aborted) throw infoAbortError();
  if (lastTimedOut) {
    throw new Error(
      "This link took too long to analyze. Check the URL or your connection and try again.",
    );
  }
  const named =
    cookiesBrowser === "auto"
      ? browsers[0] ?? ""
      : cookiesBrowser === "none"
        ? ""
        : cookiesBrowser;
  throw new Error(explainFailure(lastStderr, named));
}

// ---------------------------------------------------------------------------
// Page fallback: for URLs no extractor matches, fetch the page like a browser
// and look for the media the page itself points at.
// ---------------------------------------------------------------------------

const PAGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const PAGE_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 4 * 1024 * 1024;

interface PageFetch {
  html: string;
  finalUrl: string;
}

function decodeBody(body: Buffer, encoding: unknown): string {
  const enc = String(encoding || "").toLowerCase();
  try {
    if (enc.includes("br")) return zlib.brotliDecompressSync(body).toString("utf8");
    if (enc.includes("gzip")) return zlib.gunzipSync(body).toString("utf8");
    if (enc.includes("deflate")) {
      try {
        return zlib.inflateSync(body).toString("utf8");
      } catch {
        return zlib.inflateRawSync(body).toString("utf8");
      }
    }
  } catch {
    /* header lied; fall through to raw bytes */
  }
  return body.toString("utf8");
}

function fetchPageHtml(url: string, redirects = 0): Promise<PageFetch> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      reject(new Error("Invalid page URL"));
      return;
    }
    const lib = target.protocol === "https:" ? https : http;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = lib.get(
      target,
      {
        headers: {
          "User-Agent": PAGE_UA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,video/*;q=0.8,*/*;q=0.7",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "gzip, deflate, br",
        },
        timeout: PAGE_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 5) {
            fail(new Error("Too many redirects"));
            return;
          }
          let next: string;
          try {
            next = new URL(res.headers.location, url).toString();
          } catch {
            fail(new Error("Bad redirect target"));
            return;
          }
          if (!isHttpUrl(next)) {
            fail(new Error("Redirect left http(s)"));
            return;
          }
          fetchPageHtml(next, redirects + 1).then(
            (value) => {
              if (settled) return;
              settled = true;
              resolve(value);
            },
            fail,
          );
          return;
        }
        if (status !== 200) {
          res.resume();
          fail(new Error(`HTTP ${status}`));
          return;
        }
        const contentType = String(res.headers["content-type"] || "").toLowerCase();
        if (contentType && !/html|xml|text\/plain/.test(contentType)) {
          res.resume();
          fail(new Error(`Not an HTML page (${contentType})`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_PAGE_BYTES) {
            req.destroy();
            // Meta tags live in the head; keep what arrived instead of
            // dropping a page that is simply larger than the cap.
            try {
              const html = decodeBody(Buffer.concat(chunks), res.headers["content-encoding"]);
              if (settled) return;
              settled = true;
              resolve({ html, finalUrl: url });
            } catch (err) {
              fail(err as Error);
            }
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (settled) return;
          try {
            const html = decodeBody(Buffer.concat(chunks), res.headers["content-encoding"]);
            settled = true;
            resolve({ html, finalUrl: url });
          } catch (err) {
            fail(err as Error);
          }
        });
        res.on("error", fail);
      },
    );
    req.on("error", fail);
    req.on("timeout", () => req.destroy(new Error("Page timed out")));
  });
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith("#x")) {
      const n = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    if (lower.startsWith("#")) {
      const n = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    switch (lower) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return " ";
      default:
        return match;
    }
  });
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(tag))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attrs;
}

function resolveUrl(raw: string, baseUrl: string): string | null {
  const value = decodeEntities(raw || "")
    .replace(/\\u002[fF]/g, "/")
    .replace(/\\\//g, "/")
    .trim();
  if (
    !value ||
    /^(?:data|blob|javascript|mailto|about):/i.test(value) ||
    value.startsWith("#")
  ) {
    return null;
  }
  try {
    const resolved = new URL(value, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

interface PageMediaMeta {
  title: string;
  thumbnail: string;
  videos: string[];
}

const VIDEO_META_KEYS = new Set([
  "og:video",
  "og:video:url",
  "og:video:secure_url",
  "twitter:player:stream",
  "contenturl",
]);
const IMAGE_META_KEYS = new Set([
  "og:image",
  "og:image:url",
  "og:image:secure_url",
  "twitter:image",
  "thumbnailurl",
]);

function pageMeta(html: string, baseUrl: string): PageMediaMeta {
  const meta: PageMediaMeta = { title: "", thumbnail: "", videos: [] };
  let image = "";
  const metaRe = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRe.exec(html))) {
    const attrs = parseAttrs(match[0]);
    const key = (attrs.property || attrs.name || attrs.itemprop || "").toLowerCase();
    const content = attrs.content || attrs.value || "";
    if (!key || !content) continue;
    if (VIDEO_META_KEYS.has(key)) {
      const url = resolveUrl(content, baseUrl);
      if (url) meta.videos.push(url);
    } else if (IMAGE_META_KEYS.has(key)) {
      if (!image) image = resolveUrl(content, baseUrl) || "";
    } else if (!meta.title && (key === "og:title" || key === "twitter:title")) {
      meta.title = decodeEntities(content).trim();
    }
  }
  if (!meta.title) {
    const titleMatch = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
    if (titleMatch) meta.title = decodeEntities(titleMatch[1]).replace(/\s+/g, " ").trim();
  }
  meta.thumbnail = image;
  return meta;
}

function extractMediaCandidates(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  const push = (raw: string) => {
    const resolved = resolveUrl(raw, baseUrl);
    if (resolved) out.push(resolved);
  };
  // Inline JSON escapes slashes ("https:\/\/host\/clip.mp4"); normalizing once
  // lets every pattern below read the document as plain text.
  const text = html.replace(/\\u002[fF]/g, "/").replace(/\\\//g, "/");

  // <video src>, <source src>, <embed src> and their data-* variants.
  const tagRe = /<(?:video|source|embed)\b[^>]*>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRe.exec(text))) {
    const attrs = parseAttrs(tagMatch[0]);
    for (const key of ["src", "data-src", "data-video-src", "data-url", "file"]) {
      if (attrs[key]) push(attrs[key]);
    }
  }

  // Absolute or protocol-relative URLs ending in a known media extension.
  const urlRe =
    /(?:https?:)?\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4|webm|mov|m4v)(?:\?[^\s"'<>\\]*)?/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlRe.exec(text))) push(urlMatch[0]);

  // Root-relative paths in quoted attributes or inline config.
  const relRe = /["'](\/[^"'\s<>]+\.(?:m3u8|mp4|webm|mov|m4v)(?:\?[^"'\s<>]*)?)["']/gi;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRe.exec(text))) push(relMatch[1]);

  return out;
}

const MEDIA_SCORES: Array<[RegExp, number]> = [
  [/\.m3u8(?:$|[?#])/i, 40],
  [/\.mp4(?:$|[?#])/i, 30],
  [/\.webm(?:$|[?#])/i, 25],
  [/\.m4v(?:$|[?#])/i, 22],
  [/\.mov(?:$|[?#])/i, 20],
];

function scoreMedia(url: string, metaBoost: boolean): number {
  let score = metaBoost ? 12 : 0;
  for (const [re, value] of MEDIA_SCORES) {
    if (re.test(url)) {
      score += value;
      break;
    }
  }
  if (/master\.m3u8|playlist\.m3u8|index\.m3u8/i.test(url)) score += 6;
  if (/\.(?:jpe?g|png|gif|webp|svg|css|js)(?:$|[?#])/i.test(url)) score -= 100;
  return score;
}

// A manifest or segment list can arrive with any content type; this is the
// plain-text fetch used when retrying an HLS master through its best variant.
const MAX_MANIFEST_BYTES = 1024 * 1024;

function fetchTextResource(
  url: string,
  referer = "",
  redirects = 0,
): Promise<{ text: string; finalUrl: string }> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      reject(new Error("Invalid URL"));
      return;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      reject(new Error("Only http(s) links are supported"));
      return;
    }
    const lib = target.protocol === "https:" ? https : http;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = lib.get(
      target,
      {
        headers: {
          "User-Agent": PAGE_UA,
          Accept: "*/*",
          "Accept-Language": "en-US,en;q=0.9",
          ...(referer ? { Referer: referer } : {}),
        },
        timeout: 8000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 4) {
            fail(new Error("Too many redirects"));
            return;
          }
          let next: string;
          try {
            next = new URL(res.headers.location, url).toString();
          } catch {
            fail(new Error("Bad redirect target"));
            return;
          }
          fetchTextResource(next, referer, redirects + 1).then(
            (value) => {
              if (settled) return;
              settled = true;
              resolve(value);
            },
            fail,
          );
          return;
        }
        if (status !== 200 && status !== 206) {
          res.resume();
          fail(new Error(`HTTP ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_MANIFEST_BYTES) {
            req.destroy();
            fail(new Error("Manifest too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          resolve({ text: Buffer.concat(chunks).toString("utf8"), finalUrl: url });
        });
        res.on("error", fail);
      },
    );
    req.on("error", fail);
    req.on("timeout", () => req.destroy(new Error("Manifest timed out")));
  });
}

// Master playlists (HLS) list variants by BANDWIDTH; when yt-dlp cannot parse
// the master itself, the highest-bandwidth variant is the next best target.
async function bestHlsVariant(manifestUrl: string, referer: string): Promise<string | null> {
  try {
    const { text, finalUrl } = await fetchTextResource(manifestUrl, referer);
    if (!/#EXT-X-STREAM-INF/i.test(text)) return null;
    const lines = text.split(/\r?\n/).map((line) => line.trim());
    let best: { url: string; bandwidth: number } | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!/^#EXT-X-STREAM-INF:/i.test(line)) continue;
      const bw = line.match(/BANDWIDTH=(\d+)/i);
      const bandwidth = bw ? Number(bw[1]) : 0;
      let j = i + 1;
      while (j < lines.length && (!lines[j] || lines[j].startsWith("#"))) j += 1;
      if (j >= lines.length) break;
      const resolved = resolveUrl(lines[j], finalUrl);
      if (!resolved) continue;
      if (!best || bandwidth > best.bandwidth) best = { url: resolved, bandwidth };
    }
    return best?.url ?? null;
  } catch {
    return null;
  }
}

function originOf(url: string): string {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return "";
  }
}

function extractIframes(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  const re = /<iframe\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = parseAttrs(match[0]);
    const raw = attrs.src || attrs["data-src"] || "";
    const resolved = raw ? resolveUrl(raw, baseUrl) : null;
    if (resolved) out.push(resolved);
  }
  return [...new Set(out)];
}

interface PageHarvest {
  meta: PageMediaMeta;
  ranked: string[];
}

function rankPageMedia(page: PageFetch, exclude: string[]): PageHarvest {
  const meta = pageMeta(page.html, page.finalUrl);
  const candidates = extractMediaCandidates(page.html, page.finalUrl);
  for (const video of meta.videos) candidates.unshift(video);
  const metaSet = new Set(meta.videos);
  // Keep first-seen order as a tie-breaker: meta/og tags and early <video>
  // tags are far likelier to be the main feature than a footer clip.
  const order = new Map<string, number>();
  candidates.forEach((candidate, index) => {
    if (!order.has(candidate)) order.set(candidate, index);
  });
  const blocked = new Set(exclude);
  const ranked = [...order.keys()]
    .filter((candidate) => !blocked.has(candidate))
    .map((candidate, index) => ({
      candidate,
      score: scoreMedia(candidate, metaSet.has(candidate)),
      index,
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .map((entry) => entry.candidate);
  return { meta, ranked };
}

async function tryCandidateInfo(
  candidate: string,
  impersonate: string,
  referer: string,
  job: InfoJob,
): Promise<any | null> {
  for (const relaxedTls of [false, true]) {
    const args = await buildInfoArgs(candidate, { impersonate, browser: "", referer, relaxedTls });
    const run = await runYtDlpJson(args, INFO_ATTEMPT_TIMEOUT_MS, job);
    if (job.aborted) throw infoAbortError();
    if (run.code === 0) {
      try {
        const info = parseJsonLoose(run.stdout);
        if (info && typeof info === "object") return info;
      } catch {
        /* try the TLS-relaxed rung, then give up on this candidate */
      }
    }
    if (run.timedOut || !CERT_ERROR_RE.test(run.stderr)) break;
  }
  return null;
}

interface PagePlan {
  sources: Array<{
    origin: string;
    meta: PageMediaMeta;
    candidates: string[];
  }>;
}

// Fetch the page HTML and work out which media URLs it points at. No yt-dlp
// process is spawned here, so this can run in the background while the ladder
// tries its extractors.
async function buildPagePlan(url: string, job: InfoJob): Promise<PagePlan> {
  const page = await fetchPageHtml(url);
  if (job.aborted) throw infoAbortError();

  const main = rankPageMedia(page, [url, page.finalUrl]);
  const sources: PagePlan["sources"] = [];

  if (main.ranked.length) {
    sources.push({ origin: originOf(page.finalUrl), meta: main.meta, candidates: main.ranked });
  } else {
    // No media on the outer page: embeds often live one iframe deep. Fetch at
    // most two, same-host first, and read them like any other page.
    const pageHost = hostOf(page.finalUrl);
    const frames = extractIframes(page.html, page.finalUrl)
      .filter((frame) => frame !== url && frame !== page.finalUrl)
      .sort((a, b) => Number(hostOf(b) === pageHost) - Number(hostOf(a) === pageHost))
      .slice(0, 2);
    for (const frame of frames) {
      if (job.aborted) throw infoAbortError();
      try {
        const sub = await fetchPageHtml(frame);
        if (job.aborted) throw infoAbortError();
        const harvest = rankPageMedia(sub, [frame, page.finalUrl, url]);
        if (harvest.ranked.length) {
          sources.push({
            origin: originOf(sub.finalUrl),
            meta: {
              ...harvest.meta,
              title: harvest.meta.title || main.meta.title,
              thumbnail: harvest.meta.thumbnail || main.meta.thumbnail,
            },
            candidates: harvest.ranked,
          });
        }
      } catch {
        /* iframe fallback is best-effort */
      }
    }
  }
  return { sources };
}

async function resolvePagePlan(
  plan: PagePlan | null,
  impersonate: string,
  job: InfoJob,
): Promise<any | null> {
  if (!plan) return null;
  for (const source of plan.sources) {
    for (const candidate of source.candidates) {
      if (job.aborted) throw infoAbortError();
      let usedUrl = candidate;
      let info = await tryCandidateInfo(candidate, impersonate, source.origin, job);
      if (!info && /\.m3u8(?:$|[?#])/i.test(candidate)) {
        const variant = await bestHlsVariant(candidate, source.origin);
        if (variant) {
          info = await tryCandidateInfo(variant, impersonate, source.origin, job);
          if (info) usedUrl = variant;
        }
      }
      if (!info) continue;
      if (source.meta.title) info.title = source.meta.title;
      if (source.meta.thumbnail) info.thumbnail = source.meta.thumbnail;
      if (!info.extractor_key && !info.extractor) info.extractor_key = "Web";
      // The listing described the page; the download has to run against the
      // media URL that actually resolved, with the page origin as referer.
      info.__sourceUrl = usedUrl;
      info.__referer = source.origin;
      info.__cookieSource = "";
      return info;
    }
  }
  return null;
}

async function discoverMedia(
  url: string,
  impersonate: string,
  job: InfoJob,
): Promise<any | null> {
  const plan = await buildPagePlan(url, job);
  if (job.aborted) throw infoAbortError();
  const info = await resolvePagePlan(plan, impersonate, job);
  if (info) saveStrategy(url, { mode: "page" });
  return info;
}

// Analysis results survive engine restarts in a small on-disk cache so
// re-opening the app does not re-run the ladder for a link checked recently.
const INFO_DISK_TTL_MS = 60 * 60 * 1000;
const INFO_DISK_MAX = 100;
const INFO_CACHE_FILE = path.join(CACHE_DIR, "info-cache.json");
let infoDisk: Record<string, { at: number; data: any }> | null = null;

function loadInfoDisk(): Record<string, { at: number; data: any }> {
  if (infoDisk) return infoDisk;
  const raw = readJsonFile<Record<string, { at: number; data: any }>>(INFO_CACHE_FILE, {});
  const now = Date.now();
  const clean: Record<string, { at: number; data: any }> = {};
  if (raw && typeof raw === "object") {
    for (const [key, entry] of Object.entries(raw)) {
      if (
        entry &&
        typeof entry.at === "number" &&
        entry.data &&
        typeof entry.data === "object" &&
        now - entry.at < INFO_DISK_TTL_MS
      ) {
        clean[key] = entry;
      }
    }
  }
  infoDisk = clean;
  return clean;
}

function readInfoDisk(cacheKey: string): any | null {
  const disk = loadInfoDisk();
  const entry = disk[cacheKey];
  if (!entry) return null;
  if (Date.now() - entry.at >= INFO_DISK_TTL_MS) {
    delete disk[cacheKey];
    writeJsonFile(INFO_CACHE_FILE, disk);
    return null;
  }
  return entry.data;
}

function writeInfoDisk(cacheKey: string, data: any): void {
  const disk = loadInfoDisk();
  disk[cacheKey] = { at: Date.now(), data };
  const entries = Object.entries(disk);
  if (entries.length > INFO_DISK_MAX) {
    entries.sort((a, b) => a[1].at - b[1].at);
    for (const [key] of entries.slice(0, entries.length - INFO_DISK_MAX)) delete disk[key];
  }
  writeJsonFile(INFO_CACHE_FILE, disk);
}

async function fetchInfo(
  url: string,
  cookiesBrowser: string,
  signal?: AbortSignal,
  refresh = false,
): Promise<any> {
  // Cookie mode is part of the key: the same link resolves differently signed
  // out and signed in, so a cached failure-free result must not leak across.
  const cacheKey = `${cookiesBrowser}|${url}`;
  const cached = refresh ? undefined : infoCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  // Concurrent requests for the same link share one yt-dlp process. Each
  // caller keeps a waiter count so canceling one does not kill the others, and
  // the process is only terminated when nobody is waiting anymore.
  let job = infoJobs.get(cacheKey);
  if (!job) {
    const created: InfoJob = {
      promise: Promise.resolve(),
      proc: null,
      waiters: 0,
      aborted: false,
    };
    created.promise = runInfoProcess(url, cookiesBrowser, created)
      .then((info) => {
        if (infoCache.size >= CACHE_MAX) {
          const oldest = infoCache.keys().next().value;
          if (oldest !== undefined) infoCache.delete(oldest);
        }
        infoCache.set(cacheKey, { data: info, ts: Date.now() });
        return info;
      })
      .finally(() => {
        if (infoJobs.get(cacheKey) === created) infoJobs.delete(cacheKey);
      });
    // If every waiter disconnected, nobody consumes this rejection.
    created.promise.catch(() => undefined);
    infoJobs.set(cacheKey, created);
    job = created;
  }

  const current = job;
  current.waiters += 1;

  return new Promise<any>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      current.waiters = Math.max(0, current.waiters - 1);
      if (current.waiters === 0 && !current.aborted) {
        current.aborted = true;
        infoJobs.delete(cacheKey);
        if (current.proc) killTree(current.proc);
      }
      finish(() => reject(infoAbortError()));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    current.promise.then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(err)),
    );
  });
}

const FINAL_EXTS = [".mp4", ".mkv", ".webm", ".mov", ".m4a", ".mp3", ".opus", ".ogg", ".flac", ".wav"];

function isIntermediateFile(fileName: string): boolean {
  // .part/.ytdl/.temp are yt-dlp working files, including HLS fragment parts
  // such as "title [id].mp4.part-Frag49"; ".f137." style names are per-format
  // fragments that only get merged at the very end.
  const lower = fileName.toLowerCase();
  return /\.(part|ytdl|temp)([.\-]|$)/.test(lower) || /\.f\d+[a-z0-9-]*\./.test(lower);
}

function ownedFiles(destFolder: string, id: string): string[] {
  const short = shortId(id);
  try {
    return fs.readdirSync(destFolder).filter(
      (f) => f.includes(`[${short}]`) || f.startsWith(`${id}.`),
    );
  } catch {
    return [];
  }
}

function findOutputFile(destFolder: string, id: string): string | null {
  const matches = ownedFiles(destFolder, id).filter((f) => !isIntermediateFile(f));
  if (!matches.length) return null;
  matches.sort((a, b) => {
    const ai = FINAL_EXTS.indexOf(path.extname(a).toLowerCase());
    const bi = FINAL_EXTS.indexOf(path.extname(b).toLowerCase());
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi) || a.localeCompare(b);
  });
  return path.join(destFolder, matches[0]);
}

// Cancelling should not leave half-written work files behind.
function removePartialFiles(entry: ActiveDownload) {
  for (const f of ownedFiles(entry.destFolder, entry.id)) {
    if (isIntermediateFile(f)) {
      fs.rm(path.join(entry.destFolder, f), { force: true }, () => {});
    }
  }
}

function killTree(proc: ChildProcess | null) {
  if (!proc || proc.exitCode !== null) return;
  try {
    if (process.platform === "win32" && proc.pid) {
      spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      proc.kill("SIGKILL");
    }
  } catch {
    /* already exited */
  }
}

// taskkill is asynchronous, so wait for the old yt-dlp to really be gone before
// letting a new one start on the same output files.
function waitForExit(proc: ChildProcess | null, timeoutMs = 5000): Promise<void> {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener("close", done);
      proc.removeListener("exit", done);
      resolve();
    };
    timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    proc.once("close", done);
    proc.once("exit", done);
  });
}

async function spawnYtDlp(entry: ActiveDownload) {
  const { id, destFolder, emitter } = entry;
  const gen = ++entry.generation;
  const args = await ytdlpArgs(entry);
  // Canceled or paused while the argument list was being assembled.
  if (gen !== entry.generation || entry.done) return;

  entry.stderrTail = [];
  const proc = spawn(YTDLP_PATH, args, {
    stdio: ["ignore", "pipe", "pipe"],
    cwd: ROOT,
    windowsHide: true,
  });
  entry.process = proc;
  entry.paused = false;

  const clearTimer = () => {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  };

  entry.timer = setTimeout(() => {
    if (gen !== entry.generation || entry.done) return;
    entry.generation += 1;
    entry.process = null;
    killTree(proc);
    emitter.emit("error", new Error("Download timed out"));
  }, DOWNLOAD_TIMEOUT_MS);

  const attach = (stream: NodeJS.ReadableStream | null, keepErrors: boolean) => {
    let buffer = "";
    stream?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (gen !== entry.generation) return;
        if (keepErrors) {
          const trimmed = stripAnsi(line).trim();
          if (trimmed) {
            entry.stderrTail.push(trimmed);
            if (entry.stderrTail.length > 30) entry.stderrTail.shift();
          }
        }
        const progress = parseProgressLine(line);
        if (!progress) continue;
        entry.lastProgress = progress;
        emitter.emit("progress", progress);
      }
    });
  };
  attach(proc.stdout, false);
  attach(proc.stderr, true);

  proc.on("close", (code) => {
    if (gen !== entry.generation) return;
    clearTimer();
    entry.process = null;
    // If we intentionally killed the process for pause, stay silent.
    if (entry.paused && !entry.done) return;
    if (code === 0) {
      const file = findOutputFile(destFolder, id);
      if (file) {
        entry.done = true;
        entry.doneFile = file;
        entry.lastProgress = { progress: 100, speedKbps: 0, etaSec: 0, status: "processing" };
        emitter.emit("done", file);
      } else {
        emitter.emit("error", new Error("Download completed but output file not found"));
      }
      return;
    }
    emitter.emit(
      "error",
      new Error(explainFailure(entry.stderrTail.join("\n"), entry.cookiesBrowser)),
    );
  });

  proc.on("error", (err) => {
    if (gen !== entry.generation) return;
    clearTimer();
    entry.process = null;
    if (entry.paused && !entry.done) return;
    emitter.emit("error", err);
  });
}

interface DownloadTuning {
  preferH264: boolean;
  embedSubs: boolean;
  embedChapters: boolean;
  embedMetadata: boolean;
  embedThumbnail: boolean;
  speedLimitKbps: number;
}

async function startDownloadProcess(
  id: string,
  title: string,
  url: string,
  qualityId: string,
  destFolder: string,
  fragments: number,
  cookiesBrowser: string,
  accelerate: boolean,
  referer: string,
  tuning: DownloadTuning,
): Promise<ActiveDownload> {
  const emitter = new EventEmitter();
  // Entries must expire even when no SSE client is attached (e.g. it was
  // canceled during startup), otherwise the map grows for the process lifetime.
  emitter.on("done", () => scheduleCleanup(id, 5 * 60 * 1000));
  emitter.on("error", () => scheduleCleanup(id, 5 * 60 * 1000));
  const entry: ActiveDownload = {
    id,
    process: null,
    emitter,
    startTime: Date.now(),
    timer: null,
    lastProgress: null,
    storedError: null,
    url,
    title,
    qualityId,
    destFolder,
    fragments,
    cookiesBrowser,
    accelerate,
    referer,
    preferH264: tuning.preferH264,
    embedSubs: tuning.embedSubs,
    embedChapters: tuning.embedChapters,
    embedMetadata: tuning.embedMetadata,
    embedThumbnail: tuning.embedThumbnail,
    speedLimitKbps: tuning.speedLimitKbps,
    stderrTail: [],
    paused: false,
    pausedProcess: null,
    done: false,
    doneFile: null,
    generation: 0,
  };
  emitter.on("error", (err) => {
    entry.storedError = err;
    console.error(`[download ${id}] yt-dlp error:`, err.message);
  });
  downloads.set(id, entry);
  await spawnYtDlp(entry);
  return entry;
}

function cleanupEntry(entry: ActiveDownload) {
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
  entry.generation += 1;
  const proc = entry.process;
  entry.process = null;
  killTree(proc);
  if (entry.pausedProcess) {
    killTree(entry.pausedProcess);
    entry.pausedProcess = null;
  }
}

const app = express();
app.disable("x-powered-by");
// The UI is always same-origin (served by this engine, or proxied by Vite in
// development), so cross-origin access is intentionally not allowed.
app.use(express.json({ limit: "2mb" }));

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function hostnameFromHostHeader(host: string | undefined): string {
  const raw = (host || "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end > 1 ? raw.slice(1, end) : "";
  }
  const first = raw.indexOf(":");
  if (first === -1) return raw;
  // More than one colon without brackets is a bare IPv6 literal.
  return raw.indexOf(":", first + 1) === -1 ? raw.slice(0, first) : raw;
}

function hostnameFromOrigin(origin: string): string {
  try {
    return new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
}

function requestToken(req: express.Request): string {
  const header = req.headers["x-anygrab-token"];
  if (typeof header === "string" && header.trim()) return header.trim();
  // The boot URL's ?token= must outrank a cookie: the token changes every
  // launch while an old cookie can outlive the previous run for hours.
  const query = req.query?.token;
  if (typeof query === "string" && query.trim()) return query.trim();
  const cookies = req.headers.cookie || "";
  for (const part of cookies.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== "anygrab_token") continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return "";
}

function tokensMatch(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Localhost request hygiene: reject DNS-rebinding Host headers, cross-origin
// browser requests, and — when the desktop shell handed us a per-launch token —
// any API call that cannot present it. The health probe stays open so the
// shell can wait for startup.
const LOOPBACK_BIND = isLoopbackHostname(HOST);

app.use((req, res, next) => {
  if (LOOPBACK_BIND) {
    const hostname = hostnameFromHostHeader(req.headers.host);
    if (!isLoopbackHostname(hostname)) {
      res.status(403).json({ error: "Host not allowed" });
      return;
    }
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!isLoopbackHostname(hostnameFromOrigin(origin))) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
  } else if (String(req.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site") {
    res.status(403).json({ error: "Cross-site request rejected" });
    return;
  }
  if (ENGINE_TOKEN && req.path.startsWith("/api/") && req.path !== "/api/health") {
    const supplied = requestToken(req);
    if (!supplied || !tokensMatch(supplied, ENGINE_TOKEN)) {
      console.warn(
        `[auth] 401 ${req.method} ${req.path} cookie=${req.headers.cookie ? "yes" : "no"} query=${typeof req.query?.token === "string" ? "yes" : "no"} origin=${req.headers.origin || "-"}`,
      );
      res.status(401).json({ error: "Missing or invalid engine token" });
      return;
    }
  }
  next();
});

app.get("/api/config", async (req, res) => {
  const detected = detectedBrowsers();
  const readable = await Promise.all(
    detected.map(async (browser) => ((await cookieStoreReadable(browser)) ? browser : null)),
  );
  res.json({
    downloadFolder: DOWNLOADS_DIR,
    maxConcurrent: MAX_CONCURRENT,
    fragments: FRAGMENT_COUNT,
    aria2c: aria2cOnDisk(),
    impersonate: impersonateCache === true,
    // Which browser cookie stores were found and are readable here; "auto"
    // mode walks this list when an anonymous request is refused.
    browsers: readable.filter((browser): browser is string => browser !== null),
    cookiesFile: cookieFile() !== null,
  });
});

app.get("/api/health", (req, res) => {
  if (!versionsCache || Date.now() - versionsCache.at >= VERSION_TTL_MS) {
    void collectVersions().catch(() => {});
  }
  res.json({
    ok: true,
    ytDlp: fs.existsSync(YTDLP_PATH),
    ffmpeg: ffmpegReady || ffmpegOnDisk(),
    aria2c: aria2cOnDisk(),
    downloadFolder: DOWNLOADS_DIR,
    versions: versionsCache?.data ?? EMPTY_VERSIONS,
  });
});

let ytDlpUpdateJob: Promise<{ ok: boolean; output: string }> | null = null;

// Runs yt-dlp's own self-updater in place and reports its console output. The
// binary cannot replace itself while running, so check the exit code and let
// the next probe confirm the new version.
function updateYtDlp(): Promise<{ ok: boolean; output: string }> {
  if (ytDlpUpdateJob) return ytDlpUpdateJob;
  const job = new Promise<{ ok: boolean; output: string }>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, output: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, output });
    };
    if (!fs.existsSync(YTDLP_PATH)) {
      finish(false, "yt-dlp is not installed");
      return;
    }
    let proc: ChildProcess;
    try {
      proc = spawn(YTDLP_PATH, ["-U"], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err: any) {
      finish(false, err?.message || "Could not start yt-dlp");
      return;
    }
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      killTree(proc);
      finish(false, stripAnsi(`${out}\n${err}`).trim().slice(-4000) || "yt-dlp update timed out");
    }, 180_000);
    timer.unref?.();
    proc.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    proc.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));
    proc.on("error", (e) => {
      clearTimeout(timer);
      finish(false, e.message);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0, stripAnsi(`${out}\n${err}`).trim().slice(-4000));
    });
  }).finally(() => {
    ytDlpUpdateJob = null;
    // Version strings and capability probes may all change after an update.
    versionsCache = null;
    impersonateCache = null;
    jsRuntimeArgsCache = undefined;
    void collectVersions(true).catch(() => {});
  });
  ytDlpUpdateJob = job;
  return job;
}

app.post("/api/update/yt-dlp", async (req, res) => {
  try {
    const result = await updateYtDlp();
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Update failed" });
  }
});

app.post("/api/info", async (req, res) => {
  const abort = new AbortController();
  // The UI cancels analysis by aborting its fetch. That closes this response,
  // which lets us kill the yt-dlp extraction instead of waiting for the timeout.
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  try {
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (!rawUrl) return res.status(400).json({ error: "url required" });
    if (!isHttpUrl(rawUrl)) {
      return res.status(400).json({ error: "Only http(s) links are supported." });
    }
    // Share/short links are rewritten to the canonical watch page before the
    // ladder runs, so the extractor that owns the link is tried first.
    const url = normalizeMediaUrl(rawUrl);
    const cookiesBrowser = cookieMode(req.body?.cookiesBrowser);
    const refresh = req.body?.refresh === true;
    const cacheKey = `${cookiesBrowser}|${url}`;
    if (!refresh) {
      const cachedResult = readInfoDisk(cacheKey);
      if (cachedResult) return res.json(cachedResult);
    }
    const info = await fetchInfo(url, cookiesBrowser, abort.signal, refresh);
    const formats: any[] = Array.isArray(info.formats) ? info.formats : [];

    // Audio-only size is added to a video row only when that stream has no
    // audio of its own; muxed sources would otherwise double-count.
    const audioBytes = formats
      .filter((f) => f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none"))
      .reduce((max, f) => Math.max(max, Number(f.filesize || f.filesize_approx || 0)), 0);

    const byHeight = new Map<
      number,
      { width: number; bytes: number; ext: string; muxed: boolean }
    >();
    for (const f of formats) {
      if (!f.vcodec || f.vcodec === "none") continue;
      const height = pickHeight(f);
      if (!height) continue;
      const bytes = Number(f.filesize || f.filesize_approx || 0);
      const ext = typeof f.ext === "string" ? f.ext : "mp4";
      const muxed = Boolean(f.acodec && f.acodec !== "none");
      const prev = byHeight.get(height);
      // Keep the largest stream per height, preferring mp4 on ties.
      if (
        !prev ||
        bytes > prev.bytes ||
        (bytes === prev.bytes &&
          mediaFormat(ext) === "mp4" &&
          mediaFormat(prev.ext) !== "mp4")
      ) {
        byHeight.set(height, { width: Number(f.width) || 0, bytes, ext, muxed });
      }
    }

    const qualities: any[] = [...byHeight.entries()]
      .sort((a, b) => b[0] - a[0])
      .slice(0, 8)
      .map(([height, meta]) => {
        const total = meta.bytes > 0 ? meta.bytes + (meta.muxed ? 0 : audioBytes) : 0;
        return {
          id: `${height}p`,
          label: `${height}p`,
          resolution: meta.width ? `${meta.width}x${height}` : `${height}p`,
          format: mediaFormat(meta.ext),
          sizeEstimateMb: Math.round((total / 1024 / 1024) * 10) / 10,
        };
      });

    // A direct file link (or an extractor without height metadata) has no
    // resolution list; still expose a "best" option so it can be downloaded.
    if (qualities.length === 0) {
      const bestBytes = formats.reduce(
        (max, f) => Math.max(max, Number(f.filesize || f.filesize_approx || 0)),
        0,
      );
      qualities.push({
        id: "best",
        label: "Best quality",
        format: "mp4",
        sizeEstimateMb: Math.round((bestBytes / 1024 / 1024) * 10) / 10,
      });
    }

    const audioMb = audioBytes ? Math.round((audioBytes / 1024 / 1024) * 10) / 10 : 0;
    qualities.push({
      id: "mp3-320",
      label: "Audio Only · 320kbps",
      format: "mp3",
      sizeEstimateMb: audioMb || 9,
      isAudioOnly: true,
    });
    qualities.push({
      id: "m4a-best",
      label: "Audio Only · Best (M4A)",
      format: "m4a",
      sizeEstimateMb: audioMb || 7,
      isAudioOnly: true,
    });

    const title = typeof info.title === "string" && info.title ? info.title : "Unknown";
    // A page-fallback hit carries the media URL and the page origin that must
    // accompany every request for it.
    const sourceUrl =
      typeof info.__sourceUrl === "string" && info.__sourceUrl ? info.__sourceUrl : url;
    const result: Record<string, any> = {
      id: typeof info.id === "string" && info.id ? info.id : crypto.randomUUID(),
      sourceUrl,
      // The page the user pasted (normalized); sourceUrl may point at a media
      // file discovered from that page.
      pageUrl: url,
      title,
      thumbnail: typeof info.thumbnail === "string" ? info.thumbnail : "",
      durationSec: Number(info.duration) || 0,
      uploader: info.uploader || info.creator || "Unknown",
      platform: info.extractor_key || info.extractor || "Generic",
      qualities,
    };
    if (typeof info.__referer === "string" && info.__referer) result.referer = info.__referer;
    if (typeof info.__cookieSource === "string" && info.__cookieSource) {
      result.cookieSource = info.__cookieSource;
    }
    writeInfoDisk(cacheKey, result);
    res.json(result);
  } catch (err: any) {
    if (abort.signal.aborted) return;
    res.status(500).json({ error: err?.message || "Failed to fetch video info" });
  }
});

const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;
const THUMB_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const THUMB_CACHE_MAX = 300;
const THUMB_INDEX_FILE = path.join(THUMB_CACHE_DIR, "_index.json");
interface ThumbCacheEntry {
  contentType: string;
  at: number;
  file: string;
}
let thumbIndex: Record<string, ThumbCacheEntry> | null = null;

function thumbCacheKey(url: string, referer: string): string {
  return crypto.createHash("sha1").update(`${url}\n${referer}`).digest("hex");
}

function loadThumbIndex(): Record<string, ThumbCacheEntry> {
  if (thumbIndex) return thumbIndex;
  const raw = readJsonFile<Record<string, ThumbCacheEntry>>(THUMB_INDEX_FILE, {});
  const now = Date.now();
  const clean: Record<string, ThumbCacheEntry> = {};
  if (raw && typeof raw === "object") {
    for (const [key, entry] of Object.entries(raw)) {
      if (!entry || typeof entry.at !== "number" || typeof entry.contentType !== "string") continue;
      const file = `${key}.bin`;
      const full = path.join(THUMB_CACHE_DIR, file);
      if (now - entry.at >= THUMB_CACHE_TTL_MS || !fs.existsSync(full)) {
        fs.rm(full, { force: true }, () => {});
        continue;
      }
      clean[key] = { contentType: entry.contentType, at: entry.at, file };
    }
  }
  thumbIndex = clean;
  return clean;
}

function readThumbCache(
  url: string,
  referer: string,
): { contentType: string; body: Buffer } | null {
  const key = thumbCacheKey(url, referer);
  const index = loadThumbIndex();
  const entry = index[key];
  if (!entry) return null;
  try {
    if (Date.now() - entry.at >= THUMB_CACHE_TTL_MS) throw new Error("expired");
    const body = fs.readFileSync(path.join(THUMB_CACHE_DIR, entry.file));
    if (!body.length) throw new Error("empty");
    return { contentType: entry.contentType, body };
  } catch {
    delete index[key];
    fs.rm(path.join(THUMB_CACHE_DIR, entry.file), { force: true }, () => {});
    writeJsonFile(THUMB_INDEX_FILE, index);
    return null;
  }
}

function writeThumbCache(
  url: string,
  referer: string,
  value: { contentType: string; body: Buffer },
): void {
  const key = thumbCacheKey(url, referer);
  const file = `${key}.bin`;
  const full = path.join(THUMB_CACHE_DIR, file);
  fs.writeFile(full, value.body, (err) => {
    if (err) return;
    const index = loadThumbIndex();
    index[key] = { contentType: value.contentType, at: Date.now(), file };
    const entries = Object.entries(index);
    if (entries.length > THUMB_CACHE_MAX) {
      entries.sort((a, b) => a[1].at - b[1].at);
      for (const [oldKey, oldEntry] of entries.slice(0, entries.length - THUMB_CACHE_MAX)) {
        delete index[oldKey];
        fs.rm(path.join(THUMB_CACHE_DIR, oldEntry.file), { force: true }, () => {});
      }
    }
    writeJsonFile(THUMB_INDEX_FILE, index);
  });
}

function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase();
  if (net.isIPv6(ip)) {
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    // WHATWG URL rewrites ::ffff:127.0.0.1 to ::ffff:7f00:1, so dotted-only
    // checks miss mapped literals that arrive through the URL parser.
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    // :: and ::1, unique-local fc00::/7, link-local fe80::/10, multicast ff00::/8.
    if (ip === "::" || ip === "::1") return true;
    if (/^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip)) return true;
    return false;
  }
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

interface PublicTarget {
  url: URL;
  addresses: Array<{ address: string; family: number }>;
}

// The thumbnail proxy accepts a URL from the renderer, so it must never be
// usable as a bridge to local or private services: standard web ports only,
// no credentials, and every resolved address must be public. Redirect hops are
// validated again before they are followed.
async function assertPublicHttpUrl(raw: string): Promise<PublicTarget> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Invalid thumbnail URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported thumbnail URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials not allowed in thumbnail URL");
  }
  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    throw new Error("Thumbnail port not allowed");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) throw new Error("Invalid thumbnail host");
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("Thumbnail host is not public");
    return { url: parsed, addresses: [] };
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("Could not resolve thumbnail host");
  }
  if (!addresses.length) throw new Error("Could not resolve thumbnail host");
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("Thumbnail host is not public");
  }
  return { url: parsed, addresses };
}

// Thumbnail hosts for several sites refuse a request with no referer or with
// the renderer's origin. Fetching through the engine lets us send the page's
// own origin, so previews load for those sites too.
function requestRemoteImage(
  target: PublicTarget,
  referer: string,
  redirects: number,
): Promise<{ contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const url = target.url;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const options: https.RequestOptions = {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        ...(referer ? { Referer: referer } : {}),
      },
      timeout: 12_000,
    };
    // Pin the socket to the address that passed the public check so a second
    // DNS answer cannot point the connection somewhere local.
    if (target.addresses.length) {
      // IPv4 first: many Windows boxes have no working IPv6 egress.
      const list = [...target.addresses].sort((a, b) => a.family - b.family);
      // net.connect may call lookup with options.all (happy eyeballs) or ask
      // for one family; answer in whichever shape it requested.
      (options as any).lookup = (
        _hostname: string,
        lookupOptions: any,
        cb?: (err: Error | null, address: any, family?: number) => void,
      ) => {
        const done = typeof lookupOptions === "function" ? lookupOptions : cb;
        if (typeof done !== "function") return;
        const opts = typeof lookupOptions === "object" && lookupOptions ? lookupOptions : {};
        const family = Number(opts.family) || 0;
        const pool = family ? list.filter((a) => a.family === family) : list;
        const chosen = pool.length ? pool : list;
        if (opts.all) done(null, chosen.map((a) => ({ address: a.address, family: a.family })));
        else done(null, chosen[0].address, chosen[0].family);
      };
    }
    const onResponse = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) {
          fail(new Error("Too many redirects"));
          return;
        }
        let next: string;
        try {
          next = new URL(res.headers.location, url).toString();
        } catch {
          fail(new Error("Bad redirect target"));
          return;
        }
        fetchRemoteImage(next, referer, redirects + 1).then(
          (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
          },
          fail,
        );
        return;
      }
      if (status !== 200) {
        res.resume();
        fail(new Error(`HTTP ${status}`));
        return;
      }
      const contentType = String(res.headers["content-type"] || "").toLowerCase();
      if (!contentType.startsWith("image/")) {
        res.resume();
        fail(new Error("Not an image"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_THUMBNAIL_BYTES) {
          req.destroy();
          fail(new Error("Image too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        resolve({ contentType, body: Buffer.concat(chunks) });
      });
      res.on("error", fail);
    };
    const req =
      url.protocol === "https:"
        ? https.get(url, options, onResponse)
        : http.get(url, options, onResponse);
    req.on("error", fail);
    req.on("timeout", () => req.destroy(new Error("Thumbnail timed out")));
  });
}

async function fetchRemoteImage(
  url: string,
  referer: string,
  redirects = 0,
): Promise<{ contentType: string; body: Buffer }> {
  const target = await assertPublicHttpUrl(url);
  return requestRemoteImage(target, referer, redirects);
}

app.get("/api/thumbnail", async (req, res) => {
  const raw = typeof req.query.url === "string" ? req.query.url : "";
  if (!isHttpUrl(raw)) return res.status(400).json({ error: "url required" });
  const refRaw = typeof req.query.ref === "string" ? req.query.ref : "";
  let referer = "";
  try {
    if (refRaw && isHttpUrl(refRaw)) referer = `${new URL(refRaw).origin}/`;
  } catch {
    referer = "";
  }
  const cached = readThumbCache(raw, referer);
  if (cached) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("X-Thumb-Cache", "hit");
    res.setHeader("Content-Length", String(cached.body.length));
    res.end(cached.body);
    return;
  }
  try {
    const value = await fetchRemoteImage(raw, referer);
    writeThumbCache(raw, referer, value);
    res.setHeader("Content-Type", value.contentType);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("X-Thumb-Cache", "miss");
    res.setHeader("Content-Length", String(value.body.length));
    res.end(value.body);
  } catch (err: any) {
    const message = err?.message || "Could not fetch thumbnail";
    const rejected = /not allowed|not public|Invalid|Unsupported|resolve|Credentials/i.test(message);
    res.status(rejected ? 400 : 502).json({ error: message });
  }
});

app.post("/api/download", async (req, res) => {
  try {
    const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    const qualityId = typeof req.body?.qualityId === "string" ? req.body.qualityId : "";
    const title = typeof req.body?.title === "string" ? req.body.title : "";
    const destFolderRaw = typeof req.body?.destFolder === "string" ? req.body.destFolder : "";
    if (!url || !qualityId) return res.status(400).json({ error: "url and qualityId required" });
    if (!isHttpUrl(url)) {
      return res.status(400).json({ error: "Only http(s) links are supported." });
    }

    const running = [...downloads.values()].filter(
      (d) => d.process && d.process.exitCode === null,
    ).length;
    if (running >= MAX_CONCURRENT) {
      return res.status(429).json({ error: `Max ${MAX_CONCURRENT} concurrent downloads reached.` });
    }

    const id = crypto.randomUUID();
    let dir = destFolderRaw || DOWNLOADS_DIR;
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      dir = DOWNLOADS_DIR;
      fs.mkdirSync(dir, { recursive: true });
    }
    const requested = Number(req.body?.fragments);
    const fragments = fragmentCountForLoad(
      Number.isFinite(requested) && requested > 0 ? requested : FRAGMENT_COUNT,
      running + 1,
    );
    const cookiesBrowser = cookieMode(req.body?.cookiesBrowser);
    // Multi-connection transfer for progressive http(s) files; opt-out only
    // when the caller explicitly disables it.
    const accelerate = req.body?.accelerate !== false;
    const refererRaw = typeof req.body?.referer === "string" ? req.body.referer.trim() : "";
    const referer = refererRaw && isHttpUrl(refererRaw) ? refererRaw : "";
    const rawLimit = Number(req.body?.speedLimitKbps);
    const speedLimitKbps =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(10_000_000, Math.round(rawLimit)) : 0;
    const tuning: DownloadTuning = {
      preferH264: req.body?.preferH264 === true,
      embedSubs: req.body?.embedSubs === true,
      embedChapters: req.body?.embedChapters === true,
      embedMetadata: req.body?.embedMetadata === true,
      embedThumbnail: req.body?.embedThumbnail === true,
      speedLimitKbps,
    };
    const entry = await startDownloadProcess(
      id,
      title,
      url,
      qualityId,
      dir,
      fragments,
      cookiesBrowser,
      accelerate,
      referer,
      tuning,
    );
    res.json({ downloadId: entry.id });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to start download" });
  }
});

function scheduleCleanup(id: string, ms: number) {
  setTimeout(() => {
    const e = downloads.get(id);
    if (e && (e.done || e.storedError)) downloads.delete(id);
  }, ms);
}

app.get("/api/download/:id/progress", (req, res) => {
  const { id } = req.params;
  const entry = downloads.get(id);
  if (!entry) return res.status(404).json({ error: "download not found" });

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  let ended = false;
  let heartbeat: NodeJS.Timeout | null = null;
  const send = (payload: any) => {
    if (!ended && !res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  const stopHeartbeat = () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };
  const end = () => {
    ended = true;
    stopHeartbeat();
    if (!res.writableEnded) res.end();
  };

  const onProgress = (p: DownloadProgress) => send(p);
  const onDone = (file: string | null) => {
    send({ progress: 100, speedKbps: 0, etaSec: 0, status: "completed", file });
    end();
    scheduleCleanup(id, 5 * 60 * 1000);
  };
  const onError = (err: Error) => {
    send({
      progress: 0,
      speedKbps: 0,
      etaSec: 0,
      status: "error",
      error: err.message,
      // Last stderr lines let the UI offer a copyable diagnostic blob instead
      // of forcing the user to dig through engine logs.
      stderrTail: entry.stderrTail.slice(-12),
    });
    end();
    scheduleCleanup(id, 5 * 60 * 1000);
  };

  // Subscribe before replaying buffered state so an event that fires in between
  // is never dropped.
  entry.emitter.on("progress", onProgress);
  entry.emitter.on("done", onDone);
  entry.emitter.on("error", onError);

  // Quiet phases (post-processing, slow starts) must not look like a dead
  // connection to the browser.
  heartbeat = setInterval(() => {
    if (!ended && !res.writableEnded) res.write(": ping\n\n");
  }, 15000);
  heartbeat.unref?.();

  // Deliver buffered state that happened before this client connected.
  if (entry.done && entry.doneFile) {
    onDone(entry.doneFile);
    return;
  }
  if (entry.storedError) {
    onError(entry.storedError);
    return;
  }
  if (entry.lastProgress) {
    onProgress(entry.lastProgress);
  }

  // On disconnect just unsubscribe; the download keeps running so a reconnect
  // (EventSource auto-reconnect) can resume receiving updates.
  req.on("close", () => {
    stopHeartbeat();
    entry.emitter.off("progress", onProgress);
    entry.emitter.off("done", onDone);
    entry.emitter.off("error", onError);
    if (!res.writableEnded) res.end();
  });
});

app.post("/api/download/:id/cancel", (req, res) => {
  const { id } = req.params;
  const entry = downloads.get(id);
  if (!entry) return res.status(404).json({ error: "download not found" });
  cleanupEntry(entry);
  removePartialFiles(entry);
  // The killed process may still flush a little after taskkill; sweep again.
  const sweep = setTimeout(() => removePartialFiles(entry), 2000);
  sweep.unref?.();
  downloads.delete(id);
  res.json({ ok: true });
});

app.post("/api/download/:id/pause", (req, res) => {
  const { id } = req.params;
  const entry = downloads.get(id);
  if (!entry) return res.status(404).json({ error: "download not found" });
  if (entry.done || entry.storedError) return res.json({ ok: true });
  if (entry.paused) return res.json({ ok: true });
  entry.paused = true;
  entry.generation += 1;
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
  const proc = entry.process;
  entry.process = null;
  entry.pausedProcess = proc;
  killTree(proc);
  res.json({ ok: true });
});

app.post("/api/download/:id/resume", (req, res) => {
  const { id } = req.params;
  const entry = downloads.get(id);
  if (!entry) return res.status(404).json({ error: "download not found" });
  if (entry.done) return res.json({ ok: true });
  entry.paused = false;
  entry.storedError = null;
  entry.doneFile = null;
  if (entry.process && entry.process.exitCode === null) {
    return res.json({ ok: true });
  }
  const stale = entry.pausedProcess;
  entry.pausedProcess = null;
  res.json({ ok: true });
  void (async () => {
    // The paused process may still be dying; spawning before it exits would let
    // two yt-dlp instances write the same .part file.
    await waitForExit(stale);
    if (entry.done || entry.paused) return;
    if (!downloads.has(id)) return;
    if (entry.process && entry.process.exitCode === null) return;
    spawnYtDlp(entry);
  })();
});

app.post("/api/open-folder", (req, res) => {
  const raw = typeof req.body?.path === "string" ? req.body.path.trim() : "";
  if (!raw) return res.status(400).json({ error: "path required" });
  try {
    // The UI stores the finished file path. reveal it in its parent folder
    // rather than asking Explorer to open the media file itself.
    const target = path.resolve(raw);
    let folder = target;
    let file: string | null = null;
    try {
      if (fs.statSync(target).isFile()) {
        folder = path.dirname(target);
        file = target;
      }
    } catch {
      /* deleted/moved file: fall back to opening the given path */
    }

    let cmd: string;
    let args: string[];
    if (process.platform === "win32") {
      cmd = "explorer";
      args = file ? [`/select,${file}`] : [folder];
    } else if (process.platform === "darwin") {
      cmd = "open";
      args = file ? ["-R", file] : [folder];
    } else {
      cmd = "xdg-open";
      args = [folder];
    }
    const child = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to open folder" });
  }
});

app.post("/api/pick-folder", async (req, res) => {
  try {
    const script =
      "Add-Type -AssemblyName System.Windows.Forms; " +
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog; " +
      "$d.SelectedPath = 'C:\\'; " +
      "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }";
    const { stdout, code, stderr } = await runCmd("powershell", [
      "-NoProfile",
      "-STA",
      "-Command",
      script,
    ]);
    if (code !== 0 && !stdout.trim()) {
      return res.status(500).json({ error: stderr.trim() || "Failed to pick folder" });
    }
    const picked = stdout.trim();
    res.json({ path: picked || null });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to pick folder" });
  }
});

app.get("/api/download/:id/file", (req, res) => {
  const { id } = req.params;
  try {
    const entry = downloads.get(id);
    const file = entry
      ? findOutputFile(entry.destFolder, entry.id)
      : findOutputFile(DOWNLOADS_DIR, id);
    if (!file) return res.status(404).json({ error: "file not found" });
    res.download(file);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to send file" });
  }
});

// Serve the built renderer when the desktop shell asks us to. This keeps the
// app on a single origin, so asset paths and API calls work without CORS.
const rendererIndex = path.join(RENDERER_DIR, "index.html");
if (fs.existsSync(rendererIndex)) {
  app.use(express.static(RENDERER_DIR, { index: false, maxAge: "1h" }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    // The desktop shell opens the UI with ?token=<per-launch token>. Exchanging
    // it for an HttpOnly same-site cookie lets every later fetch, image and
    // EventSource authenticate without the token ever being handled by script.
    if (ENGINE_TOKEN) {
      const supplied = requestToken(req);
      if (supplied && tokensMatch(supplied, ENGINE_TOKEN)) {
        res.cookie("anygrab_token", ENGINE_TOKEN, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
          maxAge: 12 * 60 * 60 * 1000,
        });
      }
    }
    res.sendFile(rendererIndex);
  });
}

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Always answer API failures with JSON instead of Express' HTML error page.
app.use(
  (
    err: any,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error("Unhandled request error:", err);
    if (res.headersSent) return;
    const status =
      Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
        ? err.status
        : 500;
    res.status(status).json({ error: err?.message || "Internal server error" });
  },
);

const server = app.listen(PORT, HOST, async () => {
  console.log(`AnyGrab engine listening on http://${HOST}:${PORT}`);
  try {
    await ensureYtDlp();
    warmYtDlp();
    // Resolve the impersonation probe and the accelerator once at startup so
    // the first Analyze click does not pay for either.
    void impersonationSupported();
    void jsRuntimeSupportArgs();
    warmCookieProbes();
    void collectVersions().catch(() => {});
  } catch (err: any) {
    console.warn(`yt-dlp unavailable: ${err?.message ?? err}`);
  }
  await ensureFfmpeg();
  await ensureAria2c();
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Stop the other process and try again.`);
  } else {
    console.error("Server error:", err);
  }
  process.exitCode = 1;
});

// Stop child yt-dlp processes when the desktop shell quits.
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const entry of downloads.values()) cleanupEntry(entry);
  downloads.clear();
  server.close(() => process.exit(0));
  const force = setTimeout(() => process.exit(0), 2000);
  force.unref?.();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
