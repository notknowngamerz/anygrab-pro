import { useEffect, useRef } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import Sidebar from "./components/Sidebar";
import HomeView from "./components/HomeView";
import DownloadsView from "./components/DownloadsView";
import HistoryView from "./components/HistoryView";
import SettingsView from "./components/SettingsView";
import ToastContainer from "./components/ToastContainer";
import { useAppStore } from "./store/useAppStore";
import { fetchEngineConfig } from "./services/downloaderService";
import { extractFirstUrl } from "./services/platform";

function Ambient() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(125%_95%_at_50%_-15%,#12142a_0%,#080a12_48%,#06070c_100%)]" />
      <div className="bg-grid absolute inset-0" />
      <div className="aurora aurora-a" />
      <div className="aurora aurora-b" />
      <div className="aurora aurora-c" />
      <div className="noise absolute inset-0" />
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent" />
    </div>
  );
}

export default function App() {
  const view = useAppStore((s) => s.view);
  const downloadFolder = useAppStore((s) => s.settings.downloadFolder);
  const minimizeToTray = useAppStore((s) => s.settings.minimizeToTray);
  const autoDetectClipboard = useAppStore((s) => s.settings.autoDetectClipboard);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const requestAnalyze = useAppStore((s) => s.requestAnalyze);
  const restoreQueue = useAppStore((s) => s.restoreQueue);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);

  // Persisted queue items that were mid-download when the app closed are
  // re-queued once, then resumed by the engine (yt-dlp --continue).
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    restoreQueue();
  }, [restoreQueue]);

  // A pasted link should work from any tab, not only where the URL bar lives.
  useEffect(() => {
    if (!autoDetectClipboard) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        Boolean(target?.isContentEditable);
      if (typing) return;
      const link = extractFirstUrl(e.clipboardData?.getData("text") ?? "");
      if (!link) return;
      requestAnalyze(link);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [autoDetectClipboard, requestAnalyze]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [view]);

  // Keep the native window behaviour in sync with the persisted preference.
  useEffect(() => {
    window.anygrab?.setMinimizeToTray(minimizeToTray);
  }, [minimizeToTray]);

  // Seed the download folder from the engine so the default is correct on any
  // machine instead of a hard-coded path. Runs once per app session, so clearing
  // the field on purpose is not immediately undone.
  const seededFolder = useRef(false);
  useEffect(() => {
    if (downloadFolder || seededFolder.current) return;
    seededFolder.current = true;
    void fetchEngineConfig().then((config) => {
      if (config?.downloadFolder) updateSettings({ downloadFolder: config.downloadFolder });
    });
  }, [downloadFolder, updateSettings]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative flex h-screen w-screen overflow-hidden bg-canvas text-ink">
        <Ambient />
        <Sidebar />
        <main className="relative z-10 flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto"
            style={{ scrollbarGutter: "stable" }}
          >
            <AnimatePresence mode="wait">
              <motion.div
                key={view}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                className="flex min-h-full flex-col"
              >
                {view === "home" && <HomeView />}
                {view === "downloads" && <DownloadsView />}
                {view === "history" && <HistoryView />}
                {view === "settings" && <SettingsView />}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
        <ToastContainer />
      </div>
    </MotionConfig>
  );
}
