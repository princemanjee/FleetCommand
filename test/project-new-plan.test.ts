// The tickets of a new project's approved spec become a proposal, not work (spec part 7, ticket 17). The project is
// made by `fleetctl project new`, and every command goes through main() against a throwaway fleet home and projects
// folder.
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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { type PlanItem, requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

const ENV = ["FLEET_HOME", "FLEET_COMMANDER_TASK", "FLEET_AGENT"] as const;
let saved: (string | undefined)[];
let cwd: string;
let root: string;
let repo: string;

beforeEach(() => {
  saved = ENV.map((k) => process.env[k]);
  for (const k of ENV) delete process.env[k];
  cwd = process.cwd();
  root = realpathSync(mkdtempSync(join(tmpdir(), "fc-new-plan-")));
  const home = join(root, "home");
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
        { title: "Doors", tickets: [ticket("Sign in with a passkey")] },
        { title: "Exits", tickets: [ticket("Sign out", [1])] },
      ],
    },
    {
      title: "Accounts",
      ships: [{ title: "Records", tickets: [ticket("Close an account")] }],
    },
  ],
};

/** A new project whose grill has written a spec and the tickets; `approve` is the owner's yes on the spec. */
async function newProject(approve = true) {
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
  if (approve) {
    const holds = JSON.parse(await ok("hold", "list", "--json"));
    await ok(
      ...["answer", holds[0].id, "--option", "1", "--words", "Approved"],
      ...["--by", "fleet-admiral"],
    );
  }
  const write = () =>
    fleetctl("plan", "tickets", intake.id, "--file", `${folder}/tickets.json`);
  return { intake: intake.id, write };
}

const TITLES = ["Sign in with a passkey", "Sign out", "Close an account"];

test("proposal show lists the tickets as Planets, Space Stations and Missions, and plan list does not", async () => {
  const p = await newProject();
  expect((await p.write()).code).toBe(0);

  const shown = JSON.parse(
    await ok("project", "proposal", "show", "demo", "--json"),
  );
  expect(shown.areas.map((a: { title: string }) => a.title)).toEqual(["demo"]);
  expect(
    shown.areas[0].features.map(
      (f: { title: string; left: { title: string }[] }) => [
        f.title,
        f.left.map((w) => w.title),
      ],
    ),
  ).toEqual([
    ["Signing in", ["Sign in with a passkey", "Sign out"]],
    ["Accounts", ["Close an account"]],
  ]);
  const text = await ok("project", "proposal", "show", "demo");
  const planned = await ok("plan", "list");
  for (const title of TITLES) {
    expect(text).toContain(title);
    expect(planned).not.toContain(title);
  }
  // The tickets are written once.
  expect((await p.write()).err).toContain("has its tickets already");
});

test("tickets of a spec that is not approved are refused, and nothing is written", async () => {
  const p = await newProject(false);
  expect((await p.write()).err).toContain("the spec is not approved yet");
  expect((await fleetctl("project", "proposal", "show", "demo")).err).toContain(
    "demo has no proposal",
  );
});

test("proposal approve puts them in backlog with their steps, order, priority and work items", async () => {
  const p = await newProject();
  await p.write();
  await ok("project", "proposal", "approve", "demo");

  const planned = await ok("plan", "list");
  for (const title of TITLES) {
    expect(planned).toContain(title);
    expect(titled(title).status).toBe("backlog");
  }
  const out = titled("Sign out");
  expect(out.desc).toContain("What Sign out delivers.");
  expect(out.desc).toContain("1. `bun test test/app.test.ts` passes");
  expect(out.after).toEqual([p.intake, titled("Sign in with a passkey").id]);
  expect(out.priority).toBe("high");
  expect(
    items()
      .filter((i) => i.parent === out.id)
      .map((i) => i.title),
  ).toEqual(["Build Sign out"]);

  // Approving again changes nothing.
  const before = items();
  await ok("project", "proposal", "approve", "demo");
  expect(items()).toEqual(before);
});

test("a ticket renamed in the proposal keeps its description and steps", async () => {
  const p = await newProject();
  await p.write();
  await ok("project", "proposal", "set", "demo", "rename", "1.1.l2", "Leave");
  await ok("project", "proposal", "approve", "demo");
  expect(titled("Leave").desc).toContain("What Sign out delivers.");
});

const PAST_THE_GATE = "the stand-in core starts nothing";

/** What `fleetctl dispatch <id>` says, with a stand-in core that answers only hello. */
async function dispatch(id: string): Promise<string> {
  const err: string[] = [];
  await runDispatchCommand([id, "--root", repo], {
    out: () => {},
    err: (l) => err.push(l),
    cwd: repo,
    env: {},
    window: null,
    homePull: async () => ({ state: "skipped", line: "" }),
    connect: async () =>
      ({
        request: async (method: string) => {
          if (method !== "hello") throw new Error(PAST_THE_GATE);
          return { generation: 1, core: {}, features: [], methods: [] };
        },
        close: () => {},
      }) as unknown as HcSession,
  });
  return err.join("\n");
}

test("dispatch refuses one of them until mission authorize is given", async () => {
  const p = await newProject();
  await p.write();
  await ok("project", "proposal", "approve", "demo");
  const { id } = titled("Sign in with a passkey");
  expect(await dispatch(id)).toContain("waits for the owner's go");
  await ok("mission", "authorize", id);
  const said = await dispatch(id);
  expect(said).not.toContain("waits for the owner's go");
});
