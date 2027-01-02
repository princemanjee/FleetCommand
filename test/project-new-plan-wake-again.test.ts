// Follow-up from the retro of P35.SS7.SH1.T2 (task P35.SS7.SH1.T3):
// 1. A proposal wake that could not be queued is sent at the next run of the command or the next pass of the watcher, once.
// 2. A damaged ask_proposed text on an Intake Task is named (which Task) and approval goes on without it, placing its Missions under "Left to do".
// 3. `fleetctl project proposal approve` stops, says why, and writes nothing when the pull from the plan home times out.
// Every trial uses a throwaway fleet home and throwaway repositories, never a real project.
import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { type PlanItem, planPath, requirePlan } from "../src/plan-store.ts";
import { proposedShipOf, retryProposalWakes } from "../src/project-new-plan.ts";
import { runProjectProposal } from "../src/project-proposal-cli.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);

const ENV = ["FLEET_HOME", "FLEET_COMMANDER_TASK", "FLEET_AGENT"] as const;
let saved: (string | undefined)[];
let cwd: string;
let root: string;
let home: string;
let repo: string;

beforeEach(() => {
  saved = ENV.map((k) => process.env[k]);
  for (const k of ENV) delete process.env[k];
  cwd = process.cwd();
  root = realpathSync(mkdtempSync(join(tmpdir(), "fc-new-plan-wake-")));
  home = join(root, "home");
  const projects = join(root, "projects");
  repo = join(projects, "demo");
  mkdirSync(home, { recursive: true });
  mkdirSync(projects);
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ sector: "here", projects_root: projects }),
  );
  process.env.FLEET_HOME = home;
});

afterEach(() => {
  process.chdir(cwd);
  ENV.forEach((k, i) => {
    if (saved[i] === undefined) delete process.env[k];
    else process.env[k] = saved[i];
  });
  rmSync(root, { recursive: true, force: true });
});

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

async function ok(...args: string[]): Promise<string> {
  const r = await fleetctl(...args);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.out;
}

const items = (): PlanItem[] => requirePlan(repo).items;

function git(...args: string[]): string {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const ticket = (title: string, after: number[] = []) => ({
  title,
  desc: `What ${title} delivers.`,
  files: "src/app.ts",
  try: ["`bun test test/app.test.ts` passes"],
  after,
  priority: "high",
  items: [`Build ${title}`],
});

const TICKETS = {
  stations: [
    {
      title: "Signing in",
      ships: [
        {
          title: "Doors",
          tickets: [ticket("Sign in with a passkey")],
        },
      ],
    },
  ],
};

async function newProject() {
  await ok(
    ...["project", "new", "--name", "demo", "--desc", "a demo"],
    ...["--feature", "Sign in", "--no-github"],
  );
  process.chdir(repo);
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  const intake = items().find((i) => i.level === "task") as PlanItem;
  const folder = intake.detail?.ask_folder as string;
  mkdirSync(join(repo, folder), { recursive: true });
  writeFileSync(join(repo, folder, "spec.md"), "# The spec\n");
  writeFileSync(join(repo, folder, "tickets.json"), JSON.stringify(TICKETS));
  git("add", "-f", folder);
  git("commit", "-q", "-m", "spec and tickets");
  const commit = git("rev-parse", "--short", "HEAD");
  await ok(
    ...["hold", intake.id, "--prompt"],
    `Approve the spec ${folder}/spec.md at commit ${commit}?`,
    ...["--option", "Approve the spec", "--reason", "It covers the ask"],
    ...["--option", "Change it first", "--reason", "It does not"],
    ...["--recommend", "1"],
  );
  const holds = JSON.parse(await ok("hold", "list", "--json"));
  await ok(
    ...["answer", holds[0].id, "--option", "1", "--words", "Approved"],
    ...["--by", "fleet-admiral"],
  );
  const write = () =>
    fleetctl("plan", "tickets", intake.id, "--file", `${folder}/tickets.json`);
  return { intake: intake.id, folder, write };
}

test("a proposal wake that could not be queued is sent once on the next run of plan tickets", async () => {
  const p = await newProject();
  const wakes = wakeQueuePaths(home);
  // Make enqueueWake fail by placing a regular file where wake/pending belongs.
  rmSync(wakes.pending, { recursive: true, force: true });
  mkdirSync(wakes.dir, { recursive: true });
  writeFileSync(wakes.pending, "not a directory");

  const first = await p.write();
  expect(first.code).toBe(0);
  expect(first.err).toContain("the owner was not told");

  // Unblock the queue and run the command again.
  rmSync(wakes.pending);
  const second = await p.write();
  expect(second.code).not.toBe(0);

  const proposalWakes = listPending(wakes).filter(
    (w) => w.spacedock === "demo" && w.state === "proposal",
  );
  expect(proposalWakes).toHaveLength(1);
  expect(proposalWakes[0]?.line).toContain("demo");
  expect(proposalWakes[0]?.line).toContain(
    "fleetctl project proposal show demo",
  );

  // Running again does not queue a second wake.
  const third = await p.write();
  expect(third.code).not.toBe(0);
  expect(
    listPending(wakes).filter(
      (w) => w.spacedock === "demo" && w.state === "proposal",
    ),
  ).toHaveLength(1);
});

test("a proposal wake that could not be queued is sent once on the next watcher pass", async () => {
  const p = await newProject();
  const wakes = wakeQueuePaths(home);
  rmSync(wakes.pending, { recursive: true, force: true });
  mkdirSync(wakes.dir, { recursive: true });
  writeFileSync(wakes.pending, "not a directory");

  const first = await p.write();
  expect(first.code).toBe(0);
  expect(first.err).toContain("the owner was not told");

  rmSync(wakes.pending);
  const queued = await retryProposalWakes(repo, {
    project: "demo",
    fleetHome: home,
  });
  expect(queued).toBe(1);

  const proposalWakes = listPending(wakes).filter(
    (w) => w.spacedock === "demo" && w.state === "proposal",
  );
  expect(proposalWakes).toHaveLength(1);
  expect(proposalWakes[0]?.line).toContain("demo");
  expect(proposalWakes[0]?.line).toContain(
    "fleetctl project proposal show demo",
  );

  // A second watcher pass queues nothing more.
  const again = await retryProposalWakes(repo, {
    project: "demo",
    fleetHome: home,
  });
  expect(again).toBe(0);
  expect(
    listPending(wakes).filter(
      (w) => w.spacedock === "demo" && w.state === "proposal",
    ),
  ).toHaveLength(1);
});

test("a damaged ask_proposed text is named by Task id and approval goes on with the Ship Left to do", async () => {
  const p = await newProject();
  expect((await p.write()).code).toBe(0);

  // Corrupt ask_proposed on the Intake Task in plan.json.
  const plan = requirePlan(repo);
  const damaged = {
    ...plan,
    items: plan.items.map((i) =>
      i.id === p.intake
        ? { ...i, detail: { ...i.detail, ask_proposed: "{broken json" } }
        : i,
    ),
  };
  writeFileSync(planPath(repo), JSON.stringify(damaged, null, 2));

  // Direct lookup warns and names the damaged Task.
  const warnings: string[] = [];
  const shipOf = proposedShipOf(damaged, (l) => warnings.push(l));
  expect(
    shipOf({
      title: "Sign in with a passkey",
      from: [`${p.folder}/tickets.json#1`],
      sure: true,
    }),
  ).toBeUndefined();
  expect(warnings.join("\n")).toContain(p.intake);

  // Approving succeeds, names the damaged Task, and puts the Mission under "Left to do".
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProjectProposal(
    ["approve", "demo"],
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      cwd: repo,
      home,
    },
    {
      pull: async () => ({ state: "skipped", line: "test" }),
    },
  );

  expect(code).toBe(0);
  expect(err.join("\n")).toContain(p.intake);
  const all = items();
  const byId = new Map(all.map((i) => [i.id, i]));
  const mission = all.find((i) => i.title === "Sign in with a passkey");
  expect(mission).toBeDefined();
  expect(byId.get(mission?.parent ?? "")?.title).toBe("Left to do");
});

test("project proposal approve stops, says why, and writes nothing when the pull from the plan home times out", async () => {
  const p = await newProject();
  expect((await p.write()).code).toBe(0);
  const before = readFileSync(planPath(repo), "utf8");
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProjectProposal(
    ["approve", "demo"],
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      cwd: repo,
      home,
    },
    {
      pull: async () => ({
        state: "timed-out",
        line: "the plan home prince-desktop did not answer within 30s",
      }),
    },
  );

  expect(code).toBe(1);
  expect(out).toEqual([]);
  expect(err.join("\n")).toContain(
    "the plan home prince-desktop did not answer within 30s",
  );
  expect(readFileSync(planPath(repo), "utf8")).toBe(before);
});

test("retryProposalWakes leaves the ticket count out of the wake line when ask_proposed is damaged", async () => {
  const p = await newProject();
  const wakes = wakeQueuePaths(home);
  rmSync(wakes.pending, { recursive: true, force: true });
  mkdirSync(wakes.dir, { recursive: true });
  writeFileSync(wakes.pending, "not a directory");

  expect((await p.write()).code).toBe(0);
  rmSync(wakes.pending);

  const plan = requirePlan(repo);
  const damaged = {
    ...plan,
    items: plan.items.map((i) =>
      i.id === p.intake
        ? { ...i, detail: { ...i.detail, ask_proposed: "{broken json" } }
        : i,
    ),
  };
  writeFileSync(planPath(repo), JSON.stringify(damaged, null, 2));

  const warnings: string[] = [];
  const queued = await retryProposalWakes(repo, {
    project: "demo",
    fleetHome: home,
    err: (l) => warnings.push(l),
  });
  expect(queued).toBe(1);
  expect(warnings.join("\n")).toContain(p.intake);

  const wake = listPending(wakes).find(
    (w) => w.spacedock === "demo" && w.state === "proposal",
  );
  expect(wake?.line).toContain(`(from ${p.intake})`);
  expect(wake?.line).not.toContain("0 ticket");
});

test("runWatcher logs a thrown retryProposalWakes error and still queues wakes for later projects", async () => {
  const p = await newProject();
  const wakes = wakeQueuePaths(home);
  rmSync(wakes.pending, { recursive: true, force: true });
  mkdirSync(wakes.dir, { recursive: true });
  writeFileSync(wakes.pending, "not a directory");
  expect((await p.write()).code).toBe(0);
  rmSync(wakes.pending);

  // Create a second project before `demo` with invalid JSON in plan.json so retryProposalWakes throws.
  const badRepo = join(root, "projects", "alpha");
  mkdirSync(join(badRepo, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(badRepo), "{not valid json");
  const spacedocksFile = join(home, "spacedocks.json");
  const existing = JSON.parse(
    readFileSync(spacedocksFile, "utf8"),
  ) as unknown[];
  writeFileSync(
    spacedocksFile,
    JSON.stringify([
      {
        name: "alpha",
        path: badRepo,
        added_at: new Date().toISOString(),
      },
      ...existing,
    ]),
  );

  const logs: string[] = [];
  const stop = new AbortController();
  const savedAutoland = process.env.FLEETCTL_NO_AUTOLAND;
  delete process.env.FLEETCTL_NO_AUTOLAND;
  const watcher = runWatcher({
    fleetHome: home,
    connect: null,
    pollMs: 50,
    landMs: 10,
    verifyMs: null,
    monitorMs: null,
    clonesMs: null,
    rosterMs: null,
    presenceMs: null,
    berthPushMs: null,
    providerMs: null,
    routeMs: null,
    memoryMs: null,
    budgetCheckMs: null,
    questionMs: null,
    supervisorMs: null,
    standstillMs: null,
    unhandledMs: null,
    retroMs: null,
    standingMs: null,
    repeatMs: null,
    loopsMs: null,
    quotaCheckMs: null,
    newsMs: null,
    unblockMs: null,
    servicesMs: null,
    signal: stop.signal,
    log: (l) => logs.push(l),
  });

  try {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const got = listPending(wakes).filter(
        (w) => w.spacedock === "demo" && w.state === "proposal",
      );
      if (
        got.length > 0 &&
        logs.some((l) => l.includes("alpha: proposal wakes:"))
      )
        break;
      await Bun.sleep(50);
    }
  } finally {
    stop.abort();
    await watcher;
    if (savedAutoland === undefined) delete process.env.FLEETCTL_NO_AUTOLAND;
    else process.env.FLEETCTL_NO_AUTOLAND = savedAutoland;
  }

  expect(logs.some((l) => l.includes("alpha: proposal wakes:"))).toBe(true);
  expect(
    listPending(wakes).filter(
      (w) => w.spacedock === "demo" && w.state === "proposal",
    ),
  ).toHaveLength(1);
});
