import { useState, useRef, useEffect, type FormEvent } from "react";
import { Link2, Clipboard, Loader2, Sparkles, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { fetchVideoInfo } from "../services/downloaderService";
import { detectPlatform, extractFirstUrl, isLikelyUrl } from "../services/platform";
import { cn } from "../utils/cn";

export default function UrlInputBar() {
  const pendingInfo = useAppStore((s) => s.pendingInfo);
  const [url, setUrl] = useState(() => pendingInfo?.sourceUrl ?? "");
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isFetching = useAppStore((s) => s.isFetching);
  const setFetching = useAppStore((s) => s.setFetching);
  const setPendingInfo = useAppStore((s) => s.setPendingInfo);
  const setFetchError = useAppStore((s) => s.setFetchError);
  const fetchError = useAppStore((s) => s.fetchError);
  const pushToast = useAppStore((s) => s.pushToast);
  const autoDetectClipboard = useAppStore((s) => s.settings.autoDetectClipboard);
  const pendingAnalyze = useAppStore((s) => s.pendingAnalyze);
  const consumePendingAnalyze = useAppStore((s) => s.consumePendingAnalyze);
  const cookiesBrowser = useAppStore((s) => s.settings.cookiesBrowser);

  // A previous error should not follow the user to a freshly opened view.
  useEffect(() => {
    setFetchError(null);
  }, [setFetchError]);

  // The field is the primary action on this screen; focus it on arrival.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Leaving the view must not leave a dangling request (or a stuck spinner).
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      if (useAppStore.getState().isFetching) setFetching(false);
    };
  }, [setFetching]);

  function updateUrl(value: string) {
    setUrl(value);
  }

  async function analyze(raw: string) {
    const target = extractFirstUrl(raw) ?? raw.trim();
    if (!target) {
      setFetchError("Paste a video link to get started.");
      inputRef.current?.focus();
      return;
    }
    if (!isLikelyUrl(target)) {
      setFetchError("That doesn’t look like a valid link.");
      inputRef.current?.focus();
      return;
    }

    // A newer submit always wins; abort the previous extraction so its late
    // response can never replace the fresh result.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (target !== url) updateUrl(target);
    setFetchError(null);
    setPendingInfo(null);
    setFetching(true);

    try {
      const info = await fetchVideoInfo(target, controller.signal, cookiesBrowser);
      if (controller.signal.aborted) return;
      setPendingInfo(info);
    } catch (err) {
      if (controller.signal.aborted) return;
      setFetchError(err instanceof Error ? err.message : "Could not fetch video info.");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setFetching(false);
      }
    }
  }

  function cancelAnalyze() {
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
    setFetching(false);
    pushToast("info", "Analysis canceled");
  }

  async function handleFetch(e?: FormEvent) {
    e?.preventDefault();
    if (isFetching) return;
    await analyze(url);
  }

  // A link pasted anywhere in the app is routed here by App.tsx so it can be
  // analyzed even if the user was on Downloads or Settings at the time.
  useEffect(() => {
    if (!pendingAnalyze) return;
    consumePendingAnalyze();
    updateUrl(pendingAnalyze.url);
    void analyze(pendingAnalyze.url);
    // analyze/updateUrl are stable function declarations for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAnalyze]);

  async function handlePaste() {
    inputRef.current?.focus();
    try {
      // Only read silently when permission is already granted; otherwise ask
      // the user to press Ctrl+V instead of firing a permission dialog.
      if (navigator.permissions?.query) {
        const status = await navigator.permissions.query({
          name: "clipboard-read" as PermissionName,
        });
        if (status.state !== "granted") {
          pushToast("info", "Press Ctrl+V to paste your link");
          return;
        }
      }
      const text = await navigator.clipboard.readText();
      const link = extractFirstUrl(text);
      if (link) {
        updateUrl(link);
        setFetchError(null);
        pushToast("info", "Link pasted from clipboard");
      }
    } catch {
      pushToast("info", "Press Ctrl+V to paste your link");
    }
  }

  const valid = url.trim().length === 0 || isLikelyUrl(url);
  const showInvalid = url.trim().length > 0 && !valid;
  const platform = url.trim() && valid ? detectPlatform(url) : null;
  const hint = fetchError ?? (showInvalid ? "That doesn’t look like a valid link." : "");

  return (
    <form onSubmit={handleFetch} className="w-full" aria-busy={isFetching}>
      <div
        className={cn(
          "urlbar",
          showInvalid && "urlbar-invalid",
          isFetching && "urlbar-busy",
        )}
      >
        <div className="urlbar-inner gap-2.5 px-3 py-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.04]">
            <Link2 className="h-4 w-4 text-white/35" />
          </div>

          <input
            ref={inputRef}
            value={url}
            onChange={(e) => {
              updateUrl(e.target.value);
              if (fetchError) setFetchError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && isFetching) {
                e.preventDefault();
                cancelAnalyze();
              }
            }}
            onPaste={(e) => {
              // Accept share-sheet text ("Watch this: https://…") by keeping
              // only the link portion.
              const text = e.clipboardData.getData("text");
              const link = extractFirstUrl(text);
              if (!link || link === text.trim()) return;
              e.preventDefault();
              updateUrl(link);
              setFetchError(null);
            }}
            placeholder="Paste any video link — YouTube, TikTok, Instagram…"
            aria-label="Video URL"
            aria-invalid={showInvalid}
            aria-describedby="url-hint"
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="go"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-white placeholder:text-white/25"
          />

          {platform && (
            <span className="hidden shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] py-1 pl-2 pr-2.5 text-[10px] font-medium text-white/55 sm:flex">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: platform.color, boxShadow: `0 0 8px ${platform.color}` }}
              />
              {platform.name}
            </span>
          )}

          <button
            type="button"
            onClick={handlePaste}
            aria-label="Paste link from clipboard"
            title="Paste from clipboard"
            className="icon-btn h-8 w-8 shrink-0"
          >
            <Clipboard className="h-3.5 w-3.5" />
          </button>

          <button
            type="submit"
            disabled={isFetching || !url.trim() || !valid}
            className="btn btn-primary shrink-0 px-4 py-2.5"
          >
            {isFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {isFetching ? "Analyzing" : "Analyze"}
          </button>
        </div>
      </div>

      <div className="mt-2 flex min-h-[17px] items-center justify-between gap-3 px-1.5">
        <p
          id="url-hint"
          aria-live="polite"
          className={cn(
            "truncate text-[11px] text-rose-300/90 transition-opacity duration-200",
            hint ? "opacity-100" : "opacity-0",
          )}
        >
          {hint}
        </p>

        {isFetching ? (
          <button
            type="button"
            onClick={cancelAnalyze}
            className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-white/35 transition-colors hover:bg-white/[0.05] hover:text-white/70"
          >
            <X className="h-3 w-3" />
            Cancel
          </button>
        ) : (
          <p className="hidden shrink-0 items-center gap-1.5 text-[10.5px] text-white/20 sm:flex">
            <kbd className="kbd">↵</kbd>
            to analyze
            <span className="mx-0.5 h-2.5 w-px bg-white/10" />
            auto-fill {autoDetectClipboard ? "on" : "off"}
          </p>
        )}
      </div>
    </form>
  );
}
