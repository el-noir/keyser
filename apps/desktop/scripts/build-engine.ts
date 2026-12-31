// Compiles the keyser program that the packaged app carries. Run: bun scripts/build-engine.ts [windows-x64 | darwin-arm64 | …]
import { $ } from "bun";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const here = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
const target = process.argv[2] ?? here;
const folder = join(import.meta.dir, "..", "engine");
const program = join(folder, target.startsWith("windows") ? "keyser.exe" : "keyser");

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
// The baseline build also runs on older processors.
await $`bun build --compile --minify --target=bun-${target}${/^(windows|linux)-x64$/.test(target) ? "-baseline" : ""} ${join(import.meta.dir, "../../../packages/cli/src/main.ts")} --outfile ${program}`.quiet();
console.log(`built ${program}`);
