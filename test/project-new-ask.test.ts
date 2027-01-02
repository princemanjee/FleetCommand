// Step 4 of `fleetctl project new` (spec part 4.2, ticket 13): the feature list is kept word for
// word as the project's first ask, its Intake holds one grill Mission on the premade `new-project`
// agent, and no build Mission is made. Every trial uses a throwaway fleet home and throwaway repo.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { ASK_EVENT } from "../src/ask.ts";
import { main } from "../src/cli.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { type PlanItem, requirePlan } from "../src/plan-store.ts";
import { keepFirstAsk, NEW_PROJECT_AGENT } from "../src/project-new-ask.ts";
import { listRuns, type ProjectRun } from "../src/project-runs.ts";

let root: string;
let home: string;
let projects: string;
let beforeHome: string | undefined;

beforeEach(() => {
  beforeHome = process.env.FLEET_HOME;
  root = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-new-ask-")));
  home = join(root, "home");
  projects = join(root, "projects");
  mkdirSync(home, { recursive: true });
  mkdirSync(projects, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ sector: "here", projects_root: projects }),
  );
  process.env.FLEET_HOME = home;
});

afterEach(() => {
  if (beforeHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = beforeHome;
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

function newDemo(features: string[]) {
  return fleetctl(
    "project",
    "new",
    "--name",
    "demo",
    "--desc",
    "a demo project",
    ...features.flatMap((f) => ["--feature", f]),
    "--no-github",
  );
}

const tasksOf = (dir: string): PlanItem[] =>
  requirePlan(dir).items.filter((i) => i.level === "task");

const askWakes = (): string[] => {
  const dir = join(home, "watcher", "wake", "pending");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.startsWith("ask-"))
        .map((f) => readFileSync(join(dir, f), "utf8"))
    : [];
};

describe("project new: first ask and grill Intake", () => {
  test("after project new with two features, plan list shows one Intake with one grill Mission holding both features verbatim", async () => {
    const f1 = "Sign in: with a passkey: no password";
    const f2 = 'Export "CSV" — keep  exact spacing';
    const r = await newDemo([f1, f2]);

    expect(r.err).toBe("");
    expect(r.code).toBe(0);

    const dir = join(projects, "demo");
    const listed = await fleetctl("plan", "list", "--root", dir);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("Intake");
    expect(listed.out).toContain("Grill, spec and tickets: demo");

    const tasks = tasksOf(dir);
    expect(tasks).toHaveLength(1);
    const grill = tasks[0] as PlanItem;
    expect(grill.desc).toContain(f1);
    expect(grill.desc).toContain(f2);
    expect(grill.detail?.ask).toBe(`${f1}\n${f2}`);

    // Through the same door as `fleetctl ask`: ledger record + Orchestrator wake, no build Mission.
    const events = readLedger(ledgerPath(dir)).records.filter(
      (e) => e.kind === ASK_EVENT,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      ask: `${f1}\n${f2}`,
      task: grill.id,
    });
    const wakes = askWakes();
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toContain(grill.id);
    expect(wakes[0]).toContain("demo");
  });

  test("task show on the grill Mission names the agent template new-project", async () => {
    const r = await newDemo(["Sign in: passkeys", "Export: CSV"]);
    expect(r.code).toBe(0);

    const dir = join(projects, "demo");
    const [grill] = tasksOf(dir);
    expect(grill).toBeDefined();

    const shown = await fleetctl(
      "task",
      "show",
      (grill as PlanItem).id,
      "--root",
      dir,
    );
    expect(shown.code).toBe(0);
    expect(shown.out).toMatch(new RegExp(`^agent: ${NEW_PROJECT_AGENT}$`, "m"));
    expect(shown.out).toContain("Sign in: passkeys");
    expect(shown.out).toContain("Export: CSV");
  });

  test("dispatch on any build work in the project is refused by the plan gate, in its own words", async () => {
    const r = await newDemo(["Sign in", "Export"]);
    expect(r.code).toBe(0);

    const dir = join(projects, "demo");
    const added = await fleetctl(
      "task",
      "add",
      "--title",
      "Build sign in",
      "--desc",
      "Build sign in.\n\nTry it:\n1. `git status` shows a clean tree",
      "--root",
      dir,
    );
    expect(added.code).toBe(0);
    const buildTask = tasksOf(dir).find((t) => t.title === "Build sign in");
    expect(buildTask).toBeDefined();

    const rpcCalls: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDispatchCommand(
      [(buildTask as PlanItem).id, "--root", dir],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        cwd: dir,
        homePull: async () => ({ state: "home", line: "" }) as never,
        installPlugin: false,
        connect: async () =>
          ({
            request: async (method: string) => {
              if (method === "hello")
                return { generation: PROTOCOL_GENERATION };
              rpcCalls.push(method);
              return { terminals: [] };
            },
            close: () => {},
          }) as never,
      },
    );

    expect(code).toBe(1);
    const message = err.join("\n");
    expect(message).toContain(
      "a new project builds only from an approved plan",
    );
    expect(message).toContain("the project has no spec the owner approved");
    expect(rpcCalls).toEqual([]);
  });

  test("running the first ask step twice is safe and adds no second Intake or ledger event", async () => {
    const r = await newDemo(["Sign in", "Export"]);
    expect(r.code).toBe(0);

    const dir = join(projects, "demo");
    const [run] = listRuns().runs as [ProjectRun];
    const [firstTask] = tasksOf(dir);

    const second = await keepFirstAsk(run);
    expect(second).toContain((firstTask as PlanItem).id);
    expect(tasksOf(dir)).toHaveLength(1);
    expect(
      readLedger(ledgerPath(dir)).records.filter((e) => e.kind === ASK_EVENT),
    ).toHaveLength(1);
    expect(askWakes()).toHaveLength(1);
  });
});
