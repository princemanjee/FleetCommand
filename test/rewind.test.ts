// Task P21.SS3.SH1.T2: `fleetctl rewind <task> --to <message> [--berth]` restarts the agent on its
// conversation cut at the message; with --berth it first saves fleet/backup/<task>-<time> and resets
// the Berth to the commit it was at when the message was written, never on main. The program is a
// stand-in: a fake core records the argument list resume would start.
// The same command on macOS and Windows: bun test test/rewind.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { findShipClass, type ShipClass } from "../src/adapters.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { thisSector } from "../src/fleet-home.ts";
import { resolveForkPoint } from "../src/fork.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import {
  backupBranchName,
  REWIND_EVENT,
  RewindError,
  rewindRefusal,
  rewindTask,
  rewoundSessionText,
} from "../src/rewind.ts";
import { runRewindCommand } from "../src/rewind-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-rewind-")));
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const SRC = "11111111-2222-3333-4444-555555555555";
const NEW = "99999999-8888-7777-6666-555555555555";
const LEDGER = { home: base, mirrorDir: null };
const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A commit made at a given time (author and committer). */
function commitAt(
  cwd: string,
  when: string,
  file: string,
  text: string,
): string {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  const r = spawnSync("git", ["commit", "-q", "-m", `${file} at ${when}`], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return git(cwd, "rev-parse", "HEAD");
}

function standIn(name: string): ShipClass {
  return {
    ...findShipClass(name),
    requireProgram: false,
    versionFlags: undefined,
  };
}

/** Two exchanges: ALPHA answered at 10:00, BETA answered at 11:00. */
function transcript(): string {
  const lines = [
    {
      type: "user",
      uuid: "u-1",
      sessionId: SRC,
      timestamp: "2026-12-19T09:59:00.000Z",
      message: { content: "Remember ALPHA." },
    },
    {
      type: "assistant",
      uuid: "a-1",
      sessionId: SRC,
      timestamp: "2026-12-19T10:00:00.000Z",
      message: {
        id: "msg_1",
        content: [{ type: "text", text: "Noted ALPHA" }],
      },
    },
    {
      type: "user",
      uuid: "u-2",
      sessionId: SRC,
      timestamp: "2026-12-19T10:59:00.000Z",
      message: { content: "Remember BETA." },
    },
    {
      type: "assistant",
      uuid: "a-2",
      sessionId: SRC,
      timestamp: "2026-12-19T11:00:00.000Z",
      message: { id: "msg_2", content: [{ type: "text", text: "Noted BETA" }] },
    },
  ];
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

const claudeDir = (berth: string) =>
  join(base, ".claude", "projects", berth.replace(/[^A-Za-z0-9]/g, "-"));

let n = 0;
/**
 * A commissioned repo with an origin and Task T1 dispatched: commits at 09:30 and 10:30 (before
 * and after ALPHA's 10:00 reply, both before BETA at 10:59) and at 11:30 (after BETA), all pushed,
 * and uncommitted work. A Berth rewind to ALPHA's reply goes to the 10:30 commit.
 */
async function rewindableRepo(
  o: { cls?: string; berthIsRepo?: boolean } = {},
): Promise<{
  repo: string;
  berth: string;
  before: string;
  after: string;
  file: string;
}> {
  const cls = o.cls ?? "claude-code";
  const origin = join(base, `origin${n}.git`);
  git(base, "init", "-q", "--bare", origin);
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
  commitAt(repo, "2026-12-19T08:00:00Z", "a.txt", "a\n");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: TASK, parent: "S1", title: "Task" });
  const { berth } = getBerth(repo, TASK, { ship: "S1" });
  commitAt(berth.path, "2026-12-19T09:30:00Z", "work.txt", "early\n");
  // Made while the agent finished the turn ALPHA's reply is in (before BETA came at 10:59).
  const before = commitAt(
    berth.path,
    "2026-12-19T10:30:00Z",
    "work.txt",
    "before\n",
  );
  const after = commitAt(
    berth.path,
    "2026-12-19T11:30:00Z",
    "work.txt",
    "after\n",
  );
  git(berth.path, "push", "-q", "origin", `HEAD:fleet/cmd/${TASK}`);
  git(berth.path, "fetch", "-q", "origin");
  writeFileSync(join(berth.path, "work.txt"), "uncommitted\n");
  writeFileSync(join(berth.path, "new.txt"), "untracked\n");
  const where = o.berthIsRepo === true ? repo : berth.path;
  for (const ev of [
    {
      kind: "ship.session",
      data: {
        task: TASK,
        class: cls,
        session: SRC,
        berth: where,
        sector: thisSector(),
        model: "haiku",
      },
    },
    {
      kind: DISPATCH_EVENT,
      data: {
        task: TASK,
        ship: "S1",
        spacedock: "dock",
        class: cls,
        kind: "build",
        terminal: "t1",
        name: "cmd-t1",
        berth: where,
        space: "dock",
        tab: "dock-T1",
        model: "haiku",
        permission_mode: "auto",
      },
    },
  ])
    await appendEvent(repo, ev, LEDGER);
  mkdirSync(claudeDir(where), { recursive: true });
  const file = join(claudeDir(where), `${SRC}.jsonl`);
  writeFileSync(file, transcript());
  return { repo, berth: berth.path, before, after, file };
}

/** A fake core: the Task's old terminal is live until killed; `terminal.run` makes the new one. */
function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const old = {
    address: "t1",
    name: "cmd-t1",
    labels: { "fleet.task": TASK, "fleet.spacedock": "dock" },
    state: "live",
    status: { state: "idle" },
  } as unknown as Terminal;
  const terms: Terminal[] = [old];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.list":
          return {
            terminals: terms.filter((t) =>
              Object.entries(params?.labels ?? {}).every(
                ([k, v]) => t.labels?.[k] === v,
              ),
            ),
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.kill": {
          const t = terms.find((x) => x.address === params.terminal);
          if (t !== undefined) (t as { state: string }).state = "finished";
          return t ?? old;
        }
        case "terminal.remove": {
          const i = terms.findIndex((x) => x.address === params.terminal);
          if (i >= 0) terms.splice(i, 1);
          return {};
        }
        case "terminal.run": {
          const t = {
            address: "t9",
            argv: params.argv,
            cwd: params.cwd,
            name: params.name,
            labels: params.labels,
            state: "live",
            status: { state: "idle" },
            created_ms: 0,
            cols: 200,
            rows: 120,
            screen: "exact",
          } as unknown as Terminal;
          terms.push(t);
          return t;
        }
        case "terminal.get":
          return terms.find((x) => x.address === params.terminal) ?? old;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
  const argv = (): string[] =>
    (calls.find((c) => c.method === "terminal.run")?.params.argv as string[]) ??
    [];
  return { client, calls, argv };
}

const deps = (classes: ShipClass[] = [standIn("claude-code")]) => ({
  home: base,
  ledger: LEDGER,
  classes,
  makeId: () => NEW,
  ...noSleep,
  now: () => Date.parse("2026-12-19T12:34:56Z"),
});

const records = (repo: string) => readLedger(ledgerPath(repo, LEDGER)).records;
const status = (cwd: string) => git(cwd, "status", "--porcelain");

describe("pure helpers", () => {
  test("a time names the last reply written at or before it", () => {
    const t = transcript();
    expect(resolveForkPoint(t, "2026-12-19T10:30:00Z")).toBe("a-1");
    expect(resolveForkPoint(t, "2026-12-19T11:00:00.000Z")).toBe("a-2");
    expect(() => resolveForkPoint(t, "2026-12-19T09:00:00Z")).toThrow(
      /no reply at or before/,
    );
  });
  test("the cut copy ends at the message and carries the new id", () => {
    const out = rewoundSessionText(transcript(), "a-1", SRC, NEW);
    expect(out).toContain("Noted ALPHA");
    expect(out).not.toContain("BETA");
    expect(out).not.toContain(SRC);
    expect(out).toContain(NEW);
  });
  test("the backup branch is named by the Task and the time", () => {
    expect(backupBranchName("P1.T2", new Date("2026-12-19T01:02:03Z"))).toBe(
      "fleet/backup/P1.T2-20261219-010203",
    );
  });
  test("ACP programs and Codex are refused; Claude Code is not", () => {
    expect(rewindRefusal(findShipClass("hermes"))).toMatch(
      /ACP program.*cannot be rewound/,
    );
    expect(rewindRefusal(findShipClass("codex"))).toMatch(/only Claude Code/);
    expect(rewindRefusal(findShipClass("claude-code"))).toBeNull();
  });
});

describe("fleetctl rewind", () => {
  test("without --berth: the conversation is cut, the Berth is unchanged", async () => {
    const { repo, berth, after, file } = await rewindableRepo();
    const original = readFileSync(file, "utf8");
    const headBefore = git(berth, "rev-parse", "HEAD");
    const statusBefore = status(berth);
    const core = fakeCore();
    const r = await rewindTask(
      core.client,
      { task: TASK, repo, to: "a-1" },
      deps(),
    );
    // The agent no longer has BETA: the session it runs in ends at ALPHA's reply.
    const cut = readFileSync(join(claudeDir(berth), `${NEW}.jsonl`), "utf8");
    expect(cut).toContain("Noted ALPHA");
    expect(cut).not.toContain("BETA");
    expect(readFileSync(file, "utf8")).toBe(original);
    // The old terminal was stopped and the program resumed into the cut session, with no message.
    expect(
      core.calls.some(
        (c) => c.method === "terminal.kill" && c.params.terminal === "t1",
      ),
    ).toBe(true);
    const argv = core.argv();
    expect(
      argv.slice(argv.indexOf("--resume"), argv.indexOf("--resume") + 2),
    ).toEqual(["--resume", NEW]);
    expect(core.calls.some((c) => c.method === "terminal.send")).toBe(false);
    // The Berth is exactly as it was.
    expect(git(berth, "rev-parse", "HEAD")).toBe(headBefore);
    expect(headBefore).toBe(after);
    expect(status(berth)).toBe(statusBefore);
    expect(git(berth, "branch", "--list", "fleet/backup/*")).toBe("");
    expect(r.berth).toBeNull();
    // The ledger.
    const recs = records(repo);
    const rw = recs.filter((x) => x.kind === REWIND_EVENT);
    expect(rw.length).toBe(1);
    expect(rw[0]?.data).toMatchObject({
      task: TASK,
      to: "a-1",
      berth: false,
      backup: null,
      session: NEW,
      source: SRC,
    });
    const sess = recs.filter((x) => x.kind === "ship.session").at(-1);
    expect(sess?.data).toMatchObject({ task: TASK, session: NEW, forkOf: SRC });
  });

  test("with --berth: the backup branch holds the old commits and the work; the Berth is at the message's commit", async () => {
    const { repo, berth, before, after } = await rewindableRepo();
    const core = fakeCore();
    const r = await rewindTask(
      core.client,
      { task: TASK, repo, to: "2026-12-19T10:15:00Z", berth: true },
      deps(),
    );
    const backup = "fleet/backup/T1-20261219-123456";
    expect(r.to).toBe("a-1");
    expect(r.berth?.backup).toBe(backup);
    expect(git(berth, "rev-parse", "HEAD")).toBe(before);
    expect(git(berth, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      "fleet/cmd/T1",
    );
    expect(status(berth)).toBe("");
    // A Windows checkout may write CRLF: compare the text.
    expect(readFileSync(join(berth, "work.txt"), "utf8").trimEnd()).toBe(
      "before",
    );
    expect(existsSync(join(berth, "new.txt"))).toBe(false);
    // The backup: the uncommitted work on top of the old commits.
    expect(git(berth, "rev-parse", `${backup}^`)).toBe(after);
    expect(git(berth, "show", `${backup}:work.txt`)).toBe("uncommitted");
    expect(git(berth, "show", `${backup}:new.txt`)).toBe("untracked");
    // Origin has the backup, and the Task branch moved back with a lease.
    expect(r.berth?.pushed).toEqual([backup, "fleet/cmd/T1"]);
    const remote = git(berth, "ls-remote", "origin");
    expect(remote).toContain(
      `${git(berth, "rev-parse", backup)}\trefs/heads/${backup}`,
    );
    expect(remote).toContain(`${before}\trefs/heads/fleet/cmd/T1`);
    expect(r.warnings).toEqual([]);
    const rw = records(repo)
      .filter((x) => x.kind === REWIND_EVENT)
      .at(-1);
    expect(rw?.data).toMatchObject({
      task: TASK,
      to: "a-1",
      berth: true,
      backup,
      commit: before,
      from: after,
      savedWork: true,
    });
    // main is untouched.
    expect(git(repo, "rev-parse", "main")).toBe(
      git(repo, "rev-parse", "origin/main"),
    );
  });

  test("after a rewind and more talk, --berth still finds the commit of the original turn", async () => {
    // Seen in the real proof: the message after the cut point in the rewound session was the
    // owner's later question, so the turn seemed to end after the commit made after BETA.
    const { repo, berth, before } = await rewindableRepo();
    await rewindTask(
      fakeCore().client,
      { task: TASK, repo, to: "a-1" },
      deps(),
    );
    const later = join(claudeDir(berth), `${NEW}.jsonl`);
    writeFileSync(
      later,
      `${readFileSync(later, "utf8")}${JSON.stringify({ type: "user", uuid: "u-9", sessionId: NEW, timestamp: "2026-12-19T12:00:00.000Z", message: { content: "What was said last?" } })}\n`,
    );
    const third = "33333333-3333-3333-3333-333333333333";
    const r = await rewindTask(
      fakeCore().client,
      { task: TASK, repo, to: "a-1", berth: true },
      { ...deps(), makeId: () => third },
    );
    expect(r.source).toBe(NEW);
    expect(r.berth?.to).toBe(before);
    expect(git(berth, "rev-parse", "HEAD")).toBe(before);
  });

  test("--berth refuses a Berth that is the main checkout, before anything changes", async () => {
    const { repo, file } = await rewindableRepo({ berthIsRepo: true });
    const head = git(repo, "rev-parse", "HEAD");
    const core = fakeCore();
    const e = await rewindTask(
      core.client,
      { task: TASK, repo, to: "a-1", berth: true },
      deps(),
    ).catch((x) => x);
    expect(e).toBeInstanceOf(RewindError);
    expect((e as RewindError).kind).toBe("main");
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect(core.calls.some((c) => c.method === "terminal.kill")).toBe(false);
    expect(existsSync(join(claudeDir(repo), `${NEW}.jsonl`))).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(transcript());
  });

  test("--berth refuses a Berth on another branch", async () => {
    const { repo, berth } = await rewindableRepo();
    git(berth, "checkout", "-q", "-b", "elsewhere");
    const e = await rewindTask(
      fakeCore().client,
      { task: TASK, repo, to: "a-1", berth: true },
      deps(),
    ).catch((x) => x);
    expect((e as RewindError).kind).toBe("main");
    expect(String(e.message)).toContain("never main");
  });

  test("an ACP program is refused", async () => {
    const { repo } = await rewindableRepo({ cls: "hermes" });
    const core = fakeCore();
    const e = await rewindTask(
      core.client,
      { task: TASK, repo, to: "a-1" },
      deps([standIn("claude-code"), standIn("hermes")]),
    ).catch((x) => x);
    expect((e as RewindError).kind).toBe("not_rewindable");
    expect(String(e.message)).toContain("ACP program");
    expect(core.calls.length).toBe(0);
  });

  test("an unknown message is refused with the last replies named", async () => {
    const { repo } = await rewindableRepo();
    const e = await rewindTask(
      fakeCore().client,
      { task: TASK, repo, to: "nope" },
      deps(),
    ).catch((x) => x);
    expect((e as RewindError).kind).toBe("no_message");
    expect(String(e.message)).toContain("a-2");
  });

  test("a Task never dispatched is refused", async () => {
    const { repo } = await rewindableRepo();
    const e = await rewindTask(
      fakeCore().client,
      { task: "T9", repo, to: "a-1" },
      deps(),
    ).catch((x) => x);
    expect((e as RewindError).kind).toBe("not_dispatched");
  });

  test("the command needs a task and --to", async () => {
    const err: string[] = [];
    expect(
      await runRewindCommand([TASK], {
        out: () => {},
        err: (l) => err.push(l),
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain(
      "Usage: fleetctl rewind <task> --to <message>",
    );
    expect(
      await runRewindCommand([TASK, "--to", "a-1", "--bogus"], {
        out: () => {},
        err: () => {},
      }),
    ).toBe(1);
  });
});
