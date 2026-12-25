// Task P21.SS2.SH1.T2: a card's comments are its Task notes. The owner's note reaches the Task's agent through the
// inbox with receipts; reports and `task note --by <agent>` are agent comments; dispatch, accept and reject are
// system comments; no stored note is rewritten.
// The same command on macOS and Windows: bun test test/task-comments.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  INBOX_COMPLETED,
  INBOX_DELIVERED,
  inboxPath,
  inboxView,
} from "../src/inbox.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  noteItem,
  planPath,
  requirePlan,
} from "../src/plan-store.ts";
import { commentKind, type TaskComment } from "../src/task-comments.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-comments-")));
process.env.FLEET_HOME = join(base, "home");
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

async function task(cwd: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: {},
    callerRole: async () => undefined,
    land: false,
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
  const r = await task(repo, "note", "T1", "Use the blue one,\nplease");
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
  expect((await task(repo, "note", "T1", text)).code).toBe(0);
  const line = inboxView(repo, "T1")[0]?.line ?? "";
  expect(line.length).toBeLessThanOrEqual(500);
  expect(line).toContain("fleetctl task comments T1");
  expect((await comments(repo)).some((c) => c.text === text)).toBe(true);
});

test("nothing is sent for an agent's note, with --no-send, or when no agent has the Task", async () => {
  const repo = await repoWithTask();
  expect((await task(repo, "note", "T1", "early")).out).toEqual(["ok"]);
  await dispatched(repo);
  for (const args of [
    ["note", "T1", "done that", "--by", "cmd-T1"],
    ["note", "T1", "seen in chat", "--by", "ty", "--no-send"],
    ["note", "T2", "not started"],
  ])
    expect(await task(repo, ...args)).toEqual({
      code: 0,
      out: ["ok"],
      err: [],
    });
  await appendEvent(repo, { kind: "ship.teardown", data: { task: "T1" } });
  expect((await task(repo, "note", "T1", "after")).out).toEqual(["ok"]);
  expect(inboxView(repo, "T1")).toEqual([]);
  expect(inboxView(repo, "T2")).toEqual([]);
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
  await task(repo, "note", "T1", "hello");
  const { out } = await task(repo, "comments", "T1");
  expect(out[1]).toMatch(/^\S+ {2}owner {2}admiral: hello \(accepted\)$/);
});
