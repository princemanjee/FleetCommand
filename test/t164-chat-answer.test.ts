// Task P10.SS1.SH1.T164: every First Mate reply to a chat line reaches the chat, not only its terminal. The Fleet
// Admiral, 19 Dec 11:43: "why diud my status update goto the terminal and not thjhe chat window i thoughgt we ficxed
// it?". The First Mate's Stop hook (`fleetctl wake hook`) reads its transcript and writes the answer to the chat's
// ledger in the thread of the owner's line, once, whether or not the window read it from the screen.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answeredFile,
  chatChunks,
  chatTurns,
  recordChatAnswers,
  transcriptOf,
} from "../src/chat-answer.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, makeRecord, readLedger } from "../src/ledger.ts";
import { runMailboxCommand, say } from "../src/mailbox.ts";
import {
  enqueueWake,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";

let tmp = "";
let repo = "";
let home = "";
const prevHome = process.env.FLEET_HOME;
beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "fc-t164-")));
  home = join(tmp, "home");
  process.env.FLEET_HOME = home;
  repo = join(tmp, "FleetCommand");
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

// The transcript's times are near now, as the owner's lines `say` writes are.
const T0 = Date.now() - 60_000;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
let n = 0;
const uuid = () => `u-${++n}-${Math.random().toString(16).slice(2, 10)}`;
// Transcript entries in the shape Claude Code writes them (recorded from a real run with a blocking Stop hook).
const prompt = (text: string, s: number) =>
  JSON.stringify({
    type: "user",
    uuid: uuid(),
    timestamp: at(s),
    message: { role: "user", content: text },
  });
const said = (text: string, s: number) =>
  JSON.stringify({
    type: "assistant",
    uuid: uuid(),
    timestamp: at(s),
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
const thinking = (s: number) =>
  JSON.stringify({
    type: "assistant",
    uuid: uuid(),
    timestamp: at(s),
    message: {
      role: "assistant",
      content: [{ type: "thinking", thinking: "" }],
    },
  });
const tool = (s: number) => [
  JSON.stringify({
    type: "assistant",
    uuid: uuid(),
    timestamp: at(s),
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }],
    },
  }),
  JSON.stringify({
    type: "user",
    uuid: uuid(),
    timestamp: at(s),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
    },
  }),
];
const stopHook = (reason: string, s: number) =>
  JSON.stringify({
    type: "user",
    isMeta: true,
    uuid: uuid(),
    timestamp: at(s),
    message: { role: "user", content: `Stop hook feedback:\n${reason}` },
  });
const queued = (text: string, s: number) =>
  JSON.stringify({
    type: "attachment",
    uuid: uuid(),
    timestamp: at(s),
    attachment: { type: "queued_command", prompt: text, commandMode: "prompt" },
  });
const screen = (root: string) =>
  `[Screen: spacedock local:FleetCommand · page overview · chat kept in ${root}]`;
const chatLine = (root: string, text: string, s: number) =>
  prompt(`${screen(root)}\n${text}`, s);

// A 3,000-character status answer, in paragraphs, as the First Mate writes one.
const LONG = Array.from(
  { length: 30 },
  (_, i) =>
    `Item ${i + 1}: the berth for task T${100 + i} is working and its last report came in on time.`,
)
  .join("\n\n")
  .padEnd(3000, " more.");

describe("T164: the answer to a chat line, read from the transcript", () => {
  it("is the text after the line, not the answer to the Stop hook that carried the turn on", () => {
    const turns = chatTurns([
      chatLine("/r", "I Need A status update.", 0),
      said("ANSWER-ONE", 5),
      stopHook("Fleet wake: 1 item needs you. Say WAKE-SEEN.", 6),
      thinking(7),
      said("WAKE-SEEN", 8),
    ]);
    expect(turns.map((t) => [t.root, t.text, t.answer])).toEqual([
      ["/r", "I Need A status update.", "ANSWER-ONE"],
    ]);
  });

  it("is the last run of words after the last tool call", () => {
    const turns = chatTurns([
      chatLine("/r", "status?", 0),
      said("Let me look.", 1),
      ...tool(2),
      said("All green,", 3),
      said("Fleet Admiral.", 4),
    ]);
    expect(turns[0]?.answer).toBe("All green,\n\nFleet Admiral.");
  });

  it("a line typed mid-turn (queued) ends the turn before it; prompts without the screen line are not chat lines", () => {
    const turns = chatTurns([
      prompt("Fleet wake: 2 items need you.", 0),
      said("Handling the wake.", 1),
      queued(`${screen("/r")}\nand the PC?`, 2),
      ...tool(3),
      said("The PC is up.", 4),
    ]);
    expect(turns.map((t) => [t.text, t.answer])).toEqual([
      ["and the PC?", "The PC is up."],
    ]);
  });

  it("an old screen line without where the chat is kept is not answered here (the window's copy covers it)", () => {
    expect(
      chatTurns([prompt("[Screen: page overview]\nhello", 0), said("hi", 1)]),
    ).toEqual([]);
  });

  it("a turn still open is not answered until the stop", () => {
    expect(
      chatTurns([chatLine("/r", "x", 0), said("partial", 1)], false).map(
        (t) => t.answer,
      ),
    ).toEqual([null]);
  });
});

function transcript(name: string, lines: string[]): string {
  const f = join(tmp, `${name}.jsonl`);
  writeFileSync(f, `${lines.join("\n")}\n`);
  return f;
}
const said$ = () =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === "message.say");
const now = () => T0 + 60_000;
const noWait = { waitMs: 0, sleep: async () => {} };

describe("T164: the Stop hook writes the answer to the chat's ledger, once", () => {
  it("a 3,000-character answer across a Stop-hook continuation lands whole, in the thread of the owner's line", async () => {
    const owner = await say(
      repo,
      "ty",
      "first-mate",
      "I Need A status update.",
      { delivered: "terminal" },
    );
    const f = transcript("long", [
      chatLine(repo, "I Need A status update.", 0),
      ...tool(1),
      said(LONG, 30),
      stopHook("Fleet wake: 1 item needs you.", 31),
      said("Wake handled.", 40),
    ]);
    const before = said$().length;
    const notes = await recordChatAnswers(f, { home, now, ...noWait });
    expect(notes).toEqual([
      `chat answer kept in thread ${owner.thread.slice(0, 8)}`,
    ]);
    const added = said$().slice(before);
    expect(
      added.every(
        (r) =>
          r.data?.from === "first-mate" &&
          r.data?.to === "admiral" &&
          r.data?.delivered === "terminal",
      ),
    ).toBe(true);
    expect(added.every((r) => r.data?.thread === owner.thread)).toBe(true);
    expect(added.map((r) => r.data?.text).join(" ")).toBe(
      LONG.replace(/\s+/g, " ").trim(),
    );
    expect(added.length).toBe(chatChunks(LONG).length);
    expect(
      added.some((r) => String(r.data?.text).includes("Wake handled")),
    ).toBe(false);

    // The next stop writes nothing again; nor does a hook that forgot what it answered (the thread holds it).
    expect(await recordChatAnswers(f, { home, now, ...noWait })).toEqual([]);
    rmSync(answeredFile(home));
    expect(await recordChatAnswers(f, { home, now, ...noWait })).toEqual([
      `chat answer already kept in thread ${owner.thread.slice(0, 8)}`,
    ]);
    expect(said$().length).toBe(before + added.length);
  });

  it("the window's copy read from the terminal is then not written (say --once), and adopts the hook's lines", async () => {
    const owner = await say(repo, "ty", "first-mate", "how is the PC?", {
      delivered: "terminal",
    });
    await recordChatAnswers(
      transcript("pc", [
        chatLine(repo, "how is the PC?", 0),
        said("The PC is up, Fleet Admiral.", 4),
      ]),
      { home, now, ...noWait },
    );
    const before = said$().length;
    const out: string[] = [];
    const code = await runMailboxCommand(
      "say",
      [
        "admiral",
        "The PC is up, Fleet Admiral.",
        "--from",
        "first-mate",
        "--thread",
        owner.id.slice(0, 8),
        "--delivered",
        "terminal",
        "--once",
        "--root",
        repo,
      ],
      { out: (l) => out.push(l), err: () => {} },
    );
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^already said [0-9a-f]{8} in thread [0-9a-f]{8}$/);
    expect(said$().length).toBe(before);
  });

  it("the window first: the hook writes nothing", async () => {
    const owner = await say(repo, "ty", "first-mate", "and the Mac?", {
      delivered: "terminal",
    });
    await say(repo, "first-mate", "admiral", "The Mac is up.", {
      thread: owner.thread,
      delivered: "terminal",
    });
    const before = said$().length;
    const notes = await recordChatAnswers(
      transcript("mac", [
        chatLine(repo, "and the Mac?", 0),
        said("The Mac is up.", 3),
      ]),
      { home, now, ...noWait },
    );
    expect(notes[0]).toContain("already kept");
    expect(said$().length).toBe(before);
  });

  it("the owner's line not in the ledger (no window kept it): the answer is still kept, in a thread of its own", async () => {
    let slept = 0;
    const before = said$().length;
    const notes = await recordChatAnswers(
      transcript("alone", [
        chatLine(repo, "anyone there?", 0),
        said("Here, Fleet Admiral.", 2),
      ]),
      {
        home,
        now,
        waitMs: 2000,
        sleep: async (ms) => {
          slept += ms;
        },
      },
    );
    expect(slept).toBe(2000);
    expect(notes[0]).toContain("chat answer kept in thread");
    expect(
      said$()
        .slice(before)
        .map((r) => r.data?.text),
    ).toEqual(["Here, Fleet Admiral."]);
  });

  it("a folder that is not a spacedock here is said, and not tried again", async () => {
    const f = transcript("elsewhere", [
      chatLine(join(tmp, "nowhere"), "x", 0),
      said("y", 1),
    ]);
    expect((await recordChatAnswers(f, { home, now, ...noWait }))[0]).toContain(
      "is not a spacedock on this machine",
    );
    expect(await recordChatAnswers(f, { home, now, ...noWait })).toEqual([]);
  });

  it("`fleetctl wake hook` as a real process keeps the answer and still hands the queued wake over", async () => {
    const owner = await say(repo, "ty", "first-mate", "proc check", {
      delivered: "terminal",
    });
    const h = join(tmp, "home-proc");
    const paths = wakeQueuePaths(h);
    const e = wakeFromRecord(
      "p",
      makeRecord({
        kind: "ship.report",
        actor: "berth-a",
        data: { state: "done", line: "task finished" },
      }),
    );
    if (e === undefined) throw new Error("no wake");
    enqueueWake(paths, e);
    const fresh = new Date().toISOString();
    const f = transcript("proc", [
      JSON.stringify({
        type: "user",
        uuid: uuid(),
        timestamp: fresh,
        message: { role: "user", content: `${screen(repo)}\nproc check` },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: uuid(),
        timestamp: fresh,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Proc answer." }],
        },
      }),
    ]);
    const before = said$().length;
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dir, "..", "src", "cli.ts"), "wake", "hook"],
      {
        env: { ...process.env, FLEET_HOME: h },
        input: JSON.stringify({
          session_id: "s",
          transcript_path: f,
          hook_event_name: "Stop",
          stop_hook_active: false,
        }),
        encoding: "utf8",
      },
    );
    expect(JSON.parse(r.stdout).decision).toBe("block");
    expect(
      said$()
        .slice(before)
        .map((x) => [x.data?.text, x.data?.thread]),
    ).toEqual([["Proc answer.", owner.thread]]);
    expect(existsSync(answeredFile(h))).toBe(true);
  });

  it("the hook input names the transcript", () => {
    expect(transcriptOf('{"transcript_path":"/t.jsonl"}')).toBe("/t.jsonl");
    expect(transcriptOf("")).toBe("");
  });
});
