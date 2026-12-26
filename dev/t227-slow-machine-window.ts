// Task P10.SS1.SH1.T227's proof: the window stays live for 10 minutes with the processor loaded and every answer of the store
// 15 s late. It is step 1 of dev/p30-t64-slow-store-window.ts, on a Mac or a Windows PC: a hidden window, a private
// herdr-core, a store in the program's memory and a made-up fleet, so nothing real is read or pictured.
//   bun dev/t227-slow-machine-window.ts <out folder> [--minutes 10] [any other option of that program]
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const [out = "t227-shots", ...rest] = process.argv.slice(2);
const r = spawnSync(
  process.execPath,
  [
    join(import.meta.dir, "p30-t64-slow-store-window.ts"),
    out,
    "--steps",
    "1",
    ...(rest.includes("--minutes") ? [] : ["--minutes", "10"]),
    ...rest,
  ],
  { stdio: "inherit", windowsHide: true },
);
process.exit(r.status ?? 1);
