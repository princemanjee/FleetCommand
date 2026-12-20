// Task P10.SS1.SH1.T176, the supervisor's message 0001: the owner, 19 Dec 16:21, "mailbox is not working". The PC's
// Mailbox page stayed on its loading placeholder: its load reads every project through fleetctl, which stalls on the
// busy PC. Now each load that worked is kept in the shared store and a window just started draws it at once, marked
// "as of", until a load works again. Its conversations come from the chat-only file (fleet-view-t176-chat-file).
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { allText } from "../src/screen-check-host.ts";
import {
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
let mb: Any;
beforeAll(async () => {
  mb = await import(
    pathToFileURL(
      joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "mailbox.js"),
    ).href
  );
});
afterEach(() => {
  setRecordElements(false);
  resetSharedStore();
});

const PROJ = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  fleet: "local",
  local: true,
  agents: [{ name: "first-mate", role: "x" }],
  tasks: [{ id: "T1" }],
};
const item = (i: number, o: Record<string, unknown> = {}) => ({
  id: `local:FleetCommand:r${i}`,
  legacy: `local:FleetCommand:r${i}`,
  slug: "local:FleetCommand",
  proj: PROJ,
  kind: "ask",
  from: "first-mate",
  text: `question ${i}?`,
  ts: `2026-12-19T16:${String(i % 60).padStart(2, "0")}:00.000Z`,
  auto: false,
  ...o,
});
const T = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#777",
  accent: "#48f",
  accent_foreground: "#fff",
  border: "#333",
  surface: "#222",
  raised: "#282828",
  hover: "#333",
  input: "#444",
  background: "#111",
};
const strings = (root: unknown) => allText(root);

describe("T176: the Mailbox draws its saved list at once", () => {
  it("the saved form is small: the newest 200 items, texts cut, each project named only", () => {
    const r = {
      items: [...Array(250).keys()].map((i) =>
        item(i, { text: "y".repeat(5000) }),
      ),
      doneIds: new Set(["local:FleetCommand:r1", "gone"]),
      snooze: { "local:FleetCommand:r2": "2099-01-01T00:00:00Z" },
    };
    const c = mb.compactMailbox(r, new Date("2026-12-19T16:30:00Z"));
    expect(c.at).toBe("2026-12-19T16:30:00.000Z");
    expect(c.items).toHaveLength(200);
    expect(c.items[0].text).toHaveLength(2000);
    expect(c.items[0].proj).toEqual({
      slug: "local:FleetCommand",
      name: "FleetCommand",
      loose: false,
      fleet: "local",
      local: true,
      fleetLabel: undefined,
      fleetName: undefined,
      conversation: false,
      agents: [],
    });
    expect(c.done).toEqual(["local:FleetCommand:r1"]); // a mark for an item not kept is dropped
    expect(JSON.stringify(c).length).toBeLessThan(600 * 1024);
  });

  it("a window just started draws the saved list in its first frame, marked 'as of', with no load finished", () => {
    sharedStore.set(
      mb.MAILBOX_SAVED_KEY,
      mb.compactMailbox(
        { items: [item(1), item(2)], doneIds: new Set(), snooze: {} },
        new Date(),
      ),
    );
    const st: Any = { items: [], done: new Set(), snooze: {}, at: 0 };
    expect(mb.restoreMailbox(st)).toBe(true);
    expect(st.items.map((x: Any) => x.text)).toEqual([
      "question 1?",
      "question 2?",
    ]);
    expect(typeof st.asOf).toBe("string");
    // Once only: a later empty list (a load that worked and found nothing) is not refilled from the saved one.
    st.items = [];
    expect(mb.restoreMailbox(st)).toBe(false);
  });

  it("the page draws the saved items and the 'as of' mark while its first load is still running", () => {
    sharedStore.set(
      mb.MAILBOX_SAVED_KEY,
      mb.compactMailbox(
        { items: [item(3), item(4)], doneIds: new Set(), snooze: {} },
        new Date(),
      ),
    );
    setRecordElements(true);
    // The load never finishes here (cx.spawn does nothing), as on the busy PC.
    const cx = { spawn: () => ({ is_done: () => false }), notify: () => {} };
    const ws = { navMark: (el: unknown) => el };
    const root = mb.mailboxView(ws, T, cx);
    const s = strings(root);
    expect(s).toEqual(expect.arrayContaining(["question 3?", "question 4?"]));
    expect(s.some((x) => /^as of /.test(x))).toBe(true);
  });

  it("nothing saved: the loading placeholder, as before", () => {
    const st: Any = { items: [], done: new Set(), snooze: {}, at: 0 };
    expect(mb.restoreMailbox(st)).toBe(false);
    expect(st.items).toEqual([]);
  });
});
