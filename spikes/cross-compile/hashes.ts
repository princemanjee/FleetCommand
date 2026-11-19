import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** SHA-256 of a file as lowercase hex. */
export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** One `<hash>  <name>` line per file in a folder, sorted by name. */
export function hashLines(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .map((name) => `${sha256File(join(dir, name))}  ${name}`);
}

// Usage: bun spikes/cross-compile/hashes.ts [dir]   (default: dist)
// Run after `bun run release` on each system; equal output means the two
// systems built byte-identical artifacts.
if (import.meta.main) {
  for (const line of hashLines(process.argv[2] ?? "dist")) console.log(line);
}
