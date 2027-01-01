// Task P10.SS1.SH1.T105: a Task added on a machine that is not the plan home was lost. Found 16 Dec on the Mac (plan
// home prince-desktop): `fleetctl task add P10.SS1.SH1.T104` printed "added", then `fleetctl sync --on
// prince-desktop` ran (its git fetch then failed), and the Task was on neither machine.
//
// The cause: before its git steps, `fleetctl sync` merged the two `.fleet-plan/plan.json` copies three-way against
// `.fleet/ledger/plan.shared-base.json`. That file is the copy this machine last wrote, so every local plan write
// keeps it equal to this machine's copy: the new Task was "in the base, unchanged here, missing there", read as
// removed on the other machine, and dropped from both. Now sync merges with the plan home as `fleetctl plan sync
// --home` does (against `plan.home-base.json`, what the two last agreed), and with any other machine against the
// text that pair last agreed (`plan.pair-base-<sector>.json`; none yet: a merge that drops nothing).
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
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSyncCommand } from "../src/fleet-sync.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { homeBasePath, setPlanHome } from "../src/plan-home.ts";
import {
  basePath,
  serializeShared,
  sharedPlanPath,
} from "../src/plan-share.ts";
import { addItem, type Plan, planPath, removeItem } from "../src/plan-store.ts";
import {
  folderSide,
  pairBasePath,
  shareWithOther,
} from "../src/private-share.ts";

setDefaultTimeout(60_000);
// The other machine and plan home here is `t105-home`, never a real host name: on a machine of that name the
// code under test takes itself for the plan home (the PC is prince-desktop).
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t105-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const lvl = (
  id: string,
  level: "epic" | "feature" | "sprint",
  parent: string | null,
) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
const task = (id: string, ref: number, title: string) => ({
  id,
  level: "task" as const,
  parent: "P10.SS1.SH1",
  title,
  status: "backlog" as const,
  desc: "",
  ref,
  after: [],
  priority: "normal" as const,
});
function planOf(tasks: ReturnType<typeof task>[]): Plan {
  return {
    title: "t",
    project: "FleetCommand",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P10", "epic", null),
      lvl("P10.SS1", "feature", "P10"),
      lvl("P10.SS1.SH1", "sprint", "P10.SS1"),
      ...tasks,
    ],
  } as Plan;
}
const T103 = task("P10.SS1.SH1.T103", 103, "agreed before");

let n = 0;
/** This machine (the Mac) and the other (the PC): checkouts of one origin, both holding `agreed` as their plan. */
function machines(agreed: Plan) {
  const root = join(base, `m${n++}`);
  mkdirSync(root);
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(root, "seed");
  git(root, "clone", "-q", origin, seed);
  git(seed, "checkout", "-q", "-b", "main");
  writeFileSync(join(seed, "README"), "x");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "first");
  git(seed, "push", "-q", "origin", "main");
  const mac = join(root, "FleetCommand");
  const pc = join(root, "pc");
  git(root, "clone", "-q", origin, mac);
  git(root, "clone", "-q", origin, pc);
  const text = serializeShared(agreed);
  for (const d of [mac, pc]) {
    writeFileSync(
      join(d, ".git", "info", "exclude"),
      ".fleet/\n.fleet-plan/\n",
    );
    mkdirSync(join(d, ".fleet", "ledger"), { recursive: true });
    mkdirSync(join(d, ".fleet-plan", "v2"), { recursive: true });
    writeFileSync(planPath(d), `${JSON.stringify(agreed, null, 1)}\n`);
    writeFileSync(sharedPlanPath(d), text);
    writeFileSync(basePath(d), text);
  }
  return { root, mac, pc, text };
}

/** A fake core whose one Sector, `t105-home`, has its checkout at `pc`. */
function core(pc: string) {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  const reply = (stdout: string, code = 0) => ({
    code,
    signal: null,
    ms: 1,
    stdout: b64(stdout),
    stderr: b64(""),
    timed_out: false,
    truncated: false,
  });
  const transport: HcTransport = {
    request: async (method, params) => {
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: [
            {
              host: "t105-home",
              id: "t105-home",
              name: "t105-home",
              state: "connected",
              target: "t105-home",
            },
          ],
        };
      if (method === "machine.exec") {
        const argv = (params as { argv: string[] }).argv;
        if (argv[1] === "sector")
          return reply(
            JSON.stringify({
              name: "t105-home",
              host: "t105-home",
              os: "windows",
            }),
          );
        if (argv[1] === "spacedock")
          return reply(JSON.stringify([{ name: "FleetCommand", path: pc }]));
        return reply("", 1);
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, q) => transport.request(m, q ?? {}),
    close: () => {},
  };
  return async () => session;
}

/** `fleetctl sync --on t105-home` from the Mac whose git fetch fails, as it did on 16 Dec. */
async function syncFromMac(
  m: ReturnType<typeof machines>,
  fleetHome: string,
  side: { otherSide?: () => ReturnType<typeof folderSide> } = {
    otherSide: () => folderSide(m.pc),
  },
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSyncCommand(["--on", "t105-home"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: m.mac,
    fleetHome,
    env: {},
    connect: core(m.pc),
    sshConfig: join(base, "no-such-config"),
    fetchUrl: () => join(m.root, "no-such-repository"),
    ...side,
    upgradeHere: () => ({ code: 0, output: "ok" }),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const ids = (file: string) =>
  (JSON.parse(readFileSync(file, "utf8")) as Plan).items.map((i) => i.id);

describe("T105: add on a machine that is not the plan home, then sync", () => {
  const saved = {
    shared: process.env.FLEETCTL_NO_SHARED_PLAN,
    vis: process.env.FLEETCTL_REPO_VISIBILITY,
  };
  beforeEach(() => {
    delete process.env.FLEETCTL_NO_SHARED_PLAN; // plan writes write .fleet-plan/plan.json, as on a real machine
    process.env.FLEETCTL_NO_HOME_SYNC = "1"; // no detached `plan sync --home` from a test
    process.env.FLEETCTL_REPO_VISIBILITY = "public"; // FleetCommand: the plan never goes through origin
  });
  afterEach(() => {
    if (saved.shared === undefined) delete process.env.FLEETCTL_NO_SHARED_PLAN;
    else process.env.FLEETCTL_NO_SHARED_PLAN = saved.shared;
    if (saved.vis === undefined) delete process.env.FLEETCTL_REPO_VISIBILITY;
    else process.env.FLEETCTL_REPO_VISIBILITY = saved.vis;
    delete process.env.FLEETCTL_NO_HOME_SYNC;
  });

  test("the Task added on the Mac reaches the home and stays on the Mac, even when sync's git fetch then fails", async () => {
    const m = machines(planOf([T103]));
    const fleetHome = join(m.root, "fleet-home");
    setPlanHome("t105-home", { fleetHome });
    writeFileSync(homeBasePath(m.mac), m.text); // the Mac and the home last agreed on T103
    // Meanwhile the home took a Task of its own.
    writeFileSync(
      sharedPlanPath(m.pc),
      serializeShared(
        planOf([T103, task("P10.SS1.SH1.T105", 105, "made on the PC")]),
      ),
    );
    // On the Mac: `fleetctl task add` (the plan store's one write path).
    const added = await addItem(m.mac, {
      level: "task",
      title: "made on the Mac",
      parent: "P10.SS1.SH1",
    });
    expect(added.id).toBe("P10.SS1.SH1.T104");
    // The bug's precondition: the local write left shared-base equal to this machine's copy.
    expect(readFileSync(basePath(m.mac), "utf8")).toBe(
      readFileSync(sharedPlanPath(m.mac), "utf8"),
    );

    const r = await syncFromMac(m, fleetHome);
    expect(r.code).toBe(1); // the git fetch failed, as on 16 Dec
    expect(r.out).toContain("plan: merged with t105-home's plan");
    expect(r.out).toContain("decisions shared over ssh");
    for (const d of [m.mac, m.pc]) {
      expect(ids(sharedPlanPath(d))).toContain("P10.SS1.SH1.T104");
      expect(ids(sharedPlanPath(d))).toContain("P10.SS1.SH1.T105");
    }
    expect(readFileSync(sharedPlanPath(m.pc), "utf8")).toBe(
      readFileSync(sharedPlanPath(m.mac), "utf8"),
    );
    // What the two agreed is the base of the next merge with the home.
    expect(readFileSync(homeBasePath(m.mac), "utf8")).toBe(
      readFileSync(sharedPlanPath(m.mac), "utf8"),
    );
    // The Mac's next plan write takes the merge in: both Tasks are in its plan.
    const next = await addItem(m.mac, {
      level: "task",
      title: "the next one",
      parent: "P10.SS1.SH1",
    });
    expect(next.id).toBe("P10.SS1.SH1.T106");
    const local = ids(planPath(m.mac));
    expect(local).toContain("P10.SS1.SH1.T104");
    expect(local).toContain("P10.SS1.SH1.T105");
  });

  // Task P32.SS1.SH2.T12: without a side of the test's own, the other one is a real machine.
  test("a throwaway fleet home shares no plan with a real machine", async () => {
    const m = machines(planOf([T103]));
    const fleetHome = join(m.root, "fleet-home-throwaway");
    setPlanHome("t105-home", { fleetHome });
    await addItem(m.mac, {
      level: "task",
      title: "made on the Mac",
      parent: "P10.SS1.SH1",
    });
    const r = await syncFromMac(m, fleetHome, {});
    expect(r.out).toContain("plan and decisions not shared");
    expect(r.out).toContain("throwaway fleet home");
    expect(ids(sharedPlanPath(m.pc))).not.toContain("P10.SS1.SH1.T104");
  });

  test("with no plan home: a Task added here is kept, and the pair's agreed text becomes the next base", async () => {
    const m = machines(planOf([T103]));
    const fleetHome = join(m.root, "fleet-home-none");
    writeFileSync(
      sharedPlanPath(m.pc),
      serializeShared(
        planOf([T103, task("P10.SS1.SH1.T105", 105, "made on the PC")]),
      ),
    );
    await addItem(m.mac, {
      level: "task",
      title: "made on the Mac",
      parent: "P10.SS1.SH1",
    });
    const r = await syncFromMac(m, fleetHome);
    expect(r.out).toContain("plan and decisions shared over ssh");
    for (const d of [m.mac, m.pc]) {
      expect(ids(sharedPlanPath(d))).toContain("P10.SS1.SH1.T104");
      expect(ids(sharedPlanPath(d))).toContain("P10.SS1.SH1.T105");
    }
    const pair = pairBasePath(m.mac, "t105-home");
    expect(readFileSync(pair, "utf8")).toBe(
      readFileSync(sharedPlanPath(m.mac), "utf8"),
    );
    // A removal on the Mac now goes to the PC: the merge is three-way against what the two agreed.
    await removeItem(m.mac, "P10.SS1.SH1.T104");
    await syncFromMac(m, fleetHome);
    expect(ids(sharedPlanPath(m.pc))).not.toContain("P10.SS1.SH1.T104");
    expect(ids(sharedPlanPath(m.pc))).toContain("P10.SS1.SH1.T105");
  });
});

describe("T105: shareWithOther never takes this machine's own last write as the base", () => {
  test("the shape of 16 Dec: shared-base equal to this copy, a new Task the other lacks, is kept on both", async () => {
    const m = machines(planOf([T103]));
    const mine = serializeShared(
      planOf([T103, task("P10.SS1.SH1.T104", 104, "made here")]),
    );
    writeFileSync(sharedPlanPath(m.mac), mine);
    writeFileSync(basePath(m.mac), mine);
    // No pair named: a merge with no base, which drops nothing.
    await shareWithOther(m.mac, folderSide(m.pc), { machine: "macos" });
    expect(ids(sharedPlanPath(m.pc))).toContain("P10.SS1.SH1.T104");
    expect(ids(sharedPlanPath(m.mac))).toContain("P10.SS1.SH1.T104");
    // Named, with no agreed text yet: the same, and the agreed text is kept.
    const m2 = machines(planOf([T103]));
    writeFileSync(sharedPlanPath(m2.mac), mine);
    writeFileSync(basePath(m2.mac), mine);
    await shareWithOther(m2.mac, folderSide(m2.pc), {
      machine: "macos",
      otherName: "t105-home",
    });
    expect(ids(sharedPlanPath(m2.pc))).toContain("P10.SS1.SH1.T104");
    expect(existsSync(pairBasePath(m2.mac, "t105-home"))).toBe(true);
  });

  test("the pair's base file is named after the Sector, safely", () => {
    expect(pairBasePath("/r", "Prince Desktop")).toBe(
      join("/r", ".fleet", "ledger", "plan.v2-pair-base-prince_desktop.json"),
    );
  });
});
