import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "installer", "anygrab.iss");

const candidates = [
  process.env.ISCC_PATH,
  "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
  "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
  "C:\\Program Files (x86)\\Inno Setup 5\\ISCC.exe",
].filter(Boolean);

const compiler = candidates.find((candidate) => fs.existsSync(candidate));
if (!compiler) {
  console.error(
    "Inno Setup compiler (ISCC.exe) was not found. Install Inno Setup 6 or set ISCC_PATH.",
  );
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// Keep the wizard artwork in sync with public/icon.png before every compile.
const artScript = path.join(root, "scripts", "make-installer-art.ps1");
const art = spawnSync(
  "powershell",
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", artScript],
  { stdio: "inherit" },
);
if (art.status !== 0) {
  console.error("Could not generate installer wizard artwork.");
  process.exit(art.status ?? 1);
}
// Prefer the current output folder; fall back to the legacy release/app so an
// older checkout still builds.
const unpackedCandidates = [
  path.join(root, "release", "pack", "win-unpacked"),
  path.join(root, "release", "app", "win-unpacked"),
];
const unpacked = unpackedCandidates.find((dir) => fs.existsSync(dir));
if (!unpacked) {
  console.error("release/pack/win-unpacked is missing. Run `npm run dist:win` first.");
  process.exit(1);
}

const fast = process.argv.includes("--fast") || process.env.ANYGRAB_FAST_SETUP === "1";
const defines = [`/DMyAppVersion=${pkg.version}`, `/DSourceAppDir=${unpacked}`];
if (fast) defines.push("/DFastSetup");

console.log(`Compiling installer with ${compiler}${fast ? " (fast compression)" : ""}`);
const result = spawnSync(compiler, [...defines, script], {
  stdio: "inherit",
});

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const output = path.join(root, "release", `AnyGrab-Pro-${pkg.version}-Setup.exe`);
if (fs.existsSync(output)) {
  const mb = (fs.statSync(output).size / 1024 / 1024).toFixed(1);
  console.log(`Installer ready: ${path.relative(root, output)} (${mb} MB)`);
} else {
  console.warn("Installer compiled, but the expected output file was not found.");
}
