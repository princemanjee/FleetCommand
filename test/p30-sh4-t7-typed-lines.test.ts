// Task P30.SS2.SH4.T7: what the owner types in the First Mate's or the Orchestrator's own terminal is kept and stands in the
// chat with its answer, once each; what a program types there never is. The owner, 27 Dec 09:17: "chat is broken in lotws of
// ways". All words here are made up.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatTurns, recordChatAnswers } from "../src/chat-answer.ts";
import { chatTail } from "../src/chat-log.ts";
import { commission } from "../src/commission.ts";
import { backMessage, contractMessage } from "../src/first-mate-back.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { say } from "../src/mailbox.ts";
import {
  ensureOrchestratorHooks,
  ORCHESTRATOR_HOOK_COMMAND,
  orchestratorMessage,
  prepareOrchestratorFolder,
} from "../src/orchestrator.ts";
import { readFirst, writeFirst } from "../src/owner-inputs.ts";
import { chatNudgeText } from "../src/supervisor.ts";
import { keepPrompt, ownersWords } from "../src/typed-lines.ts";

let tmp = "";
let repo = "";
let home = "";
const saved = { ...process.env };
beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "fc-t7-typed-")));
  home = join(tmp, "home");
  process.env.FLEET_HOME = home;
  process.env.HERDR_APP_HOME = join(tmp, "herdr");
  process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tmp, "copy");
  repo = join(tmp, "FleetCommand");
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
});
afterAll(() => {
  for (const k of [
    "FLEET_HOME",
    "HERDR_APP_HOME",
    "FLEET_OWNER_INPUTS_COPY_DIR",
  ])
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

let n = 0;
let T0 = 0;
beforeEach(() => {
  T0 = Date.now() - 60_000;
});
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const row = (s: number, o: Record<string, unknown>) =>
  JSON.stringify({ uuid: `u-${++n}`, timestamp: at(s), ...o });
const typed = (text: string, s: number) =>
  row(s, {
    type: "user",
    origin: { kind: "human" },
    promptSource: "typed",
    message: { role: "user", content: text },
  });
const queued = (text: string, s: number) =>
  row(s, {
    type: "attachment",
    attachment: {
      type: "queued_command",
      prompt: text,
      commandMode: "prompt",
      origin: { kind: "human" },
    },
  });
const words = (text: string, s: number) =>
  row(s, {
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
const tool = (s: number) =>
  row(s, {
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "t", name: "Read", input: {} }],
    },
  });
const cut = (s: number) =>
  row(s, {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "text", text: "[Request interrupted by user]" }],
    },
  });
const file = (lines: string[]) => {
  const f = join(tmp, `t-${++n}.jsonl`);
  writeFileSync(f, `${lines.join("\n")}\n`);
  return f;
};
const says = () =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === "message.say");
const read = (f: string, who = "orchestrator") =>
  recordChatAnswers(f, { home, who, root: repo, waitMs: 0 });
/** What a read added to the chat: who, to whom, the words. */
const added = async (f: string, who?: string) => {
  const before = says().length;
  await read(f, who);
  return says()
    .slice(before)
    .map((r) => [r.data?.from, r.data?.to, r.data?.text]);
};
const first = () => readFirst(join(home, "owner-inputs"));

describe("a line the owner types in an agent's terminal", () => {
  it("in the Orchestrator's: it and the answer are in the chat once each, the answer in its thread", async () => {
    const f = file([
      typed("light the made-up pier", 0),
      tool(1),
      words("The made-up pier is lit.", 2),
    ]);
    expect(await added(f)).toEqual([
      ["ty", "orchestrator", "light the made-up pier"],
      ["orchestrator", "admiral", "The made-up pier is lit."],
    ]);
    const [own, answer] = says().slice(-2);
    expect(answer?.data?.thread).toBe(own?.id);
    expect(own?.data?.delivered).toBe("terminal");
    // The next stop reads the same transcript.
    expect(await added(f)).toEqual([]);
  });

  it("is kept as an owner input: the first write, the ledger, and the receipt that it was delivered", async () => {
    await read(
      file([typed("keep this made-up line", 0), words("Kept.", 1)]),
      "first-mate",
    );
    const x = first().inputs.find((i) => i.text === "keep this made-up line");
    expect(x?.to).toBe("first-mate");
    expect(x?.at).toBe(at(0));
    expect(
      first().receipts.some(
        (r) => r.receipt === x?.id && r.step === "delivered",
      ),
    ).toBe(true);
    expect(
      readLedger(ledgerPath(repo)).records.filter(
        (r) => r.kind === "owner.input" && r.data?.id === x?.id,
      ).length,
    ).toBe(1);
    expect(says().find((r) => r.data?.input === x?.id)?.data?.text).toBe(
      "keep this made-up line",
    );
  });

  it("in the middle of a turn: kept, with its own answer", async () => {
    const f = file([
      typed("a long made-up job", 0),
      tool(1),
      queued("and the made-up quay?", 2),
      tool(3),
      words("The quay is lit too.", 4),
    ]);
    expect(await added(f)).toEqual([
      ["ty", "orchestrator", "a long made-up job"],
      ["ty", "orchestrator", "and the made-up quay?"],
      ["orchestrator", "admiral", "The quay is lit too."],
    ]);
  });

  it("sent again after an interrupt: one line", async () => {
    const f = file([
      typed("the same made-up words", 0),
      cut(5),
      typed("continue", 8),
      queued("the same made-up words", 20),
      words("Done, both.", 22),
    ]);
    const got = await added(f);
    expect(got.filter((x) => x[2] === "the same made-up words").length).toBe(1);
    expect(
      first().inputs.filter((i) => i.text === "the same made-up words").length,
    ).toBe(1);
    expect(got.at(-1)).toEqual(["orchestrator", "admiral", "Done, both."]);
  });

  it("typed twice with no interrupt: two lines", async () => {
    const f = file([
      typed("again, made up", 0),
      words("Once.", 1),
      typed("again, made up", 5),
      words("Twice.", 6),
    ]);
    expect((await added(f)).map((x) => x[2])).toEqual([
      "again, made up",
      "Once.",
      "again, made up",
      "Twice.",
    ]);
  });

  it("the prompt hook keeps it at once, and the transcript's copy is the same line", async () => {
    const before = says().length;
    await keepPrompt(
      { prompt: "shown at once, made up", session_id: "s" },
      { home, who: "orchestrator", root: repo, now: () => T0 },
    );
    expect(says().length).toBe(before + 1);
    const f = file([typed("shown at once, made up", 0.05), words("Yes.", 1)]);
    expect(await added(f)).toEqual([["orchestrator", "admiral", "Yes."]]);
  });

  it("one the window typed there is the window's input: not kept a second time", async () => {
    writeFirst(join(home, "owner-inputs"), {
      id: "oi-window-1",
      at: at(-1),
      kind: "terminal",
      to: "Orchestrator",
      where: "herdr-fleet-hq",
      text: "sent from the made-up window",
    });
    const f = file([
      typed("sent from the made-up window", 0),
      words("Here.", 1),
    ]);
    expect((await added(f)).length).toBe(2);
    expect(
      first().inputs.filter((i) => i.text === "sent from the made-up window")
        .length,
    ).toBe(1);
    expect(says().some((r) => r.data?.input === "oi-window-1")).toBe(true);
  });
});

describe("words that are not the owner's never take the answer to a line", () => {
  const WAKE =
    "Fleet wake: 1 item needs you. Ship T1 done from Harbour/cmd-T1: lit. Run fleetctl recover and fleetctl events to see where things stand.";
  const nudge =
    "You have new messages from the team. Check: fleetctl mailbox inbox orchestrator --unread";
  /** The agent's words as Claude Code writes them: with how its message stopped. */
  const mate = (text: string, s: number, stop: "end_turn" | "tool_use") =>
    row(s, {
      type: "assistant",
      message: {
        id: `m-${s}`,
        role: "assistant",
        stop_reason: stop,
        content: [{ type: "text", text }],
      },
    });
  const note = (s: number) =>
    row(s, {
      type: "attachment",
      attachment: {
        type: "queued_command",
        prompt: "<task-notification> <task-id>b1</task-id>",
        commandMode: "task-notification",
        origin: { kind: "task-notification" },
      },
    });
  const answersOf = (lines: string[]) =>
    chatTurns(lines, true, "/made/up").map((t) => [
      t.text,
      t.answer,
      t.also.map((a) => a.text),
    ]);

  const between: [string, (s: number) => string][] = [
    ["a task notification", note],
    ["a wake typed there", (s) => queued(WAKE, s)],
    ["a mailbox nudge", (s) => queued(nudge, s)],
    ["an interrupt", cut],
  ];
  for (const [name, by] of between)
    it(`${name} in the middle of the work`, () => {
      expect(
        answersOf([
          typed("is the made-up pier lit?", 0),
          mate("Let me look.", 1, "tool_use"),
          tool(1),
          by(2),
          tool(3),
          mate("It is lit.", 4, "end_turn"),
        ]),
      ).toEqual([["is the made-up pier lit?", "It is lit.", []]]);
    });

  it("a wake, an interrupt and a stop hook one after the other: the line waits on", () => {
    expect(
      answersOf([
        typed("made-up question", 0),
        tool(1),
        queued(WAKE, 2),
        cut(3),
        row(4, {
          type: "user",
          isMeta: true,
          message: { role: "user", content: `Stop hook feedback:\n${WAKE}` },
        }),
        tool(5),
        mate("The answer.", 6, "end_turn"),
      ]),
    ).toEqual([["made-up question", "The answer.", []]]);
  });

  it("only final words are an answer: not those an interrupt cut off, nor those a tool call follows", () => {
    expect(
      answersOf([
        typed("made-up question", 0),
        words("I am half way thr", 1),
        cut(2),
        typed("go on", 3),
        mate("First I look.", 4, "tool_use"),
        note(5),
        mate("Done.", 6, "end_turn"),
      ]),
    ).toEqual([
      ["made-up question", null, []],
      ["go on", "Done.", ["made-up question"]],
    ]);
  });

  it("an answer already given is not given again to the words after a wake", () => {
    expect(
      answersOf([
        typed("one?", 0),
        mate("One.", 1, "end_turn"),
        queued(WAKE, 2),
        mate("Wake seen.", 3, "end_turn"),
        typed("two?", 4),
        queued(WAKE, 5),
        mate("Two.", 6, "end_turn"),
      ]),
    ).toEqual([
      ["one?", "One.", []],
      ["two?", "Two.", []],
    ]);
  });

  it("Claude Code's own note is not the answer", () => {
    expect(
      answersOf([
        typed("made-up question", 0),
        row(1, {
          type: "assistant",
          message: {
            model: "<synthetic>",
            stop_reason: "stop_sequence",
            content: [{ type: "text", text: "No response requested." }],
          },
        }),
        queued(WAKE, 2),
        mate("Here it is.", 3, "end_turn"),
      ]),
    ).toEqual([["made-up question", "Here it is.", []]]);
  });

  it("a line from the chat and one typed in the terminal, in one chat however its folder is written: one answer", () => {
    const turns = chatTurns(
      [
        typed(
          "[Screen: page dashboard · chat kept in W:\\Made\\Up]\nfrom the chat",
          0,
        ),
        queued("from the terminal", 1),
        mate("Both.", 2, "end_turn"),
      ],
      true,
      "w:/made/up/",
    );
    expect(turns.filter((t) => t.answer !== null).length).toBe(1);
    expect(turns.at(-1)?.also.map((a) => a.text)).toEqual(["from the chat"]);
  });

  describe("glued to the owner's words in one prompt", () => {
    const lessons =
      " Lessons changed (precedents, never permission): - L-0a1b2c3d.";
    const lead = chatNudgeText({
      dockName: "Harbour",
      dockPath: "/made/up",
      agent: "orchestrator",
      why: "lead",
      text: "made-up words",
    });
    const cases: [string, string, string][] = [
      [
        "his line, then a wake",
        `keep it under W:\\${WAKE}`,
        "keep it under W:\\",
      ],
      ["a wake, then his line", `${WAKE}and the quay?`, "and the quay?"],
      [
        "a wake with lessons, then his line",
        `${WAKE}${lessons}\nand the quay?`,
        "and the quay?",
      ],
      [
        "a pasted wake with lessons, then his words on its line",
        `<pasted_content id="1">${WAKE}${lessons}</pasted_content>and the quay?`,
        "and the quay?",
      ],
      ["a nudge, then his line", `${nudge}and the quay?`, "and the quay?"],
      [
        "his line, then a nudge with words",
        `and the quay? ${lead}`,
        "and the quay?",
      ],
      [
        "his words on both sides",
        `the pier${WAKE}and the quay?`,
        "the pier\nand the quay?",
      ],
      [
        "a wake cut short, then his line",
        "Fleet wake: 1 item needs you. Ship\nand the quay?",
        "and the quay?",
      ],
    ];
    for (const [name, prompt, his] of cases)
      it(name, async () => {
        expect(ownersWords(prompt)).toBe(his);
        expect(
          answersOf([typed(prompt, 0), mate("Yes.", 1, "end_turn")]),
        ).toEqual([[his, "Yes.", []]]);
      });
    it("a wake and the chat's own line, either order", () => {
      const line =
        "[Screen: page dashboard · chat kept in /made/up]\nfrom the chat";
      for (const prompt of [`${WAKE}${line}`, `${line}${WAKE}`])
        expect(
          answersOf([typed(prompt, 0), mate("Yes.", 1, "end_turn")]),
        ).toEqual([["from the chat", "Yes.", []]]);
    });
  });
});

describe("lines read hours after they were typed (the first stop after an install)", () => {
  it("stand at the time they were typed, each answer at its own time after it", async () => {
    const hours = -3 * 3600;
    const f = file([
      typed("typed hours ago, made up", hours),
      words("Answered hours ago.", hours + 60),
      typed("asked hours ago, made up", hours + 120),
      tool(hours + 130),
      words("And this one.", hours + 300),
    ]);
    const before = says().length;
    await read(f);
    expect(
      says()
        .slice(before)
        .map((r) => [r.data?.text, r.ts]),
    ).toEqual([
      ["typed hours ago, made up", at(hours)],
      ["Answered hours ago.", at(hours + 60)],
      ["asked hours ago, made up", at(hours + 120)],
      ["And this one.", at(hours + 300)],
    ]);
  });

  it("an answer never stands before the line it answers, nor later than now", async () => {
    const own = await say(repo, "ty", "first-mate", "made-up, kept late", {
      delivered: "terminal",
    });
    const f = file([
      typed(
        `[Screen: page dashboard · chat kept in ${repo}]\nmade-up, kept late`,
        0,
      ),
      words("Quick.", 1),
    ]);
    await read(f, "first-mate");
    const answer = says().at(-1);
    expect(answer?.data?.text).toBe("Quick.");
    expect(Date.parse(answer?.ts ?? "")).toBeGreaterThanOrEqual(
      Date.parse(own.ts),
    );
    expect(Date.parse(answer?.ts ?? "")).toBeLessThanOrEqual(Date.now());
  });
});

it("the window's short copy of the chat keeps the Orchestrator's lines as it keeps the First Mate's", () => {
  const say = (from: string, text: string) =>
    JSON.stringify({ kind: "message.say", data: { from, text } });
  const lines = [
    say("orchestrator", "made-up answer"),
    ...Array.from({ length: 40 }, (_, i) => say("cmd-T1", `report ${i}`)),
  ];
  expect(chatTail(lines.join("\n"), 1000)).toContain("made-up answer");
});

describe("what a program types there is never the owner's line", () => {
  const nudge = (why: "direct" | "mention" | "lead") =>
    chatNudgeText({
      dockName: "Harbour",
      dockPath: "/made/up",
      agent: "orchestrator",
      why,
      text: "made-up words",
    });
  const cases: [string, string][] = [
    [
      "a fleet wake",
      "Fleet wake: 1 item needs you. done from cmd-P1.SS1.SH1.T1",
    ],
    [
      "a fleet wake the terminal took as a paste",
      '<pasted_content id="1a2b">\nFleet wake: 2 items need you.\n</pasted_content>',
    ],
    ["a mailbox nudge", nudge("direct")],
    ["a mention", nudge("mention")],
    ["the team chat handed over", nudge("lead")],
    ["the First Mate's launch prompt", contractMessage()],
    ["the First Mate's words when it is back", backMessage("10:00")],
    ["the Orchestrator's launch prompt", orchestratorMessage()],
    ["a task notification", "<task-notification> <task-id>b1</task-id>"],
    ["a slash command", "<command-name>/compact</command-name>"],
    ["an interrupt", "[Request interrupted by user]"],
    ["a hook's words", "Stop hook feedback:\nFleet wake: 1 item needs you."],
  ];
  for (const [name, text] of cases)
    it(name, async () => {
      expect(ownersWords(text)).toBeNull();
      const kept = first().inputs.length;
      expect(await added(file([typed(text, 0), words("Handled.", 1)]))).toEqual(
        [],
      );
      await keepPrompt(
        { prompt: text, session_id: "s" },
        { home, who: "orchestrator", root: repo },
      );
      expect(first().inputs.length).toBe(kept);
    });

  it("a prompt Claude Code does not call a person's", async () => {
    const f = file([
      row(0, {
        type: "user",
        origin: { kind: "task-notification" },
        promptSource: "system",
        message: { role: "user", content: "made-up system words" },
      }),
      words("Handled.", 1),
    ]);
    expect(await added(f)).toEqual([]);
  });

  it("the owner's own paste is theirs, without the terminal's tags", () => {
    expect(
      ownersWords(
        'look:\n<pasted_content id="9">\nmade-up log\n</pasted_content>',
      ),
    ).toBe("look:\n\nmade-up log");
  });
});

describe("an answer the window read wrongly from the screen (thread 39a7ce4b)", () => {
  const line = (text: string) =>
    typed(`[Screen: page dashboard · chat kept in ${repo}]\n${text}`, 0);
  it("a tool's name stands in the thread: the real answer is written all the same", async () => {
    const own = await say(repo, "ty", "first-mate", "made-up mid-turn", {
      delivered: "terminal",
    });
    await say(repo, "first-mate", "admiral", "Read", {
      thread: own.thread,
      delivered: "terminal",
    });
    const f = file([
      line("made-up mid-turn"),
      tool(1),
      words("The real answer.", 2),
    ]);
    expect(await added(f, "first-mate")).toEqual([
      ["first-mate", "admiral", "The real answer."],
    ]);
  });
  it("an answer the First Mate wrote itself with `say` stands: nothing is added", async () => {
    const own = await say(repo, "ty", "first-mate", "made-up, said", {
      delivered: "terminal",
    });
    await say(repo, "first-mate", "admiral", "Said by hand.", {
      thread: own.thread,
    });
    const f = file([
      line("made-up, said"),
      words("I answered in the chat.", 2),
    ]);
    expect(await added(f, "first-mate")).toEqual([]);
  });
});

describe("the Orchestrator's folder has the hooks", () => {
  const hooks = (dir: string) =>
    JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"))
      .hooks;
  it("a new folder gets them, once, beside what is there", () => {
    const dir = join(tmp, "orch-new");
    prepareOrchestratorFolder(dir);
    prepareOrchestratorFolder(dir);
    for (const e of ["Stop", "UserPromptSubmit"])
      expect(hooks(dir)[e]).toEqual([
        { hooks: [{ type: "command", command: ORCHESTRATOR_HOOK_COMMAND }] },
      ]);
  });
  it("one that exists already gets them without a new start; none is made where there is none", () => {
    const dir = join(home, "orchestrator");
    expect(ensureOrchestratorHooks(home)).toBe(false);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "made up");
    expect(ensureOrchestratorHooks(home)).toBe(true);
    expect(hooks(dir).Stop[0].hooks[0].command).toBe(ORCHESTRATOR_HOOK_COMMAND);
    expect(ensureOrchestratorHooks(home)).toBe(false);
  });
  it("`fleetctl orchestrator hook` as a real process writes the line and the answer", () => {
    const f = file([
      typed("by the real hook, made up", 0),
      words("By hook.", 1),
    ]);
    const before = says().length;
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dir, "..", "src", "cli.ts"), "orchestrator", "hook"],
      {
        env: { ...process.env },
        input: JSON.stringify({ hook_event_name: "Stop", transcript_path: f }),
        encoding: "utf8",
      },
    );
    expect(r.stdout).toBe("");
    expect(r.status).toBe(0);
    expect(
      says()
        .slice(before)
        .map((x) => x.data?.text),
    ).toEqual(["by the real hook, made up", "By hook."]);
  });
});
