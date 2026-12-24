// Fills the page caches of a proof's own fleet home from the real live store, read only (task P30.SS1.SH1.T19): the mod's own
// client (livestore.js) and cache code (pagecache.js), run here page by page as if each page had been opened once.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { directorView } from "../src/director-set-cli.ts";
import { spendReadChanges } from "../src/livestore-keys.ts";
import { liveSave } from "../src/screen-helpers.ts";
import { statsSampler } from "../src/stats.ts";
import { parseWaste } from "../src/waste.ts";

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
  /**
   * What this build's watchers put where an older one still runs, worked out here by this build's own code: `log`, the
   * owner's failure log (the machine `logOn` holds it); `charter`, the plan home's charter with the Director's limits.
   */
  log?: string | null;
  logOn?: string;
  charter?: string | null;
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
  // The plan home as the window asks for it: `fleetctl plan home`.
  const asked = JSON.parse(
    spawnSync("fleetctl", ["plan", "home", "--json"], { encoding: "utf8" })
      .stdout || "{}",
  );
  const start = await load("livestart.js").catch(() => null);
  const named: string | null = start
    ? start.planHomeName(asked, join0.machine)
    : asked.here
      ? join0.machine
      : (asked.fleet ?? asked.home ?? null)?.replace(/\.local$/i, "");
  const planHome = named ? read.token(named) : null;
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
  const said: string[] = [];
  async function newerWatchers() {
    if (o.log) {
      const json = {
        file: o.log,
        ...parseWaste(readFileSync(o.log, "utf8")),
      };
      const read = { ok: true, json };
      for (const c of spendReadChanges(o.logOn ?? join0.machine, "waste", read))
        if (c.op === "put") values.set("spend", c.key, c.value);
      said.push(`the failure log's running total: ${json.logTotal}`);
    }
    const listing = `${planHome}.${read.token(o.project)}.listing`;
    if (o.charter)
      values.set("spacedocks", listing, {
        ...values.get("spacedocks", listing),
        director: directorView(o.charter, o.home),
      });
    const mine = `${join0.machine}._.machine`;
    const stats = statsSampler(o.home);
    while (!stats()) await sleep(100);
    values.set("fleet", mine, {
      ...values.get("fleet", mine),
      stats: stats(),
    });
  }
  for (kind of KINDS) {
    const plan = pages.plan();
    const from = Date.now();
    const r = await client.pollOne(plan.reads);
    if (!r.ok) throw new Error(`the live store: ${r.error}`);
    if (kind === KINDS[0]) await newerWatchers();
    await plan.done();
    said.push(`cache ${pages.current()} filled in ${Date.now() - from} ms`);
  }
  // The Services page keeps its last list: here the one of the first machine that has one, asked as the page asks for it.
  // The rows are made here as servicesview.js serviceRows makes them: that file loads only inside a window.
  const others = values
    .keys("fleet")
    .map((k: string) => read.splitKey(k)?.machine)
    .filter((m: string) => m && m !== join0.machine && !m.startsWith("fc-"));
  for (const fleet of ["local", ...new Set<string>(others)]) {
    const r = spawnSync(
      "fleetctl",
      [
        ...(fleet === "local" ? [] : ["--fleet", fleet]),
        "services",
        "list",
        "--json",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    if (r.status !== 0) continue;
    const rows = (JSON.parse(r.stdout).services ?? []).map((s: Any) => ({
      name: s.name,
      what: s.what ?? "",
      host: s.host ?? null,
      mayRunOn: s.may_run_on ?? [],
      locked: s.locked || null,
      movable: s.movable === true && !s.locked,
      state: s.state ?? "unknown",
      saw: s.saw ?? "",
      keeper: s.keeper ?? null,
      fleet,
    }));
    if (!rows.length) continue;
    const at = join(o.home, "live", "pages", "services--all");
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "last.json"), JSON.stringify({ rows }));
    said.push(`services listed on ${fleet}: ${rows.length}`);
    break;
  }
  if (errors.length) throw new Error(errors.join("; "));
  return [`plan home ${planHome}; ${values.size()} values`, ...said];
}
