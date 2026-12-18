import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Keep the release folder to just the installers you ship. Everything else
// (pack/, app/, win-unpacked/, debug yml) is regenerable by `npm run dist`.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const release = path.join(root, "release");

if (!fs.existsSync(release)) {
  console.log("release/ does not exist — nothing to clean.");
  process.exit(0);
}

const keepPattern = /^AnyGrab-Pro-.*-Setup\.exe$/i;
let removed = 0;
let kept = 0;
let failed = 0;

for (const entry of fs.readdirSync(release)) {
  const full = path.join(release, entry);
  const isInstaller = fs.statSync(full).isFile() && keepPattern.test(entry);
  if (isInstaller) {
    kept += 1;
    continue;
  }
  try {
    fs.rmSync(full, { recursive: true, force: true });
    removed += 1;
    console.log(`removed ${entry}`);
  } catch (err) {
    failed += 1;
    console.warn(`could not remove ${entry}: ${err.message}`);
  }
}

console.log(`Done. Kept ${kept} installer(s), removed ${removed} item(s)${failed ? `, ${failed} locked` : ""}.`);
if (failed) {
  console.log("Close any app/editor using release/ and run `npm run release:clean` again.");
  process.exit(1);
}
