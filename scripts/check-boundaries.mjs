import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { packagePath, root } from "./lib/repo.mjs";

/** The packages of this repository each package may use. */
const allowed = {
  core: [],
  harness: ["core"],
  agents: ["core"],
  runtime: ["core", "harness"],
  nylorun: ["core", "agents"],
};
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );

export function checkBoundaries(name) {
  const directory = join(root, packagePath(name));
  const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const dependencies = {
    ...pkg.dependencies,
    ...pkg.peerDependencies,
    ...pkg.optionalDependencies,
  };
  for (const dependency of Object.keys(dependencies))
    if (dependency.startsWith("@nylorun/") && !allowed[name].includes(dependency.slice(9)))
      throw new Error(`${name} must not depend on ${dependency}`);
  for (const path of [...files(join(directory, "src")), ...files(join(directory, "dist"))]) {
    // dist/local is the local Runtime, bundled with what it uses.
    const relative = path.slice(directory.length + 1);
    if (!/\.(?:ts|js)$/.test(path) || (name === "nylorun" && /^dist[\\/]local[\\/]/.test(relative))) continue;
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(
      /(?:from\s*|import\s*\(|export\s*\*\s*from\s*)["'](@nylorun\/([^/"']+)[^"']*)["']/g,
    )) {
      if (!allowed[name].includes(match[2])) throw new Error(`${path} imports forbidden ${match[1]}`);
      if (!Object.hasOwn(dependencies, `@nylorun/${match[2]}`))
        throw new Error(`${path} imports undeclared ${match[1]}`);
    }
    if (name !== "core") continue;
    // Core is portable, except its Node-only `./project` subpath, which no other Core module imports.
    if (/^(?:src[\\/]project\.ts|dist[\\/]project\.(?:js|d\.ts))$/.test(relative)) continue;
    if (/(?:from\s*|import\s*\()["']node:/.test(source)) throw new Error(`Core must remain portable: ${path}`);
    if (/(?:from\s*|import\s*\()["']\.\.?\/(?:[^"']*\/)?project\.js["']/.test(source))
      throw new Error(`${path} imports the Node-only project module; Core must remain portable`);
  }
  console.log(`${name}: package, source and declaration dependencies passed.`);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  for (const name of Object.keys(allowed)) checkBoundaries(name);
