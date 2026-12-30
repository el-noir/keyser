// Fails when the engine in packages/core grows past its line budget. A small core is a design commitment, and only a hard limit keeps it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const BUDGET = 5000;
const root = join(import.meta.dir, "..", "packages", "core", "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : [];
  });
}

const counts = files(root).map((path) => ({ path: path.slice(root.length + 1), lines: readFileSync(path, "utf8").split("\n").length - 1 }));
const total = counts.reduce((sum, f) => sum + f.lines, 0);
for (const f of counts.sort((a, b) => b.lines - a.lines)) console.log(String(f.lines).padStart(6), f.path);
console.log(String(total).padStart(6), `total, budget ${BUDGET}`);
if (total > BUDGET) {
  console.error(`Over the line budget by ${total - BUDGET} lines.`);
  process.exit(1);
}
