// Builds the one-file programs for a release into dist/: one archive per system, plus SHA256SUMS.
// Each program carries its own runtime, so the user needs nothing installed. Run: bun scripts/build-release.ts [target...]
import { $ } from "bun";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../packages/cli/package.json" with { type: "json" };

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
/** Bun's name for the system, and the name the installers ask for. */
const TARGETS: Record<string, string> = {
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "linux-x64-musl": "bun-linux-x64-musl-baseline",
  "linux-arm64-musl": "bun-linux-arm64-musl",
  "darwin-x64": "bun-darwin-x64",
  "darwin-arm64": "bun-darwin-arm64",
  "windows-x64": "bun-windows-x64-baseline",
};

const wanted = process.argv.slice(2);
const unknown = wanted.filter((t) => !(t in TARGETS));
if (unknown.length) {
  console.error(`Unknown target ${unknown.join(", ")}. Known: ${Object.keys(TARGETS).join(", ")}`);
  process.exit(2);
}
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const sums: string[] = [];
for (const name of wanted.length ? wanted : Object.keys(TARGETS)) {
  const windows = name.startsWith("windows");
  const folder = join(dist, name);
  const program = join(folder, windows ? "keyser.exe" : "keyser");
  mkdirSync(folder);
  await $`bun build --compile --minify --target=${TARGETS[name]!} ${join(root, "packages/cli/src/main.ts")} --outfile ${program}`.quiet();
  const archive = `keyser-${name}.${windows ? "zip" : "tar.gz"}`;
  if (windows) await $`zip -q -j ${join(dist, archive)} ${program}`;
  else await $`tar -czf ${join(dist, archive)} -C ${folder} keyser`;
  rmSync(folder, { recursive: true });
  sums.push(`${createHash("sha256").update(readFileSync(join(dist, archive))).digest("hex")}  ${archive}`);
  console.log(`built ${archive}`);
}
writeFileSync(join(dist, "SHA256SUMS"), sums.join("\n") + "\n");
console.log(`keyser ${pkg.version}: ${sums.length} archives in dist/`);
