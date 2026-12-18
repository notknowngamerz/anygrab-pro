import { motion } from "framer-motion";
import { Sparkles, ShieldCheck, FileVideoCamera, Globe, Zap } from "lucide-react";
import UrlInputBar from "./UrlInputBar";
import VideoPreviewCard from "./VideoPreviewCard";
import { useAppStore } from "../store/useAppStore";
import { cn } from "../utils/cn";

const FEATURES = [
  {
    icon: Zap,
    title: "Blazing fast",
    desc: "16 parallel fragments pull at full bandwidth.",
    tint: "from-indigo-500/25 to-blue-500/5",
    color: "text-indigo-300",
  },
  {
    icon: ShieldCheck,
    title: "Private by design",
    desc: "No ads, no tracking, all on-device.",
    tint: "from-emerald-500/20 to-teal-500/5",
    color: "text-emerald-300",
  },
  {
    icon: FileVideoCamera,
    title: "Any format",
    desc: "MP4, MKV, WebM, MP3 and more.",
    tint: "from-violet-500/25 to-fuchsia-500/5",
    color: "text-violet-300",
  },
  {
    icon: Globe,
    title: "1,000+ sites",
    desc: "Any video URL you can find.",
    tint: "from-cyan-500/20 to-sky-500/5",
    color: "text-cyan-300",
  },
];

const PLATFORMS = [
  { name: "YouTube", color: "#ff4d6d" },
  { name: "TikTok", color: "#25f4ee" },
  { name: "Instagram", color: "#e1306c" },
  { name: "Facebook", color: "#3b82f6" },
  { name: "X", color: "#e2e8f0" },
  { name: "Vimeo", color: "#22d3ee" },
  { name: "Twitch", color: "#a855f7" },
];

export default function HomeView() {
  const pendingInfo = useAppStore((s) => s.pendingInfo);
  const isFetching = useAppStore((s) => s.isFetching);
  const compact = Boolean(pendingInfo) || isFetching;

  return (
    <div
      className={cn(
        "relative mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 lg:px-10",
        compact ? "pb-10 pt-6 lg:pt-8" : "pb-14 pt-10 lg:pt-14",
      )}
    >
      <div className="my-auto flex w-full flex-col">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
        className="flex flex-col items-center text-center"
      >
        {!compact && (
          <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 text-[10.5px] font-medium text-white/45 backdrop-blur">
            <Sparkles className="h-3 w-3 text-indigo-300" />
            Universal video downloader
            <span className="h-3 w-px bg-white/10" />
            <span className="font-mono text-[9.5px] tracking-wide text-white/30">v1.0</span>
          </div>
        )}

        <h1
          className={cn(
            "text-balance font-semibold leading-[0.98] tracking-[-0.045em] text-white",
            compact
              ? "mt-0 text-[clamp(1.65rem,3.8vw,2.35rem)]"
              : "mt-6 text-[clamp(2.1rem,5.4vw,3.4rem)]",
          )}
        >
          Download any video.
          <span className="mt-1.5 block bg-gradient-to-r from-indigo-200 via-violet-300 to-cyan-300 bg-clip-text text-transparent">
            Instantly, in full quality.
          </span>
        </h1>

        {!compact && (
          <p className="mt-5 max-w-lg text-[13.5px] leading-relaxed text-white/45">
            Paste a link from YouTube, TikTok, Instagram, X or a thousand other sites — AnyGrab
            pulls the highest quality file straight to your machine.
          </p>
        )}
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
        className={cn("w-full", compact ? "mt-5" : "mt-9")}
      >
        <UrlInputBar />
      </motion.div>

      <div
        className={cn(
          "flex flex-wrap items-center justify-center gap-x-4 gap-y-2",
          compact ? "mt-3.5" : "mt-5",
        )}
      >
        {PLATFORMS.map((p) => (
          <span
            key={p.name}
            className="flex items-center gap-1.5 text-[10.5px] font-medium text-white/40"
          >
            <span
              className="h-1 w-1 rounded-full"
              style={{ background: p.color, boxShadow: `0 0 6px ${p.color}` }}
            />
            {p.name}
          </span>
        ))}
        <span className="text-[10.5px] text-white/25">+ 1,000 more</span>
      </div>

      <div className={cn("w-full", compact ? "mt-6" : "mt-10")}>
        {isFetching ? (
          <div className="panel rounded-3xl p-4">
            <div className="flex flex-col gap-4 sm:flex-row">
              <div className="skeleton aspect-video w-full rounded-2xl sm:w-52" />
              <div className="flex-1 space-y-3 py-1">
                <div className="skeleton h-2.5 w-24 rounded-full" />
                <div className="skeleton h-4 w-4/5 rounded-full" />
                <div className="skeleton h-4 w-3/5 rounded-full" />
                <div className="skeleton mt-6 h-2.5 w-40 rounded-full" />
                <div className="flex gap-2 pt-1">
                  <div className="skeleton h-12 flex-1 rounded-xl" />
                  <div className="skeleton h-12 flex-1 rounded-xl" />
                  <div className="skeleton h-12 flex-1 rounded-xl" />
                </div>
              </div>
            </div>
          </div>
        ) : pendingInfo ? (
          <VideoPreviewCard key={pendingInfo.id} />
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {FEATURES.map((f, i) => {
              const Icon = f.icon;
              return (
                <motion.div
                  key={f.title}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.35, delay: 0.14 + i * 0.05, ease: "easeOut" }}
                  className="group panel relative overflow-hidden rounded-2xl p-4 transition-colors duration-300 hover:border-white/[0.14]"
                >
                  <div
                    aria-hidden
                    className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-indigo-500/20 opacity-0 blur-2xl transition-opacity duration-500 group-hover:opacity-100"
                  />
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br ${f.tint} ring-1 ring-inset ring-white/10`}
                  >
                    <Icon className={`h-4 w-4 ${f.color}`} strokeWidth={1.8} />
                  </div>
                  <p className="mt-3.5 text-[13px] font-semibold text-white/85">{f.title}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-white/40">{f.desc}</p>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
