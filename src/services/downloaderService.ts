import type { CookieBrowser, DownloadItem, VideoInfo } from "../types";

// Same-origin in the desktop build (the engine also serves the UI) and proxied
// to the local engine by Vite in development.
const API_BASE = "";

export interface TransferOptions {
  cookiesBrowser?: CookieBrowser;
  fragments?: number;
  accelerate?: boolean;
  preferH264?: boolean;
  embedSubs?: boolean;
  embedChapters?: boolean;
  embedMetadata?: boolean;
  embedThumbnail?: boolean;
  speedLimitKbps?: number;
}

export interface EngineVersions {
  ytDlp: string;
  ffmpeg: string;
  aria2c: string;
  jsRuntime: string;
}

export interface EngineHealth {
  ok: boolean;
  ytDlp: boolean;
  ffmpeg: boolean;
  aria2c: boolean;
  downloadFolder: string;
  versions: EngineVersions;
}

// Thumbnail hosts on several sites reject a bare browser request; the engine
// re-fetches them with the page's own origin as referer.
export function thumbnailSrc(url: string, sourceUrl: string): string {
  if (!/^https?:\/\//i.test(url)) return url;
  return `${API_BASE}/api/thumbnail?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(sourceUrl)}`;
}

const OFFLINE_MESSAGE =
  "Can’t reach the local download engine. Restart AnyGrab and try again.";

async function engineFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE}${path}`, init);
  } catch (err) {
    // A user/timer cancellation is not an offline engine; let callers tell them
    // apart instead of reporting a misleading "can't reach the engine" error.
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new Error(OFFLINE_MESSAGE);
  }
}

const infoCache = new Map<string, { data: VideoInfo; ts: number }>();
const INFO_CACHE_TTL = 5 * 60 * 1000;
const INFO_CACHE_MAX = 50;

// Re-analyzing the same link within a few minutes is answered instantly from
// memory, so the Analyze button feels immediate on repeat use.
export async function fetchVideoInfo(
  url: string,
  signal?: AbortSignal,
  cookiesBrowser: CookieBrowser = "auto",
  refresh = false,
): Promise<VideoInfo> {
  const cacheKey = `${cookiesBrowser}|${url}`;
  const cached = refresh ? undefined : infoCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < INFO_CACHE_TTL) return cached.data;

  const res = await engineFetch("/api/info", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, cookiesBrowser, refresh: refresh || undefined }),
    signal,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Engine could not resolve this link (${res.status}).`);
  }
  const data = (await res.json()) as VideoInfo;
  if (infoCache.size >= INFO_CACHE_MAX) {
    const oldest = infoCache.keys().next().value;
    if (oldest !== undefined) infoCache.delete(oldest);
  }
  infoCache.set(cacheKey, { data, ts: Date.now() });
  return data;
}

interface ProgressTick {
  progress: number;
  speedKbps: number;
  etaSec: number;
  status: DownloadItem["status"];
}

type ProgressHandler = (tick: ProgressTick) => void;

function normalizeStatus(value: unknown): ProgressTick["status"] {
  switch (value) {
    case "processing":
    case "merging":
    case "postprocessing":
      return "processing";
    case "paused":
      return "paused";
    case "queued":
      return "queued";
    default:
      return "downloading";
  }
}

export interface ActiveDownloadHandle {
  cancel: () => void;
  pause: () => void;
  resume: () => void;
}

export async function fetchEngineConfig(): Promise<{
  downloadFolder: string;
  maxConcurrent: number;
} | null> {
  try {
    const res = await engineFetch("/api/config");
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchEngineHealth(): Promise<EngineHealth | null> {
  try {
    const res = await engineFetch("/api/health");
    if (!res.ok) return null;
    return (await res.json()) as EngineHealth;
  } catch {
    return null;
  }
}

export async function updateYtDlp(): Promise<{ ok: boolean; output: string }> {
  try {
    const res = await engineFetch("/api/update/yt-dlp", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    const output =
      typeof data.output === "string" && data.output
        ? data.output
        : typeof data.error === "string"
          ? data.error
          : `Update failed (HTTP ${res.status})`;
    return { ok: res.ok && data.ok === true, output };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : "Update failed" };
  }
}

export function startDownload(
  item: DownloadItem,
  onProgress: ProgressHandler,
  onDone: (finalPath: string) => void,
  onError: (message: string, diagnostics?: string[]) => void,
  options: TransferOptions = {},
): ActiveDownloadHandle {
  let downloadId = "";
  let eventSource: EventSource | null = null;
  let settled = false;
  let aborted = false;
  let pauseRequested = false;
  let errorStreak = 0;
  const MAX_ERROR_STREAK = 8;

  const close = () => {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  };

  const fail = (message: string, diagnostics?: string[]) => {
    if (settled || aborted) return;
    settled = true;
    close();
    onError(message, diagnostics);
  };

  const finish = (finalPath: string) => {
    if (settled || aborted) return;
    settled = true;
    close();
    onDone(finalPath);
  };

  (async () => {
    try {
      const res = await engineFetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: item.info.sourceUrl,
          title: item.info.title,
          qualityId: item.quality.id,
          destFolder: item.savedPath || "",
          // When analysis needed a particular browser session, reuse it here;
          // otherwise the setting's value ("auto" stays anonymous on download).
          cookiesBrowser: item.info.cookieSource || options.cookiesBrowser || "auto",
          fragments: options.fragments,
          accelerate: options.accelerate,
          referer: item.info.referer || undefined,
          preferH264: options.preferH264 || undefined,
          embedSubs: options.embedSubs || undefined,
          embedChapters: options.embedChapters || undefined,
          embedMetadata: options.embedMetadata || undefined,
          embedThumbnail: options.embedThumbnail || undefined,
          speedLimitKbps: options.speedLimitKbps || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        fail(err.error || "Failed to start download.");
        return;
      }
      const { downloadId: id } = await res.json();
      if (!id) { fail("Server returned no download id."); return; }
      downloadId = id;

      // The user canceled/paused while the request was still in flight.
      if (aborted || settled) {
        fetch(`${API_BASE}/api/download/${id}/cancel`, { method: "POST" }).catch(() => {});
        return;
      }
      if (pauseRequested) {
        fetch(`${API_BASE}/api/download/${id}/pause`, { method: "POST" }).catch(() => {});
      }

      eventSource = new EventSource(`${API_BASE}/api/download/${id}/progress`);
      eventSource.onmessage = (e) => {
        if (aborted) return;
        errorStreak = 0;
        try {
          const data = JSON.parse(e.data);
          if (data.status === "completed") {
            finish(typeof data.file === "string" ? data.file : "");
          } else if (data.status === "error") {
            const diagnostics = Array.isArray(data.stderrTail)
              ? data.stderrTail.filter((line: unknown): line is string => typeof line === "string")
              : undefined;
            fail(data.error || "Download failed.", diagnostics);
          } else {
            onProgress({
              progress: Number(data.progress) || 0,
              speedKbps: Number(data.speedKbps) || 0,
              etaSec: Number(data.etaSec) || 0,
              status: normalizeStatus(data.status),
            });
          }
        } catch {
          /* ignore malformed events */
        }
      };
      eventSource.onerror = () => {
        if (aborted || settled) return;
        // EventSource auto-reconnects; tolerate transient drops. Only give up
        // after many consecutive failures with no data in between.
        errorStreak += 1;
        if (errorStreak >= MAX_ERROR_STREAK) {
          close();
          fail("Download connection lost.");
        }
      };
    } catch (err) {
      fail(
        err instanceof TypeError
          ? OFFLINE_MESSAGE
          : err instanceof Error
            ? err.message
            : "Download failed.",
      );
    }
  })();

  return {
    cancel: () => {
      aborted = true;
      settled = true;
      close();
      if (downloadId) {
        fetch(`${API_BASE}/api/download/${downloadId}/cancel`, { method: "POST" }).catch(() => {});
      }
    },
    pause: () => {
      pauseRequested = true;
      if (!downloadId) return;
      fetch(`${API_BASE}/api/download/${downloadId}/pause`, { method: "POST" }).catch(() => {});
    },
    resume: () => {
      pauseRequested = false;
      if (!downloadId) return;
      fetch(`${API_BASE}/api/download/${downloadId}/resume`, { method: "POST" }).catch(() => {});
    },
  };
}


