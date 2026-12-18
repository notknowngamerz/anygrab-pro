import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import type { AppSettings, DownloadItem, VideoInfo, QualityOption } from "../types";
import { startDownload, type ActiveDownloadHandle } from "../services/downloaderService";
import { notify } from "../services/notifier";

export type ViewId = "home" | "downloads" | "history" | "settings";

interface ToastMsg {
  id: string;
  type: "success" | "error" | "info";
  message: string;
}

interface AppState {
  view: ViewId;
  setView: (v: ViewId) => void;

  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;

  pendingInfo: VideoInfo | null;
  isFetching: boolean;
  fetchError: string | null;
  pendingAnalyze: { url: string; nonce: number } | null;

  queue: DownloadItem[];
  history: DownloadItem[];
  activeHandles: Record<string, ActiveDownloadHandle>;

  toasts: ToastMsg[];
  pushToast: (type: ToastMsg["type"], message: string) => void;
  dismissToast: (id: string) => void;

  setPendingInfo: (info: VideoInfo | null) => void;
  setFetching: (v: boolean) => void;
  setFetchError: (msg: string | null) => void;
  requestAnalyze: (url: string) => void;
  consumePendingAnalyze: () => void;
  restoreQueue: () => void;

  queueDownload: (info: VideoInfo, quality: QualityOption) => void;
  removeFromQueue: (id: string) => void;
  removeItem: (id: string) => void;
  pauseItem: (id: string) => void;
  resumeItem: (id: string) => void;
  cancelItem: (id: string) => void;
  clearHistory: () => void;
  retryItem: (id: string) => void;
}

const defaultSettings: AppSettings = {
  // Empty means "use the engine's default downloads folder"; App fills this in
  // from the server so the path is correct on every machine.
  downloadFolder: "",
  maxConcurrentDownloads: 6,
  autoDetectClipboard: true,
  notifyOnComplete: true,
  defaultQuality: "1080p",
  minimizeToTray: true,
  cookiesBrowser: "auto",
  parallelFragments: 16,
  accelerateDownloads: true,
  preferH264: false,
  embedSubs: false,
  embedChapters: false,
  embedMetadata: false,
  embedThumbnail: false,
  speedLimitKbps: 0,
};

function isActive(item: DownloadItem): boolean {
  return (
    item.status === "downloading" ||
    item.status === "fetching" ||
    item.status === "processing"
  );
}

// crypto.randomUUID is unavailable in insecure contexts (e.g. opening the dev
// server over a LAN IP), so fall back to a random id.
function uid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function occupiesSlot(item: DownloadItem): boolean {
  return isActive(item) || item.status === "paused";
}

const MIN_COMPLETE_DISPLAY_MS = 1500;
const PROGRESS_THROTTLE_MS = 200;
const lastProgressUpdate = new Map<string, number>();
const completeTimers = new Map<string, NodeJS.Timeout>();

// Desktop builds persist through the preload bridge into a JSON file. The
// engine port is random on every launch, which changes the page origin (and
// therefore localStorage), so localStorage alone would lose history/settings
// each time the app restarts. Browsers without the bridge keep localStorage.
const desktopStorage =
  typeof window !== "undefined" ? window.anygrab?.storage : undefined;

const appStorage: StateStorage = desktopStorage
  ? {
      getItem: () => desktopStorage.get(),
      setItem: (_name, value) => desktopStorage.set(value),
      removeItem: () => desktopStorage.set(""),
    }
  : localStorage;

function clearCompletionTimer(id: string) {
  const timer = completeTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    completeTimers.delete(id);
  }
}

function runDownload(get: () => AppState, set: (fn: (s: AppState) => Partial<AppState>) => void, item: DownloadItem) {
  const handle = startDownload(
    item,
    (tick) => {
      const now = Date.now();
      const last = lastProgressUpdate.get(item.id) ?? 0;
      if (now - last < PROGRESS_THROTTLE_MS && tick.status === "downloading") return;
      lastProgressUpdate.set(item.id, now);
      set((s) => ({
        queue: s.queue.map((q) =>
          q.id === item.id
                          ? {
                ...q,
                // Never let the bar jump backwards when yt-dlp moves from the
                // video stream to the audio stream.
                progress: Math.max(q.progress, Math.min(100, tick.progress)),
                speedKbps: tick.speedKbps,
                etaSec: tick.etaSec,
                status: q.status === "paused" ? "paused" : tick.status,
              }
            : q,
        ),
      }));
    },
    (finalPath) => {
      lastProgressUpdate.delete(item.id);
      const existing = completeTimers.get(item.id);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        completeTimers.delete(item.id);
        let moved = false;
        set((s) => {
          const finished = s.queue.find((q) => q.id === item.id);
          if (!finished) return {};
          moved = true;
          const completedItem: DownloadItem = { ...finished, status: "completed", progress: 100, savedPath: finalPath };
          return {
            queue: s.queue.filter((q) => q.id !== item.id),
            history: [completedItem, ...s.history].slice(0, 500),
            activeHandles: Object.fromEntries(
              Object.entries(s.activeHandles).filter(([key]) => key !== item.id),
            ),
          };
        });
        // The row may have been canceled/removed during the short completion
        // delay; in that case there is nothing to announce.
        if (!moved) {
          pumpQueue(get, set);
          return;
        }
        get().pushToast("success", `Finished: ${item.info.title}`);
        if (get().settings.notifyOnComplete) {
          void notify("Download complete", `${item.info.title} · ${item.quality.label}`);
        }
        pumpQueue(get, set);
      }, MIN_COMPLETE_DISPLAY_MS);
      completeTimers.set(item.id, timer);
    },
    (message, diagnostics) => {
      lastProgressUpdate.delete(item.id);
      const existing = completeTimers.get(item.id);
      if (existing) { clearTimeout(existing); completeTimers.delete(item.id); }
      set((s) => ({
        queue: s.queue.map((q) =>
          q.id === item.id
            ? {
                ...q,
                status: "error",
                error: message,
                diagnostics: diagnostics && diagnostics.length ? diagnostics : undefined,
              }
            : q,
        ),
        activeHandles: Object.fromEntries(
          Object.entries(s.activeHandles).filter(([key]) => key !== item.id),
        ),
      }));
      get().pushToast("error", `Failed: ${item.info.title}`);
      pumpQueue(get, set);
    },
    {
      cookiesBrowser: get().settings.cookiesBrowser,
      fragments: get().settings.parallelFragments,
      accelerate: get().settings.accelerateDownloads,
      preferH264: get().settings.preferH264,
      embedSubs: get().settings.embedSubs,
      embedChapters: get().settings.embedChapters,
      embedMetadata: get().settings.embedMetadata,
      embedThumbnail: get().settings.embedThumbnail,
      speedLimitKbps: get().settings.speedLimitKbps,
    },
  );
  set((s) => ({ activeHandles: { ...s.activeHandles, [item.id]: handle } }));
}

function pumpQueue(get: () => AppState, set: (fn: (s: AppState) => Partial<AppState>) => void) {
  const state = get();
  const limit = Math.max(1, state.settings.maxConcurrentDownloads);
  let running = state.queue.filter(occupiesSlot).length;
  if (running >= limit) return;

  for (const item of state.queue) {
    if (running >= limit) break;
    if (item.status !== "queued") continue;
    running += 1;
    const started: DownloadItem = { ...item, status: "downloading" };
    set((s) => ({
      queue: s.queue.map((q) => (q.id === item.id ? { ...q, status: "downloading" } : q)),
    }));
    runDownload(get, set, started);
  }
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
  view: "home",
  setView: (v) => set({ view: v }),

  settings: defaultSettings,
   updateSettings: (patch) => {
     set((s) => ({
       settings: { ...s.settings, ...patch },
       queue: patch.downloadFolder !== undefined
         ? s.queue.map((q) => (q.status === "queued" ? { ...q, savedPath: patch.downloadFolder! } : q))
         : s.queue,
     }));
     if (patch.maxConcurrentDownloads !== undefined) pumpQueue(get, set);
   },

  pendingInfo: null,
  isFetching: false,
  fetchError: null,
  pendingAnalyze: null,

  queue: [],
  history: [],
  activeHandles: {},

  toasts: [],
  pushToast: (type, message) => {
    const id = uid();
    set((s) => ({ toasts: [...s.toasts, { id, type, message }] }));
    setTimeout(() => get().dismissToast(id), 4200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  setPendingInfo: (info) => set({ pendingInfo: info }),
  setFetching: (v) => set({ isFetching: v }),
  setFetchError: (msg) => set({ fetchError: msg }),

  // Used by the app-wide paste handler so a link works from any view, not just
  // the Home screen where the URL bar happens to be mounted.
  requestAnalyze: (url) => {
    set({
      view: "home",
      pendingAnalyze: { url, nonce: Date.now() + Math.random() },
    });
    get().pushToast("info", "Link detected — analyzing");
  },
  consumePendingAnalyze: () => set({ pendingAnalyze: null }),

  // Downloads that were running when the app closed are persisted. On launch
  // they are queued again; yt-dlp's --continue resumes the partial file.
  restoreQueue: () => {
    const resumable = new Set(
      get()
        .queue.filter(
          (q) =>
            q.status === "downloading" ||
            q.status === "fetching" ||
            q.status === "processing",
        )
        .map((q) => q.id),
    );
    if (resumable.size > 0) {
      set((s) => ({
        queue: s.queue.map((q) =>
          resumable.has(q.id)
            ? { ...q, status: "queued", progress: 0, speedKbps: 0, etaSec: 0, error: undefined }
            : q,
        ),
      }));
      get().pushToast(
        "info",
        `Resuming ${resumable.size} interrupted download${resumable.size === 1 ? "" : "s"}`,
      );
    }
    pumpQueue(get, set);
  },

  queueDownload: (info, quality) => {
    const item: DownloadItem = {
      id: uid(),
      info,
      quality,
      status: "queued",
      progress: 0,
      speedKbps: 0,
      etaSec: 0,
      savedPath: get().settings.downloadFolder,
      addedAt: Date.now(),
    };
    set((s) => ({ queue: [item, ...s.queue], pendingInfo: null, view: "downloads" }));
    get().pushToast("info", `Added to queue: ${info.title}`);
    pumpQueue(get, set);
  },

  removeFromQueue: (id) => {
    clearCompletionTimer(id);
    get().activeHandles[id]?.cancel();
    set((s) => ({
      queue: s.queue.filter((q) => q.id !== id),
      activeHandles: Object.fromEntries(
        Object.entries(s.activeHandles).filter(([key]) => key !== id),
      ),
    }));
    pumpQueue(get, set);
  },

  removeItem: (id) => {
    clearCompletionTimer(id);
    get().activeHandles[id]?.cancel();
    set((s) => ({
      queue: s.queue.filter((q) => q.id !== id),
      history: s.history.filter((h) => h.id !== id),
      activeHandles: Object.fromEntries(
        Object.entries(s.activeHandles).filter(([key]) => key !== id),
      ),
    }));
    pumpQueue(get, set);
  },

  pauseItem: (id) => {
    const target = get().queue.find((q) => q.id === id);
    if (!target || target.status === "queued" || target.status === "processing") return;
    get().activeHandles[id]?.pause();
    set((s) => ({ queue: s.queue.map((q) => (q.id === id ? { ...q, status: "paused" } : q)) }));
  },

  resumeItem: (id) => {
    const target = get().queue.find((q) => q.id === id);
    if (!target || target.status === "processing") return;
    if (target.status === "queued") {
      pumpQueue(get, set);
      return;
    }
    get().activeHandles[id]?.resume();
    set((s) => ({ queue: s.queue.map((q) => (q.id === id ? { ...q, status: "downloading" } : q)) }));
  },

  cancelItem: (id) => {
    const target = get().queue.find((q) => q.id === id);
    clearCompletionTimer(id);
    get().activeHandles[id]?.cancel();
    set((s) => ({
      queue: s.queue.filter((q) => q.id !== id),
      activeHandles: Object.fromEntries(
        Object.entries(s.activeHandles).filter(([key]) => key !== id),
      ),
    }));
    if (target) get().pushToast("info", `Canceled: ${target.info.title}`);
    pumpQueue(get, set);
  },

  clearHistory: () => set({ history: [] }),

  retryItem: (id) => {
    const target = get().history.find((h) => h.id === id) || get().queue.find((q) => q.id === id);
    if (!target) return;
    set((s) => ({
      history: s.history.filter((h) => h.id !== id),
      queue: s.queue.filter((q) => q.id !== id),
    }));
    get().queueDownload(target.info, target.quality);
  },
  }),
  {
    name: "anygrab-store",
    storage: createJSONStorage(() => appStorage),
    partialize: (state) => ({
      settings: state.settings,
      history: state.history,
      queue: state.queue,
      view: state.view,
    }),
    // Saved state from an older build has no newer settings keys. Merge them
    // under the persisted object so defaults fill the gaps instead of
    // surfacing as undefined in controls bound to those fields.
    merge: (persisted, current) => {
      const saved = (persisted ?? {}) as Partial<AppState>;
      return {
        ...current,
        ...saved,
        settings: { ...current.settings, ...(saved.settings ?? {}) },
      };
    },
    // v2: cookie mode gained "auto" and became the default. Older saves only
    // ever stored the old default ("none"), so upgrade it once; a deliberate
    // "Off" chosen after this version persists as-is.
    version: 2,
    migrate: (persisted, version) => {
      const saved = (persisted ?? {}) as Partial<AppState>;
      if (version < 2 && saved.settings && saved.settings.cookiesBrowser === "none") {
        return {
          ...saved,
          settings: { ...saved.settings, cookiesBrowser: "auto" as const },
        } as AppState;
      }
      return saved as AppState;
    },
  },
));
