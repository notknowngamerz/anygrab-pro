import { useMemo, useState, useEffect } from "react";
import { motion } from "framer-motion";
import { Music2, Video, Clock, User2, Download, Play, Check, RefreshCw } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import type { AppSettings, QualityOption } from "../types";
import { formatDuration, formatSizeMb } from "../utils/format";
import { detectPlatform } from "../services/platform";
import { fetchVideoInfo, thumbnailSrc } from "../services/downloaderService";
import { cn } from "../utils/cn";

function pickDefaultQualityId(
  preference: AppSettings["defaultQuality"],
  videoQualities: QualityOption[],
  audioQualities: QualityOption[],
): string | undefined {
  const fallback = videoQualities[0]?.id ?? audioQualities[0]?.id;
  if (!fallback) return undefined;
  if (preference === "audio") return audioQualities[0]?.id ?? fallback;
  if (preference === "best") return videoQualities[0]?.id ?? fallback;

  const wantedHeight = Number.parseInt(preference, 10);
  const match = videoQualities.find((q) => {
    const height = q.resolution ? Number.parseInt(q.resolution.split("x")[1] ?? "", 10) : Number.NaN;
    return Number.isFinite(height) ? height === wantedHeight : q.id === preference;
  });
  return match?.id ?? fallback;
}

export default function VideoPreviewCard() {
  const info = useAppStore((s) => s.pendingInfo);
  const defaultQuality = useAppStore((s) => s.settings.defaultQuality);
  const cookiesBrowser = useAppStore((s) => s.settings.cookiesBrowser);
  const queueDownload = useAppStore((s) => s.queueDownload);
  const setPendingInfo = useAppStore((s) => s.setPendingInfo);
  const pushToast = useAppStore((s) => s.pushToast);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const videoQualities = info?.qualities.filter((q) => !q.isAudioOnly) ?? [];
  const audioQualities = info?.qualities.filter((q) => q.isAudioOnly) ?? [];

  useEffect(() => {
    setImgFailed(false);
  }, [info?.thumbnail]);

  const defaultId = useMemo(() => {
    if (!info) return undefined;
    return pickDefaultQualityId(
      defaultQuality,
      info.qualities.filter((q) => !q.isAudioOnly),
      info.qualities.filter((q) => q.isAudioOnly),
    );
  }, [defaultQuality, info]);

  if (!info) return null;

  const refreshInfo = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      // Refresh bypasses both the renderer's memory cache and the engine's
      // persisted result cache, forcing a fresh analysis run.
      const fresh = await fetchVideoInfo(
        info.pageUrl || info.sourceUrl,
        undefined,
        cookiesBrowser,
        true,
      );
      setPendingInfo(fresh);
      setSelectedId(null);
      pushToast("success", "Video details refreshed");
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Could not refresh details");
    } finally {
      setRefreshing(false);
    }
  };

  const hasThumb = Boolean(info.thumbnail);
  const isImageThumb = hasThumb && /^https?:\/\//i.test(info.thumbnail);
  const thumbSrc = isImageThumb ? thumbnailSrc(info.thumbnail, info.sourceUrl) : info.thumbnail;
  const platform = detectPlatform(info.sourceUrl);
  const activeId = selectedId ?? defaultId;
  const selected =
    info.qualities.find((q) => q.id === activeId) ?? videoQualities[0] ?? audioQualities[0];

  const qualityButton = (q: QualityOption) => {
    const active = activeId === q.id;
    return (
      <button
        key={q.id}
        type="button"
        onClick={() => setSelectedId(q.id)}
        aria-pressed={active}
        className={cn(
          "group relative overflow-hidden rounded-xl border px-3 py-2.5 text-left transition-all duration-200",
          active
            ? "border-indigo-400/45 bg-indigo-500/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
            : "border-white/[0.07] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.05]",
        )}
      >
        <span className="flex items-center justify-between gap-2">
          <span
            className={cn(
              "truncate text-[12px] font-semibold",
              active ? "text-white" : "text-white/65",
            )}
          >
            {q.label}
          </span>
          {active && <Check className="h-3 w-3 shrink-0 text-indigo-300" />}
        </span>
        <span className="mt-0.5 block font-mono text-[9.5px] uppercase tracking-wide text-white/25">
          {q.format}
          {q.sizeEstimateMb > 0 ? ` · ~${formatSizeMb(q.sizeEstimateMb)}` : ""}
        </span>
      </button>
    );
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      className="panel overflow-hidden rounded-3xl"
    >
      <div className="p-4 sm:p-5">
        <div className="flex flex-col gap-5 sm:flex-row">
          <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-2xl bg-black/40 ring-1 ring-inset ring-white/10 sm:w-56">
            {hasThumb && isImageThumb && !imgFailed ? (
              <img
                src={thumbSrc}
                alt=""
                onError={() => setImgFailed(true)}
                className="absolute inset-0 h-full w-full object-cover"
                loading="lazy"
                decoding="async"
              />
            ) : hasThumb && !isImageThumb ? (
              <div className="absolute inset-0" style={{ background: info.thumbnail }} />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-indigo-500/15 to-cyan-500/10">
                <Video className="h-7 w-7 text-white/20" strokeWidth={1.5} />
              </div>
            )}

            {isImageThumb && !imgFailed && (
              <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/5 to-transparent" />
            )}

            <div className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/35 backdrop-blur-md">
                <Play className="h-4 w-4 translate-x-px fill-white/90 text-white/90" />
              </span>
            </div>

            <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/45 px-2 py-1 text-[9.5px] font-medium text-white/85 backdrop-blur-md">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: platform.color, boxShadow: `0 0 7px ${platform.color}` }}
              />
              {platform.name}
            </span>

            {info.durationSec > 0 && (
              <span className="absolute bottom-2 right-2 rounded-md border border-white/10 bg-black/60 px-1.5 py-0.5 font-mono text-[9.5px] text-white/80 backdrop-blur-md">
                {formatDuration(info.durationSec)}
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <p className="label">Ready to grab</p>
              <button
                type="button"
                onClick={() => void refreshInfo()}
                disabled={refreshing}
                className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-white/35 transition-colors hover:bg-white/[0.05] hover:text-indigo-300 disabled:opacity-50"
                title="Re-analyze this link and bypass cached results"
                aria-label="Refresh video details"
              >
                <RefreshCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            <h3 className="mt-2 line-clamp-2 text-[16px] font-semibold leading-snug tracking-[-0.02em] text-white">
              {info.title}
            </h3>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-white/40">
              <span className="flex items-center gap-1.5">
                <User2 className="h-3 w-3 text-white/25" />
                <span className="max-w-[14rem] truncate">{info.uploader}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <Clock className="h-3 w-3 text-white/25" />
                {formatDuration(info.durationSec)}
              </span>
              <span className="chip">{info.platform}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="border-t border-white/[0.06] px-4 py-4 sm:px-5">
        {videoQualities.length > 0 && (
          <>
            <p className="label flex items-center gap-1.5">
              <Video className="h-3 w-3" /> Video quality
            </p>
            <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {videoQualities.map(qualityButton)}
            </div>
          </>
        )}

        {audioQualities.length > 0 && (
          <>
            <p className="label mt-4 flex items-center gap-1.5">
              <Music2 className="h-3 w-3" /> Audio only
            </p>
            <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {audioQualities.map(qualityButton)}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] bg-white/[0.015] px-4 py-3.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-white/35">
          <span className="chip">{selected?.format.toUpperCase() ?? "—"}</span>
          <span className="truncate">{selected?.label}</span>
          {selected && selected.sizeEstimateMb > 0 && (
            <>
              <span className="text-white/15">·</span>
              <span className="shrink-0">~{formatSizeMb(selected.sizeEstimateMb)}</span>
            </>
          )}
        </div>
        <button
          type="button"
          disabled={!selected}
          onClick={() => selected && queueDownload(info, selected)}
          className="btn btn-primary px-4 py-2.5"
        >
          <Download className="h-4 w-4" />
          Download
        </button>
      </div>
    </motion.div>
  );
}
