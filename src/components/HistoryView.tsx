import { History as HistoryIcon, Trash2 } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import DownloadItemRow from "./DownloadItemRow";
import ViewHeader from "./ViewHeader";
import EmptyState from "./EmptyState";

export default function HistoryView() {
  const history = useAppStore((s) => s.history);
  const clearHistory = useAppStore((s) => s.clearHistory);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 pb-16 pt-10 lg:px-10">
      <ViewHeader
        eyebrow="Archive"
        title="History"
        description={`${history.length} completed file${
          history.length === 1 ? "" : "s"
        } saved on this machine`}
        actions={
          history.length > 0 ? (
            <button
              type="button"
              onClick={clearHistory}
              className="btn btn-ghost text-rose-300/80 hover:border-rose-400/25 hover:bg-rose-500/10 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear all
            </button>
          ) : null
        }
      />

      <div className="mt-6 flex flex-1 flex-col">
        {history.length === 0 ? (
          <EmptyState
            icon={HistoryIcon}
            title="No history yet"
            description="Finished downloads are archived here so you can reopen the folder anytime."
          />
        ) : (
          <div className="space-y-2.5">
            {history.map((item) => (
              <DownloadItemRow key={item.id} item={item} timestamp={item.addedAt} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
