// A machine that comes back does not show questions that were answered (task P32.SS1.SH2.T34). Stand-in machines "mac"
// (up to date) and "rog" (away, then back with its old copy of the plan): the real watcher feed puts their plans into
// the stand-in store, and the real page code reads it in a fresh window and counts.
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFeed } from "../src/livestore-feed.ts";
import { planPath } from "../src/plan-store.ts";
import { liveSave } from "../src/screen-helpers.ts";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";
import { resetSharedStore, sharedStore } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
const load = (f: string): Promise<any> => import(`../mods/fleet-view/${f}`);
const mod = await load("decisions.js");
const lib = await load("lib.js");
const store = await load("livestore.js");
const cache = await load("pagecache.js");
const G = (globalThis as any).__fvDec3;
const LIVE = (globalThis as any).__fvLive;
const liveBefore = { ...LIVE };

const dirs: string[] = [];
// The next test file in the same process starts from nothing.
afterAll(() => {
  forgetLive(lib, sharedStore);
  resetSharedStore();
  Object.assign(LIVE, liveBefore);
  forgetLive(lib, sharedStore);
  G.raw = [];
  G.projects = [];
  G.liveRev = undefined;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "old-answered-"));
  dirs.push(d);
  return d;
};

const OLD = "P1.SS1.SH1.T1.D1"; // asked and answered long ago
const NOW_OPEN = "P1.SS1.SH1.T1.D2"; // really open
const task = {
  id: "P1.SS1.SH1.T1",
  level: "task",
  parent: "P1.SS1.SH1",
  title: "Release",
  status: "doing",
};
const hold = (id: string, answeredAt?: string) => ({
  id,
  level: "task",
  parent: "P1.SS1.SH1",
  title: id,
  status: answeredAt ? "done" : "blocked",
  hold: {
    origin: task.id,
    prompt: `${id}?`,
    options: ["Yes", "No"],
    reasons: "",
    state: answeredAt ? "answered" : "open",
    ...(answeredAt
      ? {
          answer: {
            option: "Yes",
            words: "yes",
            at: answeredAt,
            by: "fleet-admiral",
          },
        }
      : {}),
  },
});

function adapter(s: FakeStore) {
  const all = (b: string) => s.stream(b).msgs.filter((m) => !m.del);
  return {
    get: async (b: string, k: string) => {
      const m = all(b).find((x) => x.subject === `$KV.${b}.${k}`);
      return m ? JSON.parse(m.data) : null;
    },
    values: async (b: string, machine: string) =>
      new Map(
        all(b)
          .map(
            (m) =>
              [m.subject.slice(`$KV.${b}.`.length), JSON.parse(m.data)] as [
                string,
                any,
              ],
          )
          .filter(([k]) => k.startsWith(`${machine}.`)),
      ),
    put: async (b: string, k: string, v: unknown) => s.put(b, k, v),
    delete: async (b: string, k: string) => s.del(b, k),
    append: async (k: string, line: unknown) => s.log(k, line),
    confirm: async () => {},
    close: () => {},
  };
}

function machine(s: FakeStore, name: string) {
  const home = tmp(),
    dock = tmp(),
    dir = tmp();
  return {
    plan(items: unknown[]) {
      const f = planPath(dock);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(
        f,
        JSON.stringify({ version: 1, title: "P", project: "Orchard", items }),
      );
    },
    /** One watcher pass at the time `at`. */
    async watch(at: number) {
      const feed = createFeed({
        fleetHome: home,
        to: { machine: name, dir, open: async () => adapter(s) as any },
        spacedocks: () => [{ name: "Orchard", path: dock }],
        berths: () => [],
        now: () => at,
        log: () => {},
      });
      await feed!.pass();
      expect(feed!.status().failures).toBe(0);
      feed!.close();
    },
  };
}

/** A freshly opened window on "mac": what it counts as waiting, and what it shows for the old question. */
async function freshWindow(s: FakeStore, view: string) {
  forgetLive(lib, sharedStore);
  resetSharedStore();
  (globalThis as any).__fvStoreReset?.();
  G.raw = [];
  G.projects = [];
  G.sug = {};
  G.done?.clear?.();
  G.at = 0;
  G.liveRev = undefined;
  G.sugAt = Date.now();
  const values = new store.LiveValues(),
    cursors = new Map(),
    home = tmp();
  const pages = cache.createPages({
    values,
    cursors,
    view: () => ({ kind: view }),
    project: () => null,
    meta: () => ({ here: "mac", home: "mac" }),
    readFile: async (p: string, n: string) => {
      const f = join(home, "live", "pages", p, n);
      return existsSync(f) ? readFileSync(f, "utf8") : null;
    },
    writeFile: async (n: string, t: string) => writeFileSync(join(home, n), t),
    commit: async (n: string, p: string) =>
      liveSave(join(home, n), home, Date.now(), p),
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  });
  await pages.open();
  const client = clientOf(s, values, cursors);
  for (let i = 0; i < 3; i++) {
    const plan = pages.plan();
    expect((await client.pollOne(plan.reads)).ok).toBe(true);
    await plan.done();
  }
  LIVE.values = values;
  LIVE.proj = null;
  LIVE.held = true;
  LIVE.silent = null;
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live", liveAt: Date.now() });
  expect(mod.liveSync(true)).toBe(true);
  const w = mod.decisionsWaiting(G.projects, "all");
  const rows = w.groups
    .flatMap((g: any) => g.items)
    .map(
      (m: any) =>
        `${m.key.slice(-3)}=${m.answer ? "answered" : "open"}${m.aged ? "(aged)" : ""}`,
    );
  return {
    n: w.n as number,
    old: rows.find((r: string) => r.startsWith(".D1=")) ?? "not loaded",
  };
}

/** `newer` = how many questions were answered after the old one. */
async function comesBack(newer: number, view: string) {
  const s = new FakeStore();
  const mac = machine(s, "mac"),
    rog = machine(s, "rog");
  const DAY = 86_400_000,
    now = Date.now();
  const answered = hold(OLD, new Date(now - 20 * DAY).toISOString());
  const later = Array.from({ length: newer }, (_, i) =>
    hold(
      `P1.SS1.SH1.T1.D${i + 3}`,
      new Date(now - 5 * DAY + i * 1000).toISOString(),
    ),
  );
  // rog's plan before it went away: the old question still open.
  rog.plan([task, hold(OLD), hold(NOW_OPEN)]);
  await rog.watch(now - 30 * DAY);
  // Meanwhile on mac: it is answered, and `newer` more after it.
  mac.plan([task, answered, hold(NOW_OPEN), ...later]);
  await mac.watch(now);
  const away = await freshWindow(s, view);
  await rog.watch(Date.now()); // comes back: fresh heartbeat, its plan not yet merged with the home's
  const back = await freshWindow(s, view);
  return { away, back };
}

// The badge is on every page (the Dashboard here). The Decisions page also reads the newest 20 answered ones per project,
// so there an answer is missed only when more than 20 came after it.
for (const [label, view, newer] of [
  ["the Decisions page, 25 later answers", "decisions", 25],
  ["the badge, 5 later answers", "dashboard", 5],
  ["the badge, 25 later answers", "dashboard", 25],
] as const)
  test(`one question waits, not two, when a machine comes back: ${label}`, async () => {
    const { away, back } = await comesBack(newer, view);
    expect(away.n).toBe(1);
    expect(back.n).toBe(1);
    expect(back.old).not.toContain("=open");
  }, 30_000);
