// Ticket 27 (working slice): after a restart, `fleetctl recover` gives the right next step for a
// task whose agent stopped responding. Commits not yet on the default branch get
// review-and-merge advice, naming the commands; cleanup is advised only when nothing would be
// lost; and following the advice never ends in a refusal. Each test runs the advised commands
// themselves, in order, against a throwaway repository and a scripted core.
// The same command on macOS and Windows: bun test test/recover-advice.test.ts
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
import { getBerth, listBerths } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import { thisSector } from "../src/fleet-home.ts";
import { report } from "../src/report.ts";
import type { TaskRow } from "../src/teardown.ts";
import { runTeardownCommand } from "../src/teardown-cli.ts";
import { proveBerth } from "./berth-work.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-advice-")));
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const BRANCH = `fleet/cmd/${TASK}`;
const LEDGER = { home: base, mirrorDir: null };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repo with a plan holding one task, dispatched into its isolated copy. */
async function dispatchedRepo(): Promise<{ repo: string; berth: string }> {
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
  const { berth } = getBerth(repo, TASK);
  await appendEvent(
    repo,
    { kind: DISPATCH_EVENT, data: { task: TASK, terminal: "t1" } },
    LEDGER,
  );
  await report({ state: "working", line: "midway" }, { cwd: berth.path });
  return { repo, berth: berth.path };
}

function commitIn(berth: string, file: string): void {
  writeFileSync(join(berth, file), `${file}\n`);
  git(berth, "add", file);
  git(berth, "commit", "-q", "-m", `work ${file}`);
}

/** A core after a restart: the agent's terminal is still there, finished. */
function restartedCore(berth: string) {
  let terminals: Terminal[] = [
    {
      address: "t1",
      argv: [],
      cols: 200,
      created_ms: 0,
      cwd: berth,
      labels: { "fleet.task": TASK },
      rows: 120,
      screen: "exact",
      state: "finished",
      reason: "server_stop",
    },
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
  const session = {
    request: call,
    close: () => {},
  } as unknown as HcSession;
  return { client: { call } as never, session, left: () => terminals };
}

/** The one row `fleetctl recover --json` prints, from inside the repo. */
async function recover(
  repo: string,
  core: ReturnType<typeof restartedCore>,
): Promise<TaskRow[]> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTeardownCommand("recover", ["--repo", repo, "--json"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: base,
    connect: async () => core.session,
  });
  expect(err).toEqual([]);
  expect(code).toBe(0);
  return JSON.parse(out.join("\n")) as TaskRow[];
}

/**
 * Run each advised command as the owner would, from the repo, and fail on the first that
 * does not exit 0, printing what it said. `<your words>` is where the owner types theirs.
 */
async function follow(
  repo: string,
  core: ReturnType<typeof restartedCore>,
  commands: string[][],
): Promise<string[]> {
  const ran: string[] = [];
  const was = process.cwd();
  process.chdir(repo);
  try {
    for (const cmd of commands) {
      const argv = cmd.map((a) => (a === "<your words>" ? "looks right" : a));
      const out: string[] = [];
      const err: string[] = [];
      let code: number;
      if (argv[0] === "git") {
        const r = spawnSync("git", argv.slice(1), {
          cwd: repo,
          encoding: "utf8",
        });
        code = r.status ?? 1;
        out.push(r.stdout ?? "");
        err.push(r.stderr ?? "");
      } else {
        expect(argv[0]).toBe("fleetctl");
        const io = {
          out: (l: string) => out.push(l),
          err: (l: string) => err.push(l),
        };
        const [verb, ...rest] = argv.slice(1) as [string, ...string[]];
        if (verb === "teardown" || verb === "recover")
          code = await runTeardownCommand(verb, rest, {
            ...io,
            home: base,
            connect: async () => core.session,
          });
        else if (verb === "task")
          code = await runPlanCommand("task", rest, {
            ...io,
            cwd: repo,
            callerRole: async () => undefined,
          });
        else code = await main(argv.slice(1), io.out, io.err);
      }
      const said = `${argv.join(" ")} -> ${code}: ${[...out, ...err].join(" ").trim()}`;
      if (code !== 0) console.error(`refused: ${said}`);
      expect(code).toBe(0);
      ran.push(said);
    }
  } finally {
    process.chdir(was);
  }
  return ran;
}

describe("recover advice for a task whose agent stopped responding", () => {
  test("commits not on main get review-and-merge advice, and following it merges and cleans up without a refusal", async () => {
    const { repo, berth } = await dispatchedRepo();
    commitIn(berth, "work.txt");
    const core = restartedCore(berth);
    const [row] = await recover(repo, core);
    expect(row?.state).toBe("stopped responding");
    // review, accept, merge, and only then clean up
    expect(row?.commands).toEqual([
      ["git", "log", "--oneline", `main..${BRANCH}`],
      ["fleetctl", "task", "accept", TASK, "<your words>"],
      ["fleetctl", "ship", "merge", TASK],
      ["fleetctl", "teardown", TASK, "--force"],
    ]);
    expect(row?.next).toContain("review");
    expect(row?.next).toContain(`fleetctl ship merge ${TASK}`);
    expect(row?.next).toContain(`fleetctl task accept ${TASK} <your words>`);
    expect(row?.next.indexOf("fleetctl ship merge")).toBeLessThan(
      row?.next.indexOf("fleetctl teardown") ?? -1,
    );

    const ran = await follow(repo, core, row?.commands ?? []);
    expect(ran[2]).toContain(`merged ${TASK} into main`);
    expect(git(repo, "log", "--format=%s", "-1", "main")).toBe("work work.txt");
    expect(listBerths(repo)).toEqual([]);
    expect(core.left()).toEqual([]);
    expect(git(repo, "branch", "--list", BRANCH)).not.toBe("");
    expect(await recover(repo, core)).toEqual([]);
  });

  test("an accepted task that reported done is advised to merge and clean up, with no accept and no force", async () => {
    const { repo, berth } = await dispatchedRepo();
    commitIn(berth, "work.txt");
    await report(
      { state: "done", line: "finished", proof: await proveBerth(berth) },
      { cwd: berth },
    );
    await runPlanCommand("task", ["accept", TASK, "fine"], {
      out: () => {},
      err: () => {},
      cwd: repo,
      callerRole: async () => undefined,
    });
    const core = restartedCore(berth);
    const [row] = await recover(repo, core);
    expect(row?.commands).toEqual([
      ["git", "log", "--oneline", `main..${BRANCH}`],
      ["fleetctl", "ship", "merge", TASK],
      ["fleetctl", "teardown", TASK],
    ]);
    await follow(repo, core, row?.commands ?? []);
    expect(await recover(repo, core)).toEqual([]);
  });

  test("with nothing unmerged and nothing uncommitted it is advised to clean up, and that cleanup is not refused", async () => {
    const { repo, berth } = await dispatchedRepo();
    const core = restartedCore(berth);
    const [row] = await recover(repo, core);
    expect(row?.commands).toEqual([["fleetctl", "teardown", TASK, "--force"]]);
    expect(row?.next).toContain("nothing would be lost");
    await follow(repo, core, row?.commands ?? []);
    expect(listBerths(repo)).toEqual([]);
    expect(await recover(repo, core)).toEqual([]);
  });

  test("uncommitted changes are never advised away: no cleanup until they are committed", async () => {
    const { repo, berth } = await dispatchedRepo();
    writeFileSync(join(berth, "draft.txt"), "draft\n");
    const core = restartedCore(berth);
    const [row] = await recover(repo, core);
    expect(row?.next).toContain("uncommitted");
    expect(row?.next).not.toContain("fleetctl teardown");
    expect(row?.commands.flat()).not.toContain("teardown");
    await follow(repo, core, row?.commands ?? []);
    // the owner commits the draft in the isolated copy; then the advice is to review and merge
    git(berth, "add", "draft.txt");
    git(berth, "commit", "-q", "-m", "draft");
    const [again] = await recover(repo, core);
    expect(again?.commands.map((c) => c.slice(0, 3).join(" "))).toEqual([
      "git log --oneline",
      "fleetctl task accept",
      "fleetctl ship merge",
      "fleetctl teardown T1",
    ]);
    await follow(repo, core, again?.commands ?? []);
    expect(git(repo, "log", "--format=%s", "-1", "main")).toBe("draft");
  });

  test("when main moved on, the advice brings the branch up to date before the merge, so the merge is not refused", async () => {
    const { repo, berth } = await dispatchedRepo();
    commitIn(berth, "work.txt");
    writeFileSync(join(repo, "b.txt"), "b\n");
    git(repo, "add", "b.txt");
    git(repo, "commit", "-q", "-m", "main moved");
    const core = restartedCore(berth);
    const [row] = await recover(repo, core);
    expect(row?.next).toContain("moved on");
    expect(row?.commands.flat()).not.toContain("merge");
    await follow(repo, core, row?.commands ?? []);
    const [again] = await recover(repo, core);
    expect(again?.commands.flat()).toContain("merge");
    await follow(repo, core, again?.commands ?? []);
    expect(await recover(repo, core)).toEqual([]);
  });
});

// Task P16.SS1.SH1.T2: recover reports each Task's native session as ready, empty, missing or
// unavailable, and its advice says resume when ready.
describe("recover preflight of the native session", () => {
  const ID = "11111111-2222-3333-4444-555555555555";

  async function recorded(
    repo: string,
    berth: string,
    over: Record<string, unknown> = {},
  ): Promise<void> {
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
          ...over,
        },
      },
      LEDGER,
    );
  }
  function fileFor(berth: string): string {
    const dir = join(
      base,
      ".claude",
      "projects",
      berth.replace(/[^A-Za-z0-9]/g, "-"),
    );
    mkdirSync(dir, { recursive: true });
    return join(dir, `${ID}.jsonl`);
  }

  test("a session file with a turn is ready and advised to resume", async () => {
    const { repo, berth } = await dispatchedRepo();
    await recorded(repo, berth);
    writeFileSync(
      fileFor(berth),
      `${JSON.stringify({ type: "user" })}\n${JSON.stringify({ type: "assistant", uuid: "a" })}\n`,
    );
    const [row] = await recover(repo, restartedCore(berth));
    expect(row?.session.status).toBe("ready");
    expect(row?.session.resume).toEqual(["claude", "--resume", ID]);
    expect(row?.next).toContain(`claude --resume ${ID}`);
  });

  test("a Codex 0.172 rollout, whose answer is a response_item message from the assistant, is ready", async () => {
    // Seen on the Mac, 18 Dec 2026 (task P16.SS1.SH1.T4): Codex 0.172 writes no
    // event_msg agent_message, so an answered rollout was called empty.
    const { repo, berth } = await dispatchedRepo();
    await recorded(repo, berth, { class: "codex" });
    const dir = join(base, ".codex", "sessions", "2026", "12", "18");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `rollout-2026-12-18T18-09-11-${ID}.jsonl`);
    const user = {
      type: "response_item",
      payload: { type: "message", role: "user", content: [] },
    };
    writeFileSync(
      file,
      `${JSON.stringify({ type: "session_meta", payload: { id: ID } })}\n${JSON.stringify(user)}\n`,
    );
    expect((await recover(repo, restartedCore(berth)))[0]?.session.status).toBe(
      "empty",
    );
    const answer = {
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [] },
    };
    writeFileSync(file, `${JSON.stringify(answer)}\n`, { flag: "a" });
    const [row] = await recover(repo, restartedCore(berth));
    expect(row?.session.status).toBe("ready");
    expect(row?.session.resume).toEqual(["codex", "resume", ID]);
  });

  test("a session file with no turn is empty", async () => {
    const { repo, berth } = await dispatchedRepo();
    await recorded(repo, berth);
    writeFileSync(fileFor(berth), "");
    const [row] = await recover(repo, restartedCore(berth));
    expect(row?.session.status).toBe("empty");
  });

  test("a deleted session file is missing, and the advice is teardown and dispatch", async () => {
    const { repo, berth } = await dispatchedRepo();
    await recorded(repo, berth);
    const file = fileFor(berth);
    writeFileSync(file, `${JSON.stringify({ type: "assistant" })}\n`);
    rmSync(file);
    const [row] = await recover(repo, restartedCore(berth));
    expect(row?.session.status).toBe("missing");
    expect(row?.next).toContain("tear it down and dispatch it again");
    expect(row?.next).toContain("fleetctl teardown");
  });

  test("no record, another machine, or a class without resume is unavailable", async () => {
    const a = await dispatchedRepo();
    expect(
      (await recover(a.repo, restartedCore(a.berth)))[0]?.session.status,
    ).toBe("unavailable");
    const b = await dispatchedRepo();
    await recorded(b.repo, b.berth, { sector: "some-other-machine" });
    expect(
      (await recover(b.repo, restartedCore(b.berth)))[0]?.session.detail,
    ).toContain("some-other-machine");
    const c = await dispatchedRepo();
    await recorded(c.repo, c.berth, { class: "pi" });
    expect(
      (await recover(c.repo, restartedCore(c.berth)))[0]?.session.status,
    ).toBe("unavailable");
  });
});
