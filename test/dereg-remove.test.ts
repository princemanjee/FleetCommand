// Step 6 of `fleetctl project deregister` (spec parts 4.6 and 4.8): the project leaves every
// machine's list and everything stays on disk. Two throwaway fleet homes with their own throwaway
// repositories stand for two machines; a stand-in core on its own socket carries the other one's
// commands. The step is run as the de-register agent runs it, by `fleetctl project go-on`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { join } from "node:path";
import {
  makeStandinFleet,
  STANDIN_SPACEDOCK,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { passLines } from "../src/director.ts";
import {
  defaultFleetSettings,
  readSpacedockRegistry,
  writeFleetSettings,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { acceptItem, setItem } from "../src/plan-store.ts";
import { runProjectDeregister } from "../src/project-deregister.ts";
import { mergeProjectMarks, readProjectMarks } from "../src/project-marks.ts";

const KEYS = [
  "FLEET_HOME",
  "HC_SOCKET",
  "FLEETCTL_REPO_VISIBILITY",
  "FLEET_AGENT",
] as const;

let before: Partial<Record<(typeof KEYS)[number], string | undefined>>;
let fleet: StandinFleet;
let origin: string;
let thereHome: string;
let thereRepo: string;
let server: net.Server;
/** The second machine's state in the stand-in core's list. */
let thereState: "connected" | "unreachable";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  expect(`${r.status} ${r.stderr}`).toStartWith("0 ");
  return r.stdout.trim();
}

/** `fleetctl` on one of the two machines. */
async function fleetctl(home: string, ...args: string[]) {
  const had = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  const out: string[] = [];
  const err: string[] = [];
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    process.env.FLEET_HOME = had;
  }
}

/** What the other machine answers to one program the core runs there. */
async function runThere(argv: string[], input: string) {
  if (argv[0] === "git") {
    const r = spawnSync("git", argv.slice(1), { encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  if (argv[1] === "--version")
    return { code: 0, stdout: "0.1.0 (test)\n", stderr: "" };
  if (argv[1] === "sector" && argv[2] === "merge") {
    const { runSectorCommand } = await import("../src/sector.ts");
    const out: string[] = [];
    const code = await runSectorCommand(argv.slice(2), {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      writeOut: () => {},
      writeErr: () => {},
      fleetHome: thereHome,
      readInput: async () => input,
      addresses: () => [],
      tailscale: () => undefined,
    });
    return { code, stdout: out.join("\n"), stderr: "" };
  }
  const r = await fleetctl(thereHome, ...argv.slice(1));
  return { code: r.code, stdout: r.out, stderr: r.err };
}

function coreAnswer(method: string, p: Record<string, unknown>) {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  if (method === "server.status") return { core: { id: "one", name: "one" } };
  if (method === "machine.list")
    return {
      machines: [
        {
          id: "two",
          name: "two",
          host: "two",
          target: "me@two",
          state: thereState,
          version: "0.1.0",
        },
      ],
    };
  if (method === "machine.exec")
    return runThere(
      p.argv as string[],
      Buffer.from(String(p.input ?? ""), "base64").toString("utf8"),
    ).then((r) => ({
      code: r.code,
      stdout: b64(r.stdout),
      stderr: b64(r.stderr),
      ms: 1,
      timed_out: false,
      truncated: false,
    }));
  return { generation: PROTOCOL_GENERATION };
}

/** The run of `--confirm`, its first five steps marked done: they are other tickets'. */
async function runAtTheLastStep(): Promise<string> {
  await runProjectDeregister(
    [STANDIN_SPACEDOCK, "--confirm", STANDIN_SPACEDOCK],
    { out: () => {}, err: () => {} },
    { carry: async () => "t1" },
  );
  const listed = await fleetctl(fleet.fleetHome, "project", "runs", "--json");
  const id = JSON.parse(listed.out).runs[0].id as string;
  const file = join(fleet.fleetHome, "project-runs", `${id}.json`);
  const run = JSON.parse(readFileSync(file, "utf8"));
  for (const step of run.steps.slice(0, -1)) step.state = "done";
  writeFileSync(file, JSON.stringify(run));
  return id;
}

const goOn = (id: string) => fleetctl(fleet.fleetHome, "project", "go-on", id);

/** A Mission's branch with one commit, in an isolated copy of its own. */
function berth(repo: string, id: string): string {
  const path = join(repo, ".fleet", "spacedock", `cmd-${id}`);
  git(repo, "worktree", "add", "-q", "-b", `fleet/cmd/${id}`, path, "main");
  writeFileSync(join(path, `${id}.txt`), id);
  git(path, "add", `${id}.txt`);
  git(path, "commit", "-q", "-m", `${id} work`);
  return path;
}

const branches = (repo: string) =>
  git(repo, "for-each-ref", "--format=%(refname)", "refs/heads").split("\n");

/** T1 is finished and on main, T2 is finished and not on main; each has its isolated copy. */
let onMain: string;
let offMain: string;

beforeEach(async () => {
  before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  fleet = await makeStandinFleet({ tasks: 3 });
  process.env.FLEET_HOME = fleet.fleetHome;
  process.env.FLEETCTL_REPO_VISIBILITY = "private";
  delete process.env.FLEET_AGENT;

  onMain = berth(fleet.repo, "T1");
  git(fleet.repo, "merge", "-q", "--no-ff", "-m", "land T1", "fleet/cmd/T1");
  offMain = berth(fleet.repo, "T2");
  await acceptItem(fleet.repo, "T1", "stand-in: accepted");
  await setItem(fleet.repo, "T1", { status: "done" });
  await setItem(fleet.repo, "T2", { status: "review" });

  origin = join(fleet.base, "origin.git");
  git(fleet.base, "init", "-q", "--bare", "-b", "main", origin);
  git(fleet.repo, "remote", "add", "origin", origin);
  git(fleet.repo, "push", "-q", "origin", "main", "fleet/cmd/T2");

  thereHome = join(fleet.base, "there-home");
  thereRepo = join(fleet.base, "there", STANDIN_SPACEDOCK);
  mkdirSync(thereHome, { recursive: true });
  writeFleetSettings(thereHome, {
    ...defaultFleetSettings(),
    fleet_name: "two",
  });
  git(fleet.base, "clone", "-q", origin, thereRepo);
  commission(thereRepo, { fleetHome: thereHome });
  thereState = "connected";

  // A Windows pipe has no folder; a Unix socket path must be short.
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\deregr-${process.pid}-${Date.now()}`
      : join("/tmp", `deregr-${process.pid}-${Date.now()}.sock`);
  server = net.createServer((s) => {
    s.on("error", () => {});
    let had = "";
    s.on("data", (d) => {
      had += d;
      const lines = had.split("\n");
      had = lines.pop() as string;
      for (const l of lines) {
        const { id, method, params } = JSON.parse(l);
        Promise.resolve(coreAnswer(method, params ?? {})).then((result) =>
          s.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`),
        );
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
  rmSync(fleet.base, { recursive: true, force: true, maxRetries: 10 });
});

describe("project deregister, off the lists", () => {
  test("neither machine lists the project, and its folder, plan and branches are all still there", async () => {
    const plan = join(fleet.repo, ".fleet", "ledger", "plan.json");
    expect((await fleetctl(thereHome, "spacedock", "ls")).out).toContain(
      STANDIN_SPACEDOCK,
    );
    const had = branches(fleet.repo);

    const r = await goOn(await runAtTheLastStep());

    expect(r.code).toBe(0);
    for (const home of [fleet.fleetHome, thereHome])
      expect((await fleetctl(home, "spacedock", "ls")).out).not.toContain(
        STANDIN_SPACEDOCK,
      );
    expect(existsSync(plan)).toBe(true);
    expect(existsSync(thereRepo)).toBe(true);
    expect(branches(fleet.repo)).toEqual(had);
    // The copy whose work is on main is put away; the other stays.
    expect(existsSync(onMain)).toBe(false);
    expect(existsSync(offMain)).toBe(true);
  });

  test("the last message names the one unmerged branch and its Mission, and the retrospective's path", async () => {
    const report = join(
      fleet.repo,
      ".fleet-archive",
      "2027-01-01",
      "retrospective.md",
    );
    mkdirSync(join(report, ".."), { recursive: true });
    writeFileSync(report, "facts");
    const id = await runAtTheLastStep();

    const last = (await goOn(id)).out.split("\n").at(-1) ?? "";

    expect(last).toContain(`De-registered ${STANDIN_SPACEDOCK}.`);
    expect(last).toContain(
      "0 Missions left unfinished, 1 finished branch not on main",
    );
    expect(last).toContain("fleet/cmd/T2 (Mission T2 Stand-in task 2");
    expect(last).not.toContain("fleet/cmd/T1");
    expect(last).toContain(`Retrospective: ${report}`);
    const run = JSON.parse(
      readFileSync(join(fleet.repo, ".fleet", "runs", `${id}.json`), "utf8"),
    );
    expect(run.input.record.unmerged).toMatchObject([
      { mission: "T2", branch: "fleet/cmd/T2" },
    ]);
    expect(run.input.record.retrospective).toBe(report);
    expect(
      existsSync(join(fleet.fleetHome, "project-runs", `${id}.json`)),
    ).toBe(true);
  });

  test("a Mission in progress is named as left unfinished, with its branch", async () => {
    await setItem(fleet.repo, "T2", { status: "doing" });

    const r = await goOn(await runAtTheLastStep());

    expect(r.out).toContain(
      "1 Mission left unfinished, 0 finished branches not on main",
    );
    expect(r.out).toContain("fleet/cmd/T2 (Mission T2 Stand-in task 2");
  });

  test("with nothing left it says all finished work is on main", async () => {
    git(fleet.repo, "merge", "-q", "--no-ff", "-m", "land T2", "fleet/cmd/T2");

    const r = await goOn(await runAtTheLastStep());

    expect(r.out).toContain("All finished work is on main.");
    expect(existsSync(offMain)).toBe(false);
  });

  test("a branch only the other machine holds is pushed there first, and named", async () => {
    berth(thereRepo, "T3");

    const r = await goOn(await runAtTheLastStep());

    expect(r.code).toBe(0);
    expect(branches(origin)).toContain("refs/heads/fleet/cmd/T3");
    expect(r.out).toContain("fleet/cmd/T3 (Mission T3 Stand-in task 3");
  });

  test("a push that fails on the other machine stops the step, and the project stays listed", async () => {
    berth(thereRepo, "T3");
    git(thereRepo, "remote", "set-url", "origin", join(fleet.base, "nowhere"));

    const r = await goOn(await runAtTheLastStep());

    expect(r.code).toBe(1);
    expect(r.out).toContain("two could not push fleet/cmd/T3");
    for (const home of [fleet.fleetHome, thereHome])
      expect((await fleetctl(home, "spacedock", "ls")).out).toContain(
        STANDIN_SPACEDOCK,
      );
  });

  test("a machine that is off is named, and does not hold the run up", async () => {
    thereState = "unreachable";

    const r = await goOn(await runAtTheLastStep());

    expect(r.code).toBe(0);
    expect(r.out).toContain("The removal has not reached: two (unreachable).");
  });

  // The second machine is off during the run, and reached by a later sync.
  const deregisterWhileOff = async () => {
    thereState = "unreachable";
    expect((await goOn(await runAtTheLastStep())).code).toBe(0);
    thereState = "connected";
  };
  const syncToThere = () =>
    mergeProjectMarks(thereHome, readProjectMarks(fleet.fleetHome));
  const lsThere = async () =>
    (await fleetctl(thereHome, "spacedock", "ls")).out;

  test("a machine that was off pushes the branches it alone holds when it is next reached", async () => {
    berth(thereRepo, "T3");
    await deregisterWhileOff();

    const said = syncToThere().join("\n");

    expect(said).toContain(
      `pushed ${STANDIN_SPACEDOCK}'s fleet/cmd/T3 to origin`,
    );
    expect(branches(origin)).toContain("refs/heads/fleet/cmd/T3");
    expect(await lsThere()).not.toContain(STANDIN_SPACEDOCK);
  });

  test("a removal that is not a de-registration pushes nothing", async () => {
    berth(thereRepo, "T3");
    const rest = readSpacedockRegistry(fleet.fleetHome).filter(
      (e) => e.name !== STANDIN_SPACEDOCK,
    );
    writeSpacedockRegistry(fleet.fleetHome, rest);

    syncToThere();

    expect(await lsThere()).not.toContain(STANDIN_SPACEDOCK);
    expect(branches(origin)).not.toContain("refs/heads/fleet/cmd/T3");
  });

  test("a public repository is not pushed to without a recorded yes, and the machine says so", async () => {
    berth(thereRepo, "T3");
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    await deregisterWhileOff();

    const said = syncToThere().join("\n");

    expect(said).toContain(
      "kept fleet/cmd/T3 on this machine, not pushed: the repository is not known to be private",
    );
    expect(branches(origin)).not.toContain("refs/heads/fleet/cmd/T3");
    expect(branches(thereRepo)).toContain("refs/heads/fleet/cmd/T3");
    expect(await lsThere()).not.toContain(STANDIN_SPACEDOCK);
  });

  test("a public repository is pushed when the run recorded the yes", async () => {
    berth(thereRepo, "T3");
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    thereState = "unreachable";
    const id = await runAtTheLastStep();
    const file = join(fleet.fleetHome, "project-runs", `${id}.json`);
    const run = JSON.parse(readFileSync(file, "utf8"));
    run.input.publicPush = true;
    writeFileSync(file, JSON.stringify(run));
    await goOn(id);

    syncToThere();

    expect(branches(origin)).toContain("refs/heads/fleet/cmd/T3");
  });

  test("a reachable machine's branches stay with it too when the repository is public", async () => {
    berth(thereRepo, "T3");
    process.env.FLEETCTL_REPO_VISIBILITY = "public";

    const r = await goOn(await runAtTheLastStep());

    expect(r.out).toContain(
      "Not pushed, as the repository is not known to be private: fleet/cmd/T3 on two.",
    );
    expect(branches(origin)).not.toContain("refs/heads/fleet/cmd/T3");
  });

  test("a machine whose push fails keeps it listed, and the next sync tries again", async () => {
    berth(thereRepo, "T3");
    await deregisterWhileOff();
    git(thereRepo, "remote", "set-url", "origin", join(fleet.base, "nowhere"));

    expect(syncToThere().join("\n")).toContain(
      "is not off the list yet: could not push fleet/cmd/T3",
    );
    expect(await lsThere()).toContain(STANDIN_SPACEDOCK);
    expect(readSpacedockRegistry(thereHome)[0]?.status).toBe("paused");

    git(thereRepo, "remote", "set-url", "origin", origin);
    syncToThere();
    expect(branches(origin)).toContain("refs/heads/fleet/cmd/T3");
    expect(await lsThere()).not.toContain(STANDIN_SPACEDOCK);
  });

  test("the Director's next pass plans nothing for it", async () => {
    const readout = async () => passLines(await fleet.pass(), true).join("\n");
    expect(await readout()).toContain(STANDIN_SPACEDOCK);

    await goOn(await runAtTheLastStep());
    fleet.starts.length = 0;

    expect(await readout()).not.toContain(STANDIN_SPACEDOCK);
    expect(fleet.starts).toEqual([]);
  });
});
