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

// What the Mailbox keeps is put back: on Windows the files of a group share these modules.
const box = mailbox.stateForTest();
const keptBox = {
  ...box,
  items: [...box.items],
  done: new Set(box.done),
  snooze: { ...box.snooze },
};

describe("a row says what it is about", () => {
  beforeAll(() => {
    resetSharedStore();
    setRecordElements(true);
  });
  afterAll(() => {
    for (const k of Object.keys(box)) if (!(k in keptBox)) delete box[k];
    Object.assign(box, keptBox);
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

  // Herdr ends a draw after about 50 ms. With 771 marks the page was cut off, for each item made its own set of all marks.
  describe("with 3000 marks and 1000 items", () => {
    const proj = { slug: "local:Shop", name: "Shop", fleet: "local" };
    const items = [...Array(1000).keys()].map((i) => ({
      id: `local:Shop:r${i}`,
      slug: proj.slug,
      proj: { ...proj, local: true, agents: [], tasks: [] },
      kind: "ask",
      from: "first-mate",
      text: `May I do step ${i}?`,
      ts: "2026-12-28T10:00:00.000Z",
    }));
    // The first 990 items are done; the other marks are of messages long gone.
    const marks = [...Array(3000).keys()].map((i) =>
      i < 990 ? `local:Shop:r${i}` : `local:Shop:old${i}`,
    );
    const quickest = (f: () => void) => {
      const took = [...Array(5)].map(() => {
        const t0 = performance.now();
        f();
        return performance.now() - t0;
      });
      return Math.min(...took);
    };

    it("the page counts right, under 50 ms, and makes its set of marks once", () => {
      const S = mailbox.stateForTest();
      const was = { ...S };
      Object.assign(S, {
        items,
        done: new Set(marks),
        snooze: { [items[995]?.id as string]: "2099-01-01T00:00:00Z" },
        at: Date.now(),
        filter: "needs",
        failed: false,
      });
      // The shared list holds the last 500.
      sharedStore.set("mp.mailboxDone", marks.slice(-500));
      const quiet = {
        spawn: () => ({ is_done: () => false }),
        notify: () => {},
      };
      let root: unknown;
      const draw = () => {
        root = mailbox.mailboxView(
          { navMark: (e: unknown) => e },
          theme,
          quiet,
        );
      };
      const made = mailbox.marksMade();
      const ms = quickest(draw);
      const chip = (id: string) =>
        all(all(root).find((e) => arg(e, "id") === id)).map((e) =>
          arg(e, "child"),
        );
      expect(chip("mp-mb-f-needs")).toContain("9");
      expect(chip("mp-mb-f-snoozed")).toContain("1");
      expect(chip("mp-mb-f-done")).toContain("990");
      expect(ms).toBeLessThan(50);
      expect(mailbox.marksMade() - made).toBe(1);
      // A mark that comes is seen at the next draw.
      sharedStore.set("mp.mailboxDone", [
        ...marks.slice(-499),
        items[999]?.id as string,
      ]);
      draw();
      expect(chip("mp-mb-f-done")).toContain("991");
      Object.assign(S, was);
      sharedStore.delete("mp.mailboxDone");
    });

    it("1000 open items are drawn a page at a time, and each can be reached", () => {
      const S = mailbox.stateForTest();
      const was = { ...S };
      Object.assign(S, {
        items,
        done: new Set(),
        snooze: {},
        at: Date.now(),
        filter: "open",
        failed: false,
      });
      const view = () =>
        all(
          mailbox.mailboxView({ navMark: (e: unknown) => e }, theme, {
            spawn: () => ({ is_done: () => false }),
            notify: () => {},
          }),
        );
      const texts = (els: RecordedElement[]) =>
        els.map((e) => String(arg(e, "child"))).filter(Boolean);
      const rows = (els: RecordedElement[]) =>
        texts(els).filter((x) => x.startsWith("May I do step")).length;
      const press = (els: RecordedElement[], id: string) => {
        const f = arg(
          els.find((e) => arg(e, "id") === id) as RecordedElement,
          "on_click",
        ) as (...a: unknown[]) => void;
        // A small button hands its handler the window only, or the event first.
        f({}, { notify: () => {}, stop_propagation: () => {} });
      };
      let els = view();
      expect(rows(els)).toBe(50);
      expect(texts(els)).toContain("1 to 50 of 1000");
      expect(texts(els)).toContain("1000");
      expect(els.some((e) => arg(e, "id") === "mp-mb-prev")).toBe(false);
      press(els, "mp-mb-next");
      els = view();
      expect(texts(els)).toContain("51 to 100 of 1000");
      expect(texts(els)).toContain("May I do step 50?");
      // The palette's search turns to the page its item is on.
      mailbox.openMailboxItem("step 999?");
      els = view();
      expect(texts(els)).toContain("951 to 1000 of 1000");
      expect(els.some((e) => arg(e, "id") === "mp-mb-next")).toBe(false);
      for (const k of Object.keys(S)) if (!(k in was)) delete S[k];
      Object.assign(S, was);
    });

    it("its saved list is made under 50 ms and keeps the marks of its items", () => {
      const r = { items, doneIds: new Set(marks), snooze: {} };
      let c: Mod;
      const ms = quickest(() => {
        c = mailbox.compactMailbox(r, new Date());
      });
      expect(c.done).toEqual(marks.slice(0, 200));
      expect(ms).toBeLessThan(50);
    });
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
