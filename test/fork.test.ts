// Task P21.SS3.SH1.T1: `fleetctl fork <task> [--at <message>] [--fresh]` makes a new Ad hoc Task
// with its own Berth from the source's last pushed commit and starts the source's program on a
// copy of the conversation up to the message. The program is a stand-in: a fake core records the
// argument list the real dispatch would start, and the program's options are read from fake help.
// The same command on macOS and Windows: bun test test/fork.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { readyForDirector } from "../src/director.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { thisSector } from "../src/fleet-home.ts";
import {
  type CopyOrder,
  checkForkOptions,
  copyOrder,
  FORK_EVENT,
  ForkError,
  forkLaunchArgs,
  forkPoints,
  forkRefusal,
  forkTask,
  orderDetail,
  resolveForkPoint,
  startPiece,
} from "../src/fork.ts";
import { runForkCommand } from "../src/fork-cli.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { recordDetail } from "../src/item-detail.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  authorizeItems,
  findItem,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import {
  sessionsOf,
  turnsOf,
  USAGE_TOKENS_KIND,
  writeTokenRecords,
} from "../src/token-ledger.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";

allowCodexOnWindows();

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-fork-")));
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

/** A stand-in for a class: never looked for on PATH. */
function standIn(name: string): ShipClass {
  return {
    ...findShipClass(name),
    requireProgram: false,
    versionFlags: undefined,
  };
}

/** Help that names every option a fork needs, as Claude Code 2.1.334 and Codex 0.173 print it. */
function probe(argv: string[]): string | null {
  const a = argv.slice(1).join(" ");
  if (a === "--help")
    return "  --fork-session  When resuming...\n  -r, --resume [value]\n  --session-id <uuid>\n";
  if (a === "--resume-session-at")
    return "error: option '--resume-session-at <message id>' argument missing";
  if (a === "fork --help")
    return "Usage: codex fork [OPTIONS] [SESSION_ID] [PROMPT]";
  if (a === "--version") return "2.1.334 (Claude Code)";
  return "";
}

/** A Claude Code session: two exchanges, each reply naming a file in the source Berth. */
function claudeTranscript(berth: string): string {
  const usage = {
    input_tokens: 10,
    cache_read_input_tokens: 100,
    cache_creation_input_tokens: 5,
    output_tokens: 20,
  };
  const lines = [
    { type: "user", uuid: "u-1", message: { content: "Remember ALPHA." } },
    {
      type: "assistant",
      uuid: "a-1",
      message: {
        id: "msg_1",
        usage,
        content: [
          { type: "text", text: `OK, noted in ${join(berth, "notes.txt")}` },
        ],
      },
    },
    { type: "user", uuid: "u-2", message: { content: "Remember BETA." } },
    {
      type: "assistant",
      uuid: "a-2",
      message: { id: "msg_2", usage, content: [{ type: "text", text: "OK" }] },
    },
  ];
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

const claudeDir = (berth: string) =>
  join(base, ".claude", "projects", berth.replace(/[^A-Za-z0-9]/g, "-"));

let n = 0;
/** A commissioned repo with an origin, and Task T1 dispatched, pushed, with a native session. */
async function forkableRepo(cls = "claude-code"): Promise<{
  repo: string;
  berth: string;
  pushed: string;
  transcript: string;
}> {
  const origin = join(base, `origin${n}.git`);
  git(base, "init", "-q", "--bare", origin);
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
  git(repo, "add", "a.txt", ".gitignore");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", origin);
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, {
    level: "task",
    id: TASK,
    parent: "S1",
    title: "Source task",
    desc: "Do the source work.",
  });
  // Work already done: a running project, which the plan gate lets go on (task P30.SS1.SH1.T40).
  await addItem(repo, {
    level: "task",
    id: "S1.T90",
    parent: "S1",
    title: "Built before",
  });
  await acceptItem(repo, "S1.T90", "it works");
  const { berth } = getBerth(repo, TASK, { ship: "S1" });
  // The pushed work, then one more commit that was never pushed: the fork takes the pushed one.
  writeFileSync(join(berth.path, "work.txt"), "pushed\n");
  git(berth.path, "add", "work.txt");
  git(berth.path, "commit", "-q", "-m", "pushed work");
  git(berth.path, "push", "-q", "origin", `HEAD:fleet/cmd/${TASK}`);
  git(berth.path, "fetch", "-q", "origin");
  const pushed = git(berth.path, "rev-parse", "HEAD");
  writeFileSync(join(berth.path, "work.txt"), "local only\n");
  git(berth.path, "commit", "-q", "-am", "unpushed work");
  await appendEvent(
    repo,
    {
      kind: "ship.session",
      data: {
        task: TASK,
        class: cls,
        session: SRC,
        berth: berth.path,
        sector: thisSector(),
        model: cls === "codex" ? "gpt-6-luna" : "haiku",
      },
    },
    LEDGER,
  );
  await appendEvent(
    repo,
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
        berth: berth.path,
        space: "dock",
        tab: "dock-T1",
        model: cls === "codex" ? "gpt-6-luna" : "haiku",
      },
    },
    LEDGER,
  );
  let transcript: string;
  if (cls === "codex") {
    const dir = join(base, ".codex", "sessions", "2026", "12", "19");
    mkdirSync(dir, { recursive: true });
    transcript = join(dir, `rollout-2026-12-19T10-00-00-${SRC}.jsonl`);
    writeFileSync(
      transcript,
      `${[
        { type: "session_meta", payload: { id: SRC, cwd: berth.path } },
        {
          type: "response_item",
          payload: { type: "message", role: "assistant", content: [] },
        },
      ]
        .map((l) => JSON.stringify(l))
        .join("\n")}\n`,
    );
  } else {
    mkdirSync(claudeDir(berth.path), { recursive: true });
    transcript = join(claudeDir(berth.path), `${SRC}.jsonl`);
    writeFileSync(transcript, claudeTranscript(berth.path));
  }
  return { repo, berth: berth.path, pushed, transcript };
}

/** A fake core: one terminal at a time, made by `terminal.run`, idle at once; records every call. */
function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let live: Terminal | undefined;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.list":
          return {
            terminals:
              live === undefined ||
              Object.entries(params?.labels ?? {}).some(
                ([k, v]) => live?.labels[k] !== v,
              )
                ? []
                : [live],
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run":
          live = {
            address: "t9",
            argv: params.argv,
            cols: 200,
            created_ms: 0,
            cwd: params.cwd,
            name: params.name,
            labels: params.labels,
            rows: 120,
            screen: "exact",
            state: "live",
            status: { state: "idle" },
          } as unknown as Terminal;
          return live;
        case "terminal.get":
          return live as Terminal;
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

const forkDeps = (classes: ShipClass[]) => ({
  home: base,
  ledger: LEDGER,
  probe,
  classes,
  makeId: () => "cccccccc-0000-0000-0000-000000000000",
  dispatchDeps: {
    makeSession: () => NEW,
    sitrep: async () => ({ starSector: null, skipped: "test", quiet: true }),
    ...noSleep,
  },
});

const records = (repo: string) => readLedger(ledgerPath(repo, LEDGER)).records;

describe("pure helpers", () => {
  const text = claudeTranscript("/w/cmd-T1");
  test("the messages a fork can stop at, in order", () => {
    expect(forkPoints(text).map((p) => [p.uuid, p.role, p.messageId])).toEqual([
      ["u-1", "user", null],
      ["a-1", "assistant", "msg_1"],
      ["u-2", "user", null],
      ["a-2", "assistant", "msg_2"],
    ]);
  });
  test("a reply is named by its line uuid or its API message id", () => {
    expect(resolveForkPoint(text, "a-1")).toBe("a-1");
    expect(resolveForkPoint(text, "msg_1")).toBe("a-1");
  });
  test("a user message is refused with the reply before it named", () => {
    expect(() => resolveForkPoint(text, "u-2")).toThrow(/a-1 "OK, noted/);
  });
  test("an unknown message is refused with the last replies listed", () => {
    expect(() => resolveForkPoint(text, "nope")).toThrow(
      /no message nope.*a-2/,
    );
  });
  test("each option is checked against the installed program", () => {
    const claude = findShipClass("claude-code");
    expect(checkForkOptions(claude, { at: true }, probe)).toEqual([]);
    const old = (argv: string[]) =>
      argv[1] === "--resume-session-at"
        ? "error: unknown option '--resume-session-at'"
        : "--resume --session-id";
    expect(checkForkOptions(claude, { at: true }, old)).toEqual([
      "--fork-session",
      "--resume-session-at",
    ]);
    expect(
      checkForkOptions(findShipClass("codex"), { at: false }, probe),
    ).toEqual([]);
    expect(
      checkForkOptions(findShipClass("codex"), { at: false }, () => ""),
    ).toEqual(["fork"]);
  });
  test("the fork's arguments: Claude Code's resume and fork-session, Codex's own fork", () => {
    expect(forkLaunchArgs(findShipClass("claude-code"), SRC, "a-1")).toEqual([
      "--resume",
      SRC,
      "--fork-session",
      "--resume-session-at",
      "a-1",
    ]);
    expect(forkLaunchArgs(findShipClass("codex"), SRC)).toEqual(["fork", SRC]);
  });
  test("ACP programs are refused with the reason", () => {
    expect(forkRefusal(findShipClass("hermes"))).toMatch(
      /ACP program.*cannot be forked/,
    );
    expect(forkRefusal(findShipClass("claude-code"))).toBeNull();
  });
});

describe("forking a Claude Code Task", () => {
  test("at a message: a new Ad hoc Task and Berth from the last push, on the conversation up to it", async () => {
    const { repo, berth, pushed, transcript } = await forkableRepo();
    const srcHead = git(berth, "rev-parse", "HEAD");
    const srcStatus = git(berth, "status", "--porcelain");
    const srcText = readFileSync(transcript, "utf8");
    const core = fakeCore();
    const r = await forkTask(
      core.client,
      { task: TASK, repo, at: "msg_1" },
      forkDeps([standIn("claude-code")]),
    );

    // The program starts on the source's session, forked into a new id, stopping at the reply.
    const argv = core.argv();
    const i = argv.indexOf("--resume");
    expect(argv.slice(i, i + 5)).toEqual([
      "--resume",
      SRC,
      "--fork-session",
      "--resume-session-at",
      "a-1",
    ]);
    expect(
      argv.slice(
        argv.indexOf("--session-id"),
        argv.indexOf("--session-id") + 2,
      ),
    ).toEqual(["--session-id", NEW]);
    expect(
      argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2),
    ).toEqual(["--model", "haiku"]);
    // Nothing is typed into it: the owner speaks first.
    expect(core.calls.some((c) => c.method === "terminal.send")).toBe(false);

    // A new Ad hoc Task, its own Berth, its branch at the source's last pushed commit.
    const plan = requirePlan(repo);
    const item = findItem(plan, r.to);
    expect(item.title).toContain(`Fork of ${TASK} at message a-1`);
    const ship = findItem(plan, item.parent as string);
    expect(ship.title).toBe("Ad hoc");
    const newBerth = r.dispatched.berth.path;
    expect(newBerth).not.toBe(berth);
    expect(git(newBerth, "rev-parse", "HEAD")).toBe(pushed);
    expect(r.commit).toBe(pushed);

    // The conversation was copied into the new Berth's Claude folder, paths rewritten.
    const copy = readFileSync(
      join(claudeDir(newBerth), `${SRC}.jsonl`),
      "utf8",
    );
    expect(copy).toContain(
      JSON.stringify(join(newBerth, "notes.txt")).slice(1, -1),
    );
    expect(copy).not.toContain(JSON.stringify(berth).slice(1, -1));
    // The copy ends at the chosen reply: an interactive Claude Code ignores --resume-session-at.
    expect(forkPoints(copy).map((p) => p.uuid)).toEqual(["u-1", "a-1"]);

    // The source Task and its Berth are unchanged.
    expect(git(berth, "rev-parse", "HEAD")).toBe(srcHead);
    expect(git(berth, "status", "--porcelain")).toBe(srcStatus);
    expect(readFileSync(join(berth, "work.txt"), "utf8")).toBe("local only\n");
    expect(readFileSync(transcript, "utf8")).toBe(srcText);
    expect(findItem(plan, TASK).status).not.toBe("done");

    // The ledger: ship.session for the new Task, marked as a fork, and ship.fork.
    const recs = records(repo);
    const sess = recs.filter(
      (x) => x.kind === "ship.session" && x.data?.task === r.to,
    );
    expect(sess).toHaveLength(1);
    expect(sess[0]?.data).toMatchObject({
      session: NEW,
      forkOf: SRC,
      berth: newBerth,
    });
    const fork = recs.filter((x) => x.kind === FORK_EVENT);
    expect(fork).toHaveLength(1);
    expect(fork[0]?.data).toMatchObject({
      from: TASK,
      to: r.to,
      at: "a-1",
      session: NEW,
    });
  });

  test("without --at: the whole conversation", async () => {
    const { repo } = await forkableRepo();
    const core = fakeCore();
    const r = await forkTask(
      core.client,
      { task: TASK, repo },
      forkDeps([standIn("claude-code")]),
    );
    expect(r.at).toBeNull();
    expect(core.argv()).toContain("--fork-session");
    expect(core.argv()).not.toContain("--resume-session-at");
  });

  test("--fresh: the Berth from the last push and a new conversation with the brief", async () => {
    const { repo, pushed } = await forkableRepo();
    const core = fakeCore();
    const r = await forkTask(
      core.client,
      { task: TASK, repo, fresh: true },
      forkDeps([standIn("claude-code")]),
    );
    expect(core.argv()).not.toContain("--resume");
    expect(core.calls.some((c) => c.method === "terminal.send")).toBe(true);
    expect(git(r.dispatched.berth.path, "rev-parse", "HEAD")).toBe(pushed);
    const sess = records(repo).find(
      (x) => x.kind === "ship.session" && x.data?.task === r.to,
    );
    expect(sess?.data?.forkOf).toBeUndefined();
  });

  test("a program without the options is refused before anything is made", async () => {
    const { repo } = await forkableRepo();
    const before = requirePlan(repo).items.length;
    const old = (argv: string[]) =>
      argv[1] === "--resume-session-at"
        ? "error: unknown option '--resume-session-at'"
        : argv[1] === "--version"
          ? "1.0.0 (Claude Code)"
          : "--resume --fork-session --session-id";
    await expect(
      forkTask(
        fakeCore().client,
        { task: TASK, repo, at: "a-1" },
        {
          ...forkDeps([standIn("claude-code")]),
          probe: old,
        },
      ),
    ).rejects.toThrow(
      /1\.0\.0 \(Claude Code\)\) does not take --resume-session-at/,
    );
    expect(requirePlan(repo).items.length).toBe(before);
  });

  test("a Task never pushed is refused", async () => {
    const { repo } = await forkableRepo();
    await expect(
      forkTask(
        fakeCore().client,
        { task: TASK, repo },
        {
          ...forkDeps([standIn("claude-code")]),
          pushed: () => null,
        },
      ),
    ).rejects.toThrow(/no pushed commit/);
  });
});

describe("a ticket of its own that starts on a copy (a piece of a split ticket, task P33.SS1.SH2.T3)", () => {
  const PIECE = "S1.T2";
  /** The source with a piece beside it, whose order is `more`. */
  async function withPiece(more: Record<string, string> = {}, files = "p.txt") {
    const r = await forkableRepo();
    await addItem(r.repo, {
      level: "task",
      id: PIECE,
      parent: "S1",
      title: "The piece",
      desc: `Do the piece.\nFiles: ${files}`,
    });
    await setItem(r.repo, TASK, { status: "doing" });
    const order = { from: TASK, commit: r.pushed, class: "claude-code" };
    await recordDetail(
      r.repo,
      PIECE,
      {
        values: { split_from: TASK, ...orderDetail({ ...order, ...more }) },
        sources: {},
      },
      {},
    );
    return r;
  }
  const start = (repo: string) => ({
    task: PIECE,
    repo,
    kind: "build" as const,
    shipClass: standIn("claude-code"),
  });
  const order = (repo: string) =>
    copyOrder(findItem(requirePlan(repo), PIECE)) as CopyOrder;
  const typed = (core: ReturnType<typeof fakeCore>) =>
    JSON.stringify(
      core.calls
        .filter((c) => c.method === "terminal.send")
        .map((c) => c.params),
    );

  test("it runs on the whole conversation from the last push, and is told what is its own and what is not", async () => {
    const { repo, pushed } = await withPiece();
    const count = requirePlan(repo).items.length;
    const core = fakeCore();
    const r = await startPiece(core.client, start(repo), order(repo), {
      ...forkDeps([standIn("claude-code")]),
    });
    expect(requirePlan(repo).items.length).toBe(count);
    expect(r.task).toBe(PIECE);
    expect(git(r.berth.path, "rev-parse", "HEAD")).toBe(pushed);
    expect(core.argv()).toContain("--fork-session");
    expect(core.argv()).toContain("haiku");
    const copy = readFileSync(
      join(claudeDir(r.berth.path), `${SRC}.jsonl`),
      "utf8",
    );
    expect(copy).toContain("Remember BETA.");
    for (const w of [PIECE, "Do the piece.", "Not yours", TASK, "Source task"])
      expect(typed(core)).toContain(w);
    // The order is used up; where it came from stays.
    expect(order(repo)).toBeUndefined();
    expect(findItem(requirePlan(repo), PIECE).detail?.split_from).toBe(TASK);
  });

  test("the shared-file rule holds for it, and a start that fails keeps the order", async () => {
    const { repo } = await withPiece({}, "work.txt");
    const core = fakeCore();
    await expect(
      startPiece(
        core.client,
        start(repo),
        order(repo),
        forkDeps([standIn("claude-code")]),
      ),
    ).rejects.toThrow(/work\.txt/);
    expect(core.argv()).toEqual([]);
    expect(order(repo).from).toBe(TASK);
  });

  test("the source's branch gone, it starts from the commit of the split", async () => {
    const { repo, pushed } = await withPiece();
    const r = await startPiece(fakeCore().client, start(repo), order(repo), {
      ...forkDeps([standIn("claude-code")]),
      pushed: () => null,
    });
    expect(git(r.berth.path, "rev-parse", "HEAD")).toBe(pushed);
  });

  test("a conversation that cannot be copied: a new one with the brief, from the same commit", async () => {
    const { repo, pushed } = await withPiece({ fresh: "it is an ACP program" });
    const core = fakeCore();
    const r = await startPiece(
      core.client,
      start(repo),
      order(repo),
      forkDeps([standIn("claude-code")]),
    );
    expect(core.argv()).not.toContain("--resume");
    expect(git(r.berth.path, "rev-parse", "HEAD")).toBe(pushed);
    for (const w of ["Do the piece.", "Not yours"])
      expect(typed(core)).toContain(w);
  });

  test("a conversation that is gone says how to start without it", async () => {
    const { repo, transcript } = await withPiece();
    rmSync(transcript);
    await expect(
      startPiece(
        fakeCore().client,
        start(repo),
        order(repo),
        forkDeps([standIn("claude-code")]),
      ),
    ).rejects.toThrow(/no session file.*--new-conversation/);
  });

  test("the Director counts it as an agent of the source's program and model", async () => {
    const { repo } = await withPiece({ model: "opus" });
    const [t] = readyForDirector(
      requirePlan(repo),
      "dock",
      repo,
      () => false,
    ).filter((x) => x.id === PIECE);
    expect(t).toBeUndefined(); // in Backlog, with no word to start it
    await authorizeItems(repo, PIECE, true);
    const now = readyForDirector(requirePlan(repo), "dock", repo, () => false);
    expect(now.find((x) => x.id === PIECE)).toMatchObject({
      namesClass: "claude-code",
      model: "opus",
      modelClass: "claude-code",
      askedModel: "opus",
    });
  });
});

describe("forking other programs", () => {
  test("an ACP Task is refused with the reason, nothing made", async () => {
    const { repo } = await forkableRepo("hermes");
    const before = requirePlan(repo).items.length;
    const core = fakeCore();
    let err: unknown;
    try {
      await forkTask(
        core.client,
        { task: TASK, repo },
        forkDeps([standIn("hermes")]),
      );
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ForkError);
    expect((err as ForkError).kind).toBe("not_forkable");
    expect((err as Error).message).toMatch(
      /hermes is an ACP program.*cannot be forked/,
    );
    expect(requirePlan(repo).items.length).toBe(before);
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("Codex: its own fork of a copy whose paths name the new Berth; --at is refused", async () => {
    const { repo, berth, transcript } = await forkableRepo("codex");
    await expect(
      forkTask(
        fakeCore().client,
        { task: TASK, repo, at: "x" },
        forkDeps([standIn("codex")]),
      ),
    ).rejects.toThrow(/--at works for Claude Code only/);
    const core = fakeCore();
    const r = await forkTask(
      core.client,
      { task: TASK, repo },
      {
        ...forkDeps([standIn("codex")]),
        dispatchDeps: {
          ...forkDeps([]).dispatchDeps,
          findSession: async () => "dddddddd-0000-0000-0000-000000000000",
        },
      },
    );
    const argv = core.argv();
    const copyId = "cccccccc-0000-0000-0000-000000000000";
    // `codex fork <copy> --model <model>`: the subcommand first, as a resume's.
    expect(argv.slice(1, 5)).toEqual(["fork", copyId, "--model", "gpt-6-luna"]);
    const dir = join(base, ".codex", "sessions", "2026", "12", "19");
    const copy = readdirSync(dir).find((f) => f.includes(copyId)) as string;
    const meta = JSON.parse(
      readFileSync(join(dir, copy), "utf8").split("\n")[0] as string,
    );
    expect(meta.payload).toEqual({ id: copyId, cwd: r.dispatched.berth.path });
    expect(readFileSync(transcript, "utf8")).toContain(
      JSON.stringify(berth).slice(1, -1),
    );
    const sess = records(repo).find(
      (x) => x.kind === "ship.session" && x.data?.task === r.to,
    );
    expect(sess?.data).toMatchObject({ forkOf: SRC });
  });
});

describe("the fork's tokens", () => {
  test("a fork's session counts as restored from its source", () => {
    const refs = sessionsOf([
      {
        id: "1",
        ts: "2026-12-19T00:00:00Z",
        kind: "ship.session",
        data: {
          task: "T2",
          class: "codex",
          session: "S2",
          berth: "/b",
          forkOf: "S1",
        },
      } as never,
    ]);
    expect(refs[0]).toMatchObject({ restored: true, earlier: ["S1"] });
  });

  test("Codex: the first reading only sets the base", () => {
    const tc = (input: number, output: number) =>
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: input, output_tokens: output },
          },
        },
      });
    const text = `${tc(1000, 500)}\n${tc(1100, 520)}\n`;
    const turns = turnsOf({ restored: true }, "codex", text);
    expect(turns[0]?.delta).toEqual({
      input: 0,
      cached: 0,
      cacheWrite: 0,
      output: 0,
    });
    expect(turns[1]?.delta).toEqual({
      input: 100,
      cached: 0,
      cacheWrite: 0,
      output: 20,
    });
  });

  test("Claude Code: the copied replies add no tokens; only the fork's own reply counts", async () => {
    const { repo } = await forkableRepo();
    const core = fakeCore();
    const r = await forkTask(
      core.client,
      { task: TASK, repo, at: "a-1" },
      forkDeps([standIn("claude-code")]),
    );
    // What Claude Code writes for the fork: the copied exchange (same ids), then one new reply.
    const forked = `${claudeTranscript("/x").split("\n").slice(0, 2).join("\n")}\n${JSON.stringify(
      {
        type: "assistant",
        uuid: "a-3",
        message: {
          id: "msg_3",
          usage: {
            input_tokens: 7,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 3,
          },
          content: [{ type: "text", text: "ALPHA" }],
        },
      },
    )}\n`;
    writeFileSync(
      join(claudeDir(r.dispatched.berth.path), `${NEW}.jsonl`),
      forked,
    );
    await writeTokenRecords(repo, {
      home: base,
      ledger: LEDGER,
      mode: "backfill",
    });
    const mine = records(repo).filter(
      (x) => x.kind === USAGE_TOKENS_KIND && x.data?.session === NEW,
    );
    expect(mine.map((x) => [x.data?.input, x.data?.output])).toEqual([[7, 3]]);
    // The source's own session is still read from its own Berth's folder, all of it.
    const src = records(repo).filter(
      (x) => x.kind === USAGE_TOKENS_KIND && x.data?.session === SRC,
    );
    expect(src).toHaveLength(2);
  });
});

describe("the command", () => {
  test("usage errors say how to call it", async () => {
    const err: string[] = [];
    expect(
      await runForkCommand([], { out: () => {}, err: (l) => err.push(l) }),
    ).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl fork <task>");
    expect(
      await runForkCommand([TASK, "--bogus"], { out: () => {}, err: () => {} }),
    ).toBe(1);
  });

  test("--fresh with --at is refused", async () => {
    const { repo } = await forkableRepo();
    const err: string[] = [];
    const code = await runForkCommand(
      [TASK, "--fresh", "--at", "a-1", "--repo", repo],
      {
        out: () => {},
        err: (l) => err.push(l),
        home: base,
        connect: async () =>
          ({
            request: async () => ({
              generation: 1,
              core: {},
              features: [],
              methods: [],
            }),
            close: () => {},
          }) as never,
        fork: forkDeps([standIn("claude-code")]),
      },
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("--fresh starts a new conversation");
    expect(existsSync(repo)).toBe(true);
  });
});
