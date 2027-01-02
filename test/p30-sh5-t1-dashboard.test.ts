// Task P30.SS2.SH5.T1: the Dashboard's list "Finished, not looked at": the Tasks whose plan carries the mark of
// src/unhandled-work.ts, the longest wait first, each once, and gone the moment the Task is accepted or done.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { forgetLive } from "./fake-live-store.ts";
import * as mock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib = await load("lib.js");
const tasks = await load("tasksview.js");

// The recorded calls of an element the page built.
const op = (el: Mod, name: string) =>
  el.__ops.find(([n]: [string]) => n === name)?.[1][0];
const kids = (el: Mod): Mod[] =>
  (el?.__ops ?? []).flatMap(([n, a]: [string, Mod[]]) =>
    n === "child" || n === "children" ? a.flat() : [],
  );
const find = (el: Mod, id: RegExp): Mod[] =>
  el?.__ops && id.test(String(op(el, "id") ?? ""))
    ? [el]
    : kids(el).flatMap((c) => find(c, id));
const texts = (el: Mod): string[] =>
  typeof el === "string" ? [el] : kids(el).flatMap(texts);
const dash: Mod = await import(
  pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "dashboard.js"),
  ).href
);

const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const mark = (kind: string, min: number, id = `${kind}${min}`) => ({
  kind,
  id,
  at: at(min),
});
const PLAN: Mod[] = [
  { id: "T1", title: "Paint", status: "review", unhandled: [mark("done", 5)] },
  {
    id: "T2",
    title: "Refit",
    status: "blocked",
    unhandled: [mark("blocked", 90), mark("message", 40)],
  },
  { id: "T3", title: "Chart", status: "doing" },
  {
    id: "T4",
    title: "Taken",
    status: "review",
    accepted: { by: "x", at: at(1) },
    unhandled: [mark("done", 200)],
  },
  { id: "T5", title: "Over", status: "done", unhandled: [mark("done", 300)] },
].map((x) => ({ level: "task", ...x }));
const project = (tasks: Mod[], fleet = "local") => ({
  slug: `${fleet}:Demo`,
  name: "Demo",
  fleet,
  path: "/d",
  agents: [],
  tasks,
  planItems: tasks,
});
const unseen = (P: Mod[]) => dash.dashboardRows(P, [], new Set(), []).unseen;

describe("Finished, not looked at", () => {
  it("lists each Task with what it said and since when, the longest wait first", () => {
    const rows = unseen([project(PLAN)]);
    expect(rows.map((r: Mod) => r.text)).toEqual([
      "Blocked · #T2 Refit",
      "Missed a chat line · #T2 Refit",
      "Done · #T1 Paint",
    ]);
    // The age beside a row is counted from the report.
    expect(rows[2].ts).toBe(PLAN[0].unhandled[0].at);
    expect(new Set(rows.map((r: Mod) => r.key)).size).toBe(3);
    expect(dash.groupCount("unseen", rows)).toBe("3");
  });

  it("lists a Task once when two machines hold its project", () => {
    const rows = unseen([
      project(PLAN),
      project(structuredClone(PLAN), "other"),
    ]);
    expect(rows).toHaveLength(3);
  });

  it("is quick over a fleet of 6000 Tasks", () => {
    const many = Array.from({ length: 6000 }, (_, i) => ({
      level: "task",
      id: `T${i}`,
      title: `Work ${i}`,
      status: i % 20 === 0 ? "review" : "done",
      ...(i % 20 === 0 ? { unhandled: [mark("done", i + 1)] } : {}),
    }));
    const P = [project(many)];
    expect(unseen(P)).toHaveLength(300);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) unseen(P);
    expect((performance.now() - t0) / 20).toBeLessThan(20);
  });
});

// Task P32.SS1.SH2.T49: a press on the Blocked tile lists the Tasks it counts, by project, each with its reason.
describe("a press on the Blocked tile", () => {
  it("lists as many rows as the tile says, by project, each with its reason", async () => {
    const restore = mock.keepModState();
    try {
      mock.resetSharedStore();
      forgetLive(lib, mock.sharedStore);
      dash.forgetDash();
      mock.sharedStore.set("mp.view", { kind: "dashboard" });
      lib.setLiveWho({ here: "mac", home: "mac" });
      lib.setLiveState({ phase: "live", error: null });
      const live = lib.liveValues();
      const plans: [string, [string, string, string?][]][] = [
        [
          "Alpha",
          [
            ["T1", "blocked", "after T2"],
            ["T2", "todo"],
          ],
        ],
        [
          "Beta",
          [
            ["T3", "blocked", "owner dns: add the record"],
            ["T4", "blocked"],
          ],
        ],
        ["Gamma", [["T5", "blocked", "The key has not arrived"]]],
      ];
      for (const [name, items] of plans) {
        live.set("spacedocks", `mac.${name}.listing`, {
          name,
          path: `/w/${name}`,
        });
        for (const [id, status, why] of items)
          live.set("tasks", `mac.${name}.${id}`, {
            id,
            level: "task",
            title: `Job ${id}`,
            status,
            ...(why ? { blocked_reason: why } : {}),
          });
      }
      mock.setRecordElements(true);
      const cx: Mod = {
        notify() {},
        sleep: () => Bun.sleep(1),
        spawn: (f: Mod) =>
          void Promise.resolve(f(cx)).catch(() => {
            /* a read that fails leaves its tile unread */
          }),
        timer: {
          after: (ms: number, f: Mod) => {
            if (ms <= 100) setTimeout(() => f(cx), ms);
          },
          every: () => ({ cancel() {} }),
        },
      };
      const t = new Proxy({}, { get: () => "#000000" });
      const ws = { contentW: () => 1400 };
      let tile: Mod;
      for (let i = 0; i < 200 && !texts(tile).includes("4"); i++) {
        tile = find(dash.dashboardView(ws, t, cx), /^mp-dk-t2$/)[0];
        await Bun.sleep(10);
      }
      expect(texts(tile).slice(0, 2)).toEqual(["Blocked", "4"]);
      op(tile, "on_click")(null, cx);
      expect(mock.sharedStore.get("mp.view")).toEqual({
        kind: "tasks-page",
        only: "blocked",
      });
      const page = tasks.tasksView(ws, t, cx);
      expect(find(page, /^mp-tasks-blocked-.*:T\d$/)).toHaveLength(4);
      expect(texts(page).join(" | ")).toContain(
        [
          "Beta · 2",
          "T3",
          "Job T3",
          "Waits for the owner to do something (dns): add the record",
          "T4",
          "Job T4",
          "No reason was given",
          "Alpha · 1",
          "T1",
          "Job T1",
          "Waits for T2 to be finished",
          "Gamma · 1",
          "T5",
          "Job T5",
          "The key has not arrived",
        ].join(" | "),
      );
      op(find(page, /^mp-tasks-showall$/)[0], "on_click")(null, cx);
      expect(mock.sharedStore.get("mp.view")).toEqual({ kind: "tasks-page" });

      // A Task is blocked after the Dashboard's last read: the tile and the list still count the same.
      live.set("tasks", "mac.Gamma.T6", {
        id: "T6",
        level: "task",
        title: "Job T6",
        status: "blocked",
      });
      mock.sharedStore.set("mp.view", { kind: "dashboard" });
      const after = find(dash.dashboardView(ws, t, cx), /^mp-dk-t2$/)[0];
      mock.sharedStore.set("mp.view", {
        kind: "tasks-page",
        only: "blocked",
      });
      const list = tasks.tasksView(ws, t, cx);
      expect(find(list, /^mp-tasks-blocked-.*:T\d$/)).toHaveLength(5);
      expect(texts(after).slice(0, 2)).toEqual(["Blocked", "5"]);
    } finally {
      mock.setRecordElements(false);
      dash.forgetDash();
      forgetLive(lib, mock.sharedStore);
      lib.resetReads();
      mock.resetSharedStore();
      restore();
    }
  });
});
