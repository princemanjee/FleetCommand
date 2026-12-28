// Task P30.SS2.SH5.T14: a Merge press on a busy computer is not stopped at 30 s and called refused. On a Mac the
// press runs fleetctl through herdr-core; the app's own `hc()` stops at 30 s, so a longer call starts the `hc`
// program with the caller's limit. A press stopped all the same says it is not known, with the Task's state now.
// A made-up fleet: the fleetctl here is a stand-in that "answers after N seconds" against the limit it was given.
import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  hcByExec,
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

/** The made-up fleet: how long `berth merge` takes, and what the branch has over the default branch. */
function fleet(o: { mergeSecs: number }) {
  const merges: string[][] = [];
  const state: { ahead: number | null } = { ahead: 2 };
  setExecHandler(
    async (_command, args, options?: { timeout?: number }) => {
      const a = args ?? [];
      const at = a.indexOf("berth");
      if (a[at + 1] === "diff")
        return {
          code: 0,
          stdout: JSON.stringify({ ahead: state.ahead, files: [] }),
          stderr: "",
        };
      if (a[at + 1] !== "merge") return { code: 0, stdout: "{}", stderr: "" };
      merges.push(a);
      const limit = (options?.timeout ?? 30000) / 1000;
      // The app's own hc() stops at 30 s, whatever was asked.
      const real = hcByExec.length ? limit : Math.min(limit, 30);
      if (o.mergeSecs > real)
        return { code: 124, stdout: "", stderr: "[hc] timed out: ended" };
      state.ahead = 0;
      return { code: 0, stdout: "merged fleet/cmd/t1 into main", stderr: "" };
    },
    { raw: true },
  );
  return { merges, state };
}

function panel() {
  setHomes({ home: "/Users/someone" });
  setRecordElements(true);
  lib.cacheSpacedocks([
    { slug: "dock", name: "dock", path: "/w/dock", fleet: "local" },
  ]);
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
  const host: Record<string, unknown> = {
    tpProject: project,
    reload: () => {},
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
  return { task, draw, press };
}

const NEVER = Number.POSITIVE_INFINITY;

describe("a Merge press on a busy computer (P30.SS2.SH5.T14)", () => {
  afterEach(() => {
    setRecordElements(false);
    setHomes({ home: null });
    hcThrough.length = 0;
    hcByExec.length = 0;
    lib.resetReads();
    lib.clearSpacedockCache();
  });

  it("a fleetctl that answers after 45 s merges: the press is given its 90 s", async () => {
    const f = fleet({ mergeSecs: 45 });
    const p = panel();
    await p.press();
    expect(f.merges.length).toBe(1);
    expect(hcByExec).toContain(95000);
    expect(byId(p.draw(), "mp-tp-unknown")).toBeUndefined();
    expect(said(p.draw())).not.toContain("Refused");
  });

  it("a call of 30 s or less still goes through the app's hc()", async () => {
    fleet({ mergeSecs: 1 });
    setHomes({ home: "/Users/someone" });
    await lib.coreExec("fleetctl", ["x"], { timeout: 30000 });
    expect(hcByExec).toEqual([]);
    expect(hcThrough.length).toBe(1);
  });

  it("one that never answers: not known, with the Task's state, never Refused", async () => {
    const f = fleet({ mergeSecs: NEVER });
    const p = panel();
    await p.press();
    const note = said(byId(p.draw(), "mp-tp-unknown"));
    expect(note).toContain("Not known whether the merge went through");
    expect(note).toContain("not begun");
    expect(said(p.draw())).not.toContain("Refused");
    expect(f.merges.length).toBe(1);
  });

  it("stopped after the branch moved: landing, and a further press starts no second merge", async () => {
    const f = fleet({ mergeSecs: NEVER });
    f.state.ahead = 0;
    const p = panel();
    await p.press();
    expect(said(byId(p.draw(), "mp-tp-unknown"))).toContain("landing");
    await p.press();
    expect(f.merges.length).toBe(1);
  });

  it("marked done: merged", async () => {
    fleet({ mergeSecs: NEVER });
    const p = panel();
    await p.press();
    p.task.status = "done";
    expect(said(byId(p.draw(), "mp-tp-unknown"))).toContain("merged.");
  });

  it("when the state cannot be read, the next press reads it and merges nothing", async () => {
    const f = fleet({ mergeSecs: NEVER });
    const p = panel();
    f.state.ahead = null;
    await p.press();
    expect(said(byId(p.draw(), "mp-tp-unknown"))).toContain(
      "could not be read",
    );
    f.state.ahead = 0;
    lib.resetReads(); // the panel's 4 s of kept answers have passed
    await p.press();
    expect(f.merges.length).toBe(1);
    expect(said(byId(p.draw(), "mp-tp-unknown"))).toContain("landing");
  });
});
