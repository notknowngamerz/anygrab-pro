// Detects supported source platform purely from the URL for display/badge purposes.
interface PlatformMeta {
  name: string;
  color: string;
}

const PLATFORM_MAP: Array<{ test: RegExp; meta: PlatformMeta }> = [
  { test: /youtu\.?be/i, meta: { name: "YouTube", color: "#FF0033" } },
  { test: /tiktok\.com/i, meta: { name: "TikTok", color: "#25F4EE" } },
  { test: /instagram\.com/i, meta: { name: "Instagram", color: "#E1306C" } },
  { test: /facebook\.com|fb\.watch/i, meta: { name: "Facebook", color: "#1877F2" } },
  { test: /(twitter\.com|x\.com)/i, meta: { name: "X / Twitter", color: "#1DA1F2" } },
  { test: /vimeo\.com/i, meta: { name: "Vimeo", color: "#1AB7EA" } },
  { test: /twitch\.tv/i, meta: { name: "Twitch", color: "#9146FF" } },
  { test: /dailymotion\.com/i, meta: { name: "Dailymotion", color: "#00AAFF" } },
  { test: /reddit\.com/i, meta: { name: "Reddit", color: "#FF4500" } },
  { test: /pinterest\.com/i, meta: { name: "Pinterest", color: "#E60023" } },
  { test: /linkedin\.com/i, meta: { name: "LinkedIn", color: "#0A66C2" } },
  { test: /soundcloud\.com/i, meta: { name: "SoundCloud", color: "#FF5500" } },
];

export function detectPlatform(url: string): PlatformMeta {
  const match = PLATFORM_MAP.find((p) => p.test.test(url));
  return match ? match.meta : { name: "Generic / Direct", color: "#8B5CF6" };
}

export function isLikelyUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return Boolean(u.protocol.startsWith("http"));
  } catch {
    return false;
  }
}

// Share sheets often copy a whole sentence ("Look at this! https://… "). Pull
// the first real link out so pasting that text still works.
export function extractFirstUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (isLikelyUrl(trimmed)) return trimmed;
  const match = trimmed.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  return match[0].replace(/[),.;!?]+$/, "");
}
