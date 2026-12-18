import { useMemo } from "react";
import { Inbox } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import DownloadItemRow from "./DownloadItemRow";
import ViewHeader from "./ViewHeader";
import EmptyState from "./EmptyState";
import { formatSpeed } from "../utils/format";

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="px-4 py-3">
      <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-white/25">{label}</p>
      <p
        className={`mt-1.5 text-[17px] font-semibold tabular-nums tracking-tight ${
          accent ? "text-white" : "text-white/55"
        }`}
      >
        {value}
      </p>
    </div>
  );
}

export default function DownloadsView() {
  const queue = useAppStore((s) => s.queue);
  const setView = useAppStore((s) => s.setView);

  const stats = useMemo(() => {
    const active = queue.filter(
      (q) => q.status === "downloading" || q.status === "fetching" || q.status === "processing",
    );
    const queued = queue.filter((q) => q.status === "queued");
    const speed = active.reduce(
      (sum, q) => sum + (q.status === "downloading" ? q.speedKbps : 0),
      0,
    );
    return { active: active.length, queued: queued.length, speed };
  }, [queue]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 pb-16 pt-10 lg:px-10">
      <ViewHeader
        eyebrow="Transfer center"
        title="Downloads"
        description={`${queue.length} item${queue.length === 1 ? "" : "s"} in the queue right now`}
        actions={
          stats.active > 0 ? (
            <span className="chip border-emerald-400/20 bg-emerald-400/10 text-emerald-300">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400 opacity-70" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-emerald-400" />
              </span>
              Live
            </span>
          ) : null
        }
      />

      {queue.length > 0 && (
        <div className="panel mt-6 grid grid-cols-3 divide-x divide-white/[0.06] overflow-hidden rounded-2xl">
          <Stat label="Active" value={String(stats.active).padStart(2, "0")} accent />
          <Stat label="Throughput" value={stats.active > 0 ? formatSpeed(stats.speed) : "—"} />
          <Stat label="Queued" value={String(stats.queued).padStart(2, "0")} />
        </div>
      )}

      <div className="mt-6 flex flex-1 flex-col">
        {queue.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="Nothing downloading"
            description="Paste a video link on the Discover tab and it will show up here."
            action={
              <button type="button" onClick={() => setView("home")} className="btn btn-ghost">
                Go to Discover
              </button>
            }
          />
        ) : (
          <div className="space-y-2.5">
            {queue.map((item) => (
              <DownloadItemRow key={item.id} item={item} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
