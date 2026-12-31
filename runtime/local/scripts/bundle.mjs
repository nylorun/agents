#!/usr/bin/env node
/** Bundles the local Runtime into `<out>/index.js`, for the nylorun CLI. */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const out = process.argv[2];
if (!out) throw new Error("usage: bundle.mjs <out dir>");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { devDependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!readFileSync(join(root, "src/machines-version.ts"), "utf8").includes(`"${devDependencies.microsandbox}"`))
  throw new Error("src/machines-version.ts and package.json name different microsandbox versions");
await build({
  entryPoints: [join(root, "src/cli.ts")],
  outdir: resolve(out),
  entryNames: "index",
  bundle: true,
  splitting: true,
  minifySyntax: true,
  platform: "node",
  target: "node24",
  format: "esm",
  // CommonJS dependencies call require(); give the bundle one.
  banner: { js: "import { createRequire as __nylorunRequire } from 'node:module'; const require = __nylorunRequire(import.meta.url);" },
  external: ["microsandbox", "*.node", "@mongodb-js/zstd", "node-liblzma"],
  define: { "process.env.NYLORUN_VERSION": JSON.stringify(JSON.parse(readFileSync(resolve(root, "../../cli/nylorun/package.json"), "utf8")).version) },
  logLevel: "warning",
});
