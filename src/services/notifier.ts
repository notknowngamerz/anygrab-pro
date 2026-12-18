const API_BASE = "";

export async function notify(title: string, body: string): Promise<void> {
  try {
    if (typeof Notification === "undefined") return;
    // Only use an already-granted permission — never pop a permission dialog.
    if (Notification.permission === "granted") new Notification(title, { body });
  } catch {
    /* browser notifications unavailable */
  }
}

export async function pickDownloadFolder(): Promise<string | null> {
  // Native Electron dialog when running as the desktop app.
  if (window.anygrab?.pickFolder) {
    try {
      return await window.anygrab.pickFolder();
    } catch {
      return null;
    }
  }

  try {
    const res = await fetch(`${API_BASE}/api/pick-folder`, { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      if (data?.path) return data.path as string;
    }
  } catch {
    /* fall through to prompt */
  }

  try {
    const typed = window.prompt("Enter download folder path:");
    return typed ? typed.trim() : null;
  } catch {
    return null;
  }
}

export async function openFolder(path?: string): Promise<void> {
  if (!path) return;
  // Electron reveals the file inside Explorer; the browser build opens the
  // containing folder through the engine.
  if (window.anygrab?.reveal) {
    try {
      await window.anygrab.reveal(path);
      return;
    } catch {
      return;
    }
  }
  try {
    await fetch(`${API_BASE}/api/open-folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
  } catch {
    /* ignore */
  }
}
