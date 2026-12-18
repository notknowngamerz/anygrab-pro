import React from "react";
import {
  Pause,
  Play,
  X,
  Check,
  CheckCircle2,
  AlertTriangle,
  FolderOpen,
  RotateCcw,
  Clock,
  Video,
  Clipboard,
} from "lucide-react";
import type { DownloadItem } from "../types";
import { formatEta, formatSpeed, formatDuration, timeAgo } from "../utils/format";
import { useAppStore } from "../store/useAppStore";
import { cn } from "../utils/cn";
import { openFolder } from "../services/notifier";

// React.memo compares props with this and SKIPS the render when it returns
// true, so it must answer "are these props the same?" — not "did they change?".
type RowProps = { item: DownloadItem; timestamp?: number };

const arePropsEqual = (prev: RowProps, next: RowProps): boolean => {
  const p = prev.item;
  const n = next.item;
  return (
    p.status === n.status &&
    p.progress === n.progress &&
    p.speedKbps === n.speedKbps &&
    p.etaSec === n.etaSec &&
    p.savedPath === n.savedPath &&
    p.error === n.error &&
    p.diagnostics === n.diagnostics &&
    p.quality.id === n.quality.id &&
    p.info.title === n.info.title &&
    p.info.thumbnail === n.info.thumbnail &&
    prev.timestamp === next.timestamp
  );
};

function DownloadItemRow({ item, timestamp }: { item: DownloadItem; timestamp?: number }) {
  const pauseItem = useAppStore((s) => s.pauseItem);
  const resumeItem = useAppStore((s) => s.resumeItem);
  const cancelItem = useAppStore((s) => s.cancelItem);
  const removeItem = useAppStore((s) => s.removeItem);
  const retryItem = useAppStore((s) => s.retryItem);
  const pushToast = useAppStore((s) => s.pushToast);

  const copyDiagnostics = async () => {
    const lines = [
      "AnyGrab Pro download diagnostics",
      `Time: ${new Date().toISOString()}`,
      `Title: ${item.info.title}`,
      `Source: ${item.info.sourceUrl}`,
      `Page: ${item.info.pageUrl || item.info.sourceUrl}`,
      `Platform: ${item.info.platform}`,
      `Quality: ${item.quality.id} (${item.quality.label})`,
      `Error: ${item.error || "unknown"}`,
    ];
    if (item.diagnostics?.length) {
      lines.push("--- engine output ---", ...item.diagnostics);
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      pushToast("success", "Failure diagnostics copied");
    } catch {
      pushToast("error", "Could not copy diagnostics");
    }
  };

  const isDone = item.status === "completed";
  const isError = item.status === "error";
  const isPaused = item.status === "paused";
  const isCanceled = item.status === "canceled";
  const isQueued = item.status === "queued";
  const isProcessing = item.status === "processing";
  const isActive =
    item.status === "downloading" || item.status === "fetching" || isProcessing;

  const isImageThumb = /^https?:\/\//i.test(item.info.thumbnail || "");
  const pct = Math.min(100, Math.max(0, item.progress));

  return (
    <div className="group panel relative flex items-center gap-3.5 overflow-hidden rounded-2xl p-3 transition-colors duration-200 hover:border-white/[0.14]">
      <div className="relative h-[58px] w-[86px] shrink-0 overflow-hidden rounded-xl bg-white/[0.03] ring-1 ring-inset ring-white/[0.08]">
        {isImageThumb ? (
          <img
            src={item.info.thumbnail}
            alt=""
            className="h-full w-full object-cover"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-indigo-500/15 to-cyan-500/10">
            <Video className="h-4 w-4 text-white/20" strokeWidth={1.6} />
          </div>
        )}
        {isDone && (
          <span className="absolute bottom-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-400 text-black shadow-[0_0_10px_rgba(52,211,153,0.6)]">
            <Check className="h-2.5 w-2.5" strokeWidth={3} />
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p className="truncate text-[12.5px] font-medium text-white/85" title={item.info.title}>
            {item.info.title}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {timestamp && (
              <span className="hidden font-mono text-[9.5px] text-white/25 sm:inline">
                {timeAgo(timestamp)}
              </span>
            )}
            <span className="chip max-w-[9rem] truncate">{item.quality.label}</span>
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px]">
          {isDone && (
            <>
              <CheckCircle2 className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300/90">Completed</span>
              <span className="text-white/15">·</span>
              <span className="text-white/30">{formatDuration(item.info.durationSec)}</span>
            </>
          )}
          {isError && (
            <>
              <AlertTriangle className="h-3 w-3 shrink-0 text-rose-400" />
              <span className="truncate text-rose-300/90">{item.error || "Download failed"}</span>
              <button
                type="button"
                onClick={() => void copyDiagnostics()}
                className="shrink-0 rounded px-1 text-[10px] text-white/35 underline-offset-2 transition-colors hover:text-indigo-300 hover:underline"
                aria-label="Copy diagnostics"
                title="Copy failure diagnostics"
              >
                Copy diagnostics
              </button>
            </>
          )}
          {isCanceled && <span className="text-white/30">Canceled</span>}
          {isQueued && (
            <>
              <Clock className="h-3 w-3 text-white/30" />
              <span className="text-white/35">Queued · waiting for a free slot</span>
            </>
          )}
          {isPaused && <span className="text-amber-300/90">Paused</span>}
          {isActive && (
            <>
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inset-0 animate-ping rounded-full bg-indigo-400 opacity-60" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-indigo-300" />
              </span>
              <span className="text-white/45">
                {isProcessing
                  ? "Finalizing file…"
                  : item.status === "fetching"
                    ? "Contacting server…"
                    : "Downloading"}
              </span>
            </>
          )}
        </div>

        {(isActive || isPaused) && (
          <div className="mt-2.5">
            <div
              className="progress-track h-1.5 w-full"
              role="progressbar"
              aria-valuenow={isProcessing ? 100 : Math.round(pct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${isProcessing ? "Finalizing" : "Downloading"} ${item.info.title}`}
            >
              <div
                className={cn("progress-fill", isPaused && "is-paused")}
                style={{ width: `${isProcessing ? 100 : Math.max(pct, 0.5)}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between font-mono text-[9.5px] text-white/30">
              <span className="text-white/55">
                {isProcessing ? "100%" : `${pct.toFixed(pct < 10 ? 1 : 0)}%`}
              </span>
              <span>
                {isPaused
                  ? "Paused"
                  : isProcessing
                    ? "Merging audio + video…"
                    : pct >= 100
                      ? "Finishing up…"
                      : `${formatSpeed(item.speedKbps)} · ETA ${formatEta(item.etaSec)}`}
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1 transition-opacity duration-200 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        {isQueued && (
          <button
            type="button"
            onClick={() => cancelItem(item.id)}
            className="icon-btn hover:text-rose-300"
            aria-label="Cancel queued download"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        {isActive && (
          <>
            {!isProcessing && (
              <button
                type="button"
                onClick={() => pauseItem(item.id)}
                className="icon-btn hover:text-amber-300"
                aria-label="Pause"
              >
                <Pause className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => cancelItem(item.id)}
              className="icon-btn hover:text-rose-300"
              aria-label="Cancel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}

        {isPaused && (
          <>
            <button
              type="button"
              onClick={() => resumeItem(item.id)}
              className="icon-btn hover:text-emerald-300"
              aria-label="Resume"
            >
              <Play className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => cancelItem(item.id)}
              className="icon-btn hover:text-rose-300"
              aria-label="Cancel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}

        {(isError || isCanceled) && (
          <>
            {isError && (
              <button
                type="button"
                onClick={() => void copyDiagnostics()}
                className="icon-btn hover:text-indigo-300"
                aria-label="Copy diagnostics"
                title="Copy diagnostics"
              >
                <Clipboard className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => retryItem(item.id)}
              className="icon-btn hover:text-indigo-300"
              aria-label="Retry"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </>
        )}

        {isDone && (
          <button
            type="button"
            onClick={() => openFolder(item.savedPath)}
            className="icon-btn"
            aria-label="Open folder"
            title={item.savedPath}
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        )}

        {(isDone || isError || isCanceled) && (
          <button
            type="button"
            onClick={() => removeItem(item.id)}
            className="icon-btn hover:text-white"
            aria-label="Remove from list"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

export default React.memo(DownloadItemRow, arePropsEqual);
