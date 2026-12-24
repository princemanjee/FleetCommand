// A page's last answer from a program, kept on this machine (task P30.SS1.SH1.T13, message 28). A few pages show what only
// `fleetctl` can work out (the Board reads git and the ledger); in a new window they said "Loading…" until it had run. The
// last answer is kept beside the page caches, `<fleet home>/live/pages/<name>/last.json`, and drawn at once; the program
// then brings the new one. The move into place is `fleetctl screen live-save`, as for every page cache.
import { readTextFile, writeTextFile, shared } from "herdr";
import { demo, fleetHome, fleetctlNow } from "./lib.js";
import { liveTmpName } from "./livestore.js";
import { COPY_HOME_KEY, copyDir } from "./localcopy.js";

/** A file call takes 1 MiB at most; a longer answer is not kept. */
const MOST = 1000000;
const home = () => { try { const h = shared(COPY_HOME_KEY); if (typeof h === "string" && h) return h; } catch {} return fleetHome(); };
/** The folder name of a result: `<kind>--<slug>` in the letters live-save takes. */
export const keptName = (kind, slug) => `${kind}--${String(slug ?? "").replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 120);

/** The last kept answer, or null. */
export async function readKeptResult(name) {
  if (demo()) return null;
  const text = await readTextFile(`${copyDir(home())}/pages/${name}/last.json`).catch(() => null);
  if (typeof text !== "string") return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Keep an answer. Returns whether it was kept. */
export async function keepResult(name, json) {
  if (demo()) return false;
  const text = JSON.stringify(json);
  if (text.length > MOST) return false;
  const tmp = `${home()}/${liveTmpName()}`;
  try {
    await writeTextFile(tmp, text, null);
    return Boolean((await fleetctlNow("local", ["screen", "live-save", tmp, name], {}, 20000))?.ok);
  } catch { return false; }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./keptresult.js";
import { registerMod } from "./modreg.js";
registerMod("keptresult", SELF_MOD);
