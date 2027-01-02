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
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { inboxHistory } from "../src/inbox.ts";
import { runProjectDeregister } from "../src/project-deregister.ts";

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

  test("an agent on another machine is not closed, as its work cannot be committed from here", async () => {
    const away = agent("rog/t3", "/elsewhere", "idle");
    terminals.push(away);

    const step = await stopStep();

    expect(step.state).toBe("stopped");
    expect(step.result).toContain("rog/t3");
    expect(away.state).toBe("live");
    // This machine's own agent was stopped all the same.
    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
  });
});
