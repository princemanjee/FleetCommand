// `fleetctl project deregister` (spec part 4.6): what --check finds, the one typed name, and the
// six recorded steps. Throwaway fleet home and repository; the terminal core is a stand-in on its
// own socket and GitHub's answer is forced, so no real machine or repository is asked.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  readSpacedockRegistry,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import {
  type Carry,
  carrierLaunch,
  type DeregisterDeps,
  runProjectDeregister,
} from "../src/project-deregister.ts";

const KEYS = [
  "FLEET_HOME",
  "HC_SOCKET",
  "FLEETCTL_REPO_VISIBILITY",
  "FLEET_AGENT",
] as const;
let before: Partial<Record<(typeof KEYS)[number], string | undefined>>;
let base: string;
let home: string;
let project: string;
let server: net.Server;
let terminals: object[];
let asked: Carry[];

const git = (...args: string[]) =>
  expect(
    spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd: project },
    ).status,
  ).toBe(0);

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

/** `--confirm demo`, with a stand-in for the start of the agent: no real agent is started. */
async function confirm(carry: DeregisterDeps["carry"] = async () => "t7") {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProjectDeregister(
    ["demo", "--confirm", "demo"],
    { out: (l) => out.push(l), err: (l) => err.push(l) },
    {
      carry: (request) => {
        asked.push(request);
        return carry(request);
      },
    },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const task = async (id: string, title: string, status: string) => {
  const r = await fleetctl(
    ...["plan", "add", "--root", project, "--level", "task"],
    ...["--id", id, "--title", title, "--status", status],
    ...["--parent", "P1.SS1.SH1"],
  );
  expect(r.err).toBe("");
};

/** A task branch with one commit that main does not have. */
function branch(id: string) {
  git("switch", "-q", "-c", `fleet/cmd/${id}`);
  writeFileSync(join(project, `${id}.txt`), id);
  git("add", `${id}.txt`);
  git("commit", "-q", "-m", id);
  git("switch", "-q", "main");
}

const agent = (address: string, id: string, dock: string) => ({
  address,
  name: `cmd-${id}`,
  state: "running",
  status: { state: "working" },
  created_ms: 0,
  turn: 1,
  cwd: "/nowhere",
  labels: {
    "fleet.class": "claude-code",
    "fleet.task": id,
    "fleet.spacedock": dock,
  },
});

beforeEach(async () => {
  before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  base = realpathSync(mkdtempSync(join(tmpdir(), "dereg-")));
  home = join(base, "home");
  project = join(base, "demo");
  mkdirSync(project);
  process.env.FLEET_HOME = home;
  process.env.FLEETCTL_REPO_VISIBILITY = "private";
  delete process.env.FLEET_AGENT;
  asked = [];

  // A Windows pipe has no folder; a Unix socket path must be short.
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\dereg-${process.pid}-${Date.now()}`
      : join("/tmp", `dereg-${process.pid}-${Date.now()}.sock`);
  terminals = [
    agent("t1", "P1.SS1.SH1.T1", "demo"),
    agent("t2", "P9.T9", "other"),
  ];
  server = net.createServer((s) => {
    s.on("error", () => {});
    let had = "";
    s.on("data", (d) => {
      had += d;
      const lines = had.split("\n");
      had = lines.pop() as string;
      for (const l of lines) {
        const { id, method } = JSON.parse(l);
        const result =
          method === "terminal.list"
            ? { terminals }
            : { generation: PROTOCOL_GENERATION };
        s.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
      }
    });
  });
  await new Promise<void>((ready) => server.listen(socket, ready));
  process.env.HC_SOCKET = socket;

  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "a.txt"), "a");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  commission(project, { fleetHome: home });
  writeSpacedockRegistry(home, [{ name: "demo", path: project }]);
  expect((await fleetctl("plan", "init", "--root", project)).err).toBe("");
  // A Mission needs a Ship, a Space Station and a Planet above it.
  for (const [level, id, parent] of [
    ["epic", "P1"],
    ["feature", "P1.SS1", "P1"],
    ["sprint", "P1.SS1.SH1", "P1.SS1"],
  ] as const) {
    const r = await fleetctl(
      ...["plan", "add", "--root", project, "--level", level, "--id", id],
      ...["--title", id, ...(parent ? ["--parent", parent] : [])],
    );
    expect(r.err).toBe("");
  }
  await task("P1.SS1.SH1.T1", "The login page", "doing");
  await task("P1.SS1.SH1.T2", "The search box", "review");
  branch("P1.SS1.SH1.T1");
  branch("P1.SS1.SH1.T2");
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

const entry = () => readSpacedockRegistry(home)[0];
const runs = async () =>
  JSON.parse((await fleetctl("project", "runs", "--json")).out).runs;

describe("project deregister", () => {
  test("--check lists the agent at work, the unmerged finished branch and that the repository is private", async () => {
    const planBefore = readFileSync(join(home, "spacedocks.json"), "utf8");

    const r = await fleetctl("project", "deregister", "demo", "--check");

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("repository: private");
    expect(r.out).toContain(
      "agents at work: 1\n  cmd-P1.SS1.SH1.T1  P1.SS1.SH1.T1  working",
    );
    expect(r.out).toContain(
      "Missions in progress: 1\n  P1.SS1.SH1.T1  The login page",
    );
    // The branch of the Mission still in progress is not a finished one.
    expect(r.out).toContain(
      "finished branches not on main: 1\n  fleet/cmd/P1.SS1.SH1.T2  P1.SS1.SH1.T2",
    );
    expect(r.out).not.toContain("P9.T9");
    expect(readFileSync(join(home, "spacedocks.json"), "utf8")).toBe(
      planBefore,
    );
    expect(await runs()).toEqual([]);
  });

  test("--check says public, and says when agents cannot be asked", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    process.env.HC_SOCKET = join(base, "nobody.sock");

    const r = await fleetctl("project", "deregister", "demo", "--check");

    expect(r.code).toBe(0);
    expect(r.out).toContain("repository: public");
    expect(r.out).toContain("agents at work: not known");
  });

  test("--confirm with another name is refused and nothing changes", async () => {
    const list = readFileSync(join(home, "spacedocks.json"), "utf8");

    const r = await fleetctl(
      ...["project", "deregister", "demo", "--confirm", "wrong"],
    );

    expect(r.code).toBe(1);
    expect(r.err).toContain('type the project\'s name, "demo"');
    expect(readFileSync(join(home, "spacedocks.json"), "utf8")).toBe(list);
    expect(await runs()).toEqual([]);
  });

  test("--confirm marks the project de-registering and records the six steps in order", async () => {
    const r = await confirm();

    expect(entry()?.status).toBe("de-registering");
    const [run] = await runs();
    expect(run.steps.map((s: { name: string }) => s.name)).toEqual([
      "Start",
      "Stopping agents",
      "Retrospective",
      "Committing, pushing and merging",
      "Archiving the chats",
      "Off the lists",
    ]);
    expect(run.steps[0].state).toBe("done");
    // Everything after the first step is left to the agent.
    expect(run.steps[1]).toMatchObject({
      state: "stopped",
      result: "waiting for the de-register agent to go on",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("the de-register agent goes on with it (t7)");
    expect(asked).toEqual([
      { runId: run.id, project: "demo", projectPath: project },
    ]);
    const listing = (await fleetctl("project", "runs")).out;
    expect(listing).toContain("6. Off the lists");

    // The agent's go-on reaches the step itself (test/dereg-stop.test.ts).
    terminals.length = 0;
    const on = await fleetctl("project", "go-on", run.id);
    expect(on.out).toMatch(/Stopping agents +done .*no agent was at work/);
  });

  test("fleetctl itself, with no terminal core running, records the run and prints the go-on line", async () => {
    // The real start of the agent, up to the core that is not there.
    process.env.HC_SOCKET = join(base, "nobody.sock");

    const r = await fleetctl(
      ...["project", "deregister", "demo", "--confirm", "demo"],
    );

    const [run] = await runs();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no de-register agent was started: .*herdr/i);
    expect(r.out).toContain(`go on with: fleetctl project go-on ${run.id}`);
  });

  test("the de-register agent is started with its template's strict tool list and nothing more", () => {
    const { options } = carrierLaunch(
      { runId: "deregister-1-abcdef", project: "demo", projectPath: project },
      {
        ruleCard: () => ["Rule card"],
        readText: () => "{}",
        probe: () => null,
      },
    );
    const args = options.extraArgs;
    const value = (flag: string) =>
      args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);

    // The built-in tools there are: no Edit, no Write.
    expect(value("--tools")).toBe("Read,Grep,Glob,Bash");
    const allowed = value("--allowedTools")?.split(",") ?? [];
    expect(allowed.filter((a) => a.startsWith("Bash(fleetctl "))).toEqual(
      [
        "agent ls",
        "berth ls",
        "berth diff",
        "clashes",
        "plan list",
        "plan show",
        "spacedock ls",
        "inbox send",
        "hold",
        "report",
        "inbox list",
        "inbox ack",
        "project go-on",
        "project runs",
      ].map((c) => `Bash(fleetctl ${c}:*)`),
    );
    expect(allowed).not.toContain("Bash");
    expect(allowed).not.toContain("Edit");
    expect(allowed).not.toContain("Write");
    expect(args).toContain("--strict-mcp-config");
    // The owner's own settings, with their allow rules, are left out.
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(options.message).toStartWith("Rule card\n");
    expect(options.message).toContain(
      "fleetctl project go-on deregister-1-abcdef",
    );
  });

  test("--confirm with no agent to be had still records the run and says how to go on", async () => {
    const r = await confirm(async () => {
      throw new Error("no free agent");
    });

    const [run] = await runs();
    expect(r.code).toBe(1);
    expect(r.out).toContain("no de-register agent was started: no free agent");
    expect(r.out).toContain(`go on with: fleetctl project go-on ${run.id}`);
    expect(entry()?.status).toBe("de-registering");
  });

  test("a second --confirm is refused while the run is not done", async () => {
    await confirm();
    const [first] = await runs();

    const r = await confirm();

    expect(r.code).toBe(1);
    expect(r.err).toContain(`fleetctl project go-on ${first.id}`);
    expect(await runs()).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  test("needs exactly one of --check and --confirm, and a project that is on the list", async () => {
    for (const args of [
      ["demo"],
      ["demo", "--check", "--confirm", "demo"],
      ["--check"],
    ]) {
      const r = await fleetctl("project", "deregister", ...args);
      expect(r.code).toBe(1);
      expect(r.err).toContain("fleetctl project deregister");
    }
    const r = await fleetctl("project", "deregister", "nope", "--check");
    expect(r.err).toContain("no project named nope");
  });
});
