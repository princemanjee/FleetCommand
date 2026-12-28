// Task P30.SS2.SH2.T1: a panel that slides open or shut reaches its end. Each step is a timer, and Herdr drops the waiting ones
// when the look is changed: the chat then stood at the width of its second step, half of it out of sight.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resetSharedStore, runCalls, sharedStore } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const bar: Mod = await import(
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "toolbar.js"))
    .href
);

/** Timers that run only when told to, in the order of their time; `lose()` drops the waiting ones, as a reload does. */
const clock = () => {
  let waiting: { at: number; fn: () => void }[] = [];
  let now = 0;
  return {
    cx: {
      notify: () => {},
      timer: {
        after: (ms: number, fn: () => void) => {
          waiting.push({ at: now + ms, fn });
        },
      },
    },
    lose: () => {
      waiting = [];
    },
    run: (ms: number) => {
      const end = now + ms;
      for (;;) {
        waiting.sort((a, b) => a.at - b.at);
        const next = waiting[0];
        if (!next || next.at > end) break;
        waiting.shift();
        now = next.at;
        next.fn();
      }
      now = end;
    },
  };
};
const widths = (id: string) =>
  runCalls.flatMap((c) => {
    const a = c.args as { id?: string; px?: number } | undefined;
    return c.name === "layout.resize" && a?.id === id ? [a.px] : [];
  });
const reset = () => {
  bar.endSlide?.(bar.LEFT.id);
  bar.endSlide?.(bar.RIGHT.id);
  resetSharedStore();
  runCalls.length = 0;
};

describe("a panel's slide", () => {
  beforeEach(reset);
  afterAll(reset);

  it("runs to its full width in steps", () => {
    const { cx, run } = clock();
    sharedStore.set(bar.RIGHT.key, true);
    bar.togglePanel(bar.RIGHT, cx);
    run(1000);
    const w = widths(bar.RIGHT.id);
    expect(w.length).toBeGreaterThan(5);
    expect(w.at(-1)).toBe(bar.RIGHT.open);
    expect(bar.isCollapsed(bar.RIGHT)).toBe(false);
  });

  it("reaches its end though the steps after the second are lost", () => {
    const { cx, run, lose } = clock();
    sharedStore.set(bar.RIGHT.key, true);
    bar.togglePanel(bar.RIGHT, cx);
    run(40);
    expect(widths(bar.RIGHT.id)).toEqual([147, 216]);
    lose();
    // The header is drawn after the reload, by its own function.
    const header = Object.create(bar.Header.prototype);
    header.fit(cx, 40);
    run(1000);
    expect(widths(bar.RIGHT.id).at(-1)).toBe(bar.RIGHT.open);
    expect(bar.isCollapsed(bar.RIGHT)).toBe(false);
  });

  it("is ended by a newer one, which then goes the other way", () => {
    const { cx, run } = clock();
    sharedStore.set(bar.LEFT.key, true);
    bar.togglePanel(bar.LEFT, cx); // opens
    run(60);
    bar.togglePanel(bar.LEFT, cx); // pressed again before it is open: it folds
    run(1000);
    expect(widths(bar.LEFT.id).at(-1)).toBe(bar.LEFT.rail);
    expect(bar.isCollapsed(bar.LEFT)).toBe(true);
  });

  it("moves nothing after the panels were set outright", () => {
    const { cx, run } = clock();
    sharedStore.set(bar.LEFT.key, false);
    bar.togglePanel(bar.LEFT, cx); // folds
    run(40);
    bar.forceMode("projects"); // the side list stands open there
    run(1000);
    expect(widths(bar.LEFT.id).at(-1)).toBe(bar.LEFT.open);
    expect(bar.isCollapsed(bar.LEFT)).toBe(false);
  });
});
