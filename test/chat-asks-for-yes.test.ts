// Approve, Reject and Wait stand only under a line that asks for a yes (task P30.SS2.SH4.T4). On 27 Dec 2026 a status line
// that said what to type in an agent's terminal had them, and a press sent "Approved. Go ahead." to the First Mate, which
// could settle nothing with it. The lines here are made up.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type Drawn, idOf, walk } from "../src/screen-check-host.ts";
import * as herdrMock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;
const { asksForYes } = await mod("onechat.js");
const asks = (text: string) => asksForYes({ type: "message", text }) as boolean;

/** Lines that ask for no yes: Approve under one of them settles nothing. */
const PLAIN = [
  "The lamp is lit and both checks pass.",
  // Something to do by hand, in an agent's own terminal.
  "The lamp agent waits for your permission: type 1 in its terminal.",
  "The lamp agent waits for your answer. Type yes in its terminal and press Enter.",
  "The lamp agent needs your OK.\n\nTo give it, enter 1 at its prompt.",
  "You must confirm it yourself: press Enter in the terminal of the lamp agent.",
  "It needs your word, so run `lamp login` in its terminal.",
  // A question that no yes answers.
  "Which lamp do we buy?",
  "Which lamp do we buy?\n\n1. the red one\n2. the green one",
  "Both work. So what colour should I paint it?",
  "OPEN QUESTION, Fleet Admiral: where should I put it?",
  "Please choose a lamp.",
  "Tell me which of the two you want.",
];
/** Lines that ask for one: they keep their buttons. */
const YES = [
  "Shall I install it now?",
  "Shall I install it now? It takes two minutes.",
  "Merge `main`?",
  "Install on every machine now, with one restart? I recommend yes.",
  "OPEN QUESTION, Fleet Admiral: install the new pages now? They passed.",
  "When the check is through, shall I merge it?",
  "How about merging it now?",
  "Why not merge it now?",
  "The plan is ready. I need your approval before I go on.",
  "I cannot go on without your approval.",
  "Waiting for your go-ahead to install.",
  "Please approve the release",
  "Please confirm that the page looks right.",
  "Both are ready.\n\nApprove or reject the second one.",
  "It is your call.",
  "May I push the branch",
  "OK to delete the old berths",
  // It names a terminal, and still asks.
  "The agent stands still. Shall I type 1 in its terminal?",
  "Which one is broken is clear now. Shall I mend it?",
  "Type 1 in its terminal, or shall I close it?",
  "I need your approval to close the agent in terminal t9.",
];

describe("a line that asks for a yes", () => {
  it("is not one that tells what to do by hand, or that no yes answers", () => {
    for (const text of PLAIN) expect([text, asks(text)]).toEqual([text, false]);
  });
  it("is a yes-or-no question, or a request for an approval", () => {
    for (const text of YES) expect([text, asks(text)]).toEqual([text, true]);
  });
  it("is every approval request, whatever its words", () => {
    expect(asksForYes({ type: "approval", text: "Which lamp?" })).toBe(true);
    expect(asksForYes(null)).toBe(false);
  });
});

describe("the chat's buttons and keys", () => {
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in for the chat
  type Any = any;
  const line = (id: string, text: string) => ({
    id,
    type: "message",
    from: "first-mate",
    to: "ty",
    thread: id,
    ts: "2026-12-28T05:00:00.000Z",
    text,
  });
  const events = [
    line("m1", "The lamp agent waits for your OK: type 1 in its terminal."),
    line("m2", "Shall I light the lamp?"),
    line("m3", "Which lamp do we buy?"),
  ];
  const chatOf = async () => {
    const { Chat } = await mod("chat.js");
    const c = Object.create(Chat.prototype) as Any;
    Object.assign(c, {
      project: { slug: "local:x", name: "x", agents: [], planItems: [] },
      events,
      sent: [],
      doneIds: new Set(),
      hoverMsg: null,
      selMsg: null,
      w: 400,
    });
    return c;
  };

  it("are drawn under the line that asks for a yes, and under no other", async () => {
    const c = await chatOf();
    herdrMock.setRecordElements(true);
    try {
      const drawn = events.map((e, i) => {
        const all = walk(c.item({}, e, i, events[i - 1], events)) as Drawn[];
        return all
          .map((el) => String(idOf(el) ?? ""))
          .filter((x) => /^mp-c-q[arw]-/.test(x));
      });
      expect(drawn).toEqual([[], ["mp-c-qa-1", "mp-c-qr-1", "mp-c-qw-1"], []]);
    } finally {
      herdrMock.setRecordElements(false);
    }
  });

  it("a press, or the key A, R or W, sends nothing for a line without them", async () => {
    const c = await chatOf();
    const sent: string[] = [];
    c.sendTo = (_cx: Any, to: string, text: string, _task: Any, th: string) =>
      sent.push(`${th} ${to}: ${text}`);
    for (const e of events) c.answerAsk({}, e, "a", "Approved.");
    expect(sent).toEqual(["m2 first-mate: Approved."]);
  });
});
