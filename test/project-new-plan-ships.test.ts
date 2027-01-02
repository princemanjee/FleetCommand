// Three gaps from P35.SS7.SH1.T1 and P36.SS9.SH1.T1 (task P35.SS7.SH1.T2):
// 1. Keep each ticket's Ship title when a new project's proposal is approved, so Missions sit under their Ships.
// 2. Send a wake once when a new project's tickets become a proposal.
// 3. Stop, say why, and write nothing when `fleetctl project proposal approve` cannot pull from the plan home.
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
import { runProjectProposal } from "../src/project-proposal-cli.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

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
  root = realpathSync(mkdtempSync(join(tmpdir(), "fc-new-plan-ships-")));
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
const titled = (title: string): PlanItem =>
  items().find((i) => i.title === title) as PlanItem;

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
          tickets: [
            ticket("Sign in with a passkey"),
            ticket("Remember this device", [1]),
          ],
        },
        { title: "Exits", tickets: [ticket("Sign out", [1])] },
      ],
    },
    {
      title: "Accounts",
      ships: [{ title: "Records", tickets: [ticket("Close an account")] }],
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
  return { intake: intake.id, write };
}

test("an approved new project's Missions sit under the Ships their tickets named", async () => {
  const p = await newProject();
  expect((await p.write()).code).toBe(0);
  await ok("project", "proposal", "approve", "demo");

  const all = items();
  const byId = new Map(all.map((i) => [i.id, i]));
  const shipOf = (title: string) => byId.get(titled(title).parent ?? "")?.title;
  const stationOf = (title: string) => {
    const ship = byId.get(titled(title).parent ?? "");
    return byId.get(ship?.parent ?? "")?.title;
  };

  expect(all.filter((i) => i.title === "Left to do")).toEqual([]);
  expect(
    all.filter((i) => i.level === "sprint" && i.title === "Doors"),
  ).toHaveLength(1);
  expect(shipOf("Sign in with a passkey")).toBe("Doors");
  expect(shipOf("Remember this device")).toBe("Doors");
  expect(shipOf("Sign out")).toBe("Exits");
  expect(shipOf("Close an account")).toBe("Records");
  expect(stationOf("Sign in with a passkey")).toBe("Signing in");
  expect(stationOf("Close an account")).toBe("Accounts");
});

test("turning a new project's tickets into a proposal queues one wake naming the project and where to read it", async () => {
  const p = await newProject();
  const wakes = wakeQueuePaths(home);
  const before = listPending(wakes).length;
  expect((await p.write()).code).toBe(0);
  // Trying again is refused and sends no second wake.
  expect((await p.write()).code).not.toBe(0);

  const added = listPending(wakes);
  expect(added).toHaveLength(before + 1);
  const proposalWakes = added.filter(
    (w) => w.spacedock === "demo" && w.state === "proposal",
  );
  expect(proposalWakes).toHaveLength(1);
  const wake = proposalWakes[0];
  expect(wake?.line).toContain("demo");
  expect(wake?.line).toContain("fleetctl project proposal show demo");
});

test("project proposal approve stops, says why, and writes nothing when the pull from the plan home fails", async () => {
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
        state: "failed",
        line: "could not reach the plan home prince-desktop: connection refused",
      }),
    },
  );

  expect(code).toBe(1);
  expect(out).toEqual([]);
  expect(err.join("\n")).toContain(
    "could not reach the plan home prince-desktop",
  );
  expect(readFileSync(planPath(repo), "utf8")).toBe(before);
});
