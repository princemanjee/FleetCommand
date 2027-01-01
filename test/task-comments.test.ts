// Task P21.SS2.SH1.T2: a card's comments are its Task notes. The owner's note reaches the Task's agent through the
// inbox with receipts; reports and `task note --by <agent>` are agent comments; dispatch, accept and reject are
// system comments; no stored note is rewritten.
// The same command on macOS and Windows: bun test test/task-comments.test.ts
import {
  afterAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  INBOX_COMPLETED,
  INBOX_DELIVERED,
  inboxPass,
  inboxPath,
  inboxView,
  messageForAgent,
  newInboxTracker,
  sendInbox,
} from "../src/inbox.ts";
import {
  askBack,
  type CarryCall,
  carryTask,
  takeCarried,
} from "../src/inbox-carry.ts";
import { appendEvent, ledgerPath } from "../src/ledger.ts";
import { inbox } from "../src/mailbox.ts";
import { writeFirst } from "../src/owner-inputs.ts";
import { runPlanCommand, signedNoteArgs } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  noteItem,
  planPath,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import { commentKind, type TaskComment } from "../src/task-comments.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-comments-")));
process.env.FLEET_HOME = join(base, "home");
process.env.HERDR_APP_HOME = join(base, "herdr");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const id = ["-c", "user.name=t", "-c", "user.email=t@x.invalid"];
  const r = spawnSync("git", [...id, ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function repoWithTask(): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  await addItem(repo, { level: "task", id: "T2", parent: "S1", title: "U" });
  return repo;
}

// The terminals herdr-core lists: this machine's, and those of the machines linked to it (`rog/t7`).
type Row = { address: string; state: string; argv: string[] };
const agentAt = (address: string, state = "live"): Row => ({
  address,
  state,
  argv: ["claude"],
});
let terminals: Row[] | Error = [];
beforeEach(() => {
  terminals = [agentAt("t1")];
});

/** As the card sends the owner's own comment. */
const OWNER = ["--by", "admiral"];
let role: string | undefined;
/** All of the terminal's labels, for a role that holds an item of its own; else `role` alone is told. */
let labels: Record<string, string> | undefined;
let env: Record<string, string> = {};
beforeEach(() => {
  role = undefined;
  labels = undefined;
  env = {};
});

async function task(cwd: string, ...args: string[]) {
  return planGroup("task", cwd, ...args);
}

async function planGroup(
  group: "task" | "plan",
  cwd: string,
  ...args: string[]
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(group, args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env,
    callerRole: async () => role,
    ...(labels === undefined ? {} : { callerLabels: async () => labels }),
    land: false,
    core: async () => {
      if (terminals instanceof Error) throw terminals;
      const list = terminals;
      return {
        client: { call: async () => ({ terminals: list }) as never },
        close: () => {},
      };
    },
  });
  return { code, out, err };
}

async function comments(repo: string, id = "T1"): Promise<TaskComment[]> {
  const r = await task(repo, "comments", id, "--json");
  expect(r.err).toEqual([]);
  return JSON.parse(r.out.join("\n"));
}

const dispatched = (repo: string, id = "T1") =>
  appendEvent(repo, {
    kind: "ship.dispatch",
    data: { task: id, class: "claude-code", model: "sonnet" },
  });

test("the kind of a comment comes from who wrote it", () => {
  for (const by of ["admiral", "ty", "owner", "fleet-admiral", "Admiral"])
    expect(commentKind(by)).toBe("owner");
  for (const by of ["system", "fleetctl", "watcher"])
    expect(commentKind(by)).toBe("system");
  for (const by of ["cmd-T1", "alice", "first-mate"])
    expect(commentKind(by)).toBe("agent");
});

test("the owner's comment reaches the Task's agent and carries the inbox receipts", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const r = await task(
    repo,
    "note",
    "T1",
    "Use the blue one,\nplease",
    ...OWNER,
  );
  expect(r).toEqual({
    code: 0,
    out: ["ok", "sent to T1's agent as message 0001"],
    err: [],
  });
  const [m] = inboxView(repo, "T1");
  expect(m?.from).toBe("admiral");
  expect(m?.line).toStartWith(
    "Comment on card T1: Use the blue one, please [answer on the card: ",
  );
  expect(m?.line).toContain('fleetctl task note T1 "<answer>" --by cmd-T1');

  const mine = async () =>
    (await comments(repo)).find((c) => c.source === "note");
  expect(await mine()).toMatchObject({
    kind: "owner",
    by: "admiral",
    text: "Use the blue one,\nplease",
    receipt: { num: 1, state: "accepted" },
  });
  const data = { task: "T1", num: 1, request: m?.request };
  await appendEvent(repo, { kind: INBOX_DELIVERED, actor: "watcher", data });
  expect((await mine())?.receipt?.state).toBe("delivered");
  await appendEvent(repo, { kind: INBOX_COMPLETED, actor: "watcher", data });
  expect((await mine())?.receipt?.state).toBe("completed");
  // The receipts are the ledger's: a message file that is gone changes nothing.
  rmSync(inboxPath(repo, "T1"), { recursive: true });
  expect((await mine())?.receipt).toMatchObject({ num: 1, state: "completed" });
});

test("a long comment is cut to one inbox line and stays whole on the card", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const text = "word ".repeat(300).trim();
  expect((await task(repo, "note", "T1", text, ...OWNER)).code).toBe(0);
  const line = inboxView(repo, "T1")[0]?.line ?? "";
  expect(line.length).toBeLessThanOrEqual(500);
  expect(line).toContain("fleetctl task comments T1");
  expect((await comments(repo)).some((c) => c.text === text)).toBe(true);
});

test("nothing is sent, or said to be, for an agent's note or with --no-send", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  for (const args of [
    ["note", "T1", "done that", "--by", "cmd-T1"],
    ["note", "T1", "seen in chat", "--by", "ty", "--no-send"],
  ])
    expect(await task(repo, ...args)).toEqual({
      code: 0,
      out: ["ok"],
      err: [],
    });
  expect(inboxView(repo, "T1")).toEqual([]);
  expect((await comments(repo)).some((c) => c.notSent)).toBe(false);
});

test("with no agent running the comment is saved, not sent, and says so for good", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const why = "no agent is running on this Task";
  // Dispatched and never torn down, but its terminal has ended, holds only a shell, or is gone.
  const ended: Row[][] = [
    [agentAt("t1", "finished")],
    [
      {
        ...agentAt("t1"),
        argv: ["zsh"],
        labels: { "fleet.role": "commander", "fleet.task": "T1" },
      } as Row,
    ],
    [],
  ];
  for (const [i, rows] of ended.entries()) {
    terminals = rows;
    expect(await task(repo, "note", "T1", `late ${i}`, ...OWNER)).toEqual({
      code: 0,
      out: ["ok", `not sent: ${why}`],
      err: [],
    });
  }
  expect(inboxView(repo, "T1")).toEqual([]);
  terminals = [agentAt("t2")];
  const mine = (await comments(repo)).filter((c) => c.kind === "owner");
  expect(mine.map((c) => [c.notSent, c.receipt])).toEqual(
    ended.map(() => [why, undefined]),
  );
});

test("an asleep agent still gets the comment: the watcher wakes it for the message", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  await appendEvent(repo, { kind: "ship.sleep", data: { task: "T1" } });
  terminals = [];
  expect((await task(repo, "note", "T1", "wake up", ...OWNER)).out).toEqual([
    "ok",
    "sent to T1's agent as message 0001; it is asleep and wakes for it",
  ]);
});

test("an agent on another machine gets it through that machine, or the card says why not", async () => {
  const repo = await repoWithTask();
  // Dispatched there: this machine's ledger has no dispatch, only the shared plan names the machine.
  await setItem(repo, "T1", { machine: "far-pc" });
  terminals = [agentAt("far-pc/t7")];
  expect((await task(repo, "note", "T1", "hello there", ...OWNER)).out).toEqual(
    ["ok", "sent to T1's agent on far-pc as message 0001"],
  );
  expect(inboxView(repo, "T1").length).toBe(1);

  terminals = [];
  const why =
    "its agent was started on far-pc, and this machine sees none running there (it has ended, or far-pc is not connected)";
  expect((await task(repo, "note", "T1", "again", ...OWNER)).out).toEqual([
    "ok",
    `not sent: ${why}`,
  ]);
  expect(inboxView(repo, "T1").length).toBe(1);
  const all = await comments(repo);
  expect(all.find((c) => c.text === "again")?.notSent).toBe(why);
  // The first one is still in the inbox, and its agent is gone before it was typed.
  expect(all.find((c) => c.text === "hello there")?.receipt).toMatchObject({
    state: "accepted",
    stuck: why,
  });
});

test("when herdr-core gives no answer the comment is saved and the reason is said", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  terminals = new Error("no herdr-core is running");
  expect((await task(repo, "note", "T1", "anyone?", ...OWNER)).out).toEqual([
    "ok",
    "not sent: could not see whether an agent is running (no herdr-core is running)",
  ]);
  expect(inboxView(repo, "T1")).toEqual([]);
});

test("a comment for another machine's agent goes through that machine's inbox, under the number it has there", async () => {
  const repo = await repoWithTask();
  const name = basename(repo);
  const far = join(base, `far-${name}`, name);
  mkdirSync(far, { recursive: true });
  git(far, "init", "-q", "-b", "main");
  const fleetHome = join(base, `far-${name}`, "home");
  commission(far, { fleetHome });
  await sendInbox(far, "T1", "an earlier order there");

  terminals = [agentAt("far-pc/t7")];
  await task(repo, "note", "T1", "hello", ...OWNER);
  const typed: string[] = [];
  const pass = (root: string, address: string) =>
    inboxPass(
      root,
      "T1",
      { ...agentAt(address), status: { state: "idle" } } as never,
      async (_a, text) => {
        typed.push(text);
      },
      newInboxTracker(),
      { settleMs: 0 },
    );
  // This machine types nothing there itself: that machine does.
  await pass(repo, "far-pc/t7");
  expect(typed).toEqual([]);
  const call: CarryCall = async (_machine, ask) => ({
    answer: await takeCarried(ask, {
      fleetHome,
      core: async () => {
        throw new Error("no core");
      },
    }),
  });
  const o = { spacedock: name, call };
  await carryTask(repo, "T1", "far-pc", o);
  await pass(far, "t7");
  await pass(far, "t7");
  await pass(far, "t7");
  expect(typed.length).toBe(2);
  expect(typed[1]).toContain("Comment on card T1: hello");
  expect(typed[1]).toContain("fleetctl inbox ack T1 2");
  // Its receipts come back to the card.
  await askBack(repo, "T1", o);
  const mine = (await comments(repo)).find((c) => c.text === "hello");
  expect(mine?.receipt).toMatchObject({ num: 1, state: "completed" });
});

test("Escape and control characters never reach the agent's terminal", async () => {
  const repo = await repoWithTask();
  const bad = "a\x1b[31mred\x1b[0m\x03 b\x07\x9bc\x7fd";
  await task(repo, "note", "T1", bad, ...OWNER);
  await sendInbox(repo, "T1", bad);
  // One written by an older fleetctl stands in its file as it was.
  const old = join(inboxPath(repo, "T1"), "0003.msg");
  writeFileSync(old, `from: supervisor\nsent: x\n\n${bad}\n`);
  const lines = inboxView(repo, "T1").map((m) => m.line);
  expect(lines[0]).toStartWith("Comment on card T1: ared b c d [answer");
  expect(lines[1]).toBe("ared b c d");
  expect(messageForAgent("T1", 3, bad)).toContain(": ared b c d (when");
});

test("a comment whose receipt could not be written was sent all the same, and a retry sends no second one", async () => {
  const repo = await repoWithTask();
  const at = "2026-12-25T10:00:00.000Z";
  const say = () => task(repo, "note", "T1", "blue", ...OWNER, "--at", at);
  await dispatched(repo);
  const ledger = ledgerPath(repo);
  chmodSync(ledger, 0o444);
  let first: Awaited<ReturnType<typeof say>>;
  try {
    first = await say();
  } finally {
    chmodSync(ledger, 0o644);
  }
  expect(first).toEqual({
    code: 0,
    out: ["ok", "sent to T1's agent as message 0001"],
    err: [],
  });
  const card = (await comments(repo)).find((c) => c.text === "blue");
  expect(card?.receipt).toMatchObject({
    num: 1,
    state: "accepted",
  });
  expect((await say()).out[1]).toBe("sent to T1's agent as message 0001");
  expect(inboxView(repo, "T1").length).toBe(1);
  // The same id once more, straight into the inbox: the same message.
  const { request } = inboxView(repo, "T1")[0] ?? { request: "" };
  expect((await sendInbox(repo, "T1", "blue", { request })).num).toBe(1);
  expect(inboxView(repo, "T1").length).toBe(1);
});

test("a comment that looks like fleetctl's own option is text", async () => {
  const { extractFleetFlag } = await import("../src/fleets.ts");
  const repo = await repoWithTask();
  for (const text of ["--fleet=pc", "--fleet", "--fleet-cwd=/x", "--"]) {
    const args = ["task", "note", "T1", `--text=${text}`, "--by", "admiral"];
    expect(extractFleetFlag(args)).toEqual({ rest: args });
    expect((await task(repo, ...args.slice(1))).code).toBe(0);
    expect((await comments(repo)).at(-1)?.text).toBe(text);
  }
});

test("a note written in the agent's isolated copy is the agent's, with or without --by", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const berth = join(repo, ".fleet", "spacedock", "cmd-T1");
  git(repo, "worktree", "add", "-q", "-b", "fleet/cmd/T1", berth);
  expect(await task(berth, "note", "T1", "Blue it is")).toEqual({
    code: 0,
    out: ["ok"],
    err: [],
  });
  expect(inboxView(repo, "T1")).toEqual([]);
  expect((await comments(repo)).at(-1)).toMatchObject({
    kind: "agent",
    by: "cmd-T1",
    text: "Blue it is",
  });
});

test("reports are agent comments; dispatch, accept and reject are system comments, in time order", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const report = (actor: string, state: string, line: string) =>
    appendEvent(repo, { kind: "ship.report", actor, data: { state, line } });
  await report("cmd-T1", "done", "built it");
  await report("cmd-T2", "working", "another Task");
  expect((await task(repo, "accept", "T1", "Good")).code).toBe(0);
  expect((await task(repo, "reject", "T1", "Not blue")).code).toBe(0);
  const got = (await comments(repo)).map((c) => [c.kind, c.source, c.text]);
  expect(got).toEqual([
    ["system", "dispatch", "Dispatched to claude-code (sonnet)"],
    ["agent", "report", "built it"],
    ["system", "accept", 'Accepted: "Good"'],
    ["system", "reject", 'Rejected: "Not blue"'],
  ]);
});

test("old records show in place: notes byte for byte, a past acceptance and a past rejection once", async () => {
  const repo = await repoWithTask();
  const at = (s: string) => ({ planNow: () => new Date(s) });
  await noteItem(repo, "T1", "old words", "ty", at("2026-11-01T10:00:00Z"));
  await noteItem(repo, "T1", "old reply", "alice", at("2026-11-01T11:00:00Z"));
  await noteItem(repo, "T1", "Window proof", "system");
  // Before this Task a rejection was in the ledger only as the lesson it proposed, an acceptance only on the Task.
  await appendEvent(repo, {
    kind: "memory.lesson_proposed",
    actor: "fleetctl",
    data: { target: "T1", words: "too slow", source: "reject:T1" },
  });
  await acceptItem(repo, "T1", "fine now");
  const before = readFileSync(planPath(repo), "utf8");
  const got = (await comments(repo)).map((c) => [c.kind, c.by, c.text]);
  expect(got).toEqual([
    ["owner", "ty", "old words"],
    ["agent", "alice", "old reply"],
    ["system", "system", "Window proof"],
    ["system", "system", 'Rejected: "too slow"'],
    ["system", "system", 'Accepted: "fine now"'],
  ]);
  expect(readFileSync(planPath(repo), "utf8")).toBe(before);
  expect(findItem(requirePlan(repo), "T1").notes?.length).toBe(3);
});

test("the delegate's own note is not doubled by the dispatch record", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  await noteItem(repo, "T1", "Dispatched to claude-code", "system");
  expect((await comments(repo)).map((c) => c.text)).toEqual([
    "Dispatched to claude-code",
  ]);
});

test("without --json each comment is a readable line", async () => {
  const repo = await repoWithTask();
  expect((await task(repo, "comments", "T1")).out).toEqual(["no comments"]);
  await dispatched(repo);
  await task(repo, "note", "T1", "hello", ...OWNER);
  const { out } = await task(repo, "comments", "T1");
  expect(out.find((l) => l.includes("owner"))).toMatch(
    /^\S+ {2}owner {2}admiral: hello \(accepted\)$/,
  );
});

test("with no --by and no agent known the note is refused, and the refusal names --by", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  // Over ssh: no copy, no terminal of Herdr's, no name. A reserved name from the environment is none either.
  for (const e of [{}, { FLEET_AGENT: "admiral" }, { FLEET_AGENT: " " }]) {
    env = e as Record<string, string>;
    const r = await task(repo, "note", "T1", "from ssh");
    expect([r.code, r.out]).toEqual([1, []]);
    expect(r.err.join()).toContain("--by <name>");
  }
  expect((await comments(repo)).filter((c) => c.source === "note")).toEqual([]);
});

test("with no --by and no agent known the hand-over is refused, and nothing is written", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const before = readFileSync(planPath(repo), "utf8");
  const hand = ["handoff", "T1", "--to", "bob", "--note", "from ssh"];
  for (const e of [{}, { FLEET_AGENT: "admiral" }, { FLEET_AGENT: " " }]) {
    env = e as Record<string, string>;
    const r = await task(repo, ...hand);
    expect([r.code, r.out]).toEqual([1, []]);
    expect(r.err.join()).toContain("--by <name>");
  }
  expect(readFileSync(planPath(repo), "utf8")).toBe(before);
  expect(inbox(repo, "bob")).toEqual([]);
  // Nor on the way to another machine.
  await expect(
    signedNoteArgs(["task", ...hand], {
      cwd: repo,
      env: {},
      out: () => {},
      err: () => {},
    }),
  ).rejects.toThrow("--by <name>");
});

test("with no --by the note takes the agent's name, and is sent to nobody", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  env = { FLEET_AGENT: "alice" };
  expect(await task(repo, "note", "T1", "from a script")).toEqual({
    code: 0,
    out: ["ok"],
    err: [],
  });
  expect((await comments(repo)).at(-1)).toMatchObject({
    kind: "agent",
    by: "alice",
  });
  expect(inboxView(repo, "T1")).toEqual([]);
});

test("the owner's own note from the window keeps the owner's name", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  env = WINDOW;
  // Later than the dispatch for certain: of two records of one millisecond the dispatch could come last.
  const at = new Date(Date.now() + 1000).toISOString();
  const input = ownerInput("oi-own", "Keep it", at);
  const args = ["Keep it", ...OWNER, "--input", input, "--at", at];
  expect((await task(repo, "note", "T1", ...args)).err).toEqual([]);
  // The dispatch record can carry the note's millisecond and sort after it.
  const kept = (await comments(repo)).find((c) => c.text === "Keep it");
  expect(kept).toMatchObject({ kind: "owner", by: "admiral" });
});

test("an agent signs only as itself: not from its copy, not from its terminal under another name", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const berth = join(repo, ".fleet", "spacedock", "cmd-T1");
  git(repo, "worktree", "add", "-q", "-b", "fleet/cmd/T1", berth);
  for (const by of [
    ...["admiral", "ty", "Owner", "fleet-admiral", "Fleet Admiral"],
    ...["system", " SYSTEM ", "fleetctl", "watcher", "FleetCommand"],
    ...["first-mate", "supervisor", "cmd-T2", " "],
  ]) {
    role = undefined;
    env = {};
    const copy = await task(berth, "note", "T1", "I am he", "--by", by);
    expect(copy.code).toBe(1);
    expect(copy.err.join()).toContain("an agent signs only as itself");
    // Outside its copy, its terminal's role tells.
    role = "commander";
    expect((await task(repo, "note", "T1", "I am he", "--by", by)).code).toBe(
      1,
    );
    // The same name from the environment, with no --by; and handed on with a Task.
    env = { FLEET_AGENT: by };
    if (by.trim() !== "")
      expect((await task(repo, "note", "T1", "I am he")).code).toBe(1);
    env = { FLEET_COMMANDER_TASK: "T1" };
    const hand = ["handoff", "T1", "--to", "bob", "--by", by];
    expect((await task(repo, ...hand)).code).toBe(1);
  }
  // In its copy any other name is refused too, not only a reserved one.
  role = undefined;
  env = {};
  expect((await task(berth, "note", "T1", "x", "--by", "alice")).code).toBe(1);
  role = "commander";
  // With no name it is itself, not the owner; one that cannot be named is asked to say who it is.
  expect((await task(repo, "note", "T1", "who?")).code).toBe(1);
  env = { FLEET_COMMANDER_TASK: "T1" };
  expect((await task(repo, "note", "T1", "it is me")).code).toBe(0);
  expect((await comments(repo)).filter((c) => c.source === "note")).toEqual([
    expect.objectContaining({ by: "cmd-T1", kind: "agent", text: "it is me" }),
  ]);
  // Its own name, as the message tells it to sign, from its copy; and a captain's, which has no Task.
  env = {};
  const own = await task(berth, "note", "T1", "mine", "--by", "cmd-t1");
  expect(own.err).toEqual([]);
  role = "captain";
  // A Captain writes on the Tasks of its own Ship only (src/plan-rights.ts).
  labels = { "fleet.role": "captain", "fleet.ship": "S2" };
  const other = await task(repo, "note", "T1", "x", "--by", "captain-S2");
  expect(other.code).toBe(1);
  expect(other.err.join()).toContain("changes only S2");
  labels = { "fleet.role": "captain", "fleet.ship": "S1" };
  expect(
    (await task(repo, "note", "T1", "ours", "--by", "captain-S1")).code,
  ).toBe(0);
  expect((await comments(repo)).slice(-2).map((c) => c.by)).toEqual([
    "cmd-T1",
    "captain-S1",
  ]);
  expect(inboxView(repo, "T1")).toEqual([]);
});

/** An owner input as FleetView's first write keeps it, in this test's own fleet home. */
function ownerInput(id: string, text: string, at: string): string {
  writeFirst(join(base, "home", "owner-inputs"), {
    ...{ v: 1, id, at, kind: "card-comment", task: "T1", text },
  });
  return id;
}
/** The environment of a command that FleetView starts. */
const WINDOW = {
  FLEET_HOME: join(base, "home"),
  HERDR_APP_HOME: join(base, "herdr"),
};

test("the First Mate and the Orchestrator sign as themselves, never as the owner", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  for (const lead of ["first-mate", "orchestrator"]) {
    role = lead;
    expect((await task(repo, "note", "T1", `by ${lead}`)).err).toEqual([]);
    expect(
      (await task(repo, "note", "T1", `named ${lead}`, "--by", lead)).out,
    ).toEqual(["ok"]);
    for (const by of ["admiral", "ty", "Fleet Admiral", "system"]) {
      const r = await task(repo, "note", "T1", "as him", "--by", by);
      expect(r.code).toBe(1);
      expect(r.err.join()).toContain(`give --by ${lead}`);
    }
    // An owner input that holds other words shows nothing.
    env = WINDOW;
    const at = new Date().toISOString();
    const input = ownerInput(`oi-${lead}`, "his own words", at);
    const r = await task(
      ...([repo, "note", "T1", "as him", ...OWNER] as const),
      ...["--input", input],
    );
    expect(r.code).toBe(1);
    env = {};
    // The note of a hand-over is signed by the same rule, and that of a delegation is the system's.
    const hand = ["handoff", "T1", "--to", "bob", "--note", "yours"];
    expect((await task(repo, ...hand)).err).toEqual([]);
  }
  const notes = (await comments(repo)).filter((c) => c.source === "note");
  expect(notes.map((c) => [c.by, c.kind])).toEqual(
    ["first-mate", "orchestrator"].flatMap((l) =>
      Array(3).fill([l, "agent"] as [string, string]),
    ),
  );
  expect(inboxView(repo, "T1")).toEqual([]);
});

test("a delegation's note is the system's, whoever delegates", async () => {
  const repo = await repoWithTask();
  const out: string[] = [];
  const code = await runPlanCommand(
    "task",
    ["delegate", "T1", "--class", "claude-code"],
    {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: repo,
      env: {},
      callerRole: async () => "first-mate",
      dispatch: async () => ({ code: 0, err: [] }),
    },
  );
  expect([code, ...out]).toEqual([0, "delegated T1 to claude-code"]);
  const [note] = await comments(repo);
  expect(note).toMatchObject({ by: "system", kind: "system" });
});

test("FleetView's comment is the owner's also when the First Mate's terminal started its window", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  role = "first-mate";
  env = WINDOW;
  const at = new Date().toISOString();
  const input = ownerInput("oi-window", "Use blue", at);
  const say = (...a: string[]) =>
    task(repo, "note", "T1", ...a, "--input", input);
  expect((await say("Use blue", ...OWNER, "--at", at)).out).toEqual([
    "ok",
    "sent to T1's agent as message 0001",
  ]);
  // A line comment holds the words among others.
  const line = ["Comment on a.txt:2: Use blue", "--by", "ty", "--no-send"];
  expect((await say(...line)).out).toEqual(["ok"]);
  const mine = (await comments(repo)).filter((c) => c.source === "note");
  expect(mine.map((c) => [c.by, c.kind, c.unsure])).toEqual([
    ["admiral", "owner", undefined],
    ["ty", "owner", undefined],
  ]);
});

test("when herdr-core cannot say whose terminal it is, no note is signed as the owner", async () => {
  const repo = await repoWithTask();
  const run = async (tty: string, ...args: string[]) => {
    const err: string[] = [];
    const code = await runPlanCommand("task", ["note", "T1", "x", ...args], {
      out: () => {},
      err: (l) => err.push(l),
      cwd: repo,
      env: { HC_TERMINAL_ID: tty },
      callerRole: async () => {
        throw new Error("no answer");
      },
    });
    return `${code} ${err.join()}`;
  };
  expect(await run("t1")).toContain("does not answer");
  expect(await run("t1", ...OWNER, "--no-send")).toContain("does not answer");
  expect(await run("t1", "--by", "first-mate")).toBe("0 ");
  // In no terminal of Herdr's the owner signs by name; with none, the note is refused.
  expect(await run("")).toContain("--by <name>");
  expect(await run("", ...OWNER, "--no-send")).toBe("0 ");
  const notes = (await comments(repo)).filter((c) => c.source === "note");
  expect(notes.map((c) => c.by)).toEqual(["first-mate", "admiral"]);
});

test("an old note by admiral that no owner input matches says so, and stands as it was", async () => {
  const repo = await repoWithTask();
  const old = (text: string, ts: string) =>
    noteItem(repo, "T1", text, "admiral", { planNow: () => new Date(ts) });
  await old("whose is this?", "2026-12-20T10:00:00.000Z");
  await old("Make it blue", "2026-12-20T11:00:05.000Z");
  await old("Make it red", "2026-12-20T12:00:00.000Z");
  ownerInput("oi-old", "Make it blue", "2026-12-20T11:00:00.000Z");
  // The same words, but an hour before.
  ownerInput("oi-far", "Make it red", "2026-12-20T11:00:00.000Z");
  const before = readFileSync(planPath(repo), "utf8");
  expect((await comments(repo)).map((c) => [c.text, c.unsure])).toEqual([
    ["whose is this?", true],
    ["Make it blue", undefined],
    ["Make it red", true],
  ]);
  expect((await task(repo, "comments", "T1")).out[0]).toContain(
    "Fleet Admiral or First Mate: whose is this?",
  );
  expect(readFileSync(planPath(repo), "utf8")).toBe(before);
  // One written now, in the owner's own terminal, is known to be the owner's.
  await task(repo, "note", "T1", "mine", ...OWNER, "--no-send");
  expect((await comments(repo)).at(-1)?.unsure).toBeUndefined();
});

test("a note for another machine is signed before it goes there", async () => {
  const repo = await repoWithTask();
  const at = new Date().toISOString();
  const input = ownerInput("oi-there", "Use blue", at);
  const signed = (as: string | undefined, ...args: string[]) =>
    signedNoteArgs(args, {
      ...{ out: () => {}, err: () => {}, cwd: repo, env: WINDOW },
      callerRole: async () => as,
    });
  const note = ["task", "note", "T1", "Use blue"];
  expect(await signed("first-mate", ...note)).toEqual([
    ...["task", "note", "--by", "first-mate", "T1", "Use blue"],
  ]);
  await expect(signed("first-mate", ...note, ...OWNER)).rejects.toThrow(
    "First Mate's terminal",
  );
  const mine = [...note, "--input", input, "--by=admiral", "--at", at];
  expect(await signed("first-mate", ...mine)).toEqual([
    ...["task", "note", "--by", "admiral", "T1", "Use blue", "--at", at],
  ]);
  // With no name and no agent it is refused here; what stands after -- is text.
  const text = ["task", "note", "T1", "--", "--by"];
  await expect(signed(undefined, ...text)).rejects.toThrow("--by <name>");
  expect(await signed("first-mate", "task", "list")).toEqual(["task", "list"]);
});

test("a comment may start with dashes", async () => {
  const repo = await repoWithTask();
  for (const args of [
    ["-- see above"],
    ["--by the way, use blue"],
    ["--text", "--by"],
    ["--", "--no-send"],
  ])
    expect(await task(repo, "note", "T1", ...OWNER, ...args)).toMatchObject({
      code: 0,
      err: [],
    });
  expect(
    (await comments(repo))
      .filter((c) => c.source === "note")
      .map((c) => c.text),
  ).toEqual(["-- see above", "--by the way, use blue", "--by", "--no-send"]);
  // A mistyped option is still refused.
  expect((await task(repo, "note", "T1", "words", "--bye", "alice")).code).toBe(
    1,
  );
});

test("a comment sent again with its time is written and sent once", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  const again = ["--at", "2026-12-25T10:00:00.000Z", ...OWNER];
  const first = await task(repo, "note", "T1", "blue", ...again);
  expect(first.out[1]).toBe("sent to T1's agent as message 0001");
  expect((await task(repo, "note", "T1", "blue", ...again)).out[1]).toBe(
    "sent to T1's agent as message 0001",
  );
  expect(inboxView(repo, "T1").length).toBe(1);
  // Saved the first time, but its command ended before the send: the retry sends it.
  await noteItem(repo, "T1", "red", "admiral", {
    planNow: () => new Date("2026-12-25T11:00:00.000Z"),
  });
  const at = ["--at", "2026-12-25T11:00:00.000Z", ...OWNER];
  expect((await task(repo, "note", "T1", "red", ...at)).out[1]).toBe(
    "sent to T1's agent as message 0002",
  );
  const mine = (await comments(repo)).filter((c) => c.source === "note");
  expect(mine.map((c) => c.text)).toEqual(["blue", "red"]);
  expect((await task(repo, "note", "T1", "x", "--at", "noon")).code).toBe(1);
});

test("a send that fails after the note is saved is no failure to try again: the card says why", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  // The inbox cannot be made: a file stands where its folder goes.
  mkdirSync(join(repo, ".fleet", "ledger", "inbox"), { recursive: true });
  writeFileSync(inboxPath(repo, "T1"), "");
  const r = await task(repo, "note", "T1", "blue", ...OWNER);
  expect(r.code).toBe(0);
  expect(r.out[1]).toStartWith("not sent: ");
  const [mine] = (await comments(repo)).filter((c) => c.source === "note");
  expect(mine?.notSent).toBe(r.out[1]?.slice("not sent: ".length) as string);
});

test("--counts gives each Task's number of comments, the same as its list", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  await task(repo, "note", "T1", "blue", ...OWNER);
  await appendEvent(repo, {
    kind: "ship.report",
    actor: "cmd-T1",
    data: { state: "done", line: "built it" },
  });
  await task(repo, "reject", "T1", "not blue");
  const r = await task(repo, "comments", "--counts", "--json");
  expect(JSON.parse(r.out.join("\n"))).toEqual({ T1: 4 });
  expect((await comments(repo)).length).toBe(4);
});

test("plan ls --json gives each row its number of comments, so the Plan page needs no count read", async () => {
  const repo = await repoWithTask();
  await dispatched(repo);
  await task(repo, "note", "T1", "blue", ...OWNER);
  const r = await planGroup("plan", repo, "ls", "--json");
  const rows = JSON.parse(r.out.join("\n")) as {
    id: string;
    comments: number;
  }[];
  expect(rows.find((x) => x.id === "T1")?.comments).toBe(2);
  expect(rows.every((x) => typeof x.comments === "number")).toBe(true);
});
