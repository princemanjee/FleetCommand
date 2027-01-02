// The watcher's push and `fleetctl report` leave unpushed what `fleetctl project deregister` held back
// (P37.SS5.SH1.T2). Throwaway repository and bare origin; the de-register run is the real one, with
// the terminal core a stand-in (as in test/dereg-stop.test.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import {
  berthPushPass,
  type DirtyTracker,
  pushBerthOnReport,
} from "../src/berth-push.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { handOverBranches } from "../src/land.ts";
import { acceptItem, setItem } from "../src/plan-store.ts";
import { runProjectDeregister } from "../src/project-deregister.ts";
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
  base = realpathSync(mkdtempSync(join(tmpdir(), "berth-held-")));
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
      ? `\\\\.\\pipe\\bheld-${process.pid}-${Date.now()}`
      : join("/tmp", `bheld-${process.pid}-${Date.now()}.sock`);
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

/** One watcher pass: what it pushed and what it logged. */
async function pass(tracker: DirtyTracker) {
  const log: string[] = [];
  const r = await berthPushPass(project, tracker, {
    log: (l) => log.push(l),
  });
  return { pushed: r.pushed, log };
}

const onOrigin = (branch: string) => git(origin, "branch", "--list", branch);
const SAID = `${BRANCH} is not pushed: unfinished work nobody looked at; the repository is public`;

describe("the background push and work a de-register run holds back", () => {
  test("two passes push the other branches and never the held one, nor one made from it; made private, both go", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    git(project, "branch", "fleet/cmd/other", "main");
    git(project, "branch", "fleet/cmd/copy", BRANCH);
    const tracker: DirtyTracker = new Map();

    const first = await pass(tracker);
    git(project, "branch", "fleet/cmd/later", "main");
    const second = await pass(tracker);

    expect(first.pushed).toEqual(["fleet/cmd/other"]);
    expect(second.pushed).toEqual(["fleet/cmd/later"]);
    expect(onOrigin(BRANCH)).toBe("");
    expect(onOrigin("fleet/cmd/copy")).toBe("");
    expect(first.log).toContain(SAID);
    expect(first.log).toHaveLength(2);
    expect(second.log).toEqual([]);

    process.env.FLEETCTL_REPO_VISIBILITY = "private";
    const third = await pass(tracker);

    expect(third.pushed.sort()).toEqual([BRANCH, "fleet/cmd/copy"]);
    expect(git(origin, "show", `${BRANCH}:half.txt`)).toBe("half done");
  });

  test("it stays held while GitHub does not say whether the repository is public", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    process.env.FLEETCTL_REPO_VISIBILITY = "unknown";

    expect((await pass(new Map())).pushed).toEqual([]);
    expect(onOrigin(BRANCH)).toBe("");
  });

  test("a report from its berth does not push it either", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();

    const r = await pushBerthOnReport(berth, ID);

    expect(r.warning).toContain("unfinished work nobody looked at");
    expect(onOrigin(BRANCH)).toBe("");
  });

  test("nor does a machine that hands accepted branches to the landing one", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    await setItem(project, ID, { status: "review" });
    await acceptItem(project, ID, "good work");
    const log: string[] = [];

    const handed = await handOverBranches(project, { log: (l) => log.push(l) });

    expect(handed).toEqual([]);
    expect(log.join()).toContain("unfinished work nobody looked at");
    expect(onOrigin(BRANCH)).toBe("");
  });

  test("the hold is on record before the work is committed, so a pass during the step sees it", async () => {
    if (process.platform === "win32") return;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    const hooks = join(base, "hooks");
    mkdirSync(hooks);
    const seen = join(base, "seen");
    writeFileSync(
      join(hooks, "pre-commit"),
      `#!/bin/sh\ncat "${join(base, "home", "project-runs")}"/*.json > "${seen}"\n`,
    );
    chmodSync(join(hooks, "pre-commit"), 0o755);
    git(project, "config", "core.hooksPath", hooks);

    await stopStep();

    const record = JSON.parse(readFileSync(seen, "utf8"));
    expect(record.input.heldBack).toEqual([BRANCH]);
  });

  test("once the held commit is on origin, a branch made after it is pushed as usual", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await stopStep();
    // Someone looked at it and merged it themselves.
    git(project, "merge", "-q", "--no-ff", "-m", "looked at", BRANCH);
    git(project, "push", "-q", "origin", "main");
    git(project, "branch", "fleet/cmd/next", "main");

    expect((await pass(new Map())).pushed).toEqual(["fleet/cmd/next"]);
  });
});
