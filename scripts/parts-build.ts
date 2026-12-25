// `bun run parts:build`: make every part's Jekyll, Astro, HTML and Handlebars files and the gallery's data from the
// sources in parts/ (task P24.SS2.SH1.T10). Run it after editing or deleting a part. `--check` writes nothing and
// fails when a file is out of date.
import { join } from "node:path";
import { buildParts, partNames, staleOutputs } from "./parts-lib.ts";

const root = join(import.meta.dir, "..");
try {
  if (process.argv.includes("--check")) {
    const stale = staleOutputs(root);
    for (const f of stale)
      console.error(`PROBLEM: ${f} is out of date: run bun run parts:build`);
    process.exit(stale.length ? 1 : 0);
  }
  const files = buildParts(root);
  console.log(
    `parts: ${partNames(root).length} (${partNames(root).join(", ")}), ${files.length} files written`,
  );
} catch (e) {
  console.error(`parts:build: ${(e as Error).message}`);
  process.exit(1);
}
