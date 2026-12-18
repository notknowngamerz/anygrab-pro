import { useEffect, useState, type ReactNode } from "react";
import {
  Bell,
  Clipboard,
  Cookie,
  Cpu,
  Film,
  FolderCog,
  FolderOpen,
  Gauge,
  HardDrive,
  Image as ImageIcon,
  Minimize2,
  RefreshCw,
  Sparkles,
  Tag,
  Zap,
} from "lucide-react";
import Select from "./Select";
import { useAppStore } from "../store/useAppStore";
import { pickDownloadFolder } from "../services/notifier";
import {
  fetchEngineHealth,
  updateYtDlp,
  type EngineHealth,
} from "../services/downloaderService";
import ViewHeader from "./ViewHeader";
import { cn } from "../utils/cn";
import type { CookieBrowser } from "../types";

const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 6].map((n) => ({ value: n, label: String(n) }));

const FRAGMENT_OPTIONS = [4, 8, 16, 24, 32].map((n) => ({ value: n, label: String(n) }));

const SPEED_LIMIT_OPTIONS = [0, 500, 1000, 2500, 5000, 10000, 25000].map((n) => ({
  value: n,
  label:
    n === 0
      ? "Unlimited"
      : n >= 1000
        ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)} MB/s`
        : `${n} KB/s`,
}));

const COOKIE_OPTIONS: Array<{ value: CookieBrowser; label: string }> = [
  { value: "auto", label: "Auto-detect" },
  { value: "none", label: "Off" },
  { value: "chrome", label: "Chrome" },
  { value: "edge", label: "Edge" },
  { value: "firefox", label: "Firefox" },
  { value: "brave", label: "Brave" },
  { value: "opera", label: "Opera" },
  { value: "vivaldi", label: "Vivaldi" },
];

const QUALITY_OPTIONS = [
  { value: "best" as const, label: "Best available" },
  { value: "1080p" as const, label: "1080p · Full HD" },
  { value: "720p" as const, label: "720p · HD" },
  { value: "audio" as const, label: "Audio only" },
];

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-6 w-11 shrink-0 rounded-full transition-colors duration-300",
        checked
          ? "bg-gradient-to-r from-indigo-500 to-violet-500 shadow-[0_0_18px_-2px_rgba(139,92,246,0.75)]"
          : "bg-white/[0.08] ring-1 ring-inset ring-white/10",
      )}
    >
      <span
        className={cn(
          "absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow-md transition-transform duration-300 ease-out",
          checked ? "translate-x-[21px]" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof HardDrive;
  title: string;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2 px-1">
        <Icon className="h-3.5 w-3.5 text-indigo-300/60" strokeWidth={1.8} />
        <p className="label">{title}</p>
      </div>
      <div className="panel divide-y divide-white/[0.05] overflow-hidden rounded-2xl">{children}</div>
    </section>
  );
}

function Row({
  icon: Icon,
  title,
  desc,
  children,
}: {
  icon: typeof FolderCog;
  title: string;
  desc: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3.5 transition-colors hover:bg-white/[0.015]">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.04]">
          <Icon className="h-3.5 w-3.5 text-white/40" strokeWidth={1.8} />
        </div>
        <div className="min-w-0">
          <p className="text-[12.5px] font-medium text-white/85">{title}</p>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-white/30">{desc}</p>
        </div>
      </div>
      <div className="shrink-0 max-sm:pl-11">{children}</div>
    </div>
  );
}

export default function SettingsView() {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const pushToast = useAppStore((s) => s.pushToast);
  const [health, setHealth] = useState<EngineHealth | null>(null);
  const [healthTick, setHealthTick] = useState(0);
  const [updating, setUpdating] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const [updateOk, setUpdateOk] = useState(true);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let attempts = 0;
    const load = async () => {
      const next = await fetchEngineHealth();
      if (!alive) return;
      if (next) setHealth(next);
      attempts += 1;
      // Tool versions are probed in the background after launch; poll briefly
      // until the first probe lands instead of polling forever.
      if (alive && !next?.versions?.ytDlp && attempts < 5) {
        timer = window.setTimeout(() => void load(), 2000);
      }
    };
    void load();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [healthTick]);

  const versions = health?.versions;
  const versionLine = [versions?.ytDlp && `yt-dlp ${versions.ytDlp}`, versions?.ffmpeg && `ffmpeg ${versions.ffmpeg}`, versions?.aria2c && `aria2c ${versions.aria2c}`, versions?.jsRuntime && `js ${versions.jsRuntime}`]
    .filter(Boolean)
    .join(" · ");

  const handleUpdateYtDlp = async () => {
    if (updating) return;
    setUpdating(true);
    setUpdateNote(null);
    try {
      const result = await updateYtDlp();
      const lines = result.output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      setUpdateOk(result.ok);
      setUpdateNote(lines.length ? lines[lines.length - 1] : result.ok ? "yt-dlp is up to date" : "Update failed");
      pushToast(result.ok ? "success" : "error", result.ok ? "yt-dlp is up to date" : "yt-dlp update failed");
      setHealthTick((n) => n + 1);
    } finally {
      setUpdating(false);
    }
  };

  const copyDiagnostics = async () => {
    const lines = [
      "AnyGrab Pro diagnostics",
      `Time: ${new Date().toISOString()}`,
      `Engine: ${health ? (health.ok ? "ok" : "unhealthy") : "unreachable"}`,
      `yt-dlp: ${versions?.ytDlp || (health?.ytDlp ? "installed" : "missing")}`,
      `ffmpeg: ${versions?.ffmpeg || (health?.ffmpeg ? "installed" : "missing")}`,
      `aria2c: ${versions?.aria2c || (health?.aria2c ? "installed" : "missing")}`,
      `js runtime: ${versions?.jsRuntime || "none"}`,
      `Download folder: ${settings.downloadFolder || health?.downloadFolder || "engine default"}`,
      `Settings: ${JSON.stringify(settings)}`,
      `Platform: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      pushToast("success", "Diagnostics copied to clipboard");
    } catch {
      pushToast("error", "Could not copy diagnostics");
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 pb-16 pt-10 lg:px-10">
      <ViewHeader
        eyebrow="Preferences"
        title="Settings"
        description="Tune how AnyGrab fetches, saves and reports your downloads."
      />

      <div className="mt-7 space-y-6">
        <Section icon={HardDrive} title="Library">
          <Row icon={FolderCog} title="Download folder" desc="Where finished files are saved">
            <div className="flex items-center gap-2">
              <input
                value={settings.downloadFolder}
                onChange={(e) => updateSettings({ downloadFolder: e.target.value })}
                placeholder="Engine default folder"
                aria-label="Download folder path"
                className="w-44 rounded-lg border border-white/[0.08] bg-black/30 px-2.5 py-1.5 font-mono text-[10.5px] text-white/60 transition focus:border-indigo-400/50 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 sm:w-60"
              />
              <button
                type="button"
                onClick={async () => {
                  const folder = await pickDownloadFolder();
                  if (folder) updateSettings({ downloadFolder: folder });
                }}
                className="btn btn-ghost px-3 py-1.5 text-[11.5px]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Browse
              </button>
            </div>
          </Row>

          <Row icon={Sparkles} title="Default quality" desc="Preselected when a video is analyzed">
            <Select
              ariaLabel="Default quality"
              value={settings.defaultQuality}
              options={QUALITY_OPTIONS}
              onChange={(defaultQuality) => updateSettings({ defaultQuality })}
            />
          </Row>
        </Section>

        <Section icon={Cpu} title="Download engine">
          <Row icon={Cpu} title="Max concurrent downloads" desc="Run multiple transfers in parallel">
            <Select
              ariaLabel="Max concurrent downloads"
              value={settings.maxConcurrentDownloads}
              options={CONCURRENCY_OPTIONS}
              onChange={(maxConcurrentDownloads) => updateSettings({ maxConcurrentDownloads })}
            />
          </Row>

          <Row icon={Gauge} title="Parallel connections" desc="Fragments pulled at once per download (shared when several run)">
            <Select
              ariaLabel="Parallel connections"
              value={settings.parallelFragments}
              options={FRAGMENT_OPTIONS}
              onChange={(parallelFragments) => updateSettings({ parallelFragments })}
            />
          </Row>

          <Row icon={Zap} title="Multi-connection transfers" desc="Split direct http(s) files across ranged connections with aria2c">
            <Toggle
              checked={settings.accelerateDownloads}
              onChange={(v) => updateSettings({ accelerateDownloads: v })}
            />
          </Row>

          <Row icon={Gauge} title="Speed limit" desc="Cap bandwidth per download; applies to aria2c and the built-in downloader">
            <Select
              ariaLabel="Speed limit"
              value={settings.speedLimitKbps}
              options={SPEED_LIMIT_OPTIONS}
              onChange={(speedLimitKbps) => updateSettings({ speedLimitKbps })}
            />
          </Row>

          <Row icon={Clipboard} title="Auto-fill pasted links" desc="Fill the URL when you paste a video link anywhere in the app">
            <Toggle
              checked={settings.autoDetectClipboard}
              onChange={(v) => updateSettings({ autoDetectClipboard: v })}
            />
          </Row>
        </Section>

        <Section icon={Film} title="Output">
          <Row icon={Film} title="Prefer H.264 (MP4)" desc="Pick H.264 within the chosen resolution so files play on phones, TVs and editors">
            <Toggle
              checked={settings.preferH264}
              onChange={(v) => updateSettings({ preferH264: v })}
            />
          </Row>

          <Row icon={Tag} title="Embed metadata" desc="Write title, uploader and description into the file">
            <Toggle
              checked={settings.embedMetadata}
              onChange={(v) => updateSettings({ embedMetadata: v })}
            />
          </Row>

          <Row icon={ImageIcon} title="Embed thumbnail" desc="Attach the cover image to the finished file">
            <Toggle
              checked={settings.embedThumbnail}
              onChange={(v) => updateSettings({ embedThumbnail: v })}
            />
          </Row>

          <Row icon={Film} title="Embed chapters" desc="Keep chapter markers inside the file">
            <Toggle
              checked={settings.embedChapters}
              onChange={(v) => updateSettings({ embedChapters: v })}
            />
          </Row>

          <Row icon={Film} title="Embed subtitles" desc="Mux English subtitles into the file when the site provides them">
            <Toggle
              checked={settings.embedSubs}
              onChange={(v) => updateSettings({ embedSubs: v })}
            />
          </Row>
        </Section>

        <Section icon={Cookie} title="Site access">
          <Row
            icon={Cookie}
            title="Browser cookies"
            desc="Auto-detect reads whichever browser is installed and tries it when a site asks you to sign in. Close that browser first — its cookie store is locked while open."
          >
            <Select
              ariaLabel="Browser cookies"
              value={settings.cookiesBrowser}
              options={COOKIE_OPTIONS}
              onChange={(cookiesBrowser) => updateSettings({ cookiesBrowser })}
            />
          </Row>
        </Section>

        <Section icon={Bell} title="Experience">
          <Row icon={Bell} title="Notify on completion" desc="Show a system notification when a download finishes">
            <Toggle
              checked={settings.notifyOnComplete}
              onChange={(v) => updateSettings({ notifyOnComplete: v })}
            />
          </Row>

          <Row icon={Minimize2} title="Minimize to tray" desc="Keep running in the background when closed">
            <Toggle
              checked={settings.minimizeToTray}
              onChange={(v) => updateSettings({ minimizeToTray: v })}
            />
          </Row>
        </Section>
      </div>

      <div className="panel mt-7 rounded-2xl px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="/anygrab.png"
              alt=""
              className="h-8 w-8 rounded-lg object-cover ring-1 ring-white/10"
              loading="lazy"
              decoding="async"
            />
            <div>
              <p className="text-[11.5px] font-medium text-white/75">
                AnyGrab Pro <span className="text-white/25">v1.0.0</span>
              </p>
              <p className="mt-0.5 text-[10px] text-white/25">React + TypeScript · © 2026</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleUpdateYtDlp()}
              disabled={updating}
              className="btn btn-ghost px-3 py-1.5 text-[11px]"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", updating && "animate-spin")} />
              {updating ? "Updating…" : "Update yt-dlp"}
            </button>
            <button
              type="button"
              onClick={() => void copyDiagnostics()}
              className="btn btn-ghost px-3 py-1.5 text-[11px]"
            >
              <Clipboard className="h-3.5 w-3.5" />
              Copy diagnostics
            </button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.05] pt-3 font-mono text-[10px] text-white/35">
          <span className="text-white/25">Engine</span>
          <span>{versionLine || "Collecting tool versions…"}</span>
        </div>
        {updateNote && (
          <p className={cn("mt-2 truncate font-mono text-[10px]", updateOk ? "text-emerald-300/70" : "text-rose-300/80")} title={updateNote}>
            {updateNote}
          </p>
        )}
      </div>
    </div>
  );
}
