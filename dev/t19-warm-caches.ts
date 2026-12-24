// Fills the page caches of a proof's own fleet home from the real live store, read only (task P30.SS1.SH1.T19): the mod's own
// client (livestore.js) and cache code (pagecache.js), run here page by page as if each page had been opened once.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { liveSave } from "../src/screen-helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);

/** A socket as the mod's runtime gives it: read() resolves with the next message, or null once closed. */
function connect(url: string): Promise<Any> {
  return new Promise((ok, no) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const got: (Uint8Array | null)[] = [];
    let want: ((x: Uint8Array | null) => void) | null = null;
    const give = (x: Uint8Array | null) => {
      if (want) {
        want(x);
        want = null;
      } else got.push(x);
    };
    ws.onmessage = (e) =>
      give(
        typeof e.data === "string"
          ? new TextEncoder().encode(e.data)
          : new Uint8Array(e.data as ArrayBuffer),
      );
    ws.onclose = () => give(null);
    ws.onerror = () => no(new Error("the store did not answer"));
    ws.onopen = () =>
      ok({
        read: () =>
          got.length
            ? Promise.resolve(got.shift())
            : new Promise((r) => {
                want = r;
              }),
        write: (t: string | Uint8Array) => ws.send(t),
        close: () => ws.close(),
      });
  });
}

const KINDS = [
  "dashboard",
  "map",
  "spend",
  "shipslog",
  "decisions",
  "tasks-page",
  "project",
  "projects-page",
  "assimilations",
  "bugs",
];

export async function warmPageCaches(o: {
  /** The real fleet home: its join.json, and its password through fleetctl. */
  real: string;
  /** The proof's fleet home: the caches go into its live/pages. */
  home: string;
  project: string;
}): Promise<string[]> {
  const store = await load("livestore.js");
  const cache = await load("pagecache.js");
  const read = await load("livestore-read.js");
  const join0 = JSON.parse(
    readFileSync(join(o.real, "live-store", "join.json"), "utf8"),
  );
  const values = new store.LiveValues();
  const cursors = new Map();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let kind = "dashboard";
  let planHome: string | null = null;
  const errors: string[] = [];
  mkdirSync(join(o.home, "live", "pages"), { recursive: true });
  const pages = cache.createPages({
    values,
    cursors,
    view: () => ({ kind }),
    // lib.js projectCopy: a project's own page shows this machine's copy, every other page the plan home's.
    project: () => ({
      name: o.project,
      machine: kind !== "project" && planHome ? planHome : join0.machine,
    }),
    meta: () => ({ here: join0.machine, home: planHome }),
    readFile: async () => null,
    writeFile: async (name: string, text: string) =>
      writeFileSync(join(o.home, name), text),
    commit: async (name: string, page: string) =>
      liveSave(join(o.home, name), o.home, Date.now(), page),
    sleep,
    onError: (page: string, e: unknown) => errors.push(`${page}: ${e}`),
  });
  const client = store.createLiveClient({
    join: join0,
    connect,
    password: async () => {
      const r = spawnSync("fleetctl", ["secret", "get", "livestore-window"], {
        encoding: "utf8",
        env: { ...process.env, FLEET_HOME: o.real },
      });
      return r.status === 0
        ? { ok: true, value: r.stdout.replace(/\r?\n$/, "") }
        : { ok: false, err: r.stderr.trim() };
    },
    values,
    cursors,
    sleep,
  });
  const homeOf = () => {
    const at = `.${read.token(o.project)}.listing`;
    const named = values.get("fleet", `${join0.machine}._.machine`)?.planHome;
    const n =
      typeof named === "string" ? named : (named?.fleet ?? named?.home ?? null);
    const m = n ? read.token(String(n).replace(/\.local$/i, "")) : null;
    return m && values.has("spacedocks", `${m}${at}`) ? m : join0.machine;
  };
  const said: string[] = [];
  for (kind of KINDS) {
    const plan = pages.plan();
    const from = Date.now();
    const r = await client.pollOne(plan.reads);
    if (!r.ok) throw new Error(`the live store: ${r.error}`);
    await plan.done();
    planHome ??= homeOf();
    said.push(`cache ${pages.current()} filled in ${Date.now() - from} ms`);
  }
  if (errors.length) throw new Error(errors.join("; "));
  return [`plan home ${planHome}; ${values.size()} values`, ...said];
}
