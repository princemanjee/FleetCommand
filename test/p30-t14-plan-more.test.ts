// P30.SS2.SH1.T14: "more" under a column of the plan's board. While a draw must be short (the window opening, a draw the
// runtime cut off) a column has two cards, and a "1 more" button stood under one of three for those seconds only. A press
// did nothing, as the two cards are the limit whatever was pressed; and the window check found it in one run and not in
// the next.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { childrenOf, idOf, opsOf } from "../src/screen-check-host.ts";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const mod = (f: string) => import(pathToFileURL(joinPath(p, dir, f)).href);
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
let planview: Any;
let lib: Any;
const host: Any = {};
const cx: Any = {
  notify() {},
  timer: { after() {} },
  spawn: (f: Any) => f(cx),
};
const plan: Any = {
  slug: "local:Small",
  name: "Small",
  path: "/s",
  planItems: [
    {
      id: "P1",
      level: "epic",
      parent: null,
      title: "A Planet.",
      status: "backlog",
    },
    ...[1, 2, 3].map((n) => ({
      id: `P1.SS1.SH1.T${n}`,
      level: "task",
      parent: "P1",
      title: `Card ${n}.`,
      status: "backlog",
    })),
  ],
};

const all = (x: unknown): unknown[] => [x, ...childrenOf(x).flatMap(all)];
const draw = (short: boolean) => {
  host.shortDraw = short;
  return all(planview.planTab(host, {}, plan, cx));
};
const texts = (els: unknown[]) =>
  els.flatMap((e) =>
    opsOf(e).flatMap(([n, a]) =>
      n === "child" && typeof a[0] === "string" ? [a[0]] : [],
    ),
  );

let restore = () => {};

beforeAll(async () => {
  restore = keepModState();
  resetSharedStore();
  setRecordElements(true);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no answer" }));
  lib = await mod("lib.js");
  planview = await mod("planview.js");
  lib.setLiveState({ phase: "off", error: null });
  planview.planTab(host, {}, plan, cx);
  for (let i = 0; i < 500 && !host.planStates["local:Small"].model; i++)
    await new Promise((r) => setTimeout(r, 2));
});
afterAll(() => {
  setRecordElements(false);
  restore();
});

describe('"more" under a column of the board', () => {
  it("is no button while the draw is short, and says the rest is coming", () => {
    const els = draw(true);
    expect(els.map(idOf)).not.toContain("mp-plan-more-backlog");
    expect(texts(els)).toContain("1 more, drawn in a moment");
  });
  it("is not there once all the cards are drawn", () => {
    const els = draw(false);
    expect(els.map(idOf)).not.toContain("mp-plan-more-backlog");
    expect(texts(els)).not.toContain("1 more, drawn in a moment");
  });
  it("is a button where the column holds more than a full draw has", () => {
    host.planStates["local:Small"].cards = { backlog: 2 };
    expect(draw(false).map(idOf)).toContain("mp-plan-more-backlog");
    host.planStates["local:Small"].cards = undefined;
  });
});
