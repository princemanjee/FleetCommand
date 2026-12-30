// Task P16.SS1.SH1.T3: `fleetctl resume <task>` and `fleetctl recover --resume` start a lost
// Commander again in a new terminal, with the labels, route and key of its dispatch, into its
// native session when the preflight says ready; otherwise (or when that fails) a fresh launch with
// handoff text that says why. An inbox message delivered but not completed is never typed again.
// The program is a fake that records the argument list launchAgent would start.
// The same command on macOS and Windows: bun test test/resume.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildArgv,
  CODEX_WINDOWS_REFUSAL,
  findShipClass,
  type LaunchOptions,
  type ShipClass,
} from "../src/adapters.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { AUTOMATIC_PREFIX } from "../src/herdr/held.ts";
import { thisSector } from "../src/fleet-home.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import {
  inboxPass,
  inboxView,
  newInboxTracker,
  sendInbox,
} from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import {
  RESUME_EVENT,
  type ResumeDeps,
  resumeLaunchArgs,
  resumeTask,
  taskPreflight,
} from "../src/resume.ts";
import { runTeardownCommand } from "../src/teardown-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-resume-")));
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const ID = "11111111-2222-3333-4444-555555555555";
const LEDGER = { home: base, mirrorDir: null };
const SPACEDOCK = "dock";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repo with one task dispatched (as claude-code on haiku) into its isolated copy. */
async function dispatchedRepo(
  cls = "claude-code",
  /** Write the native session first, the way the real dispatch does: just before its record. */
  sessionFirst = false,
): Promise<{ repo: string; berth: string }> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: TASK, parent: "S1", title: "T" });
  const { berth } = getBerth(repo, TASK, { ship: "S1" });
  if (sessionFirst) await withSession(repo, berth.path);
  await appendEvent(
    repo,
    {
      kind: DISPATCH_EVENT,
      data: {
        task: TASK,
        ship: "S1",
        spacedock: SPACEDOCK,
        class: cls,
        kind: "build",
        terminal: "t1",
        name: "cmd-t1",
        berth: berth.path,
        space: SPACEDOCK,
        tab: "dock-T1",
        model: "haiku",
        permission_mode: "auto",
      },
    },
    LEDGER,
  );
  await report({ state: "working", line: "midway" }, { cwd: berth.path });
  return { repo, berth: berth.path };
}

/** Records the native session and, unless `file` is false, a transcript with a turn. */
async function withSession(
  repo: string,
  berth: string,
  file = true,
): Promise<string> {
  await appendEvent(
    repo,
    {
      kind: "ship.session",
      data: {
        task: TASK,
        class: "claude-code",
        session: ID,
        berth,
        sector: thisSector(),
        model: "haiku",
      },
    },
    LEDGER,
  );
  const dir = join(
    base,
    ".claude",
    "projects",
    berth.replace(/[^A-Za-z0-9]/g, "-"),
  );
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${ID}.jsonl`);
  if (file)
    writeFileSync(
      path,
      `${JSON.stringify({ type: "user" })}\n${JSON.stringify({ type: "assistant" })}\n`,
    );
  return path;
}

/** A core after the terminal was killed: the old one is finished. */
function core(berth: string, live = false) {
  let terminals: Terminal[] = [
    {
      address: "t1",
      argv: [],
      cols: 200,
      created_ms: 0,
      cwd: berth,
      name: "cmd-t1",
      labels: { "fleet.task": TASK, "fleet.spacedock": SPACEDOCK },
      rows: 120,
      screen: "exact",
      state: live ? "live" : "finished",
      ...(live ? {} : { reason: "killed" }),
    } as Terminal,
  ];
  // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
  const call = async (method: string, params: any): Promise<unknown> => {
    switch (method) {
      case "hello":
        return { generation: 1, core: {}, features: [], methods: [] };
      case "terminal.list":
        return {
          terminals: terminals.filter(
            (t) =>
              (params?.all === true || t.state === "live") &&
              Object.entries(params?.labels ?? {}).every(
                ([k, v]) => t.labels[k] === v,
              ),
          ),
          hidden_finished: 0,
          machines: [],
        };
      case "terminal.kill":
        return terminals.find((x) => x.address === params.terminal);
      case "terminal.rm":
        terminals = terminals.filter((x) => x.address !== params.terminal);
        return { removed: params.terminal };
      default:
        return {};
    }
  };
  const session = { request: call, close: () => {} } as unknown as HcSession;
  return {
    client: { call } as never,
    session,
    add: (t: Terminal) => terminals.push(t),
    left: () => terminals,
  };
}

/** The fake program: records the argument list launchAgent would start, and the rest. */
function fakeLaunch(
  c: ReturnType<typeof core>,
  fail?: (argv: string[]) => boolean,
) {
  const runs: { argv: string[]; opts: LaunchOptions }[] = [];
  const launch: ResumeDeps["launch"] = async (_client, cls, opts) => {
    const argv = buildArgv(cls, opts);
    runs.push({ argv, opts });
    if (fail?.(argv)) throw new Error("No conversation found with session ID");
    const address = `t${runs.length + 1}`;
    const t = {
      address,
      argv,
      cols: 200,
      created_ms: 0,
      cwd: opts.cwd ?? "",
      name: opts.name ?? null,
      labels: opts.labels ?? {},
      rows: 120,
      screen: "exact",
      state: "live",
      status: { state: "idle" },
    } as unknown as Terminal;
    c.add(t);
    return { address, class: cls.name, terminal: t, answered: [] };
  };
  return { runs, launch };
}

async function cli(
  verb: "resume" | "recover",
  args: string[],
  c: ReturnType<typeof core>,
  deps: ResumeDeps,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTeardownCommand(verb, args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: base,
    connect: async () => c.session,
    resume: { ledger: LEDGER, ...deps },
  });
  return { code, out, err };
}

const ledgerOf = (repo: string) => readLedger(ledgerPath(repo)).records;

describe("fleetctl resume", () => {
  test("after the terminal is killed, resume starts the program into its own conversation with the same labels, route and key", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const c = core(berth);
    const f = fakeLaunch(c);
    let asked: unknown;
    const r = await cli("resume", [TASK, "--repo", repo], c, {
      launch: f.launch,
      routing: async (a) => {
        asked = a;
        return {
          env: { ANTHROPIC_AUTH_TOKEN: "key-of-S1-commander" },
          extraArgs: ["--settings", "route.json"],
          labels: { "fleet.route": "starfleet", "fleet.route_key": "S1-cmd" },
        };
      },
    });
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain(`resumed ${TASK} into its own conversation`);
    expect(f.runs).toHaveLength(1);
    const run = f.runs[0] as (typeof f.runs)[number];
    expect(run.argv).toEqual([
      "claude",
      "--resume",
      ID,
      "--model",
      "haiku",
      "--settings",
      "route.json",
      "--permission-mode",
      "auto",
    ]);
    expect(run.opts.cwd).toBe(berth);
    expect(run.opts.name).toBe("cmd-t1");
    expect(run.opts.labels).toMatchObject({
      "fleet.task": TASK,
      "fleet.ship": "S1",
      "fleet.spacedock": SPACEDOCK,
      "fleet.role": "commander",
      "fleet.kind": "build",
      // Headless (task P10.SS1.SH1.T171): FleetCommand's own copy of the place, no window label.
      "fleet.space": SPACEDOCK,
      "fleet.tab": "dock-T1",
      "fleet.route": "starfleet",
      "fleet.route_key": "S1-cmd",
    });
    expect(run.opts.env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "key-of-S1-commander",
    });
    expect(asked).toMatchObject({
      rank: "commander",
      ship: "S1",
      task: TASK,
      berth,
      model: "haiku",
    });
    expect(run.opts.message).toContain("resumed into your own conversation");
    // the old finished terminal gave up its name; the ledger says how it came back
    expect(c.left().map((t) => t.address)).toEqual(["t2"]);
    const rec = ledgerOf(repo).find((x) => x.kind === RESUME_EVENT);
    expect(rec?.data).toMatchObject({
      task: TASK,
      how: "resume",
      session: ID,
      preflight: "ready",
      terminal: "t2",
      by: "owner",
    });
  });

  test("a missing session falls back to a fresh launch with handoff text and says why", async () => {
    const { repo, berth } = await dispatchedRepo();
    const file = await withSession(repo, berth);
    rmSync(file);
    const c = core(berth);
    const f = fakeLaunch(c);
    const r = await cli("resume", [TASK, "--repo", repo], c, {
      launch: f.launch,
      makeSession: () => "new-session",
    });
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain("fresh conversation and handoff text");
    expect(r.out[0]).toContain(
      "not resumed because its native session is missing",
    );
    const run = f.runs[0] as (typeof f.runs)[number];
    expect(run.argv).not.toContain("--resume");
    expect(run.argv).toEqual([
      "claude",
      "--model",
      "haiku",
      "--session-id",
      "new-session",
      "--permission-mode",
      "auto",
    ]);
    expect(run.opts.message).toContain(
      "You were restarted because you still have open task T1",
    );
    expect(run.opts.message).toContain(
      "was not resumed (its native session is missing",
    );
    // the new conversation is the one a later resume goes back to
    const sessions = ledgerOf(repo).filter((x) => x.kind === "ship.session");
    expect(sessions.at(-1)?.data).toMatchObject({
      session: "new-session",
      model: "haiku",
    });
    expect(
      ledgerOf(repo).find((x) => x.kind === RESUME_EVENT)?.data,
    ).toMatchObject({
      how: "fresh",
      preflight: "missing",
      session: "new-session",
    });
  });

  test("a Commander whose last step was refused is not told to carry on (P30.SS2.SH5.T19)", async () => {
    const { repo, berth } = await dispatchedRepo();
    const dir = join(
      base,
      ".claude",
      "projects",
      berth.replace(/[^A-Za-z0-9]/g, "-"),
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "s.jsonl"),
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              is_error: true,
              content:
                "Permission for this action was denied by the Claude Code auto mode classifier.",
            },
          ],
        },
      }),
    );
    const c = core(berth);
    const f = fakeLaunch(c);
    await resumeTask(
      c.client,
      { task: TASK, repo },
      { home: base, ledger: LEDGER, launch: f.launch, makeSession: () => "s2" },
    );
    expect(f.runs[0]?.opts.message).toStartWith(AUTOMATIC_PREFIX);
    expect(f.runs[0]?.opts.message).toContain("That refusal stands");
    rmSync(dir, { recursive: true, force: true });
  });

  test("handoff text the watcher kept goes into the fresh launch's message", async () => {
    const { repo, berth } = await dispatchedRepo();
    const c = core(berth);
    const f = fakeLaunch(c);
    await resumeTask(
      c.client,
      {
        task: TASK,
        repo,
        handoff: (dock, task) =>
          ` Handoff: ${dock}/${task} was running the tests`,
      },
      { home: base, ledger: LEDGER, launch: f.launch, makeSession: () => "s2" },
    );
    expect(f.runs[0]?.opts.message).toContain(
      "Handoff: dock/T1 was running the tests",
    );
    expect(f.runs[0]?.opts.message).toContain("no native session was recorded");
  });

  test("a resume the program refuses falls back to a fresh launch and records why", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const c = core(berth);
    const f = fakeLaunch(c, (argv) => argv.includes("--resume"));
    const r = await resumeTask(
      c.client,
      { task: TASK, repo },
      { home: base, ledger: LEDGER, launch: f.launch, makeSession: () => "s3" },
    );
    expect(f.runs.map((x) => x.argv.includes("--resume"))).toEqual([
      true,
      false,
    ]);
    expect(r.how).toBe("fresh");
    expect(r.reason).toContain(
      `resuming session ${ID} failed: No conversation found`,
    );
    expect(f.runs[1]?.opts.message).toContain("No conversation found");
  });

  test("a Task with a live Commander, or never dispatched, is refused and nothing starts", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const c = core(berth, true);
    const f = fakeLaunch(c);
    const r = await cli("resume", [TASK, "--repo", repo], c, {
      launch: f.launch,
    });
    expect(r.code).toBe(1);
    expect(r.err.join(" ")).toContain("already_running");
    const none = await cli("resume", ["T9", "--repo", repo], c, {
      launch: f.launch,
    });
    expect(none.err.join(" ")).toContain("not_dispatched");
    expect(f.runs).toHaveLength(0);
  });

  test.skipIf(process.platform !== "win32")(
    "a Codex Commander is not started again on Windows, and the sentence says why (task P30.SS1.SH1.T134)",
    async () => {
      const { repo, berth } = await dispatchedRepo("codex");
      const c = core(berth);
      // The real launch, not the fake: it is what refuses.
      const r = await cli("resume", [TASK, "--repo", repo], c, {});
      expect(r.code).toBe(1);
      expect([...r.err, ...r.out].join(" ")).toContain(CODEX_WINDOWS_REFUSAL);
      expect(c.left().filter((t) => t.state === "live")).toEqual([]);
    },
  );

  test("an inbox message delivered but not completed is not typed again", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    // The message is typed into the old terminal, which is killed before it finishes.
    await sendInbox(repo, TASK, "rebase on main and rerun the check");
    const idle = (address: string) =>
      ({
        address,
        state: "running",
        status: { state: "idle" },
        labels: {},
      }) as never;
    const typed: string[] = [];
    const send = async (_a: string, text: string) => {
      typed.push(text);
    };
    await inboxPass(repo, TASK, idle("t1"), send, newInboxTracker(), {
      now: () => 0,
    });
    expect(typed).toHaveLength(1);
    expect(inboxView(repo, TASK)[0]?.state).toBe("delivered");

    const c = core(berth);
    const f = fakeLaunch(c);
    const r = await resumeTask(
      c.client,
      { task: TASK, repo },
      { home: base, ledger: LEDGER, launch: f.launch },
    );
    expect(r.how).toBe("resume");
    expect(r.uncertain).toEqual([1]);
    // named by number, its words never typed again
    expect(r.message).toContain(
      "Inbox message 0001 reached you before the stop",
    );
    expect(r.message).not.toContain("rebase on main");
    // and the inbox does not type it into the resumed terminal either
    await inboxPass(repo, TASK, idle(r.address), send, newInboxTracker(), {
      now: () => 0,
    });
    expect(typed).toHaveLength(1);
    expect(
      ledgerOf(repo).filter((x) => x.kind === "inbox.delivered"),
    ).toHaveLength(1);
  });

  test("a run on a local model route is refused with a reason", async () => {
    const { repo, berth } = await dispatchedRepo("opencode");
    await appendEvent(
      repo,
      {
        kind: "agent.local_model",
        actor: "cmd-t1",
        data: { address: "t1", route: "local" },
      },
      LEDGER,
    );
    const c = core(berth);
    const f = fakeLaunch(c);
    await expect(
      resumeTask(
        c.client,
        { task: TASK, repo },
        { home: base, ledger: LEDGER, launch: f.launch },
      ),
    ).rejects.toThrow("local model route");
    expect(f.runs).toHaveLength(0);
  });
});

describe("a session recorded just before its dispatch record, as the real dispatch writes it", () => {
  test("recover calls it ready and resume starts the program into it", async () => {
    const { repo, berth } = await dispatchedRepo("claude-code", true);
    const c = core(berth);
    const rows = await cli("recover", ["--repo", repo, "--json"], c, {});
    expect(rows.code).toBe(0);
    const row = JSON.parse(rows.out.join("\n"))[0];
    expect(row.session.status).toBe("ready");
    expect(row.session.id).toBe(ID);
    expect(taskPreflight(ledgerOf(repo), TASK, { home: base }).status).toBe(
      "ready",
    );
    const f = fakeLaunch(c);
    const r = await cli("resume", [TASK, "--repo", repo], c, {
      launch: f.launch,
    });
    expect(r.code).toBe(0);
    expect(f.runs[0]?.argv.slice(0, 3)).toEqual(["claude", "--resume", ID]);
  });

  test("a session written before an earlier dispatch is not taken for a later one that wrote none", async () => {
    const { repo, berth } = await dispatchedRepo("claude-code", true);
    await appendEvent(
      repo,
      { kind: DISPATCH_EVENT, data: { task: TASK, terminal: "t2", berth } },
      LEDGER,
    );
    expect(taskPreflight(ledgerOf(repo), TASK, { home: base }).status).toBe(
      "unavailable",
    );
  });
});

describe("fleetctl recover --resume", () => {
  test("resumes a Task whose session is ready and leaves one whose session is missing with its reason", async () => {
    const ready = await dispatchedRepo();
    await withSession(ready.repo, ready.berth);
    const c = core(ready.berth);
    const f = fakeLaunch(c);
    const r = await cli("recover", ["--resume", "--repo", ready.repo], c, {
      launch: f.launch,
    });
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain(`resumed ${TASK} into its own conversation`);
    expect(f.runs[0]?.argv.slice(0, 3)).toEqual(["claude", "--resume", ID]);

    const gone = await dispatchedRepo();
    rmSync(await withSession(gone.repo, gone.berth));
    const c2 = core(gone.berth);
    const f2 = fakeLaunch(c2);
    const r2 = await cli(
      "recover",
      ["--resume", "--repo", gone.repo, "--json"],
      c2,
      {
        launch: f2.launch,
      },
    );
    expect(r2.code).toBe(0);
    const body = JSON.parse(r2.out.join("\n"));
    expect(body.resumed).toEqual([]);
    expect(body.skipped[0].why).toContain("missing");
    expect(body.skipped[0].why).toContain("tear it down and dispatch it again");
    expect(f2.runs).toHaveLength(0);
  });
});

describe("resume arguments per Ship Class", () => {
  const args = (name: string) =>
    resumeLaunchArgs(findShipClass(name) as ShipClass, "abc");
  test("each class is started into its session without repeating its own first word", () => {
    expect(args("claude-code")).toEqual(["--resume", "abc"]);
    expect(args("codex")).toEqual(["resume", "abc"]);
    // opencode's own arguments already start with `run`
    expect(args("opencode")).toEqual(["--session", "abc"]);
    expect(
      buildArgv(findShipClass("opencode") as ShipClass, {
        extraArgs: args("opencode"),
      }).slice(0, 3),
    ).toEqual(["opencode", "run", "--standalone"]);
  });
});
