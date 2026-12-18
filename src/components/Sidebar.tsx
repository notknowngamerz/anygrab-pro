import { Home, DownloadCloud, History, Settings, Sparkles } from "lucide-react";
import { motion } from "framer-motion";
import { useAppStore, type ViewId } from "../store/useAppStore";
import { cn } from "../utils/cn";

const NAV: Array<{ id: ViewId; label: string; icon: typeof Home }> = [
  { id: "home", label: "Discover", icon: Home },
  { id: "downloads", label: "Downloads", icon: DownloadCloud },
  { id: "history", label: "History", icon: History },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function Sidebar() {
  const view = useAppStore((s) => s.view);
  const setView = useAppStore((s) => s.setView);
  const queueCount = useAppStore((s) => s.queue.length);

  return (
    <aside className="glass relative z-20 flex w-[252px] shrink-0 flex-col justify-between gap-6 rounded-none border-y-0 border-l-0 border-r-white/[0.07] px-3.5 py-5 max-lg:w-[76px] max-lg:px-2.5">
      <div>
        <div className="flex items-center gap-3 px-1 max-lg:justify-center max-lg:px-0">
          <div className="relative shrink-0">
            <div className="absolute inset-0 rounded-xl bg-gradient-to-br from-[#4d6bff] to-fuchsia-500 opacity-50 blur-lg" />
            <img
              src="/anygrab.png"
              alt="AnyGrab"
              className="relative h-10 w-10 rounded-xl object-cover ring-1 ring-white/20"
              loading="eager"
              decoding="async"
            />
          </div>
          <div className="min-w-0 max-lg:hidden">
            <p className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-white">
              AnyGrab <span className="font-normal text-white/35">Pro</span>
            </p>
            <p className="label mt-0.5">v1.0 · desktop</p>
          </div>
        </div>

        <nav className="mt-7">
          <p className="label px-3 pb-2.5 max-lg:hidden">Workspace</p>
          <div className="space-y-1">
            {NAV.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => setView(item.id)}
                  className={cn(
                    "group relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-medium transition-colors duration-200 max-lg:justify-center max-lg:px-0",
                    active ? "text-white" : "text-white/45 hover:text-white/80",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="nav-active"
                      className="absolute inset-0 rounded-xl border border-white/[0.09] bg-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }}
                    />
                  )}
                  {active && (
                    <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-gradient-to-b from-indigo-300 to-cyan-300 max-lg:hidden" />
                  )}
                  <Icon
                    className={cn(
                      "relative h-[17px] w-[17px] shrink-0 transition-colors",
                      active ? "text-indigo-300" : "text-white/30 group-hover:text-white/60",
                    )}
                    strokeWidth={active ? 2 : 1.7}
                  />
                  <span className="relative flex-1 text-left max-lg:hidden">{item.label}</span>
                  {item.id === "downloads" && queueCount > 0 && (
                    <span className="relative rounded-full border border-white/10 bg-white/[0.07] px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-white/70 max-lg:hidden">
                      {queueCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      <div className="space-y-2.5 max-lg:hidden">
        <div className="panel rounded-2xl p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/70">
            <Sparkles className="h-3 w-3 text-indigo-300" />
            Local engine
          </div>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-white/30">
            yt-dlp + ffmpeg run on your machine. Nothing leaves this computer.
          </p>
        </div>

        <div className="rounded-2xl border border-white/[0.05] bg-white/[0.015] p-3.5">
          <p className="label">Supported</p>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-white/35">
            YouTube, TikTok, Instagram, X, Vimeo, Twitch &amp; 1,000+ more.
          </p>
        </div>

        <p className="px-1 pt-1 text-[9.5px] text-white/20">AnyGrab Pro · © 2026</p>
      </div>
    </aside>
  );
}
