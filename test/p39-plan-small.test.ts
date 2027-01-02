// A small plan on the Plan tab (task P39.SS2.SH2.T8, cause A of the full check of cf7c5a57): the page must not stay at
// "Reading the plan: N so far" whichever comes first, the draw or a read's end.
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
const view: Any = await import(mod("planview.js"));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const SLUG = "local:Alpha";
/** A store holding a small made-up plan, Alpha, and a large one, Beta. */
function filled() {
  const s = new FakeStore();
  s.put("fleet", "pc._.machine", { version: "1" });
  for (const [name, tickets] of [
    ["Alpha", 12],
    ["Beta", 600],
  ] as const) {
    const changes = planChanges(
      { machine: "pc", spacedock: name },
      null,
      madeUpPlan(name, tickets) as Any,
    ) as Any[];
    const summaries = new Summaries();
    for (const c of changes)
      if (c.op === "put") summaries.note(c.bucket, c.key, c.value);
    s.put("spacedocks", `pc.${name}.listing`, { name, path: `/x/${name}` });
    for (const c of [...changes, ...summaries.changes()] as Any[])
      if (c.op === "put") s.put(c.bucket, c.key, c.value);
  }
  return s;
}

let restore: () => void;
let client: Any = null;
let asOf: unknown;
beforeEach(() => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
  mock.setExecHandler(async () => new Promise(() => {}));
});
afterEach(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  mock.sharedStore.delete("mp.planLast");
  restore();
  lib.liveValues().asOf = asOf;
});

const words = (e: Any): string[] =>
  typeof e === "string"
    ? [e]
    : Array.isArray(e)
      ? e.flatMap(words)
      : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
          op === "child" || op === "children" ? words(v[0]) : [],
        );

/** A window opened straight on the Plan tab, as a window that was left there starts. */
async function windowOnPlan() {
  const s = filled();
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
  lib.setLiveState({ phase: "live" });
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
  mock.sharedStore.set("mp.project", SLUG);
  mock.sharedStore.set("mp.center", "mp-view");
  mock.sharedStore.set("mp.view", { kind: "project", slug: SLUG, tab: "plan" });
  const host: Any = { reload() {} };
  const cx: Any = {
    notify() {},
    stop_propagation() {},
    timer: { after() {} },
    spawn: (f: Any) => f(cx),
    sleep,
  };
  const t = new Proxy({}, { get: () => "#123456" });
  await pages.open();
  return {
    pages,
    store: s,
    // As the window reads (livestart.js): again only while the read says it is behind. Nothing else asks the store
    // while nothing in it changes.
    async poll() {
      for (let i = 0; i < 4; i++) {
        const p = pages.plan();
        expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
        await p.done({ save: false });
        if (!p.behind()) return;
      }
      throw new Error("the read never caught up");
    },
    async draw(): Promise<string> {
      let el: Any;
      for (let i = 0; i < 4; i++) {
        mock.setRecordElements(true);
        try {
          el = view.planTab(
            host,
            t,
            lib.liveProjectsNow().find((x: Any) => x.slug === SLUG),
            cx,
          );
        } finally {
          mock.setRecordElements(false);
        }
        await sleep(80);
      }
      return words(el).join("\n");
    },
  };
}

describe("the Plan tab of a small plan", () => {
  test("opened before the summary is here, it is whole after the first read", async () => {
    const w = await windowOnPlan();
    await w.poll();
    const text = await w.draw();
    expect(text).not.toContain("Reading the plan");
    expect(text).not.toContain("The board shows once");

    // A large plan opened next is asked for by its Planets and Stations, never whole.
    mock.sharedStore.set("mp.project", "local:Beta");
    mock.sharedStore.set("mp.view", {
      kind: "project",
      slug: "local:Beta",
      tab: "plan",
    });
    w.store.sent = [];
    await w.poll();
    const sent = w.store.sent
      .filter((x: string) => x.startsWith("$KV.tasks.pc.Beta."))
      .map((x: string) => x.slice("$KV.tasks.pc.Beta.".length));
    expect(sent).toContain("P1");
    expect(sent.filter((id: string) => id.split(".").length > 2)).toEqual([]);
  }, 30000);
});
