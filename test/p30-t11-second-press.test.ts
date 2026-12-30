// Task P30.SS2.SH1.T11: the presses that worked only the second time in the window check. Each is made here with the page's own
// code, a second press before the page is drawn again or before the plan is read again.
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
let pe: Any;
beforeAll(async () => {
  pe = await import(
    pathToFileURL(
      join(import.meta.dir, "..", "mods", "fleet-view", "planedit.js"),
    ).href
  );
});
beforeEach(() => pe.resetEditsForTest());

describe("a second move before the plan is read again", () => {
  const CTX = { key: "local|/x", name: "x", fleet: "local", root: "/x" };
  const item = (id: string, order?: number) => ({
    id,
    level: "epic",
    parent: null,
    title: id,
    desc: "",
    ...(order === undefined ? {} : { order }),
  });
  /** The plan's own copy, in this order. */
  const plan = (...ids: string[]) => ids.map((id, i) => item(id, i + 1));
  const shown = (items: Any[]) =>
    pe
      .planView(CTX.key, items)
      .kids.get("")
      .map((x: Any) => x.id);
  const move = (items: Any[], id: string, way: string, ok = true) => {
    const was = shown(items);
    return pe.saveOrder(CTX, item(id), pe.stepMove(was, id, way), was, () =>
      Promise.resolve(ok ? { ok } : { ok, err: "no" }),
    );
  };

  test("holds while the copy has only the first one", async () => {
    // Down, then the line that is now the first one down: the order is what it was. This is "Move up" on the plan's map.
    await move(plan("A", "B"), "A", "down");
    expect(shown(plan("A", "B"))).toEqual(["B", "A"]);
    await move(plan("A", "B"), "B", "down");
    expect(shown(plan("A", "B"))).toEqual(["A", "B"]);
    // The copy is read now and has the first move only.
    expect(shown(plan("B", "A"))).toEqual(["A", "B"]);
    // And then the second.
    expect(shown(plan("A", "B"))).toEqual(["A", "B"]);
  });
  test("also with three lines, where the second goes on from the first", async () => {
    await move(plan("A", "B", "C"), "C", "up");
    await move(plan("A", "B", "C"), "C", "up");
    expect(shown(plan("A", "C", "B"))).toEqual(["C", "A", "B"]);
  });
  test("an order that is none of ours is the plan's, as before", async () => {
    await move(plan("A", "B", "C"), "C", "up");
    await move(plan("A", "B", "C"), "C", "up");
    expect(shown(plan("B", "A", "C"))).toEqual(["B", "A", "C"]);
    expect(shown(plan("A", "C", "B"))).toEqual(["A", "C", "B"]);
  });
  test("a second priority holds while the copy has only the first", async () => {
    const at = (priority: string) => [{ ...item("A", 1), priority }];
    const now = (copy: string) =>
      pe.planView(CTX.key, at(copy)).byId.get("A").priority;
    const set = (priority: string) =>
      pe.saveFields(CTX, at("normal")[0], { priority }, () =>
        Promise.resolve({ ok: true }),
      );
    await set("high");
    await set("urgent");
    expect(now("high")).toBe("urgent");
    expect(now("low")).toBe("low");
    // Changed and changed back.
    pe.resetEditsForTest();
    await set("high");
    await set("normal");
    expect([now("normal"), now("high"), now("normal")]).toEqual([
      "normal",
      "normal",
      "normal",
    ]);
  });
  test("a second one that is refused leaves the first", async () => {
    await move(plan("A", "B"), "A", "down");
    await move(plan("A", "B"), "A", "up", false);
    expect(shown(plan("A", "B"))).toEqual(["B", "A"]);
    expect(shown(plan("B", "A"))).toEqual(["B", "A"]);
  });
});

describe("a second press before the page is drawn again", () => {
  let said: Any;
  beforeAll(async () => {
    const run = Bun.spawn(
      ["bun", join(import.meta.dir, "p30-t11-second-press-child.ts")],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [out, err] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    const line = out.trim().split("\n").at(-1) ?? "";
    if (!line.startsWith("{")) throw new Error(`${out}\n${err}`);
    said = JSON.parse(line);
  }, 60000);

  test("one press at a time does what it says", () => {
    expect(said.slow).toEqual({
      first: said.name,
      all: null,
      again: said.name,
    });
  });
  test('"Show all" under "Ready" stands there only while no tab is chosen', () => {
    expect(said.ready).toEqual({ none: true, chosen: false, back: true });
  });
  test("a project right after All projects is shown", () => {
    expect(said.fast).toBe(said.name);
  });
  test("a tab right after another one is chosen", () => {
    expect(said.tabbed).toBe(true);
  });
  test("the Projects icon, pressed as it was drawn on another page, does not fold the side list", () => {
    expect(said.rail).toEqual({ drawnLit: false, folded: false });
  });
});
