export type DownloadStatus =
  | "queued"
  | "fetching"
  | "downloading"
  | "processing"
  | "paused"
  | "completed"
  | "error"
  | "canceled";

type MediaFormat = "mp4" | "webm" | "mkv" | "mp3" | "m4a";

export type CookieBrowser =
  | "auto"
  | "none"
  | "chrome"
  | "edge"
  | "firefox"
  | "brave"
  | "opera"
  | "vivaldi"
  | "chromium";

export interface QualityOption {
  id: string;
  label: string;
  resolution?: string;
  format: MediaFormat;
  sizeEstimateMb: number;
  isAudioOnly?: boolean;
}

export interface VideoInfo {
  id: string;
  sourceUrl: string;
  /** Page the link resolved from; differs from sourceUrl for page-discovered media. */
  pageUrl?: string;
  title: string;
  thumbnail: string;
  durationSec: number;
  uploader: string;
  platform: string;
  qualities: QualityOption[];
  /** Page origin to send when the media was discovered from HTML. */
  referer?: string;
  /** Browser whose cookies resolved this link during analysis. */
  cookieSource?: string;
}

export interface DownloadItem {
  id: string;
  info: VideoInfo;
  quality: QualityOption;
  status: DownloadStatus;
  progress: number;
  speedKbps: number;
  etaSec: number;
  savedPath?: string;
  error?: string;
  /** Engine stderr lines captured for a failed download. */
  diagnostics?: string[];
  addedAt: number;
}

export interface AppSettings {
  downloadFolder: string;
  maxConcurrentDownloads: number;
  autoDetectClipboard: boolean;
  notifyOnComplete: boolean;
  defaultQuality: "best" | "1080p" | "720p" | "audio";
  minimizeToTray: boolean;
  /** Browser to read cookies from so sites that require a session resolve. */
  cookiesBrowser: CookieBrowser;
  /** Parallel fragments / connections per download (1–32). */
  parallelFragments: number;
  /** Multi-connection aria2c transfer for progressive http(s) files. */
  accelerateDownloads: boolean;
  /** Choose H.264 video within the selected resolution for widest playback. */
  preferH264: boolean;
  /** Mux available English subtitles into the output file. */
  embedSubs: boolean;
  /** Write chapter markers into the output file. */
  embedChapters: boolean;
  /** Write title/artist metadata into the output file. */
  embedMetadata: boolean;
  /** Attach the cover image as an embedded thumbnail. */
  embedThumbnail: boolean;
  /** Per-download bandwidth cap in KB/s; 0 means unlimited. */
  speedLimitKbps: number;
}
