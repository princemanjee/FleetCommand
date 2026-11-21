// Write ui-history.json: the sha256 of every version of every file of FleetCommand's own UI
// entries (the fleet-view mod, and the layouts and themes named fleet-view*) that a commit of
// this repository ever held, keyed by its forward-slash path in the package. `fleetctl install
// ui` upgrades a copy made only of such versions even when it predates the installer and so
// carries neither the mod's fleetctl file nor a manifest entry.
// Run from the repository root: `bun scripts/generate-ui-history.ts [out-file]` (the release
// writes a fresh one into dist/; the committed copy serves installs from a checkout).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { UI_HISTORY_FILE, type UiHistory } from "../src/install.ts";

function git(args: string[], input?: string): Buffer {
  const r = spawnSync("git", args, { input, maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** A path FleetCommand alone owns: its entry is named fleet-view*, never a shared theme. */
function owned(path: string): boolean {
  const [category, entry] = path.split("/");
  if (entry === undefined || !entry.startsWith("fleet-view")) return false;
  if (category === "mods") return true;
  return (
    (category === "layouts" || category === "themes") &&
    entry.endsWith(".json") &&
    path.split("/").length === 2
  );
}

// Every blob each owned path ever held: `--raw` names the new blob of each changed path.
const blobs = new Map<string, Set<string>>();
const raw = git([
  "log",
  "--all",
  "--format=",
  "--raw",
  "--no-abbrev",
  "--no-renames",
  "--",
  "mods",
  "layouts",
  "themes",
]).toString("utf8");
for (const line of raw.split("\n")) {
  const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\t(.+)$/.exec(line);
  if (m === null) continue;
  const [, blob, path] = m as unknown as [string, string, string];
  if (/^0+$/.test(blob) || !owned(path)) continue;
  let set = blobs.get(path);
  if (set === undefined) blobs.set(path, (set = new Set()));
  set.add(blob);
}

// Read every blob once through one `cat-file --batch` and hash its bytes.
const ids = [...new Set([...blobs.values()].flatMap((s) => [...s]))];
const out = git(["cat-file", "--batch"], `${ids.join("\n")}\n`);
const sha = new Map<string, string>();
let at = 0;
for (const id of ids) {
  const nl = out.indexOf(10, at);
  const header = out.subarray(at, nl).toString("utf8").split(" ");
  const size = Number(header[2]);
  const body = out.subarray(nl + 1, nl + 1 + size);
  sha.set(id, createHash("sha256").update(body).digest("hex"));
  at = nl + 1 + size + 1;
}

const history: UiHistory = {};
for (const path of [...blobs.keys()].sort())
  history[path] = [
    ...new Set([...(blobs.get(path) ?? [])].map((b) => sha.get(b) ?? "")),
  ]
    .filter((d) => d !== "")
    .sort();
const target = process.argv[2] ?? UI_HISTORY_FILE;
writeFileSync(target, `${JSON.stringify(history, null, 2)}\n`, "utf8");
console.log(
  `${target}: ${Object.keys(history).length} paths, ${Object.values(history).reduce((n, v) => n + v.length, 0)} versions`,
);
