// Task P30.SS2.SH2.T1: a Commander's name in the Mailbox stands whole, and a marked snippet of the Clipboard shows its Edit and
// Delete without the pointer over it.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type RecordedElement,
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const mailbox = await load("mailbox.js");
const clipboard = await load("clipboard.js");
const theme = {
  foreground: "#ffffff",
  muted: "#aaaaaa",
  dim: "#777777",
  accent: "#4488ff",
  accent_foreground: "#ffffff",
  border: "#333333",
  surface: "#222222",
  raised: "#282828",
  hover: "#333333",
  input: "#444444",
  background: "#111111",
};
/** Every element drawn, outermost first. */
const all = (e: unknown): RecordedElement[] => {
  if (Array.isArray(e)) return e.flatMap(all);
  const ops = (e as RecordedElement | null)?.__ops;
  if (!ops) return [];
  return [
    e as RecordedElement,
    ...ops.flatMap(([, args]) => args.flatMap(all)),
  ];
};
const arg = (e: RecordedElement, op: string) =>
  e.__ops.find(([name]) => name === op)?.[1][0];

describe("a row says what it is about", () => {
  beforeAll(() => {
    resetSharedStore();
    setRecordElements(true);
  });
  afterAll(() => {
    setRecordElements(false);
    resetSharedStore();
  });

  it("the Mailbox gives a Commander's name the room of its letters", () => {
    const from = "cmd-p30.ss2.sh10.t12";
    const proj = { slug: "local:Shop", name: "Shop", fleet: "local" };
    const saved = {
      items: [
        {
          id: "local:Shop:r1",
          slug: proj.slug,
          proj: { ...proj, local: true, agents: [], tasks: [] },
          kind: "ask",
          from,
          text: "May I?",
          ts: "2026-12-28T10:00:00.000Z",
        },
      ],
      doneIds: new Set(),
      snooze: {},
    };
    sharedStore.set(
      mailbox.MAILBOX_SAVED_KEY,
      mailbox.compactMailbox(saved, new Date()),
    );
    const root = mailbox.mailboxView({ navMark: (e: unknown) => e }, theme, {
      spawn: () => ({ is_done: () => false }),
      notify: () => {},
    });
    const cell = all(root).find((e) =>
      e.__ops.some(([op, args]) => op === "child" && args[0] === from),
    );
    expect(cell).toBeDefined();
    // A letter of this size is about 7.2 wide.
    expect(Number(arg(cell as RecordedElement, "w"))).toBeGreaterThan(
      from.length * 7.2,
    );
  });

  it("the Mailbox's 'All open' counts the waiting decisions, as 'Needs you' does", () => {
    // The saved list of the test above holds one question.
    sharedStore.set("mp.decisions", { n: 3 });
    const root = mailbox.mailboxView({ navMark: (e: unknown) => e }, theme, {
      spawn: () => ({ is_done: () => false }),
      notify: () => {},
    });
    const chip = (id: string) =>
      all(all(root).find((e) => arg(e, "id") === id)).map((e) =>
        arg(e, "child"),
      );
    expect(chip("mp-mb-f-needs")).toContain("4");
    expect(chip("mp-mb-f-open")).toContain("4");
    sharedStore.delete("mp.decisions");
  });

  it("the marked snippet shows its pencil and cross, and no other does", () => {
    const clip = (id: string) => ({ id, title: id, text: id, kind: "note" });
    const ws = {
      clips: [clip("c1"), clip("c2")],
      contentW: () => 1200,
      navMark: (e: unknown) => e,
      navSelKey: () => "clip:c1",
    };
    const ids = all(clipboard.clipboardView(ws, theme, () => {})).map((e) =>
      arg(e, "id"),
    );
    expect(ids).toContain("mp-clip-edit-c1");
    expect(ids).toContain("mp-clip-rm-c1");
    expect(ids).not.toContain("mp-clip-edit-c2");
  });
});
