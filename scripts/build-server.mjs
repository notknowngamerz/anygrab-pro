import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "server", "dist", "server.bundle.mjs");

fs.mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [path.join(root, "server", "src", "server.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile,
  legalComments: "none",
  logLevel: "info",
  // Some bundled CommonJS packages call require() dynamically.
  banner: {
    js: 'import { createRequire as __anygrabCreateRequire } from "node:module"; const require = __anygrabCreateRequire(import.meta.url);',
  },
});

const size = fs.statSync(outfile).size;
console.log(`Engine bundle: ${path.relative(root, outfile)} (${(size / 1024 / 1024).toFixed(2)} MB)`);
