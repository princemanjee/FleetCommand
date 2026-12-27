// Task P30.SS2.SH4.T10: the chat shows an answer as it was written, and asks only when it is a question. An answer of the
// First Mate stood in the chat as one line cut into pieces of 480 characters, a table as '| | **P21** ...'; and a line that
// ended in 'Nothing is waiting for your decision.' had Approve, Reject and Wait under it and counted in NEED YOU.
// Every word here is made up.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { recordChatAnswers } from "../src/chat-answer.ts";
import {
  ANSWER_MAX,
  ANSWER_MORE,
  answerText,
  chatChunks,
  fromArgument,
  oneArgument,
} from "../src/chat-text.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runMailboxCommand, say } from "../src/mailbox.ts";
import { setRecordElements } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );

let tmp = "";
let repo = "";
let shape: Any;
let counts: Any;
let onechat: Any;
let lib: Any;
let chat: Any;
const prevHome = process.env.FLEET_HOME;
beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30t10-")));
  process.env.FLEET_HOME = join(tmp, "home");
  repo = join(tmp, "Harbour");
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
  lib = await load("lib.js");
  shape = await load("answershape.js");
  counts = await load("counts.js");
  onechat = await load("onechat.js");
  chat = await load("chat.js");
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

const TABLE = [
  "| | State |",
  "|---|---|",
  "| **Pier 1** | lit, and its lamp was changed this morning by the night crew |",
  "| **Pier 2** | dark |",
  "| **Pier 3** | lit |",
  "| **Pier 4** | lit |",
  "| **Pier 5** | dark |",
].join("\n");
const ANSWER = [
  `The **harbour** is lit. ${"The crew walked every pier and wrote down what it saw. ".repeat(16).trim()}`,
  `Two piers are dark. ${"Their lamps are on the boat that comes in tonight. ".repeat(12).trim()}`,
  "- the lamp of pier 2\n- the fuse of pier 5, see `piers/five.md`",
  TABLE,
  "Nothing is waiting for your decision.",
].join("\n\n");

const said = () =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === "message.say");
let clock = 0;
function transcript(question: string, answer: string): string {
  const file = join(tmp, `t${++clock}.jsonl`);
  const at = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  const lines = [
    {
      type: "user",
      uuid: `u${clock}`,
      timestamp: at(0),
      message: {
        role: "user",
        content: `[Screen: page overview · chat kept in ${repo}]\n${question}`,
      },
    },
    {
      type: "assistant",
      timestamp: at(1),
      message: {
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text: answer }],
      },
    },
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n"));
  return file;
}
async function answered(question: string, answer: string) {
  await say(repo, "ty", "first-mate", question, { delivered: "terminal" });
  const before = said().length;
  const f = transcript(question, answer);
  await recordChatAnswers(f, { home: join(tmp, "home"), waitMs: 0 });
  return said().slice(before);
}

describe("an answer copied from a turn is one message", () => {
  it("whole, with the lines it was written with", async () => {
    expect(ANSWER.length).toBeGreaterThan(1500);
    const got = await answered("Is the harbour lit?", ANSWER);
    expect(got.map((r) => r.data?.text)).toEqual([ANSWER]);
  });

  it("one past the bound ends at a line and says where the rest is; an open code block is closed", () => {
    const long = `\`\`\`\n${"a line of code\n".repeat(2000)}\`\`\``;
    const cut = answerText(long);
    expect(cut.length).toBeLessThanOrEqual(ANSWER_MAX);
    expect(cut.endsWith(`a line of code\n\`\`\`\n\n${ANSWER_MORE}`)).toBe(true);
    expect(answerText("x".repeat(ANSWER_MAX)).length).toBe(ANSWER_MAX);
  });

  it("what only a terminal reads is left out", () => {
    expect(answerText("\u001b[31mred\u001b[0m\r\nnext\u0007  \n")).toBe(
      "red\nnext",
    );
  });

  it("a line typed by hand with fleetctl say keeps its limit and its one line", async () => {
    await expect(say(repo, "first-mate", "admiral", "a\nb")).rejects.toThrow(
      /single line/,
    );
    await expect(
      say(repo, "first-mate", "admiral", "x".repeat(501)),
    ).rejects.toThrow(/longer than 500/);
  });

  it("the window's copy goes through one argument and comes out the same", async () => {
    const tricky = 'a\\nb \\ c\nnext | "line"\n\nend';
    expect(oneArgument(tricky)).not.toContain("\n");
    expect(fromArgument(oneArgument(tricky))).toBe(tricky);
    expect(lib.oneArgument(tricky)).toBe(oneArgument(tricky));
    const run = async (more: string[]) => {
      const err: string[] = [];
      const code = await runMailboxCommand(
        "say",
        [
          "admiral",
          oneArgument(ANSWER),
          "--from",
          "first-mate",
          "--root",
          repo,
          ...more,
        ],
        { out: () => {}, err: (l) => err.push(l) },
      );
      return { code, err: err.join(" ") };
    };
    expect((await run(["--delivered", "terminal", "--answer"])).code).toBe(0);
    expect(said().at(-1)?.data?.text).toBe(ANSWER);
    const byHand = await run(["--answer"]);
    expect(byHand.code).toBe(1);
    expect(byHand.err).toContain("--answer needs --delivered terminal");
  });
});

describe("an answer read from the terminal's screen", () => {
  it("loses the breaks the terminal's width made, and keeps its own", () => {
    const rule = "─".repeat(60);
    const screen = [
      "❯ [Screen: page overview]",
      "",
      "● The harbour is lit from the first pier to the last one, and",
      "  the crew is home.",
      "  Two lamps are out:",
      "  - the lamp of pier 2",
      "  - the lamp of pier 5",
      "",
      rule,
      "❯ ",
      rule,
    ].join("\n");
    expect(lib.firstMateReply(screen, "[Screen: page overview]").text).toBe(
      "The harbour is lit from the first pier to the last one, and the crew is home.\nTwo lamps are out:\n- the lamp of pier 2\n- the lamp of pier 5",
    );
  });
});

describe("the pieces of an older answer are shown as one", () => {
  const flat = ANSWER.replace(/\s+/g, " ");
  const at = "2026-12-27T12:00:00.000Z";
  const pieces = (from = "first-mate", ts = (_i: number) => at) =>
    chatChunks(flat).map((text, i) => ({
      id: `p${i}`,
      type: "message",
      kind: "message.say",
      from,
      to: from === "ty" ? "first-mate" : "ty",
      text,
      thread: "q",
      ts: ts(i),
    }));
  const merged = (events: Any[]) =>
    onechat.mergeConversation([{ slug: "local:Harbour", events }]);

  it("joined in the conversation, so the chat and the count see one message", () => {
    const got = merged(pieces());
    expect(got.map((e: Any) => e.text)).toEqual([flat]);
    expect(got[0].id).toBe("p0");
    expect(got[0].pieces).toEqual(pieces().map((p) => p.id));
    // The window's own copy goes once the ledger holds every piece of it.
    const mine = { from: "first-mate", ids: pieces().map((p) => p.id) };
    expect(lib.unrecordedLocal([mine], got)).toEqual([]);
  });

  it("two messages, the owner's own lines and pieces of another moment stay as they are", () => {
    const two = pieces().slice(0, 1);
    const short = { ...two[0], id: "s", text: "Done." };
    expect(merged([short, { ...short, id: "s2" }]).length).toBe(2);
    expect(merged(pieces("ty")).length).toBe(pieces().length);
    const later = (i: number) =>
      new Date(Date.parse(at) + i * 3e6).toISOString();
    expect(merged(pieces("first-mate", later)).length).toBe(pieces().length);
  });
});

describe("what is a question", () => {
  const asks = (text: string) =>
    counts.asksSomething({ type: "message", text }) as boolean;

  it("a statement is none, whatever its words", () => {
    for (const text of [
      "Nothing is waiting for your decision.",
      ANSWER,
      ANSWER.replace(/\s+/g, " "),
      "No question of mine waits for you.",
      "I do not need your approval for this.",
      "You asked why it failed? The lamp was out. It is lit again.",
      "Your decision was recorded, and the pier is lit.",
      'The page says "Shall I go on?" and that is fixed.',
      "The check `ready?` passes now.",
      "```\nif (ready ? a : b) go();\n```\nIt is in.",
      // A how-to, a name, a promise, the past, and a word only for the case that something fails.
      "Open Add source: pick a window and press Use.",
      "How it goes:\n\n1. Open Add source\n2. Pick a window and press Use",
      "You can now choose a primary and a backup machine for each service.",
      "Decide-as-x reads the whole card.",
      "Nothing gets published without your yes.",
      "Nothing ran, because it was waiting for your answer.",
      "Press both buttons; if one does nothing, tell me which.",
      "The crew is at work and needs nothing from you.",
    ])
      expect([text, asks(text)]).toEqual([text, false]);
  });

  it("a question or a request is one", () => {
    for (const text of [
      "Shall I install it now?",
      `${ANSWER}\n\n**Shall I install it now?**`,
      "Shall I install it now? It takes two minutes.",
      "Which lamp do we buy?\n\n1. the red one\n2. the green one",
      "Please choose a lamp.",
      "The plan is ready. I need your approval before I go on.",
      "I cannot go on without your approval.",
      "Merge `main`?",
      "Both are ready.\n\nApprove or reject the second one.",
      "Nothing else is open. Do you want the report?",
      // Put to the owner in the middle of the words.
      "OPEN QUESTION, Fleet Admiral: install the new pages on this PC now? They passed.",
      "All three are tested. Install on every machine now, with one restart? I recommend yes.",
      "The old page is still there. Keep it, change it or remove it? It harms nothing.",
      "(1) Create a private repo and push that work? (2) Move the tool to 5 GB, right after the merges?",
      "(1) Create a private repo and push that work? (2) Move the tool to 5 GB? Both can wait.",
      "You asked for a new page: put it on every machine now? It passed.",
      "You asked why it failed. Change the lamp now? It is here.",
      "> Change the lamp now?\n\nIt is here.",
      "Approve it above and I start it.",
      "The plan is written and it waits for your word.",
      "Yes or no?",
      "It is ready, may I commit it?",
      "What I need from you:\n\n- the name of the lamp",
      "Open question: choose the red lamp or the green one.",
      "Nothing can go on until your approval.",
      "The lamp is here. Fleet Admiral: approve the plan for pier 2.",
    ])
      expect([text, asks(text)]).toEqual([text, true]);
  });

  it("NEED YOU counts the question until it is answered, and never the statement", () => {
    const e = (id: string, from: string, text: string, thread: string) => ({
      id,
      type: "message",
      kind: "message.say",
      from,
      to: from === "ty" ? "first-mate" : "ty",
      text,
      thread,
      ts: `2026-12-27T12:00:0${id}.000Z`,
    });
    const waits = (list: Any[]) =>
      list.filter(
        (x, i) =>
          x.from !== "ty" &&
          counts.waitsOnYou(x) &&
          !counts.answeredLater(list, i),
      ).length;
    const talk = [e("1", "first-mate", ANSWER, "a")];
    expect(waits(talk)).toBe(0);
    talk.push(e("2", "first-mate", "Shall I install it now?", "b"));
    expect(waits(talk)).toBe(1);
    talk.push(e("3", "ty", "Approved. Go ahead.", "b"));
    expect(waits(talk)).toBe(0);
  });
});

describe("the Markdown the chat draws", () => {
  it("a table that fits stays a table", () => {
    const md = shape.answerMarkdown(ANSWER, 200);
    expect(md).toContain("| **Pier 2** | dark |");
    expect(md).toContain("- the lamp of pier 2");
  });

  it("is drawn with columns as wide as their longest cell, and its words keep their spaces", () => {
    const parts = shape.answerParts(ANSWER, 200);
    const at = parts.findIndex((x: Any) => x.rows);
    const { rows, widths } = parts[at];
    expect(rows.flat()).toContain("**Pier 2**");
    expect(widths.length).toBe(rows[0].length);
    expect(widths[0]).toBeGreaterThanOrEqual("Pier 2".length * 6.2 + 16);
    expect(parts[at - 1].md).toContain("- the lamp of pier 2");
    // No part is lost, and none has a letter that copying would bring along.
    expect(parts.length).toBeGreaterThan(at + 1);
    expect(JSON.stringify(parts)).not.toMatch(/\u00a0|\u200b|\u2060/);
  });

  it("a table in a code block is code, and a cell that starts like a list is words", () => {
    const code = "```\n| a | b |\n|---|---|\n| 1 | 2 |\n```";
    expect(shape.answerParts(code, 200)).toEqual([{ md: code }]);
    const [t] = shape.answerParts(
      "| a | b |\n|---|---|\n| - | 1. one |\n| # x | --- |",
      200,
    );
    expect(t.rows.slice(1)).toEqual([
      ["\\-", "1\\. one"],
      ["\\# x", "\\---"],
    ]);
  });

  it("one that does not fit is rows of name and value", () => {
    const wide =
      "| Pier | State |\n|---|---|\n| `one` | lit \\| warm |\n| two | dark |";
    const md = shape.answerMarkdown(wide, 12);
    expect(md).not.toContain("---");
    expect(md).toBe(
      "**Pier:** `one`\\\n**State:** lit \\| warm\n\n**Pier:** two\\\n**State:** dark",
    );
    // A column without a name: its value stands alone.
    const narrow = shape.answerMarkdown(TABLE, 40);
    expect(narrow).toContain("**Pier 2**\\\n**State:** dark");
  });

  it("a line break stays one, in words and not in code", () => {
    expect(shape.answerMarkdown("one\ntwo\n\nthree", 60)).toBe(
      "one\\\ntwo\n\nthree",
    );
    const code = "```sh\na | b\n---\nc\n```";
    expect(shape.answerMarkdown(code, 60)).toBe(code);
  });

  it("a table as the terminal draws it is a table too", () => {
    const box = [
      "┌──────┬───────┐",
      "│ Pier │ State │",
      "├──────┼───────┤",
      "│ one  │ lit   │",
      "│      │ again │",
      "├──────┼───────┤",
      "│ two  │ dark  │",
      "└──────┴───────┘",
    ].join("\n");
    expect(shape.answerMarkdown(box, 60)).toBe(
      "| Pier | State |\n| --- | --- |\n| one | lit again |\n| two | dark |",
    );
  });

  it("no picture is fetched, and a Windows path keeps its marks", () => {
    expect(
      shape.answerMarkdown("![x](https://example.invalid/x.png)", 60),
    ).toBe("\\![x](https://example.invalid/x.png)");
    expect(shape.answerMarkdown("in C:\\work\\.fleet now", 60)).toBe(
      "in C:\\work\\\\.fleet now",
    );
  });
});

describe("one line of an answer, in a notice or a list", () => {
  it("has no stars and no line breaks", () => {
    expect(
      shape.oneLine("The **harbour** is\n\nlit, see `lamps.md`; 2 ** 3"),
    ).toBe("The harbour is lit, see lamps.md; 2 ** 3");
  });
});

describe("a press on Approve with no project open", () => {
  // The proof window, 27 Dec: the press did nothing, and NEED YOU stayed at 1.
  const press = (from: string) => {
    const sent: unknown[][] = [];
    const c = Object.create(chat.Chat.prototype);
    const mate = { name: "first-mate", machine: null };
    Object.assign(c, {
      project: null,
      fmTo: mate,
      firstMateHome: () => true,
      sendFirstMate(_cx: unknown, text: string, scripted: boolean) {
        sent.push([this.fmTo.name, text, scripted]);
      },
    });
    c.answerAsk(
      { notify() {} },
      { type: "message", from, to: "ty", text: "Shall I?", thread: "q" },
      "a",
      "Approved. Go ahead.",
    );
    return { sent, same: c.fmTo === mate };
  };
  it("goes to who asked, and what is written next still goes where it went", () => {
    expect(press("first-mate")).toEqual({
      sent: [["first-mate", "Approved. Go ahead.", true]],
      same: true,
    });
    expect(press("orchestrator")).toEqual({
      sent: [["orchestrator", "Approved. Go ahead.", true]],
      same: true,
    });
  });
});

describe("the chat's row", () => {
  type Drawn = { __ops?: [string, unknown[]][] };
  const walk = (el: unknown): Drawn[] => {
    if (Array.isArray(el)) return el.flatMap(walk);
    const ops = (el as Drawn)?.__ops;
    if (!ops) return [];
    return [el as Drawn, ...ops.flatMap(([, a]) => a.flatMap(walk))];
  };
  const T = {
    muted: "#888",
    dim: "#666",
    foreground: "#fff",
    accent: "#4af",
    border: "#333",
    hover: "#222",
  };
  const row = (text: string, more: Any = {}) => {
    const e = {
      id: "m1",
      type: "message",
      kind: "message.say",
      from: "first-mate",
      to: "ty",
      text,
      thread: "q",
      ts: "2026-12-27T12:00:00.000Z",
      ...more,
    };
    const c = Object.create(chat.Chat.prototype);
    Object.assign(c, {
      project: { slug: "local:Harbour", name: "Harbour", agents: [] },
      events: [e],
      sent: [],
      tab: "chat",
      w: 380,
      draft: "",
    });
    setRecordElements(true);
    try {
      const all = walk(c.item(T, e, 0, null, [e]));
      const ops = all.flatMap((x) => x.__ops ?? []);
      return {
        ids: ops.filter(([n]) => n === "id").map(([, [v]]) => String(v)),
        words: ops
          .filter(([n, [v]]) => n === "child" && typeof v === "string")
          .map(([, [v]]) => String(v)),
      };
    } finally {
      setRecordElements(false);
    }
  };

  it("draws an answer with its lines, and no buttons under a statement", () => {
    const r = row(ANSWER);
    const words = r.words.find((w) => w.includes("harbour")) ?? "";
    expect(words.split("\n").length).toBeGreaterThan(10);
    expect(r.ids.some((x) => x.startsWith("mp-c-qa-"))).toBe(false);
  });

  it("has them under a question", () => {
    const r = row("Shall I install it now?");
    expect(r.ids).toContain("mp-c-qa-0");
    expect(r.words).toContain("Shall I install it now?");
  });
});
