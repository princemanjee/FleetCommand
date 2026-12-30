// Task P30.SS2.SH5.T14: a Merge press on a busy computer is not stopped at 30 s and called refused. On a Mac the
// press runs fleetctl through herdr-core; the app's own `hc()` stops at 30 s, so a longer call starts the `hc`
// program with the caller's limit. And a press runs no merge in its one call: it puts the accepted Task on the
// landing queue, then reads until the Task is merged or refused, so a check of twenty minutes cuts nothing off.
// A made-up fleet: the fleetctl here is a stand-in.
import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  hcByExec,
  hcByExecCalls,
  hcThrough,
  type RecordedElement,
  setExecHandler,
  setHomes,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const modUrl = (file: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href;
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const taskpanel: any = await import(modUrl("taskpanel.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const lib: any = await import(modUrl("lib.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const land: any = await import(modUrl("landpress.js"));

const theme = new Proxy({}, { get: () => "#777777" });
const opsOf = (e: unknown) => (e as RecordedElement | null)?.__ops ?? [];
function all(root: unknown, out: unknown[] = [], seen = new Set<unknown>()) {
  if (!root || seen.has(root)) return out;
  if (Array.isArray(root)) {
    for (const x of root) all(x, out, seen);
    return out;
  }
  if (typeof root !== "function" || !Array.isArray(opsOf(root))) return out;
  seen.add(root);
  out.push(root);
  for (const [, args] of opsOf(root)) for (const a of args) all(a, out, seen);
  return out;
}
const byId = (tree: unknown, id: string) =>
  all(tree).find((e) => opsOf(e).some(([n, a]) => n === "id" && a[0] === id));
function texts(e: unknown, out: string[] = []): string[] {
  for (const [n, args] of opsOf(e))
    if (n === "child" || n === "children")
      for (const a of [args[0]].flat())
        if (typeof a === "string") out.push(a);
        else texts(a, out);
  return out;
}
const said = (e: unknown) => texts(e).join(" ");

type Shown = Record<string, unknown>;
/** The made-up fleet: what `land queue` answers, and what each following `land show` says (the last one stays). */
function fleet(o: {
  refusal?: string;
  silent?: boolean;
  /** The first call of this verb is never answered, as one left by a replaced build. */
  hang?: "queue" | "show";
  shows?: (Shown | null)[];
}) {
  const calls: string[] = [];
  let hang = o.hang;
  const shows = [...(o.shows ?? [{ state: "queued" }])];
  setExecHandler(
    async (_command, args) => {
      const a = args ?? [];
      const at = a.indexOf("land");
      if (at < 0) return { code: 0, stdout: "{}", stderr: "" };
      calls.push(a.slice(at, at + 3).join(" "));
      if (a[at + 1] === hang) {
        hang = undefined;
        return new Promise<never>(() => {});
      }
      if (a[at + 1] === "queue") {
        if (o.silent)
          return { code: 124, stdout: "", stderr: "[hc] timed out: ended" };
        return o.refusal
          ? { code: 1, stdout: "", stderr: o.refusal }
          : { code: 0, stdout: "queued t1; it is landing", stderr: "" };
      }
      const now = shows.length > 1 ? shows.shift() : shows[0];
      return now
        ? { code: 0, stdout: JSON.stringify(now), stderr: "" }
        : { code: 1, stdout: "", stderr: "no answer" };
    },
    { raw: true },
  );
  return { calls };
}

function panel() {
  setHomes({ home: "/Users/someone" });
  setRecordElements(true);
  const task = {
    id: "t1",
    title: "Add the one file",
    status: "review",
    accepted: "yes",
    worktree: { branch: "fleet/cmd/t1", path: "/w/dock/.fleet/t1" },
  };
  const project = {
    slug: "dock",
    name: "Dock",
    path: "/w/dock",
    tasks: [task],
  };
  const spawned: Promise<unknown>[] = [];
  const cx = {
    notify: () => {},
    stop_propagation: () => {},
    timer: { after: () => {} },
    spawn: (f: (cx: object) => Promise<unknown>) => {
      const p = f(cx);
      spawned.push(p);
      return p;
    },
  };
  let reloads = 0;
  const host: Record<string, unknown> = {
    tpProject: project,
    reload: () => {
      reloads++;
    },
  };
  const draw = () =>
    taskpanel.taskPanel(host, theme, { slug: "dock", id: "t1" });
  const click = async () => {
    const button = byId(draw(), "mp-tp-merge");
    const fn = opsOf(button).find(([n]) => n === "on_click")?.[1][0] as (
      ev: unknown,
      cx: object,
    ) => unknown;
    await fn({}, cx);
  };
  /** A press and its confirming second click. */
  const press = async () => {
    await click();
    await click();
    await Promise.all(spawned);
  };
  /** The view's next look at the queue, a while later. */
  let clock = Date.now();
  const later = async () => {
    lib.resetReads(); // more than the 4 s of kept answers have passed
    clock += land.LAND_IDLE_MS + 1000;
    land.landTick("panel", cx, () => {}, taskpanel.landEnded(host), clock);
    await Promise.all(spawned);
  };
  const banner = () => said(byId(draw(), "mp-tp-land"));
  /** A look that may never end (its call hangs): not waited for. */
  const look = (ahead: number) => {
    lib.resetReads();
    clock += ahead;
    land.landTick("panel", cx, () => {}, taskpanel.landEnded(host), clock);
  };
  const reloaded = () => reloads;
  return { task, draw, click, press, later, look, reloaded, banner };
}

describe("a Merge press (P30.SS2.SH5.T14)", () => {
  afterEach(() => {
    setRecordElements(false);
    setHomes({ home: null });
    hcThrough.length = 0;
    hcByExec.length = 0;
    lib.resetReads();
    lib.clearSpacedockCache();
    land.resetLandPresses();
  });

  it("a call longer than 30 s starts the hc program with its own limit; a shorter one does not", async () => {
    fleet({});
    setHomes({ home: "/Users/someone" });
    // Only this test's own calls are counted: the computer is a Mac here, so work another file left running in the
    // same process would go the same way.
    const byExec = () =>
      hcByExecCalls
        .filter((c) => c.args.includes("t14-own-call"))
        .map((c) => c.timeout);
    const byHc = () =>
      hcThrough.filter((a) => a.includes("t14-own-call")).length;
    hcByExecCalls.length = 0;
    hcThrough.length = 0;
    await lib.coreExec("fleetctl", ["t14-own-call"], { timeout: 30000 });
    expect(byExec()).toEqual([]);
    expect(byHc()).toBe(1);
    await lib.coreExec("fleetctl", ["t14-own-call"], { timeout: 90000 });
    expect(byExec()).toEqual([95000]);
  });

  it("hands the Task to the landing queue, says it is landing, then merged; no merge runs in the press", async () => {
    const f = fleet({
      shows: [{ state: "landing" }, { state: "landed" }],
    });
    const p = panel();
    await p.press();
    expect(f.calls).toEqual(["land queue t1", "land show t1"]);
    expect(p.banner()).toContain("Landing: it is being checked and merged.");
    await p.press();
    expect(f.calls.filter((c) => c === "land queue t1").length).toBe(1);
    await p.later();
    expect(p.banner()).toContain("Merged.");
  });

  it("refused at the press, with the reason", async () => {
    fleet({ refusal: "t1 is not merged: it is not accepted" });
    const p = panel();
    await p.press();
    expect(p.banner()).toContain("Refused:");
    expect(p.banner()).toContain("it is not accepted");
  });

  it("refused by the landing, with the reason", async () => {
    fleet({
      shows: [
        { state: "landing" },
        { state: "stuck", step: "merge", reason: "the check failed" },
      ],
    });
    const p = panel();
    await p.press();
    await p.later();
    expect(p.banner()).toContain("Refused: the check failed");
  });

  it("merged but stopped at a later step is not called refused", async () => {
    fleet({
      shows: [
        { state: "stuck", step: "push", reason: "no origin", merged: true },
      ],
    });
    const p = panel();
    await p.press();
    expect(p.banner()).toContain("Merged, but the landing stopped at push");
    expect(p.banner()).not.toContain("Refused");
  });

  it("a queue call with no answer is not known, never refused, and is read until it is", async () => {
    const f = fleet({ silent: true, shows: [null, { state: "landing" }] });
    const p = panel();
    await p.press();
    expect(p.banner()).toContain("Not known whether it was handed");
    expect(p.banner()).not.toContain("Refused");
    await p.press();
    expect(f.calls.filter((c) => c === "land queue t1").length).toBe(1);
    await p.later();
    expect(p.banner()).toContain("Landing:");
  });

  const queued = (f: { calls: string[] }) =>
    f.calls.filter((c) => c === "land queue t1").length;

  it("a Task sent back after it landed, or landed after a refusal, sheds the old words", async () => {
    const f = fleet({ shows: [{ state: "landed" }] });
    const p = panel();
    await p.press();
    p.task.status = "done";
    expect(p.banner()).toContain("Merged.");
    p.task.status = "review";
    p.task.accepted = "accepted again";
    expect(p.banner()).toBe("");
    await p.press();
    expect(queued(f)).toBe(2);

    land.resetLandPresses();
    fleet({ refusal: "it clashes" });
    const q = panel();
    await q.press();
    expect(q.banner()).toContain("Refused:");
    q.task.status = "done";
    expect(q.banner()).toBe("");
  });

  it("a landing pressed elsewhere, or before a reload, is seen by the view's own look", async () => {
    const f = fleet({ shows: [{ state: "landing" }, { state: "landed" }] });
    const p = panel();
    p.draw();
    await p.later();
    expect(p.banner()).toContain("Landing:");
    await p.press();
    expect(queued(f)).toBe(0);
    await p.later();
    expect(p.banner()).toContain("Merged.");
  });

  it("a run called stopped is still looked at", async () => {
    fleet({
      shows: [{ state: "landing", runner_died: true }, { state: "landing" }],
    });
    const p = panel();
    await p.press();
    expect(p.banner()).toContain("The landing run stopped.");
    await p.later();
    expect(p.banner()).toContain("Landing: it is being checked and merged.");
  });

  it("a run that could not be started does not say it waits", async () => {
    const f = fleet({
      refusal: "queued t1, but no landing run could be started",
    });
    const p = panel();
    await p.press();
    await p.later();
    expect(p.banner()).toContain("Not landing:");
    expect(p.banner()).not.toContain("waits");
    await p.press();
    expect(queued(f)).toBe(2);
  });

  it("a read or a send that is never answered is given up after its limit", async () => {
    const f = fleet({ hang: "show", shows: [{ state: "landed" }] });
    const p = panel();
    p.draw();
    p.look(1000);
    p.look(10_000);
    expect(f.calls.length).toBe(1);
    p.look(land.LAND_LOST_MS);
    await Bun.sleep(5);
    expect(p.banner()).toContain("Merged.");

    land.resetLandPresses();
    fleet({ hang: "queue", shows: [{ state: "landing" }] });
    const q = panel();
    await q.click();
    await q.click(); // the send hangs
    expect(q.banner()).toContain("Handing it to the landing queue");
    q.look(land.LAND_LOST_MS + 1000);
    await Bun.sleep(5);
    expect(q.banner()).toContain("Landing: it is being checked and merged.");
  });

  it("a refusal keeps its reason over the looks that follow", async () => {
    fleet({ refusal: "it clashes with t9", shows: [{ state: "none" }] });
    const p = panel();
    await p.press();
    await p.later();
    expect(p.banner()).toContain("Refused: it clashes with t9");
  });

  it("a press that takes up a dead run says no end, and Merged is said when it comes", async () => {
    fleet({
      shows: [{ state: "landing", runner_died: true }, { state: "landed" }],
    });
    const p = panel();
    await p.press();
    expect(p.reloaded()).toBe(0); // no notice, no end
    await p.later();
    expect(p.banner()).toContain("Merged.");
    expect(p.reloaded()).toBe(1);
  });
});
