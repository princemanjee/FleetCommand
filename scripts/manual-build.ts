// Compiles the made-up fleetctl (task P24.SS3.SH1.T6): scripts/manual-fleet-cli.ts with scripts/manual-os.ts and
// scripts/manual-fs.ts in the place of node:os and node:fs. Bun asks no plugin where its own modules are, so each
// file's import lines are changed as it is read. scripts/manual-mask-check.ts proves the result.
//
//   bun scripts/manual-build.ts <outfile>
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import { basename, extname, join, resolve } from "node:path";

const scripts = resolve(import.meta.dir);
const standIn = (name: string) =>
  JSON.stringify(join(scripts, `manual-${name}.ts`).replaceAll("\\", "/"));

const outfile = process.argv[2];
if (!outfile) {
  console.error("Usage: bun scripts/manual-build.ts <outfile>");
  process.exit(2);
}
const r = await Bun.build({
  entrypoints: [join(scripts, "manual-fleet-cli.ts")],
  target: "bun",
  compile: { outfile: resolve(outfile) },
  plugins: [
    {
      name: "made-up machine",
      setup(b) {
        b.onLoad({ filter: /\.(ts|js|mjs)$/ }, (a) => {
          const text = readFileSync(a.path, "utf8");
          const loader = extname(a.path) === ".ts" ? "ts" : "js";
          // The stand-ins themselves read the real module. Bun 1.4 loses an `export *` of its own modules in a
          // compiled program, so the names the stand-in does not make itself are written out.
          const own = /^manual-(os|fs)\.ts$/.exec(basename(a.path))?.[1];
          if (own) {
            const real = own === "os" ? os : fs;
            const rest = Object.keys(real).filter(
              (k) => k !== "default" && !text.includes(`export const ${k} =`),
            );
            return {
              contents: text.replace(
                `export * from "node:${own}";`,
                `export const { ${rest.join(", ")} } = real;`,
              ),
              loader,
            };
          }
          return {
            contents: text.replace(
              /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'](?:node:)?(os|fs)["']/g,
              (_, before: string, name: string) => `${before}${standIn(name)}`,
            ),
            loader,
          };
        });
      },
    },
  ],
});
if (!r.success) {
  for (const l of r.logs) console.error(l);
  process.exit(1);
}
