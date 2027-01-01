// An order reaches a busy agent at its next step, and done is refused while an order is unread (task
// P30.SS1.SH1.T83). On 25 Dec three messages were sent to a working agent; it saw the first, reported done and
// never saw the other two.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runReportStatus } from "../src/ask-tool.ts";
import { COMMANDER_ENV } from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { HcRpcError } from "../src/herdr/client.ts";
import {
  claimMessage,
  giveUnread,
  type InboxCore,
  inboxPass,
  inboxView,
  messageForAgent,
  newInboxTracker,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import {
  inboxHookInstalled,
  installInboxHook,
  OPENCODE_INBOX_FILE,
  runInboxHook,
} from "../src/inbox-hook.ts";
import { tellUnread } from "../src/inbox-unread.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { SESSION_EVENT } from "../src/native-session.ts";
import { type ReportOptions, report } from "../src/report.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { proveBerth } from "./berth-work.ts";
import { findSh } from "./find-sh.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t83-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const TASK = "7";
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
let n = 0;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

/** A commissioned repo with the Task's isolated copy, as dispatch makes it. */
function withBerth(): { repo: string; berth: string } {
  const repo = sampleRepo();
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  const berth = join(repo, ".fleet", "spacedock", `cmd-${TASK}`);
  git(repo, "worktree", "add", "-q", "-b", `fleet/cmd/${TASK}`, berth);
  writeFileSync(join(berth, "work.txt"), "built\n"); // a build Task with no change cannot report done
  git(berth, "add", "work.txt");
  git(berth, "commit", "-q", "-m", "work");
  return { repo, berth };
}

const records = (repo: string, kind: string) =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === kind);

const mine = { [COMMANDER_ENV]: TASK };
const event = (name: string, more: Record<string, unknown> = {}) =>
  JSON.stringify({ hook_event_name: name, session_id: "s1", ...more });

const hook = (
  repo: string,
  stdin: string,
  harness = "claude-code",
  env: Record<string, string | undefined> = mine,
) => runInboxHook(stdin, { repo, task: TASK, harness }, { env });

const term = (state: "idle" | "working" | "blocked", created = 0) =>
  ({
    address: "t1",
    state: "running",
    status: { state },
    created_ms: created,
    labels: {},
  }) as never;

async function cli(repo: string, core: unknown, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand([...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    core: core as () => Promise<InboxCore>,
  });
  return { code, out, err };
}

const noCore = async () => {
  throw new Error("no core here");
};

/** A core whose one agent of the Task is mid-turn. */
const midTurn = async () => ({
  client: {
    call: async (method: string) => {
      if (method === "terminal.list")
        return {
          terminals: [
            { address: "t9", state: "running", status: { state: "working" } },
          ],
        };
      if (method === "terminal.read")
        return {
          complete: true,
          how: "screen",
          text: "✻ Doing… (1m 28s · ↓ 6.5k tokens · esc to interrupt)\n❯ \n",
        };
      throw new Error(`unexpected ${method}`);
    },
  },
  close: () => {},
});

const reportOptions = (berth: string): ReportOptions => ({
  cwd: berth,
  push: false,
  transcripts: null,
  heredocScan: null,
  pane: null,
  mirrorDir: null,
});

describe("the hook after a tool call", () => {
  test("gives every waiting message, whole, in order, each once", async () => {
    const repo = sampleRepo();
    for (const l of ["first", "second", "third"])
      await sendInbox(repo, TASK, l);
    const out = JSON.parse(await hook(repo, event("PostToolUse")));
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    const text = out.hookSpecificOutput.additionalContext as string;
    const at = ["first", "second", "third"].map((l, i) =>
      text.indexOf(messageForAgent(TASK, i + 1, l)),
    );
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(await hook(repo, event("PostToolUse"))).toBe("");
    expect(await hook(repo, event("Stop"))).toBe("");
    expect(records(repo, "inbox.delivered").map((r) => r.data?.num)).toEqual([
      1, 2, 3,
    ]);
    // the watcher types none of them again
    const typed: string[] = [];
    await inboxPass(
      repo,
      TASK,
      term("idle"),
      async (_a, t) => {
        typed.push(t);
      },
      newInboxTracker(),
    );
    expect(typed).toEqual([]);
  });

  test("tools that end together give each message once", async () => {
    const repo = sampleRepo();
    for (let i = 0; i < 5; i++) await sendInbox(repo, TASK, `order ${i}`);
    const outs = await Promise.all(
      Array.from({ length: 4 }, () => hook(repo, event("PostToolUse"))),
    );
    expect(outs.filter((o) => o !== "")).toHaveLength(1);
    for (let i = 0; i < 5; i++)
      expect(outs.join("").split(`order ${i} (when`).length - 1).toBe(2); // to the agent, and on its screen
  });

  test("a turn about to end goes on with the messages", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "not yet");
    const out = JSON.parse(await hook(repo, event("Stop")));
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("not yet");
  });

  test("a failed tool call is a step too", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "steer");
    const out = JSON.parse(await hook(repo, event("PostToolUseFailure")));
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUseFailure");
  });

  test("a subagent, a helper program and another session never take the agent's messages", async () => {
    const repo = sampleRepo();
    await appendEvent(repo, {
      kind: SESSION_EVENT,
      data: { task: TASK, class: "claude-code", session: "s1" },
    });
    await sendInbox(repo, TASK, "for the agent");
    const step = "PostToolUse";
    expect(await hook(repo, event(step, { agent_id: "a1" }))).toBe("");
    expect(await hook(repo, event(step), "claude-code", {})).toBe("");
    expect(await hook(repo, event(step, { session_id: "other" }))).toBe("");
    expect(inboxView(repo, TASK)[0]?.state).toBe("accepted");
    expect(await hook(repo, event(step))).toContain("for the agent");
  });

  test("more than one answer can hold is given over several steps, none cut", async () => {
    const repo = sampleRepo();
    const lines = Array.from({ length: 24 }, (_, i) =>
      `order ${i} `.padEnd(480, "x"),
    );
    for (const l of lines) await sendInbox(repo, TASK, l);
    const got: string[] = [];
    for (let i = 0; i < 10; i++) {
      const o = await hook(repo, event("PostToolUse"));
      if (o === "") break;
      const text = JSON.parse(o).hookSpecificOutput.additionalContext as string;
      expect(text.length).toBeLessThan(10_000);
      got.push(text);
    }
    expect(got.length).toBeGreaterThan(1);
    const all = got.join("\n");
    const at = lines.map((l) => all.indexOf(l));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("bad input and an empty inbox say nothing", async () => {
    const repo = sampleRepo();
    expect(await hook(repo, "not json")).toBe("");
    expect(await hook(repo, event("PostToolUse"))).toBe("");
  });

  test("Antigravity gets them before its next model call, never in a subagent", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "steer");
    const call = (root: string, name = "PreInvocation") =>
      hook(
        repo,
        JSON.stringify({
          hookEventName: name,
          conversationId: "c1",
          rootConversationId: root,
        }),
        "antigravity",
      );
    expect(await call("c0")).toBe("{}");
    const out = JSON.parse(await call("c1"));
    expect(out.injectSteps).toHaveLength(1);
    expect(out.injectSteps[0].userMessage).toContain("steer");
    expect(await call("c1")).toBe("{}");
    await sendInbox(repo, TASK, "one more");
    const stop = JSON.parse(await call("c1", "Stop"));
    expect(stop.decision).toBe("continue");
    expect(stop.reason).toContain("one more");
  });
});

describe("the hook dispatch writes", () => {
  const program = ["fleetctl-test"];

  test("Claude Code: after each tool call and at the end of a turn, other hooks kept, never doubled", () => {
    const { repo, berth } = withBerth();
    mkdirSync(join(berth, ".claude"), { recursive: true });
    const file = join(berth, ".claude", "settings.local.json");
    writeFileSync(
      file,
      JSON.stringify({
        permissions: { allow: ["x"] },
        hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] },
      }),
    );
    expect(inboxHookInstalled(berth)).toBe(false);
    for (let i = 0; i < 2; i++)
      installInboxHook({
        berth,
        repo,
        task: TASK,
        harness: "claude-code",
        program,
      });
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.permissions.allow).toEqual(["x"]);
    expect(doc.hooks.Stop).toHaveLength(2);
    expect(doc.hooks.PostToolUse).toHaveLength(1);
    expect(doc.hooks.PostToolUseFailure).toHaveLength(1);
    expect(doc.hooks.PostToolUse[0].hooks[0].command).toContain(
      "fleetctl-test inbox hook --repo",
    );
    expect(inboxHookInstalled(berth)).toBe(true);
    const st = spawnSync("git", ["status", "--porcelain"], {
      cwd: berth,
      encoding: "utf8",
    });
    expect(st.stdout).not.toContain("settings.local.json");
  });

  test("a harness with no such hook gets none", () => {
    const { repo, berth } = withBerth();
    expect(
      installInboxHook({ berth, repo, task: TASK, harness: "gemini" }),
    ).toBeNull();
    expect(inboxHookInstalled(berth)).toBe(false);
  });

  test("the command it writes, run as Claude Code runs it, gives the message", async () => {
    const { repo, berth } = withBerth();
    const r = installInboxHook({
      berth,
      repo,
      task: TASK,
      harness: "claude-code",
      program: [process.execPath, CLI],
    });
    await sendInbox(repo, TASK, "steer left");
    const run = spawnSync(findSh(), ["-c", r?.command as string], {
      cwd: berth,
      input: event("PostToolUse"),
      encoding: "utf8",
      env: { ...process.env, ...mine },
    });
    expect(run.status).toBe(0);
    expect(
      JSON.parse(run.stdout).hookSpecificOutput.additionalContext,
    ).toContain("steer left");
  });

  test("OpenCode: the plugin adds them to the tool's result", async () => {
    const { repo, berth } = withBerth();
    const r = installInboxHook({
      berth,
      repo,
      task: TASK,
      harness: "opencode",
      program: [process.execPath, CLI],
    });
    expect(r?.file.endsWith(OPENCODE_INBOX_FILE)).toBe(true);
    await sendInbox(repo, TASK, "steer left");
    const prior = process.env[COMMANDER_ENV];
    process.env[COMMANDER_ENV] = TASK;
    try {
      const mod = await import(pathToFileURL(r?.file as string).href);
      const hooks = await mod.FleetInbox({ directory: berth });
      const result = { output: "ok" };
      await hooks["tool.execute.after"](
        { tool: "bash", sessionID: "s1" },
        result,
      );
      expect(result.output.startsWith("ok\n")).toBe(true);
      expect(result.output).toContain("steer left");
      const again = { output: "ok" };
      await hooks["tool.execute.after"](
        { tool: "bash", sessionID: "s1" },
        again,
      );
      expect(again.output).toBe("ok");
    } finally {
      if (prior === undefined) delete process.env[COMMANDER_ENV];
      else process.env[COMMANDER_ENV] = prior;
    }
  });
});

describe("report done and paused", () => {
  for (const state of ["done", "paused"])
    test(`${state} is refused while a message is unread, shows it in full, then goes through`, async () => {
      const { repo, berth } = withBerth();
      const long = `keep ${"every word ".repeat(40)}of this`;
      await sendInbox(repo, TASK, "one", { from: "admiral" });
      await sendInbox(repo, TASK, long);
      const o = reportOptions(berth);
      const e = await report({ state, line: "finished" }, o).then(
        () => undefined,
        (x: Error) => x,
      );
      expect(e?.message).toContain(messageForAgent(TASK, 1, "one", "admiral"));
      expect(e?.message).toContain(messageForAgent(TASK, 2, long));
      expect(records(repo, "ship.report")).toHaveLength(0);
      expect(await hook(repo, event("PostToolUse"))).toBe(""); // given once
      const proof = state === "done" ? { proof: await proveBerth(berth) } : {};
      await report({ state, line: "finished", ...proof }, o);
      expect(records(repo, "ship.report")).toHaveLength(1);
    });

  test("working, blocked and failed still go through", async () => {
    const { repo, berth } = withBerth();
    await sendInbox(repo, TASK, "one");
    for (const state of ["working", "blocked", "failed"])
      await report({ state, line: "x" }, reportOptions(berth));
    expect(inboxView(repo, TASK)[0]?.deliveredAt).toBeNull();
  });

  test("an agent with no shell is refused the same way", async () => {
    const { repo, berth } = withBerth();
    await sendInbox(repo, TASK, "steer");
    const r = await runReportStatus(
      { state: "done", line: "finished" },
      reportOptions(berth),
    );
    expect(r.isError).toBe(true);
    expect(r.text).toContain("steer");
  });

  test("a message that cannot be read refuses done in plain words, and blocked goes through", async () => {
    const { repo, berth } = withBerth();
    const r = await sendInbox(repo, TASK, "one");
    writeFileSync(r.file, "from: supervisor\n");
    await expect(
      report({ state: "done", line: "x" }, reportOptions(berth)),
    ).rejects.toThrow("report blocked");
    await report({ state: "blocked", line: "x" }, reportOptions(berth));
  });

  test("an acknowledged message is not unread", async () => {
    const { repo, berth } = withBerth();
    await sendInbox(repo, TASK, "one");
    await cli(repo, noCore, "ack", TASK, "1");
    const proof = await proveBerth(berth);
    await report({ state: "done", line: "x", proof }, reportOptions(berth));
  });
});

describe("nothing is dropped", () => {
  test("a message claimed and perhaps never typed is shown before done", async () => {
    const { repo, berth } = withBerth();
    const r = await sendInbox(repo, TASK, "lost?");
    claimMessage(repo, TASK, r.num, r.request);
    await inboxPass(
      repo,
      TASK,
      term("working"),
      async () => {},
      newInboxTracker(),
    );
    expect((await cli(repo, noCore, "list", TASK)).out[0]).toContain(
      "may not have reached the agent",
    );
    await expect(
      report({ state: "done", line: "x" }, reportOptions(berth)),
    ).rejects.toThrow("lost?");
    const proof = await proveBerth(berth);
    await report({ state: "done", line: "x", proof }, reportOptions(berth));
  });

  test("a message the core refused to type stays unread and is given at the next step", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "steer");
    const p = await inboxPass(
      repo,
      TASK,
      term("idle"),
      async () => {
        throw new HcRpcError({
          code: -32000,
          message: "status is working",
          data: { kind: "status_mismatch" },
        });
      },
      newInboxTracker(),
    );
    expect(p.delivered).toEqual([]);
    expect(await hook(repo, event("PostToolUse"))).toContain("steer");
  });

  test("a send while the hook runs loses nothing and doubles nothing", async () => {
    const repo = sampleRepo();
    const got: number[] = [];
    let sending = true;
    const take = (async () => {
      while (sending) {
        got.push(...(await giveUnread(repo, TASK, "hook")).nums);
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        sendInbox(repo, TASK, `m${i}`, { ahead: i % 2 === 0 }),
      ),
    );
    sending = false;
    await take;
    got.push(...(await giveUnread(repo, TASK, "hook")).nums);
    expect([...got].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
  });
});

describe("inbox send --now", () => {
  test("three in a row keep their order, ahead of the ones sent without it", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "ordinary");
    for (const l of ["a", "b", "c"]) {
      const r = await cli(repo, midTurn, "send", TASK, l, "--now");
      expect(r.code).toBe(0);
    }
    expect((await giveUnread(repo, TASK, "hook")).nums).toEqual([2, 3, 4, 1]);
  });

  test("sent again under its own request it stays the one message, in the place it had", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "ordinary");
    const send = (l: string) =>
      cli(repo, midTurn, "send", TASK, l, "--request", `r-${l}`, "--now");
    for (const l of ["a", "b"]) expect((await send(l)).code).toBe(0);
    const again = await send("a");
    expect(again.code).toBe(0);
    expect(again.out).toEqual(["sent 0002; it was already there"]);
    expect(records(repo, "inbox.accepted")).toHaveLength(3);
    expect(records(repo, "inbox.moved")).toHaveLength(2);
    expect((await giveUnread(repo, TASK, "hook")).nums).toEqual([2, 3, 1]);
  });

  test("says the busy agent gets it at its next step, only where its hook is", async () => {
    const { repo, berth } = withBerth();
    const plain = await cli(repo, midTurn, "send", TASK, "a", "--now");
    expect(plain.out[0]).toContain("next prompt");
    installInboxHook({ berth, repo, task: TASK, harness: "claude-code" });
    for (const now of [["--now"], []]) {
      const r = await cli(
        repo,
        midTurn,
        "send",
        TASK,
        `b${now.length}`,
        ...now,
      );
      expect(r.err).toEqual([]);
      expect(r.out[0]).toContain("at its next step");
      expect(r.out[0]).toContain("accepted");
    }
  });
});

describe("inbox list", () => {
  test("says which messages were read and which not, with the age", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "one");
    await giveUnread(repo, TASK, "hook");
    await sendInbox(repo, TASK, "two");
    const file = inboxView(repo, TASK)[1]?.file as string;
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        /^sent: .*$/m,
        `sent: ${new Date(Date.now() - 12 * 60_000).toISOString()}`,
      ),
    );
    const r = await cli(repo, noCore, "list", TASK);
    expect(r.out[0]).toBe("0001  read just now  one");
    expect(r.out[1]).toBe("0002  not read yet, sent 12 min ago  two");
    const j = JSON.parse(
      (await cli(repo, noCore, "list", TASK, "--json")).out[0] as string,
    );
    expect(j.map((m: { read: boolean }) => m.read)).toEqual([true, false]);
  });
});

describe("a message unread for 10 minutes", () => {
  const later = Date.now() + 11 * 60_000;
  const wakes = () => wakeQueuePaths(join(base, `wakes${n++}`));

  test("wakes the First Mate once, while the agent works", async () => {
    const repo = sampleRepo();
    const w = wakes();
    await sendInbox(repo, TASK, "one");
    const go = (t: never, now = later) =>
      tellUnread(repo, TASK, "dock", t, w, { now });
    expect(await go(term("working"), Date.now() + 9 * 60_000)).toEqual([]);
    expect(await go(term("idle"))).toEqual([]);
    expect(await go(term("working"))).toEqual([1]);
    expect(await go(term("working"))).toEqual([]);
    rmSync(w.dir, { recursive: true, force: true }); // a cleared queue does not tell it again
    expect(await go(term("working"))).toEqual([]);
    expect(records(repo, "inbox.unread")).toHaveLength(1);
  });

  test("names the task and the messages, and never one that was read", async () => {
    const repo = sampleRepo();
    const w = wakes();
    await sendInbox(repo, TASK, "read");
    await giveUnread(repo, TASK, "hook");
    await sendInbox(repo, TASK, "two");
    await sendInbox(repo, TASK, "three");
    const told = await tellUnread(repo, TASK, "dock", term("working"), w, {
      now: later,
    });
    expect(told).toEqual([2, 3]);
    const got = listPending(w);
    expect(got).toHaveLength(1);
    expect(got[0]?.actor).toBe(TASK);
    expect(got[0]?.line).toContain("0002, 0003");
  });

  test("time before the agent was started does not count", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, TASK, "one");
    const t = term("working", later - 60_000);
    expect(
      await tellUnread(repo, TASK, "dock", t, wakes(), { now: later }),
    ).toEqual([]);
  });
});

test("separate fleetctl processes at the same moment give a message once", async () => {
  const { repo, berth } = withBerth();
  await sendInbox(repo, TASK, "steer left");
  const one = () =>
    new Promise<string>((done) => {
      const p = spawn(
        process.execPath,
        [CLI, "inbox", "hook", "--repo", repo, "--task", TASK],
        { cwd: berth, env: { ...process.env, ...mine }, windowsHide: true },
      );
      let out = "";
      p.stdout.on("data", (d) => {
        out += d;
      });
      p.on("close", () => done(out));
      p.stdin.end(event("PostToolUse"));
    });
  const outs = await Promise.all([one(), one(), one()]);
  expect(outs.filter((o) => o.includes("steer left"))).toHaveLength(1);
  expect(existsSync(ledgerPath(repo))).toBe(true);
});
