import { existsSync, readFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
if (pkg.bin?.nylorun !== "dist/cli.js") throw new Error("Missing nylorun binary");
const deps = Object.keys(pkg.dependencies ?? {}).sort();
const expected = ["@nylorun/agents", "@nylorun/core"];
if (JSON.stringify(deps) !== JSON.stringify(expected))
  throw new Error(`nylorun dependencies must be exactly ${expected.join(", ")}; got ${deps.join(", ")}`);
for (const path of ["dist/cli.js", "dist/local/index.js", "README.md", "LICENSE", "CHANGELOG.md"])
  if (!existsSync(path)) throw new Error(`Missing nylorun artifact: ${path}`);
