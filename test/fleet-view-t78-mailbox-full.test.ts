// Task P10.SS1.SH1.T78: the owner, 15 Dec 2026, "messages in mailbox are truncatde and unreadable fix that".
// mods/fleet-view/mailbox.js drew each item as one row with truncate() and only a hover tooltip, so a long message
// was a cut-off line that could not be read in the app. A row stays compact, but a click on it (or Enter on the
// selected row) opens the whole message under it: wrapped, selectable, with its sender, project and time, in a box
// that scrolls when the message is long. Opening a question or message still opens its reply field.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { childrenOf, type Drawn, walk } from "../src/screen-check-host.ts";
import { setRecordElements } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
let mb: Any;
let src = "";
beforeAll(async () => {
  mb = await import(pathToFileURL(joinPath(p, modDir, "mailbox.js")).href);
  src = await Bun.file(joinPath(p, modDir, "mailbox.js")).text();
});

const LONG = `${"The deploy to staging finished, but the smoke tests on the payments API failed twice with a timeout on the card-authorisation call; ".repeat(5)}Please tell me whether to roll back or keep it. END-OF-LONG-MESSAGE`;
const T = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#777",
  accent: "#48f",
  border: "#333",
  surface: "#222",
  raised: "#282828",
  hover: "#333",
  input: "#444",
  background: "#111",
};
const item = (o: Record<string, unknown> = {}) => ({
  id: "local:FleetCommand:m1",
  slug: "local:FleetCommand",
  proj: { slug: "local:FleetCommand", name: "FleetCommand" },
  kind: "msg",
  from: "first-mate",
  text: LONG,
  ts: "2026-12-15T22:01:00.000Z",
  auto: false,
  ...o,
});
const opsOf = (e: unknown) => (e as Drawn).__ops ?? [];
const has = (e: unknown, name: string) => opsOf(e).some(([n]) => n === name);
const words = (e: unknown) =>
  walk(e)
    .flatMap((x) => childrenOf(x))
    .filter((x) => typeof x === "string")
    .join("\n");

describe("Mailbox: every message readable in full (P10.SS1.SH1.T78)", () => {
  it("the message is over 500 characters (the owner's case)", () => {
    expect(LONG.length).toBeGreaterThan(500);
  });

  it("an opened item draws the whole text, selectable, with sender, project and time, in a box that scrolls", () => {
    setRecordElements(true);
    try {
      const el = mb.fullText(T, item(), "FleetCommand");
      const all = walk(el);
      const text = words(el);
      expect(text).toContain("END-OF-LONG-MESSAGE");
      expect(text).toContain("The deploy to staging finished");
      expect(text).toContain("From first-mate");
      expect(text).toContain("FleetCommand");
      expect(text).toContain("2026");
      // Selectable: drawn through a TextView marked selectable (drag, double click, Ctrl+C / Cmd+C, right-click Copy).
      expect(all.some((x) => has(x, "selectable"))).toBe(true);
      // Nothing around it cuts the words off.
      expect(all.some((x) => has(x, "truncate"))).toBe(false);
      expect(all.some((x) => has(x, "whitespace_normal"))).toBe(true);
      // A long message scrolls inside a capped box instead of pushing the list away.
      expect(all.some((x) => has(x, "overflow_y_scroll"))).toBe(true);
      expect(
        all.some((x) =>
          opsOf(x).some(([n, a]) => n === "max_h" && a[0] === mb.OPEN_MAX_H),
        ),
      ).toBe(true);
    } finally {
      setRecordElements(false);
    }
  });

  it("a click or Enter opens and closes any item, not only reports and epic plans", () => {
    const st: Any = { openId: null, replyId: null };
    const task = item({ id: "t1", kind: "task", status: "blocked" });
    expect(mb.toggleOpen(task, st)).toBe(true);
    expect(st.openId).toBe("t1");
    expect(mb.toggleOpen(task, st)).toBe(false);
    expect(st.openId).toBe(null);
    // The row itself takes the click, and its Open action is offered for every kind.
    const row = src.slice(
      src.indexOf("function row(t, it, key)"),
      src.indexOf("// Keyboard row"),
    );
    expect(row).toMatch(
      /cursor_pointer\(\)\s*\.on_click\(\(_e, cx\) => \{ toggleOpen\(it\); cx\.notify\(\); \}\)/,
    );
    expect(row).toContain(
      'if (hot) actions.child(hoverAction(t, `${k}-open`, S.openId === it.id ? "Close" : "Open", () => toggleOpen(it), "↵"));',
    );
    expect(row).toContain(
      ".when(expanded, (el) => el.child(fullText(t, it, pname)))",
    );
  });

  it("closing an item closes its reply field; Enter on a message still opens the reply field", () => {
    const st: Any = { openId: "m9", replyId: "m9" };
    mb.toggleOpen(item({ id: "m9" }), st);
    expect(st.openId).toBe(null);
    expect(st.replyId).toBe(null);
    const toggle = src.slice(
      src.indexOf("export function toggleOpen"),
      src.indexOf("function openItem(it)"),
    );
    expect(toggle).toContain("if (canReply(it)) reply(it);");
  });
});
