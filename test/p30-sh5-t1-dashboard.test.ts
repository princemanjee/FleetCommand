// Task P30.SS2.SH5.T1: the Dashboard's list "Finished, not looked at": the Tasks whose plan carries the mark of
// src/unhandled-work.ts, the longest wait first, each once, and gone the moment the Task is accepted or done.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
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
      "Reported blocked · #T2 Refit",
      "Did not get a chat line · #T2 Refit",
      "Reported done · #T1 Paint",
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
