// Task P31.SS1.SH1.T34: a click on the ticket number in a chat line's head opens that ticket in the ticket's own
// project (a Task in the Tasks page with its panel, a Station or Ship in the Plan), and nothing else; a number that
// no plan here has is said so in one line. The projects and numbers here are made up.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { walk } from "../src/screen-check-host.ts";
import {
  keepModState,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const { Chat } = await load("chat.js");
const { shared, setShared } = await import("herdr" as string);
const putBack = keepModState();
afterAll(() => putBack());

beforeEach(() => {
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  for (const k of ["mp.taskPanel", "mp.view", "mp.center", "mp.planCmd"])
    setShared(k, null);
  setShared("mp.chatFull", false);
});

const item = (id: string, level: string) => ({ id, level, title: id });
const alpha = {
  name: "alpha",
  slug: "alpha",
  fleet: "local",
  planItems: [
    item("P1.SS1", "feature"),
    item("P1.SS1.SH1", "sprint"),
    item("P1.SS1.SH1.T1", "task"),
    item("P1.SS1.SH1.T1.W1", "item"),
  ],
};
const beta = {
  name: "beta",
  slug: "beta",
  fleet: "local",
  planItems: [item("P2.SS1.SH1.T7", "task")],
};

// The line was written in `alpha`. `whole` is what reading a plan whole gives, by project.
function panel(whole: Any = {}) {
  const c: Any = Object.create(Chat.prototype);
  Object.assign(c, { project: alpha, eventsSlug: "alpha", picNote: null });
  c.ticketProjects = async () => [beta, alpha];
  c.ticketPlan = async (x: Any) => whole[x.slug] ?? null;
  const spawned: Promise<unknown>[] = [];
  const stopped: string[] = [];
  const cx: Any = {
    notify() {},
    stop_propagation: () => stopped.push("stop"),
    spawn: (f: Any) => spawned.push(f(cx)),
  };
  return { c, cx, spawned, stopped };
}

function chip(c: Any, e: Any) {
  setRecordElements(true);
  try {
    return c.ticketChip(new Proxy({}, { get: () => "#888" }), "mp-c-t-0", e);
  } finally {
    setRecordElements(false);
  }
}
const op = (el: Any, name: string) =>
  (el.__ops as [string, Any[]][]).find(([n]) => n === name)?.[1];

async function press(task: string, made = panel()) {
  op(chip(made.c, { task, src: "alpha" }), "on_click")?.[0]({}, made.cx);
  await Promise.all(made.spawned);
  return made;
}

describe("the ticket number in a line's head", () => {
  it("shows the hand pointer, and neither press nor click reaches the line", async () => {
    const { c, cx, spawned, stopped } = panel();
    const el = chip(c, { task: "P1.SS1.SH1.T1" });
    expect(op(el, "cursor_pointer")).toBeDefined();
    op(el, "on_mouse_down")?.[1]({}, cx);
    op(el, "on_click")?.[0]({}, cx);
    expect(stopped).toEqual(["stop", "stop"]);
    await Promise.all(spawned);
  });

  it("is what a line's head draws, in the column and in the full-width chat", () => {
    const e = {
      id: "m1",
      type: "message",
      from: "director",
      to: "all",
      text: "made up",
      task: "P1.SS1.SH1.T1",
      ts: "2026-12-30T18:33:00.000Z",
    };
    for (const fullOn of [false, true]) {
      const { c } = panel();
      Object.assign(c, {
        project: { ...alpha, agents: [] },
        events: [e],
        sent: [],
        w: 380,
        fullOn,
      });
      setRecordElements(true);
      try {
        const all = walk(c.item({}, e, 0, null, [e])) as Any[];
        const number = all.find((el) =>
          el.__ops.some(
            ([n, a]: [string, Any[]]) => n === "id" && a[0] === "mp-c-task-0",
          ),
        );
        expect(op(number, "on_click")).toBeDefined();
        expect(op(number, "child")?.[0]).toBe("#P1.SS1.SH1.T1");
      } finally {
        setRecordElements(false);
      }
    }
  });

  it("a Task opens its project's Tasks page with the panel on it", async () => {
    const { c } = await press("P1.SS1.SH1.T1");
    expect(shared("mp.view")).toMatchObject({ slug: "alpha", tab: "tasks" });
    expect(shared("mp.taskPanel")).toMatchObject({
      slug: "alpha",
      id: "P1.SS1.SH1.T1",
    });
    expect(shared("mp.center")).toBe("mp-view");
    expect(c.picNote).toBeNull();
    expect(c.replyTo).toBeUndefined();
  });

  it("a ticket of another project opens in that project", async () => {
    await press("P2.SS1.SH1.T7");
    expect(shared("mp.view")).toMatchObject({ slug: "beta", tab: "tasks" });
    expect(shared("mp.taskPanel")).toMatchObject({ slug: "beta" });
  });

  it("a Ship or a Station opens in its project's Plan", async () => {
    for (const id of ["P1.SS1.SH1", "P1.SS1"]) {
      setShared("mp.taskPanel", { slug: "alpha", id: "old" });
      await press(id);
      expect(shared("mp.view")).toMatchObject({ slug: "alpha", tab: "plan" });
      expect(shared("mp.planCmd")).toMatchObject({ id });
      expect(shared("mp.taskPanel")).toBeNull();
    }
  });

  it("the full-width chat gives way to the page", async () => {
    setShared("mp.chatFull", true);
    await press("P1.SS1.SH1.T1");
    expect(shared("mp.chatFull")).toBe(false);
  });

  it("reads a plan whole before calling a ticket of it unknown", async () => {
    await press(
      "P2.SS1.SH1.T3",
      panel({ beta: [item("P2.SS1.SH1.T3", "task")] }),
    );
    expect(shared("mp.taskPanel")).toMatchObject({ slug: "beta" });
  });

  it("says in one line that a number of no Ship, Station or Task was not found", async () => {
    for (const id of ["P9.SS9.SH9.T9", "P1.SS1.SH1.T1.W1"]) {
      setShared("mp.chatFull", true);
      const { c } = await press(id);
      expect(c.picNote).toBe(`Ticket #${id} was not found in any plan here.`);
      expect(shared("mp.view")).toBeNull();
      expect(shared("mp.taskPanel")).toBeNull();
      expect(shared("mp.chatFull")).toBe(true);
    }
  });
});
