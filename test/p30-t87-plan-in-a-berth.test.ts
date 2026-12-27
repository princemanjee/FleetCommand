// Task P30.SS1.SH1.T87: an agent reads its own Task from inside its isolated copy, on every machine. On 25 Dec on
// the Mac (plan home prince-desktop) `fleetctl task show <id>` run in `.fleet/spacedock/cmd-<task>` said it could not
// reach the plan home, then `no plan in this repository yet`: the home was asked for a project named after the copy's
// folder, and this machine's plan was looked for inside the copy.
// bun test test/p30-t87-plan-in-a-berth.test.ts
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBriefCommand } from "../src/brief.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  HOME_PULL_FRESH_MS,
  type HomePullResult,
  homeAgreedPath,
  homeBasePath,
  pullFromHome,
  setPlanHome,
  syncWithHome,
} from "../src/plan-home.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import {
  addItem,
  findItem,
  findSpacedockRoot,
  type Plan,
  planPath,
  readPlan,
  setItem,
  updatePlan,
} from "../src/plan-store.ts";
import { folderSide } from "../src/private-share.ts";
import { runStatusCommand } from "../src/status.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t87-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "fleet-home");
const TASK = "P1.SS1.SH1.T1";
let n = 0;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const plan: Plan = {
  title: "Sample",
  project: "Sample",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    ["P1", "epic", null],
    ["P1.SS1", "feature", "P1"],
    ["P1.SS1.SH1", "sprint", "P1.SS1"],
  ].map(([id, level, parent]) => ({
    id,
    level,
    parent,
    title: `title of ${id}`,
    status: "doing",
    desc: "",
  })) as Plan["items"],
};

function checkout(name: string): string {
  const dir = join(base, `${name}${++n}`);
  mkdirSync(join(dir, ".fleet", "shots"), { recursive: true });
  // FleetCommand itself tracks files under `.fleet/`, so its copies are checked out with that folder.
  writeFileSync(join(dir, ".fleet", "shots", "a.txt"), "x");
  git(base, "init", "-q", "-b", "main", dir);
  git(dir, "add", "-f", ".fleet/shots/a.txt");
  git(dir, "commit", "-qm", "c");
  commission(dir, { fleetHome });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
  return dir;
}

const met = { machine: "mac", homeName: "prince-desktop" };

/** The home (pc), this machine (mac), and an agent's isolated copy on this machine. */
async function machines(): Promise<{ pc: string; mac: string; copy: string }> {
  const pc = checkout("pc");
  const mac = checkout("mac");
  await setItem(pc, "P1", { desc: "x" });
  await setItem(mac, "P1.SS1", { desc: "y" });
  await addItem(pc, {
    level: "task",
    parent: "P1.SS1.SH1",
    title: "the agent's own Task",
  });
  await syncWithHome(mac, folderSide(pc), met);
  const copy = join(mac, ".fleet", "spacedock", `cmd-${TASK}`);
  git(mac, "worktree", "add", "-q", "-b", `fleet/cmd/${TASK}`, copy);
  return { pc, mac, copy };
}

type Pull = (root: string) => Promise<HomePullResult>;
const off: Pull = async () => ({ state: "skipped", line: "off" });

async function run(
  copy: string,
  homePull: Pull,
  ...args: string[]
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io = {
    out: (l: string) => out.push(l),
    err: (l: string) => err.push(l),
    homePull,
  };
  const [cmd, ...rest] = args as [string, ...string[]];
  let code: number;
  if (cmd === "status")
    code = await runStatusCommand([...rest, "--root", copy], {
      ...io,
      fleetHome,
    });
  else if (cmd === "brief")
    code = await runBriefCommand([...rest, "--root", copy], {
      ...io,
      fleetHome,
      sitrep: async () => ({ starSector: null, skipped: "test", quiet: true }),
    });
  else
    code = await runPlanCommand(cmd as "plan" | "task", rest, {
      ...io,
      cwd: copy,
      env: {},
    });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Every command an agent reads its Task with. */
const READS: string[][] = [
  ["task", "show", TASK],
  ["task", "list"],
  ["plan", "list", "--parent", "P1.SS1.SH1"],
  ["plan", "show", TASK],
  ["status", "--task", TASK],
  ["status"],
  ["brief", "render", "--task", TASK],
];

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.FLEETCTL_NO_SHARED_PLAN;
  delete process.env.FLEETCTL_NO_SHARED_PLAN;
  process.env.FLEETCTL_NO_HOME_SYNC = "1";
});
afterEach(() => {
  if (saved === undefined) delete process.env.FLEETCTL_NO_SHARED_PLAN;
  else process.env.FLEETCTL_NO_SHARED_PLAN = saved;
  delete process.env.FLEETCTL_NO_HOME_SYNC;
});

/** The copy's `.fleet/` holds what the checkout put there, and nothing a command added. */
function expectCopyUntouched(copy: string): void {
  expect(readdirSync(join(copy, ".fleet"))).toEqual(["shots"]);
  expect(existsSync(join(copy, ".fleet-plan"))).toBe(false);
}

describe("in an agent's copy on a machine that is not the plan home", () => {
  test("home up: each command merges the repository's plan, not the copy's, and shows what the home holds now", async () => {
    const { pc, mac, copy } = await machines();
    for (const [i, args] of READS.entries()) {
      const title = `words the home wrote ${i}`;
      await setItem(pc, TASK, { title, status: "doing" });
      const roots: string[] = [];
      const r = await run(
        copy,
        async (root) => {
          roots.push(root);
          await syncWithHome(root, folderSide(pc), met);
          return { state: "pulled", line: "merged" };
        },
        ...args,
      );
      expect([args, r.code, r.err]).toEqual([args, 0, ""]);
      expect([args, roots]).toEqual([args, [mac]]);
      // The one-screen digest names a Task by its id.
      expect(r.out).toContain(args.join() === "status" ? TASK : title);
    }
    expectCopyUntouched(copy);
  });

  test("home away: each command answers from this machine's copy and says how old it is", async () => {
    const { mac, copy } = await machines();
    setPlanHome("some-far-machine", { fleetHome });
    let now = Date.now() + 5 * 60_000;
    const away: Pull = (root) =>
      pullFromHome(root, {
        fleetHome,
        env: {},
        now: () => now,
        run: async () => ({ code: 1, timedOut: false }),
      });
    for (const args of READS) {
      now += HOME_PULL_FRESH_MS + 1;
      const r = await run(copy, away, ...args);
      expect([args, r.code]).toEqual([args, 0]);
      expect(r.err).toContain("could not reach the plan home some-far-machine");
      expect(r.err).toMatch(
        /this machine's copy of the plan, last matched with it [5-7] min ago/,
      );
    }
    // The next command of a burst does not wait on the home again, and still says the copy may be old.
    now += 1_000;
    const again = await run(copy, away, "task", "show", TASK);
    expect(again.out).toContain("the agent's own Task");
    expect(again.err).toContain("last matched with it");
    expectCopyUntouched(copy);
    expect(existsSync(join(mac, ".fleet", "home-pull-at"))).toBe(true);
  });

  test("a copy that has a ledger folder of its own still reads the repository's plan", async () => {
    const { mac, copy } = await machines();
    mkdirSync(join(copy, ".fleet", "ledger"), { recursive: true });
    expect(findSpacedockRoot(copy)).toBe(mac);
    for (const args of READS)
      expect([args, (await run(copy, off, ...args)).code]).toEqual([args, 0]);
  });

  // A private repository tracks the shared plan (`.fleet-plan/v2/plan.json`, task P30.SS1.SH1.T76), so each copy is
  // checked out with the plan as it stood at that commit.
  test("a copy checked out with a shared plan file of its own reads the repository's, and leaves its own alone", async () => {
    const { pc, mac } = await machines();
    git(mac, "add", "-f", ".fleet-plan");
    git(mac, "commit", "-qm", "the shared plan");
    const copy = join(mac, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T9");
    git(mac, "worktree", "add", "-q", "-b", "fleet/cmd/P1.SS1.SH1.T9", copy);
    const stale = readFileSync(sharedPlanPath(copy), "utf8");
    expect(stale).toContain("the agent's own Task");
    await setItem(pc, TASK, { title: "words the home wrote later" });
    const r = await run(
      copy,
      async (root) => {
        await syncWithHome(root, folderSide(pc), met);
        return { state: "pulled", line: "merged" };
      },
      "task",
      "show",
      TASK,
    );
    expect(r.out).toContain("words the home wrote later");
    expect(sharedPlanPath(mac)).toBe(
      join(mac, ".fleet-plan", "v2", "plan.json"),
    );
    expect(readFileSync(sharedPlanPath(mac), "utf8")).toContain(
      "words the home wrote later",
    );
    // This copy is another Task's, so it may not note this one (task P28.SS2.SH1.T3); a follow-up is a write it may make.
    const add = ["task", "add", "--parent", "P1.SS1.SH1", "--title", "more"];
    expect((await run(copy, off, ...add)).code).toBe(0);
    expect(readFileSync(sharedPlanPath(copy), "utf8")).toBe(stale);
    expect(readdirSync(join(copy, ".fleet"))).toEqual(["shots"]);
  });

  test("a change made in the copy goes into the repository's plan; the copy never gets one", async () => {
    const { mac, copy } = await machines();
    const add = ["--parent", "P1.SS1.SH1", "--title", "found while building"];
    expect((await run(copy, off, "task", "add", ...add)).code).toBe(0);
    expect((await run(copy, off, "task", "note", TASK, "a note")).code).toBe(0);
    expect((await run(copy, off, "plan", "init")).out).toBe(
      "already initialized",
    );
    const now = readPlan(mac) as Plan;
    expect(now.items.map((i) => i.title)).toContain("found while building");
    expect(findItem(now, TASK).notes?.at(-1)?.text).toBe("a note");
    expectCopyUntouched(copy);
  });

  test("the plan store refuses to start a plan in a copy, and names the repository", async () => {
    const { mac, copy } = await machines();
    await expect(
      updatePlan(copy, {}, () => ({ plan, result: null })),
    ).rejects.toThrow(`the plan is in ${mac}`);
    expectCopyUntouched(copy);
  });
});

describe("in a worktree that is not an agent's copy", () => {
  async function worktree(): Promise<{ mac: string; tree: string }> {
    const { mac } = await machines();
    const tree = join(base, `tree${++n}`);
    git(mac, "worktree", "add", "-q", "-b", `side${n}`, tree);
    return { mac, tree };
  }

  test("commissioned: it keeps reading and writing its own plan", async () => {
    const { mac, tree } = await worktree();
    commission(tree, { fleetHome });
    writeFileSync(planPath(tree), `${JSON.stringify(plan, null, 1)}\n`);
    const before = JSON.stringify(readPlan(mac));
    const add = ["--parent", "P1.SS1.SH1", "--title", "only in the worktree"];
    expect((await run(tree, off, "task", "add", ...add)).code).toBe(0);
    for (const args of READS) {
      const r = await run(tree, off, ...args);
      expect([args, r.code, r.err]).toEqual([args, 0, ""]);
      expect(r.out).not.toContain("the agent's own Task");
    }
    expect((await run(tree, off, "task", "show", TASK)).out).toContain(
      "only in the worktree",
    );
    expect(JSON.stringify(readPlan(mac))).toBe(before);
  });

  test("not commissioned: it reads the main plan and says so in one line, and changes nothing", async () => {
    const { mac, tree } = await worktree();
    for (const args of [...READS, ["plan", "next"]]) {
      const r = await run(tree, off, ...args);
      expect([args, r.code]).toEqual([args, 0]);
      expect(r.err.split("\n")).toEqual([
        expect.stringContaining(
          `${tree} is a worktree with no plan of its own: reading the plan of ${mac}`,
        ),
      ]);
    }
    const before = JSON.stringify(readPlan(mac));
    for (const args of [
      ["task", "note", TASK, "a note"],
      ["task", "add", "--title", "x"],
      ["plan", "init"],
      ["plan", "backfill-agents", "--root", tree],
    ]) {
      const r = await run(tree, off, ...args);
      expect([args, r.code]).toEqual([args, 1]);
      expect(r.err).toContain(`only reads the plan of ${mac}`);
    }
    expect(JSON.stringify(readPlan(mac))).toBe(before);
    expectCopyUntouched(tree);
  });
});

test("a home that hangs: the command goes on after 3 s with this machine's copy", async () => {
  setPlanHome("some-far-machine", { fleetHome });
  const { copy } = await machines();
  const waits: number[] = [];
  const hang: Pull = (root) =>
    pullFromHome(root, {
      fleetHome,
      env: {},
      run: async (_argv, ms) => {
        waits.push(ms);
        return { code: null, timedOut: true };
      },
    });
  const r = await run(copy, hang, "task", "show", TASK);
  expect(waits).toEqual([3_000]);
  expect(r.out).toContain("the agent's own Task");
  expect(r.err).toContain("did not answer within 3 s: using this machine's");
});

test("the age of a copy: never matched, then the last merge's file where no time was kept", async () => {
  setPlanHome("some-far-machine", { fleetHome });
  const mac = checkout("mac");
  const now = Date.now();
  const o = {
    fleetHome,
    env: {},
    force: true,
    now: () => now,
    run: async () => ({ code: null, timedOut: true }),
  };
  expect((await pullFromHome(mac, o)).line).toBe(
    "the plan home some-far-machine did not answer within 3 s: using this machine's copy of the plan, never matched with it yet",
  );
  writeFileSync(homeBasePath(mac), "{}");
  const at = new Date(now - 3 * 3_600_000);
  utimesSync(homeBasePath(mac), at, at);
  expect(existsSync(homeAgreedPath(mac))).toBe(false);
  expect((await pullFromHome(mac, o)).line).toEndWith(
    "last matched with it 3 h ago",
  );
});
