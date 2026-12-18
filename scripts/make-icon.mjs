import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "public", "icon.png");
const outDir = path.join(root, "build");
const sizes = [16, 24, 32, 48, 64, 128, 256];

if (!fs.existsSync(source)) {
  throw new Error(`Icon source not found: ${source}`);
}
fs.mkdirSync(outDir, { recursive: true });

// Resize to the icon sizes Windows expects (PowerShell + System.Drawing keeps
// the build dependency-free).
execFileSync(
  "powershell",
  [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(root, "scripts", "resize-icon.ps1"),
    source,
    outDir,
  ],
  { stdio: "inherit" },
);

const frames = sizes.map((size) => ({
  size,
  png: fs.readFileSync(path.join(outDir, `icon-${size}.png`)),
}));

// ICONDIR header
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(frames.length, 4);

const entries = Buffer.alloc(16 * frames.length);
let offset = header.length + entries.length;

frames.forEach((frame, index) => {
  const entry = index * 16;
  entries.writeUInt8(frame.size >= 256 ? 0 : frame.size, entry + 0);
  entries.writeUInt8(frame.size >= 256 ? 0 : frame.size, entry + 1);
  entries.writeUInt8(0, entry + 2); // color palette
  entries.writeUInt8(0, entry + 3); // reserved
  entries.writeUInt16LE(1, entry + 4); // color planes
  entries.writeUInt16LE(32, entry + 6); // bits per pixel
  entries.writeUInt32LE(frame.png.length, entry + 8);
  entries.writeUInt32LE(offset, entry + 12);
  offset += frame.png.length;
});

fs.writeFileSync(
  path.join(outDir, "icon.ico"),
  Buffer.concat([header, entries, ...frames.map((frame) => frame.png)]),
);

// electron-builder accepts a 256x256 png and converts it for the executable.
fs.copyFileSync(path.join(outDir, "icon-256.png"), path.join(outDir, "icon.png"));

for (const size of sizes) {
  fs.rmSync(path.join(outDir, `icon-${size}.png`), { force: true });
}

console.log("Generated build/icon.ico and build/icon.png");
