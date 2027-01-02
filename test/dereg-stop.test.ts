// Step 2 of `fleetctl project deregister` (spec part 4.6): the agents stop and their work is kept.
// Throwaway fleet home, repository and bare origin; the terminal core is a stand-in on its own
// socket and its agents are only records, so no real agent or machine is asked.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { landAndPush } from "../src/dereg-land.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { inboxHistory } from "../src/inbox.ts";
import { acceptItem, setItem } from "../src/plan-store.ts";
import { runProjectDeregister } from "../src/project-deregister.ts";
import { listRuns, type ProjectRun } from "../src/project-runs.ts";
import { getVersion } from "../src/version.ts";

const KEYS = [
  "FLEET_HOME",
  "HC_SOCKET",
  "FLEETCTL_REPO_VISIBILITY",
  "FLEETCTL_DEREG_WAIT_MS",
  "FLEET_AGENT",
] as const;
const ID = "P1.SS1.SH1.T1";
const BRANCH = `fleet/cmd/${ID}`;

interface Stand {
  address: string;
  name: string;
  state: "live" | "finished";
  status: { state: string };
  created_ms: number;
  turn: number;
  cwd: string;
  labels: Record<string, string>;
}

let before: Partial<Record<(typeof KEYS)[number], string | undefined>>;
let base: string;
let project: string;
let origin: string;
let berth: string;
let server: net.Server;
let terminals: Stand[];

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

async function fleetctl(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const agent = (address: string, cwd: string, status = "working"): Stand => ({
  address,
  name: `cmd-${ID}`,
  state: "live",
  status: { state: status },
  created_ms: 0,
  turn: 1,
  cwd,
  labels: {
    "fleet.class": "claude-code",
    "fleet.task": ID,
    "fleet.spacedock": "demo",
  },
});

/** The stand-in for the other machine: what its fleetctl was asked, and what it answers. */
let rog: {
  answers: boolean;
  code: number;
  stdout: string;
  stderr: string;
  ran: string[][];
};

function onRog(argv: string[]) {
  const version = argv.at(-1) === "--version";
  // The words after the program, and after the version it is expected to be.
  const words = argv.slice(argv.indexOf("project"));
  if (!version && rog.answers) rog.ran.push(words);
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  return {
    code: rog.answers ? (version ? 0 : rog.code) : 127,
    signal: null,
    ms: 1,
    stdout: b64(version ? `${getVersion()}\n` : rog.stdout),
    stderr: b64(version ? "" : rog.stderr),
    timed_out: false,
    truncated: false,
  };
}

/** Confirms the de-registration and lets the de-register agent go on once: step 2 runs. */
async function stopStep() {
  const code = await runProjectDeregister(
    ["demo", "--confirm", "demo"],
    { out: () => {}, err: () => {} },
    { carry: async () => "t9" },
  );
  expect(code).toBe(0);
  const [run] = await runs();
  await fleetctl("project", "go-on", run.id);
  return (await runs())[0].steps[1] as { state: string; result: string };
}

const runs = async () =>
  JSON.parse((await fleetctl("project", "runs", "--json")).out).runs;

beforeEach(async () => {
  before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  base = realpathSync(mkdtempSync(join(tmpdir(), "dereg-stop-")));
  project = join(base, "demo");
  origin = join(base, "origin.git");
  mkdirSync(project);
  process.env.FLEET_HOME = join(base, "home");
  process.env.FLEETCTL_REPO_VISIBILITY = "private";
  process.env.FLEETCTL_DEREG_WAIT_MS = "0";
  delete process.env.FLEET_AGENT;

  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.invalid");
  writeFileSync(join(project, "a.txt"), "a");
  git(project, "add", "a.txt");
  git(project, "commit", "-q", "-m", "first");
  git(project, "remote", "add", "origin", origin);
  git(project, "push", "-q", "origin", "main");
  commission(project, { fleetHome: process.env.FLEET_HOME });
  writeSpacedockRegistry(process.env.FLEET_HOME, [
    { name: "demo", path: project },
  ]);
  expect((await fleetctl("plan", "init", "--root", project)).err).toBe("");
  for (const [level, id, parent] of [
    ["epic", "P1"],
    ["feature", "P1.SS1", "P1"],
    ["sprint", "P1.SS1.SH1", "P1.SS1"],
    ["task", ID, "P1.SS1.SH1"],
  ] as const) {
    const r = await fleetctl(
      ...["plan", "add", "--root", project, "--level", level, "--id", id],
      ...["--title", id, ...(parent ? ["--parent", parent] : [])],
      ...(level === "task" ? ["--status", "doing"] : []),
    );
    expect(r.err).toBe("");
  }

  // The agent's isolated copy, with a file it has not committed.
  berth = getBerth(project, ID).berth.path;
  writeFileSync(join(berth, "half.txt"), "half done");

  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\dstop-${process.pid}-${Date.now()}`
      : join("/tmp", `dstop-${process.pid}-${Date.now()}.sock`);
  terminals = [agent("t1", berth)];
  rog = { answers: true, code: 0, stdout: "", stderr: "", ran: [] };
  server = net.createServer((s) => {
    s.on("error", () => {});
    let had = "";
    s.on("data", (d) => {
      had += d;
      const lines = had.split("\n");
      had = lines.pop() as string;
      for (const l of lines) {
        const { id, method, params } = JSON.parse(l);
        const at = terminals.find((t) => t.address === params?.terminal);
        let result: unknown = { generation: PROTOCOL_GENERATION };
        if (method === "terminal.list") result = { terminals };
        else if (method === "machine.list")
          result = { machines: [{ name: "rog", state: "connected" }] };
        else if (method === "machine.exec") result = onRog(params.argv);
        else if (method === "terminal.get") result = at;
        else if (method === "terminal.kill" && at) {
          at.state = "finished";
          result = at;
        } else if (method === "terminal.rm") {
          terminals = terminals.filter((t) => t !== at);
          result = {};
        }
        s.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
      }
    });
  });
  await new Promise<void>((ready) => server.listen(socket, ready));
  process.env.HC_SOCKET = socket;
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
  for (const k of KEYS) {
    const v = before[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

describe("project deregister: stopping the agents", () => {
  test("what an agent left uncommitted is in a WIP commit on its branch, and the branch is pushed", async () => {
    const step = await stopStep();

    expect(step.state).toBe("done");
    expect(step.result).toContain(BRANCH);
    expect(git(project, "log", "-1", "--format=%s", BRANCH)).toBe(
      `WIP: ${ID} autocommit`,
    );
    expect(git(project, "show", `${BRANCH}:half.txt`)).toBe("half done");
    expect(git(origin, "rev-parse", BRANCH)).toBe(
      git(project, "rev-parse", BRANCH),
    );
  });

  test("the agent was told to commit and stop, its terminal is closed and its Mission is still in progress", async () => {
    await stopStep();

    const told = inboxHistory(project, ID);
    expect(told).toHaveLength(1);
    expect(told[0]?.line).toContain("commit");
    // Handled, so that no later agent of this Mission is told to stop.
    expect(told[0]?.handled).toBe(true);
    expect(terminals).toEqual([]);
    const plan = await fleetctl("plan", "show", ID, "--root", project);
    expect(plan.out).toMatch(/in progress|doing/i);
  });

  test("nothing of the branch is on main", async () => {
    const main = git(project, "rev-parse", "main");

    await stopStep();

    expect(git(project, "rev-parse", "main")).toBe(main);
    expect(git(origin, "rev-parse", "main")).toBe(main);
    expect(git(project, "log", "--format=%s", "main")).toBe("first");
  });

  test("another project's agent is left alone", async () => {
    const other = agent("t2", base);
    other.labels["fleet.spacedock"] = "other";
    terminals.push(other);

    await stopStep();

    expect(terminals).toEqual([other]);
    expect(other.state).toBe("live");
  });

  test("in a public repository the work is committed here and not pushed", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";

    const step = await stopStep();

    expect(step.state).toBe("done");
    expect(step.result).toContain("not pushed");
    expect(git(project, "show", `${BRANCH}:half.txt`)).toBe("half done");
    expect(git(origin, "branch", "--list", BRANCH)).toBe("");
  });

  test("nor is it pushed when GitHub does not say whether the repository is public", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "unknown";

    const step = await stopStep();

    expect(step.state).toBe("done");
    expect(step.result).toContain(
      "(not pushed: repository not known to be private)",
    );
    expect(git(project, "show", `${BRANCH}:half.txt`)).toBe("half done");
    expect(git(origin, "branch", "--list", BRANCH)).toBe("");
    expect((await record()).input.heldBack).toEqual([BRANCH]);
  });

  const HELD = "unfinished work nobody looked at; the repository is public";
  /** The record of the run with its input, as it stands on disk. */
  const record = async () => {
    const [run] = await runs();
    return listRuns().runs.find((r) => r.id === run.id) as ProjectRun;
  };
  const onOrigin = (branch: string) => git(origin, "branch", "--list", branch);

  test("in a public repository no step of the run pushes it, and other branches are pushed as before", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    git(project, "branch", "notes", "main");

    await stopStep();
    const run = await record();
    // Made from the unfinished work, it would carry it out under another name.
    git(project, "branch", "copy", BRANCH);
    const said = await landAndPush(run);

    expect(run.input.heldBack).toEqual([BRANCH]);
    expect(onOrigin(BRANCH)).toBe("");
    expect(onOrigin("copy")).toBe("");
    expect(onOrigin("notes")).not.toBe("");
    expect(run.input.unpushed).toEqual([
      { branch: "copy", reason: HELD },
      { branch: BRANCH, reason: HELD },
    ]);
    expect(said).toContain(`not pushed: ${BRANCH} (${HELD})`);
  });

  test("nor does it while GitHub does not say whether the repository is public", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    const run = await record();
    process.env.FLEETCTL_REPO_VISIBILITY = "unknown";

    await landAndPush(run);

    expect(onOrigin(BRANCH)).toBe("");
    expect(run.input.unpushed).toEqual([
      {
        branch: BRANCH,
        reason:
          "unfinished work nobody looked at; the repository is not known to be private",
      },
    ]);
  });

  test("a repository made private since gets it", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    const run = await record();
    process.env.FLEETCTL_REPO_VISIBILITY = "private";

    await landAndPush(run);

    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
    expect(run.input.unpushed).toEqual([]);
  });

  test("an accepted Mission with such work is not landed in a public repository", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    const run = await record();
    await setItem(project, ID, { status: "review" });
    await acceptItem(project, ID, "good work");

    await landAndPush(run);

    expect(git(origin, "log", "--format=%s", "main")).toBe("first");
    expect(git(project, "log", "--format=%s", "main")).toBe("first");
    expect(onOrigin(BRANCH)).toBe("");
    expect(run.input.unmerged).toEqual([
      {
        mission: ID,
        branch: BRANCH,
        commit: git(project, "rev-parse", BRANCH),
        reason: HELD,
      },
    ]);
  });

  test("a step that ended after the commit still holds the branch back when it runs again", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    // What a run that ended there leaves: the commit, and nothing in the record.
    git(berth, "add", "half.txt");
    git(berth, "commit", "-q", "-m", `WIP: ${ID} autocommit`);

    await stopStep();

    expect((await record()).input.heldBack).toEqual([BRANCH]);
  });

  test("a push that fails stops the run with the reason, and go-on finishes the step", async () => {
    git(project, "remote", "set-url", "origin", join(base, "gone.git"));

    const step = await stopStep();

    expect(step.state).toBe("stopped");
    expect(step.result).toContain(BRANCH);
    expect(git(project, "show", `${BRANCH}:half.txt`)).toBe("half done");
    // The agent's program has ended; its terminal stays until the work is safe.
    expect(terminals.map((t) => t.state)).toEqual(["finished"]);

    git(project, "remote", "set-url", "origin", origin);
    const [run] = await runs();
    await fleetctl("project", "go-on", run.id);

    expect((await runs())[0].steps[1].state).toBe("done");
    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
    expect(terminals).toEqual([]);
  });

  test("a commit that is refused stops the run and leaves the work where it is", async () => {
    if (process.platform === "win32") return;
    const hooks = join(base, "hooks");
    mkdirSync(hooks);
    writeFileSync(
      join(hooks, "pre-commit"),
      "#!/bin/sh\necho no >&2\nexit 1\n",
    );
    chmodSync(join(hooks, "pre-commit"), 0o755);
    git(project, "config", "core.hooksPath", hooks);

    const step = await stopStep();

    expect(step.state).toBe("stopped");
    expect(step.result).toContain(ID);
    expect(git(berth, "status", "--porcelain")).toBe("?? half.txt");
    expect(terminals).toHaveLength(1);
  });

  test("an agent on another machine is stopped by the same step there, through that machine's fleetctl", async () => {
    const away = agent("rog/t3", "/elsewhere", "idle");
    terminals.push(away);
    rog.stdout = "1 agent terminal(s) closed";

    const step = await stopStep();

    const [run] = await runs();
    expect(step.state).toBe("done");
    expect(step.result).toContain("rog: 1 agent terminal(s) closed");
    expect(rog.ran).toEqual([
      ["project", "deregister", "demo", "--stop-agents", run.id],
    ]);
    // Closing it is that machine's work: nothing here touched it.
    expect(away.state).toBe("live");
    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
  });

  test("a machine that does not answer stops the run and is named", async () => {
    terminals.push(agent("rog/t3", "/elsewhere"));
    rog.answers = false;

    const step = await stopStep();

    expect(step.state).toBe("stopped");
    expect(step.result).toContain("rog");
    expect(step.result).toContain("not reachable");
    // This machine's own agent was stopped all the same.
    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
  });

  test("what the other machine could not finish stops the run, in its words", async () => {
    terminals.push(agent("rog/t3", "/elsewhere"));
    rog.code = 1;
    rog.stderr = "the work of P9 is not kept yet";

    const step = await stopStep();

    expect(step.state).toBe("stopped");
    expect(step.result).toContain("rog: the work of P9 is not kept yet");
  });

  test("asked by another machine's run, --stop-agents keeps and closes this machine's agents only", async () => {
    const away = agent("mac/t3", "/elsewhere");
    terminals.push(away);

    const r = await fleetctl(
      ...["project", "deregister", "demo", "--stop-agents", "deregister-1"],
    );

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 agent terminal(s) closed");
    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
    expect(terminals).toEqual([away]);
    expect(rog.ran).toEqual([]);
    expect(await runs()).toEqual([]);
  });

  test("with no de-register agent started, the first go-on stops the agents", async () => {
    const code = await runProjectDeregister(
      ["demo", "--confirm", "demo"],
      { out: () => {}, err: () => {} },
      {
        carry: async () => {
          throw new Error("no free agent");
        },
      },
    );
    expect(code).toBe(1);
    const [run] = await runs();

    await fleetctl("project", "go-on", run.id);

    expect((await runs())[0].steps[1].state).toBe("done");
    expect(terminals).toEqual([]);
  });

  test("so it does when the run could not even pause the project at first", async () => {
    if (process.platform === "win32") return;
    // The list is written beside itself and renamed over: a home that takes no new file stops the pause.
    const home = join(base, "home");
    mkdirSync(join(home, "project-runs"), { recursive: true }); // the run itself can still be kept
    chmodSync(home, 0o555);
    const code = await runProjectDeregister(
      ["demo", "--confirm", "demo"],
      { out: () => {}, err: () => {} },
      { carry: async () => "t9" },
    );
    chmodSync(home, 0o755);
    expect(code).toBe(1);
    const [run] = await runs();

    await fleetctl("project", "go-on", run.id);

    expect((await runs())[0].steps[1].state).toBe("done");
    expect(terminals).toEqual([]);
  });
});
