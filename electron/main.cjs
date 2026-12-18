"use strict";

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
} = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");

const APP_NAME = "AnyGrab Pro";
const isDev = !app.isPackaged;
const projectRoot = path.resolve(__dirname, "..");

let mainWindow = null;
let splashWindow = null;
let tray = null;
let engineProcess = null;
let enginePort = 0;
let engineToken = "";
let engineLog = null;
let quitting = false;
let minimizeToTray = true;
let bootstrapComplete = false;

app.setName(APP_NAME);
if (process.platform === "win32") app.setAppUserModelId("com.anygrab.pro");

// Optional data-directory override (portable installs, automated tests). Must be
// set before the app is ready so caches, logs and the state file follow it.
if (process.env.ANYGRAB_USER_DATA) {
  try {
    app.setPath("userData", path.resolve(process.env.ANYGRAB_USER_DATA));
  } catch {
    /* keep the default userData folder */
  }
}

function assetPath(name) {
  return isDev
    ? path.join(projectRoot, "public", name)
    : path.join(process.resourcesPath, name);
}

// Windows renders the sharpest taskbar/titlebar icon from a multi-size .ico.
// Fall back to the PNG so dev runs (before build:icon) still show a logo.
function windowIconPath() {
  const candidates = isDev
    ? [
        path.join(projectRoot, "build", "icon.ico"),
        path.join(projectRoot, "build", "icon.png"),
        path.join(projectRoot, "public", "icon.png"),
      ]
    : [path.join(process.resourcesPath, "icon.ico"), path.join(process.resourcesPath, "icon.png")];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function engineEntry() {
  return isDev
    ? path.join(projectRoot, "server", "dist", "server.bundle.mjs")
    : path.join(process.resourcesPath, "server", "server.mjs");
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function appendLog(line) {
  try {
    engineLog?.write(`[${new Date().toISOString()}] ${line}\n`);
  } catch {
    /* logging is best-effort */
  }
}

// Separate synchronous log for shell lifecycle events so startup failures are
// diagnosable even when the engine never starts.
function logLifecycle(message) {
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      path.join(dir, "app.log"),
      `[${new Date().toISOString()}] ${message}\n`,
    );
  } catch {
    /* logging is best-effort */
  }
}

function stopEngine() {
  const child = engineProcess;
  engineProcess = null;
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    /* already gone */
  }
}

async function startEngine() {
  const entry = engineEntry();
  if (!fs.existsSync(entry)) {
    throw new Error(`Download engine not found at ${entry}`);
  }

  const logDir = path.join(app.getPath("userData"), "logs");
  fs.mkdirSync(logDir, { recursive: true });
  engineLog = fs.createWriteStream(path.join(logDir, "engine.log"), { flags: "a" });

  const resourcesRoot = isDev ? projectRoot : process.resourcesPath;
  const bundledBinDir = path.join(resourcesRoot, "binaries");
  // Dev runs keep the binaries in server/binaries; packaged builds get them
  // copied to resources/binaries. Installed builds are read-only, so fall back
  // to a writable folder only when nothing was shipped.
  const devBinDir = path.join(projectRoot, "server", "binaries");
  const binDir = fs.existsSync(path.join(bundledBinDir, "yt-dlp.exe"))
    ? bundledBinDir
    : isDev && fs.existsSync(path.join(devBinDir, "yt-dlp.exe"))
      ? devBinDir
      : path.join(app.getPath("userData"), "bin");
  fs.mkdirSync(binDir, { recursive: true });

  const downloadsDir = path.join(app.getPath("downloads"), "AnyGrab");
  fs.mkdirSync(downloadsDir, { recursive: true });

  const rendererDir = isDev
    ? path.join(projectRoot, "dist")
    : path.join(resourcesRoot, "renderer");

  enginePort = isDev ? 3001 : await findFreePort();
  // Per-launch API token: the engine rejects anything that cannot present it,
  // so other local processes and web pages cannot drive downloads. The window
  // receives it once in the boot URL and the engine trades it for an HttpOnly
  // cookie on the renderer document.
  engineToken = crypto.randomBytes(24).toString("hex");

  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    ANYGRAB_HOST: "127.0.0.1",
    ANYGRAB_PORT: String(enginePort),
    ANYGRAB_TOKEN: engineToken,
    ANYGRAB_BIN_DIR: binDir,
    ANYGRAB_DOWNLOAD_DIR: downloadsDir,
    ANYGRAB_RENDERER_DIR: rendererDir,
    // Installed binaries live under Program Files (read-only); caches must go
    // to userData or the engine cannot create its cache folders on launch.
    ...(isDev ? {} : { ANYGRAB_CACHE_DIR: path.join(app.getPath("userData"), "cache") }),
  };

  engineProcess = spawn(process.execPath, [entry], {
    cwd: app.getPath("userData"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let spawnError = null;
  engineProcess.stdout?.on("data", (chunk) => appendLog(chunk.toString().trimEnd()));
  engineProcess.stderr?.on("data", (chunk) => appendLog(chunk.toString().trimEnd()));
  engineProcess.on("error", (err) => {
    spawnError = err;
    appendLog(`engine spawn failed: ${err.message}`);
  });
  engineProcess.on("exit", (code, signal) => {
    appendLog(`engine exited (code=${code}, signal=${signal})`);
    engineProcess = null;
    if (!quitting && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox(
        `${APP_NAME} engine stopped`,
        "The local download engine stopped unexpectedly. AnyGrab will close.",
      );
      quitting = true;
      app.quit();
    }
  });

  await waitForEngine(enginePort, 40_000, () => spawnError);
}

function waitForEngine(port, timeoutMs, getSpawnError) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const spawnError = getSpawnError?.();
      if (spawnError) {
        reject(spawnError);
        return;
      }
      const req = http.get(
        { host: "127.0.0.1", port, path: "/api/health", timeout: 1500 },
        (res) => {
          res.resume();
          if (res.statusCode === 200) {
            resolve();
          } else {
            retry();
          }
        },
      );
      req.on("timeout", () => req.destroy());
      req.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        reject(new Error("Timed out waiting for the local engine to start."));
        return;
      }
      setTimeout(attempt, 250);
    };
    attempt();
  });
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(false);
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  const iconPath = windowIconPath();
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 940,
    minHeight: 640,
    show: false,
    backgroundColor: "#06070c",
    title: APP_NAME,
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  // Apply explicitly too: some Windows shells cache the first window icon and
  // ignore the constructor value until it is set on the window itself.
  if (iconPath) {
    const image = nativeImage.createFromPath(iconPath);
    if (!image.isEmpty()) mainWindow.setIcon(image);
  }

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once("ready-to-show", () => {
    logLifecycle("window ready-to-show");
    mainWindow.show();
    splashWindow?.destroy();
    splashWindow = null;
  });

  mainWindow.on("close", (event) => {
    logLifecycle(`window close event (quitting=${quitting}, tray=${minimizeToTray})`);
    if (!quitting && minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
      if (process.platform === "win32") mainWindow.setSkipTaskbar(true);
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Never let the app navigate away from the bundled UI. Links open in the
  // user's default browser instead.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${enginePort}`)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });

  const devUrl = process.env.ANYGRAB_DEV_URL;
  const tokenQuery =
    !devUrl && engineToken ? `?token=${encodeURIComponent(engineToken)}` : "";
  const target = devUrl || `http://127.0.0.1:${enginePort}/${tokenQuery}`;
  logLifecycle(`loading ${devUrl || `http://127.0.0.1:${enginePort}/`}`);
  void mainWindow.loadURL(target).catch((err) => logLifecycle(`loadURL failed: ${err}`));
}

function createTray() {
  const icon = assetPath("icon.png");
  if (!fs.existsSync(icon)) return;
  let image = nativeImage.createFromPath(icon);
  if (image.isEmpty()) return;
  image = image.resize({ width: 16, height: 16 });

  tray = new Tray(image);
  tray.setToolTip(APP_NAME);
  tray.on("double-click", showWindow);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open AnyGrab", click: showWindow },
      {
        label: "Open Downloads Folder",
        click: () => void shell.openPath(path.join(app.getPath("downloads"), "AnyGrab")),
      },
      { type: "separator" },
      {
        label: "Quit",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

// ---------------------------------------------------------------------------
// Persistent renderer state.
//
// The engine binds to a random port each launch, so the UI origin (and with it
// localStorage) changes between runs. Persisting to a JSON file in userData
// keeps history, queue and settings stable no matter which port is used.
// ---------------------------------------------------------------------------
let storeCache;
let storeTimer = null;
let storeDirty = false;

function stateFilePath() {
  return path.join(app.getPath("userData"), "app-state.json");
}

function readStoreFile() {
  if (storeCache !== undefined) return storeCache;
  try {
    storeCache = fs.readFileSync(stateFilePath(), "utf8");
  } catch {
    storeCache = null;
  }
  return storeCache;
}

function writeStoreNow() {
  if (storeTimer) {
    clearTimeout(storeTimer);
    storeTimer = null;
  }
  if (!storeDirty || typeof storeCache !== "string") return;
  storeDirty = false;
  const file = stateFilePath();
  const temp = `${file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, storeCache, "utf8");
    fs.renameSync(temp, file);
  } catch (err) {
    logLifecycle(`state write failed: ${err.message}`);
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* best-effort */
    }
  }
}

function scheduleStoreWrite() {
  storeDirty = true;
  if (storeTimer) return;
  storeTimer = setTimeout(writeStoreNow, 250);
  storeTimer.unref?.();
}

function registerIpc() {
  ipcMain.on("anygrab:store-read", (event) => {
    event.returnValue = readStoreFile();
  });
  ipcMain.on("anygrab:store-write", (_event, value) => {
    if (typeof value !== "string" || value === storeCache) return;
    storeCache = value;
    scheduleStoreWrite();
  });

  ipcMain.handle("anygrab:pick-folder", async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: "Choose a download folder",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle("anygrab:reveal", async (_event, target) => {
    if (typeof target !== "string" || !target.trim()) return false;
    shell.showItemInFolder(path.resolve(target));
    return true;
  });

  ipcMain.on("anygrab:minimize-to-tray", (_event, value) => {
    minimizeToTray = Boolean(value);
  });

  ipcMain.on("anygrab:open-external", (_event, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
}

async function bootstrap() {
  logLifecycle(`bootstrap start (packaged=${app.isPackaged})`);
  Menu.setApplicationMenu(null);

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(
      permission === "notifications" ||
        permission === "clipboard-read" ||
        permission === "clipboard-sanitized-write",
    );
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return (
      permission === "notifications" ||
      permission === "clipboard-read" ||
      permission === "clipboard-sanitized-write"
    );
  });

  registerIpc();

  if (!(isDev && process.env.ANYGRAB_DEV_URL)) {
    splashWindow = new BrowserWindow({
      width: 420,
      height: 260,
      frame: false,
      resizable: false,
      show: false,
      backgroundColor: "#06070c",
      title: APP_NAME,
      icon: windowIconPath(),
    });
    void splashWindow.loadURL(
      "data:text/html;charset=utf-8," +
        encodeURIComponent(
          `<body style="margin:0;background:#06070c;color:#cfd3e6;font-family:Segoe UI,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh">
             <div style="font-size:20px;font-weight:600;letter-spacing:-.02em">AnyGrab Pro</div>
             <div style="margin-top:10px;font-size:12px;color:#7d84a3">Starting the local download engine…</div>
           </body>`,
        ),
    );
    splashWindow.once("ready-to-show", () => splashWindow?.show());
    try {
      await startEngine();
      logLifecycle(`engine ready on port ${enginePort}`);
    } catch (err) {
      logLifecycle(`engine start failed: ${err?.stack ?? err}`);
      splashWindow?.destroy();
      splashWindow = null;
      dialog.showErrorBox(`${APP_NAME} could not start`, String(err?.message ?? err));
      quitting = true;
      app.quit();
      return;
    }
  } else {
    enginePort = 3001;
  }

  // Create the real window *before* destroying the splash. Destroying the last
  // window synchronously emits window-all-closed, which would otherwise quit
  // the app during startup.
  logLifecycle("creating main window");
  createWindow();
  logLifecycle("main window created");
  // Safety net: never leave the splash up if the window cannot become ready.
  const splashFallback = setTimeout(() => {
    splashWindow?.destroy();
    splashWindow = null;
  }, 15_000);
  splashFallback.unref?.();
  createTray();
  bootstrapComplete = true;
  logLifecycle("bootstrap complete");
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    logLifecycle("second instance requested");
    showWindow();
  });

  app.whenReady().then(bootstrap).catch((err) => {
    logLifecycle(`bootstrap failed: ${err?.stack ?? err}`);
    dialog.showErrorBox(`${APP_NAME} failed to start`, String(err?.stack ?? err));
    quitting = true;
    app.quit();
  });

  app.on("window-all-closed", () => {
    logLifecycle("window-all-closed");
    if (!bootstrapComplete) return;
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    logLifecycle("before-quit");
    quitting = true;
    writeStoreNow();
    stopEngine();
  });

  app.on("will-quit", () => {
    logLifecycle("will-quit");
    writeStoreNow();
    stopEngine();
  });
}
