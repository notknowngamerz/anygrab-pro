import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 3987;
const child = spawn(process.execPath, [path.join(root, "server", "dist", "server.bundle.mjs")], {
  cwd: root,
  env: {
    ...process.env,
    ANYGRAB_PORT: String(port),
    ANYGRAB_HOST: "127.0.0.1",
    ANYGRAB_BIN_DIR: path.join(root, "server", "binaries"),
    ANYGRAB_DOWNLOAD_DIR: path.join(root, "server", "downloads"),
    ANYGRAB_RENDERER_DIR: path.join(root, "dist"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
child.stderr?.on("data", (chunk) => process.stderr.write(chunk));

const fail = (message) => {
  console.error(`SMOKE FAIL: ${message}`);
  child.kill();
  process.exit(1);
};

const wait = async (attempts) => {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return res.json();
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
};

const health = await wait(80);
if (!health) fail("health endpoint did not come up");

const page = await fetch(`http://127.0.0.1:${port}/`);
const html = await page.text();
if (!page.ok || !html.includes("<div id=\"root\">")) fail("renderer index was not served");

const config = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
if (!config.downloadFolder) fail("config response missing downloadFolder");

const missing = await fetch(`http://127.0.0.1:${port}/api/nope`);
if (missing.status !== 404) fail(`expected JSON 404, got ${missing.status}`);

console.log("SMOKE OK", { health, downloadFolder: config.downloadFolder });
const exited = new Promise((resolve) => child.once("exit", resolve));
child.kill();
await exited;
// Let Node close its pipe handles naturally; forcing process.exit() here can
// trip a libuv handle assertion on Windows.
