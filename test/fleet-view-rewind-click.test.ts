// Task P21.SS3.SH1.T2: the Chat tab drawn with the window's own code (recorded elements): a message row has its
// menu, the menu lists Fork from here, Rewind to here and Rewind to here with the Berth, and clicking Rewind to
// here twice (the second click confirms) runs `fleetctl rewind <task> --repo <root> --to <the message's time>`.
import { afterAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type RecordedElement,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const modUrl = (file: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href;
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const taskpanel: any = await import(modUrl("taskpanel.js"));

afterAll(() => setRecordElements(false));

const TS = "2026-12-19T10:15:00.000Z";
const theme = new Proxy({}, { get: () => "#777777" });
const opsOf = (e: unknown) => (e as RecordedElement | null)?.__ops ?? [];

/** Every recorded element reachable from `root`, through children and any element given as an argument (a Popover's trigger and content). */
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
const idOf = (e: unknown) =>
  opsOf(e).find(([n]) => n === "id")?.[1][0] as string | undefined;
const byId = (tree: unknown, id: string) =>
  all(tree).find((e) => idOf(e) === id);
function texts(e: unknown, out: string[] = []): string[] {
  for (const [n, args] of opsOf(e))
    if (n === "child" || n === "children")
      for (const a of [args[0]].flat())
        if (typeof a === "string") out.push(a);
        else texts(a, out);
  return out;
}
const click = async (e: unknown, cx: object) => {
  const fn = opsOf(e).find(([n]) => n === "on_click")?.[1][0] as (
    ev: unknown,
    cx: object,
  ) => unknown;
  await fn({}, cx);
};

describe("Chat tab drawn: the message menu forks and rewinds (P21.SS3.SH1.T2)", () => {
  it("opens on a message and runs fleetctl rewind on the second click", async () => {
    setRecordElements(true);
    const calls: string[][] = [];
    setExecHandler(
      async (_cmd, args) => {
        calls.push(args ?? []);
        return { code: 0, stdout: "rewound P1.T2 to message a-1", stderr: "" };
      },
      { raw: true },
    );
    const task = {
      id: "P1.T2",
      title: "Test task",
      status: "doing",
      worktree: { branch: "fleet/cmd/P1.T2" },
      agent: "cmd",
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
      spawn: (f: (cx: object) => Promise<unknown>) => {
        const p = f(cx);
        spawned.push(p);
        return p;
      },
    };
    const host: Record<string, unknown> = {
      tpProject: project,
      tpTabs: { "dock/P1.T2": "chat" },
      tpEvents: [
        {
          ts: TS,
          from: "ty",
          to: "cmd",
          text: "Remember BETA",
          type: "message",
          task: "P1.T2",
        },
      ],
      reload: () => {},
    };
    const draw = () =>
      taskpanel.taskPanel(host, theme, { slug: "dock", id: "P1.T2" });

    // The message row carries the menu's button.
    expect(byId(draw(), "mp-tp-msg-more-0")).toBeDefined();

    // Opened, it lists the three actions.
    host.tpMenu = "dock/P1.T2:msg0";
    let tree = draw();
    const labels = ["fork", "rewind", "rewind-berth"].map((k) =>
      texts(byId(tree, `mp-tp-msg0-${k}`)).join(" "),
    );
    expect(labels).toEqual([
      "Fork from here",
      "Rewind to here",
      "Rewind to here, Berth too",
    ]);

    // First click asks; nothing runs.
    await click(byId(tree, "mp-tp-msg0-rewind"), cx);
    expect(calls.length).toBe(0);
    tree = draw();
    expect(texts(byId(tree, "mp-tp-msg0-rewind")).join(" ")).toContain(
      "Click again",
    );
    // Second click runs fleetctl rewind with the message's time.
    await click(byId(tree, "mp-tp-msg0-rewind"), cx);
    await Promise.all(spawned);
    const rewind = calls.find((a) => a.includes("rewind"));
    expect(rewind).toBeDefined();
    const at = (rewind as string[]).indexOf("rewind");
    expect((rewind as string[]).slice(at)).toEqual([
      "rewind",
      "P1.T2",
      "--repo",
      "/w/dock",
      "--to",
      TS,
    ]);

    // Fork from here runs at once (no confirm) with --at.
    host.tpMenu = "dock/P1.T2:msg0";
    await click(byId(draw(), "mp-tp-msg0-fork"), cx);
    await Promise.all(spawned);
    const fork = calls.find((a) => a.includes("fork")) as string[];
    expect(fork.slice(fork.indexOf("fork"))).toEqual([
      "fork",
      "P1.T2",
      "--repo",
      "/w/dock",
      "--at",
      TS,
    ]);
  });
});
