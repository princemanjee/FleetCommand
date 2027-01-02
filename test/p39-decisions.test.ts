// Task P39.SS2.SH2.T10: The Decisions page reads all open questions and the newest 5 answered
// of each project first; more when the list is scrolled, with "Reading..." meanwhile.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
import { planChanges } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const start: Any = await import(mod("livestart.js"));
const dec: Any = await import(mod("decisions.js"));
const readsDec: Any = await import(mod("reads-decisions.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const G = (globalThis as Any).__fvDec3;

class CountingStore extends FakeStore {
  bytes = 0;
  decisionBytes = 0;
  override connect() {
    const conn = super.connect();
    const read = conn.read;
    conn.read = async () => {
      const got = await read();
      if (got) {
        this.bytes += got.length;
        const head = Buffer.from(got.subarray(0, 128)).toString("utf8");
        if (head.includes("Nats-Subject: $KV.decisions.")) {
          this.decisionBytes += got.length;
        }
      }
      return got;
    };
    return conn;
  }
}

const PROJECTS = Array.from({ length: 24 }, (_, i) => `Proj${i + 1}`);
const OPEN_KEYS: string[] = [];

function filled() {
  OPEN_KEYS.length = 0;
  const s = new CountingStore();
  s.put("fleet", "pc._.machine", { version: "0.10.3 (abc12345 2026-12-30)" });
  const now = Date.now();
  for (let p = 0; p < PROJECTS.length; p++) {
    const name = PROJECTS[p] as string;
    const plan = madeUpPlan(name, 80, now - p * 1000);
    // Add one open decision on each project so we verify no open question is ever dropped.
    const openId = `P1.SS1.SH1.T${p + 1}.Dopen`;
    const openKey = `pc.${name}.${openId}`;
    OPEN_KEYS.push(openKey);
    plan.items.push({
      id: openId,
      level: "task",
      parent: "P1.SS1.SH1",
      title: `Open question for ${name}`,
      status: "blocked",
      hold: {
        origin: `P1.SS1.SH1.T${p + 1}`,
        prompt: `Should ${name} ship today?`,
        options: [
          {
            text: "Yes, ship it",
            reason: "All checks passed",
            recommended: true,
          },
          { text: "Wait until tomorrow", reason: "Give more review time" },
        ],
        state: "open",
      },
    });
    const w = { machine: "pc", spacedock: name };
    const changes = planChanges(w, null, plan);
    const summaries = new Summaries();
    for (const c of changes) {
      if (c.op === "put") {
        s.put(c.bucket, c.key, c.value);
        summaries.note(c.bucket, c.key, c.value);
      }
    }
    s.put("spacedocks", `pc.${name}.listing`, { name, path: `/x/${name}` });
    for (const c of summaries.changes()) {
      if (c.op === "put") s.put(c.bucket, c.key, c.value);
    }
  }
  return s;
}

const words = (e: Any): string[] =>
  typeof e === "string"
    ? [e]
    : Array.isArray(e)
      ? e.flatMap(words)
      : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
          op === "child" || op === "children" ? words(v[0]) : [],
        );

function drawnDecisions(): string {
  const t = new Proxy({}, { get: () => "#123456" });
  mock.setRecordElements(true);
  try {
    return words(
      dec.decisionsView({}, t, { notify() {}, spawn() {} }, () => {}),
    ).join("\n");
  } finally {
    mock.setRecordElements(false);
  }
}

let restore: () => void;
let client: Any = null;
let asOf: unknown;

beforeEach(() => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
  readsDec.resetRecentLimit();
  G.raw = [];
  G.projects = [];
  G.at = 0;
  G.liveRev = undefined;
  G.moreLoading = false;
  G.moreTarget = undefined;
  G.moreError = null;
  G.moreAt = 0;
  G.moreWaitMs = undefined;
  G.lastSlug = undefined;
  G.sugAt = Date.now();
  G.filter = null;
  G.tab = "decisions";
  G.whose = "mine";
});

afterEach(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  readsDec.resetRecentLimit();
  G.moreLoading = false;
  G.moreTarget = undefined;
  G.moreError = null;
  G.moreAt = 0;
  G.moreWaitMs = undefined;
  restore();
  lib.liveValues().asOf = asOf;
});

async function openDecisions(s: CountingStore) {
  const values = lib.liveValues();
  const cursors = new Map();
  const pages = cache.createPages({
    values,
    cursors,
    sleep,
    view: start.pageShown,
    project: start.copyShown,
    chat: lib.projectCopy,
    panel: lib.panelProject,
    ticket: lib.panelTicket,
    meta: () => ({ here: "pc", home: "pc" }),
    readFile: async () => null,
    writeFile: async () => {},
    commit: async () => {},
  });
  lib.setLiveWho({ here: "pc", home: "pc" });
  lib.setLiveState({ phase: "live", liveAt: Date.now() });
  lib.setLivePages(pages);
  client = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors,
    follow: false,
    sleep,
    answerMs: 5000,
    pollLimitMs: 20000,
  });
  mock.sharedStore.set("mp.center", "mp-view");
  // Start on the Dashboard first so BASE (summaries) is loaded, just as in a real window before opening Decisions.
  mock.sharedStore.set("mp.view", { kind: "dashboard" });
  await pages.open();
  {
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
  }
  mock.sharedStore.set("mp.view", { kind: "decisions" });
  await pages.open();
  const poll = async () => {
    s.bytes = 0;
    s.decisionBytes = 0;
    s.sent = [];
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
    dec.liveSync(true);
    return {
      bytes: s.bytes,
      decisionBytes: s.decisionBytes,
      sent: [...s.sent],
    };
  };
  return { values, pages, poll };
}

describe("P39.SS2.SH2.T10: Decisions page reads open + newest 5 answered", () => {
  test("firstRecent keeps at most 5 per copy in newest-first order", () => {
    const keys = [
      ...Array.from({ length: 20 }, (_, i) => `pc.Alpha.Q${20 - i}`),
      ...Array.from({ length: 20 }, (_, i) => `pc.Beta.Q${20 - i}`),
      "mac.Alpha.M1",
    ];
    expect(readsDec.firstRecent(keys)).toEqual([
      "pc.Alpha.Q20",
      "pc.Alpha.Q19",
      "pc.Alpha.Q18",
      "pc.Alpha.Q17",
      "pc.Alpha.Q16",
      "pc.Beta.Q20",
      "pc.Beta.Q19",
      "pc.Beta.Q18",
      "pc.Beta.Q17",
      "pc.Beta.Q16",
      "mac.Alpha.M1",
    ]);
  });

  test("opening Decisions sends at most 0.15 MB of decisions and includes every open question", async () => {
    const s = filled();
    const w = await openDecisions(s);
    const got = await w.poll();

    // Every open question of every project is loaded (none left out).
    for (const k of OPEN_KEYS) {
      expect(w.values.has("decisions", k)).toBe(true);
    }

    // At most 5 answered decisions per project in the first read.
    const sentAnswered = got.sent.filter(
      (subj) =>
        subj.startsWith("$KV.decisions.") &&
        !OPEN_KEYS.includes(subj.slice("$KV.decisions.".length)),
    );
    expect(sentAnswered.length).toBe(PROJECTS.length * 5);

    // Bytes sent for decisions stay under 0.15 MB (vs ~0.5 MB when reading 20 per project).
    expect(got.decisionBytes).toBeGreaterThan(0);
    expect(got.decisionBytes).toBeLessThanOrEqual(0.15 * MB);

    // Summaries still report more answered decisions available to scroll into.
    expect(readsDec.moreRecentCount(w.values)).toBeGreaterThan(0);
  }, 30_000);

  test("loading older answers requests the next batch and shows Reading… meanwhile", async () => {
    const s = filled();
    const w = await openDecisions(s);
    await w.poll();

    let polled = 0;
    lib.setLivePoll(() => polled++);
    drawnDecisions(); // open the page first

    expect(dec.loadMoreAnswers()).toBe(true);
    expect(polled).toBe(1);
    expect(drawnDecisions()).toContain("Reading…");

    const next = await w.poll();
    expect(drawnDecisions()).not.toContain("Reading…");
    // Now 10 answered per project have been fetched.
    const loadedAnswered = (w.values.keys("decisions") as string[]).filter(
      (k) => !OPEN_KEYS.includes(k),
    );
    expect(loadedAnswered.length).toBe(PROJECTS.length * 10);
    expect(next.sent.some((x) => x.startsWith("$KV.decisions."))).toBe(true);
  }, 30_000);

  test("reading 20 answered per project (the old behavior) exceeds 0.15 MB", async () => {
    const s = filled();
    readsDec.setRecentLimit(20);
    const w = await openDecisions(s);
    const got = await w.poll();
    expect(got.decisionBytes).toBeGreaterThan(0.15 * MB);
    // Those answers are named by each summary's head: the window holds no whole summary (task P39.SS2.SH1.T3).
    const held = w.values.keys("spacedocks") as string[];
    expect(held.filter((k) => k.endsWith(".summary"))).toEqual([]);
  }, 30_000);

  test("Reading… ends with a message when an answer is missing or the read fails", async () => {
    const s = filled();
    const w = await openDecisions(s);
    await w.poll();

    // Case A: a read fails (store goes down) while loading older answers.
    drawnDecisions(); // open the page first
    expect(dec.loadMoreAnswers()).toBe(true);
    expect(drawnDecisions()).toContain("Reading…");
    lib.setLiveState({ phase: "down", error: "store away" });
    const afterDown = drawnDecisions();
    expect(afterDown).not.toContain("Reading…");
    expect(afterDown).toContain("Could not read older answers. Try again.");

    // Case B: a summary names an answer missing from the store; after wait times out, Reading… ends and says so.
    lib.setLiveState({ phase: "live", liveAt: Date.now(), error: null });
    const sumKey = `pc.${PROJECTS[0]}.head`;
    const sum = w.values.get("spacedocks", sumKey);
    w.values.set("spacedocks", sumKey, {
      ...sum,
      recent: ["P1.SS1.SH1.T999.Dmissing", ...(sum.recent ?? [])],
    });
    expect(dec.loadMoreAnswers()).toBe(true);
    expect(drawnDecisions()).toContain("Reading…");
    dec.checkMoreLoading(w.values, Date.now() + dec.MORE_WAIT_MS + 1);
    const afterTimeout = drawnDecisions();
    expect(afterTimeout).not.toContain("Reading…");
    expect(afterTimeout).toContain(
      "Could not read all older answers; some may be missing.",
    );
  }, 30_000);

  test("leaving and reopening Decisions resets the limit back to 5", async () => {
    const s = filled();
    const w = await openDecisions(s);
    await w.poll();

    mock.sharedStore.set("mp.view", { kind: "decisions", at: 1 });
    drawnDecisions();
    expect(readsDec.recentLimit()).toBe(5);

    expect(dec.loadMoreAnswers()).toBe(true);
    expect(readsDec.recentLimit()).toBe(10);

    // Reopen Decisions after leaving it (new mp.view timestamp).
    mock.sharedStore.set("mp.view", { kind: "decisions", at: 2 });
    drawnDecisions();
    expect(readsDec.recentLimit()).toBe(5);
    expect(G.moreLoading).toBe(false);
    expect(G.moreError).toBeNull();
  }, 30_000);

  test("Reading… ends on its own clock on a quiet fleet and notifies the view", async () => {
    const s = filled();
    const w = await openDecisions(s);
    await w.poll();

    // Put a missing answer in the summary and do not poll or call checkMoreLoading manually.
    const sumKey = `pc.${PROJECTS[0]}.head`;
    const sum = w.values.get("spacedocks", sumKey);
    w.values.set("spacedocks", sumKey, {
      ...sum,
      recent: ["P1.SS1.SH1.T999.Dquiet", ...(sum.recent ?? [])],
    });
    mock.sharedStore.delete("mp.decMore");
    G.moreWaitMs = 40;
    drawnDecisions();
    expect(dec.loadMoreAnswers()).toBe(true);
    expect(drawnDecisions()).toContain("Reading…");

    // Wait for the timer alone — no liveSync, no manual checkMoreLoading.
    await sleep(120);
    expect(G.moreLoading).toBe(false);
    expect(mock.sharedStore.get("mp.decMore")).toContain(
      "Could not read all older answers; some may be missing.",
    );
    const after = drawnDecisions();
    expect(after).not.toContain("Reading…");
    expect(after).toContain(
      "Could not read all older answers; some may be missing.",
    );
  }, 30_000);
});
