// A stand-in fleet for the Director (task P10.SS1.SH1.T165): a throwaway fleet home with one
// commissioned project of ready Tasks, a charter `[director]` table with the owner's caps and
// order, stand-in machines (mac here, rog and pc through a stand-in core), stand-in logins and a
// stand-in start that records an agent terminal instead of launching one. Used by
// test/director.test.ts and `bun scripts/try-director.ts`. Nothing outside the throwaway folder
// is touched: no core, no harness, no real fleet home.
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
import { CLASS_LABEL } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import {
  createDirectorRuntime,
  type DirectorDeps,
  type DirectorRuntime,
  type LoginResult,
  type PassResult,
  runDirectorPass,
  type StartRequest,
  spacedockRootOn,
} from "../src/director.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "../src/dispatch.ts";
import type { MachineView, Terminal } from "../src/herdr/types.ts";
import { ROUTE_LABEL } from "../src/local-route.ts";
import {
  acceptItem,
  addItem,
  type Plan,
  setItem,
  updatePlan,
} from "../src/plan-store.ts";

export const STANDIN_SPACEDOCK = "standin";

/** The owner's numbers (19 Dec 2026), as a charter carries them. */
export function ownerCharter(o: { degraded?: string } = {}): string {
  return `schema_version = 1
name = "${STANDIN_SPACEDOCK}"

[director]
start = true
classes = ["claude-code", "antigravity"]
fallback = "opencode"
fallback_model = "omniroute/qwen3-coder"
login_check_minutes = 15

[director.caps]
claude-code = 15
antigravity = 5

[[director.machines]]
name = "mac"
min_cloud = 5
min_local = 3
min_free_gb = 16

[[director.machines]]
name = "rog"
max_cloud = 3
max_local = 1
${o.degraded === undefined ? "" : `degraded = "${o.degraded}"\n`}
[[director.machines]]
name = "pc"
max_cloud = 5
max_local = 1
`;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

export interface StandinFleet {
  base: string;
  fleetHome: string;
  repo: string;
  terminals: Terminal[];
  machines: MachineView[];
  /** machine -> class -> signed in? A class not listed has no real check result yet... set by the test. */
  logins: Record<string, Record<string, boolean>>;
  freeGb: number;
  runtime: DirectorRuntime;
  /** Every start the Director asked for, in order. */
  starts: StartRequest[];
  deps: DirectorDeps;
  pass: () => Promise<PassResult>;
  /** The agent on a Task finishes: its terminal ends and the Task is done. */
  finish: (task: string) => Promise<void>;
  cleanup: () => void;
}

const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

/** Marks every open Task prepared (task P28.SS4.SH1.T1), with no template named, so each takes any route. */
export async function markPrepared(repo: string): Promise<void> {
  const prepared = { at: "2026-12-01T00:00:00.000Z", try: ["Look at it."] };
  await updatePlan(repo, {}, (p) => ({
    plan: p && {
      ...p,
      items: p.items.map((i) =>
        i.level === "task" && i.status !== "done" ? { ...i, prepared } : i,
      ),
    },
    result: null,
  }));
}

export async function makeStandinFleet(
  o: {
    tasks?: number;
    /** No accepted work, no approved spec: the plan gate holds every Task. */
    newProject?: boolean;
    /** False: nobody prepared the Tasks (task P28.SS4.SH1.T1). Default true. */
    prepared?: boolean;
    /** The Tasks are code searches, which change no file: only such a Task takes the local route unasked (T44). */
    scouts?: boolean;
    degraded?: string;
    charter?: string;
    logins?: Record<string, Record<string, boolean>>;
    freeGb?: number;
    /** machine -> where it registered the stand-in project, as its `spacedock ls --json` says. */
    remoteRoots?: Record<string, string>;
  } = {},
): Promise<StandinFleet> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-director-")));
  const fleetHome = join(base, "fleet-home");
  mkdirSync(fleetHome, { recursive: true });
  const repo = join(base, STANDIN_SPACEDOCK);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "director@example.invalid");
  git(repo, "config", "user.name", "director");
  writeFileSync(join(repo, "README.md"), "stand-in\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo, { fleetHome });
  writeFileSync(
    join(repo, ".fleet", "ops.toml"),
    o.charter ?? ownerCharter({ degraded: o.degraded }),
  );
  const plan: Plan = {
    title: "Stand-in plan",
    project: STANDIN_SPACEDOCK,
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [],
  };
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify(plan, null, 1)}\n`,
  );
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "Station",
  });
  await addItem(repo, {
    level: "sprint",
    id: "SH1",
    parent: "SS1",
    title: "Ship",
  });
  // A running project has accepted build work; a new one starts nothing without its plan (task P30.SS1.SH1.T40).
  if (o.newProject !== true) {
    await addItem(repo, {
      level: "task",
      id: "T0",
      parent: "SH1",
      title: "Built before",
    });
    await acceptItem(repo, "T0", "it works");
    await setItem(repo, "T0", { status: "done" });
  }
  const n = o.tasks ?? 20;
  for (let i = 1; i <= n; i++)
    await addItem(repo, {
      level: "task",
      id: `T${i}`,
      parent: "SH1",
      title: `Stand-in task ${i}`,
      // A Task that lists files must change them, which makes it a build whatever its template.
      desc:
        o.scouts === true
          ? `Find the callers of t${i}.`
          : `Files: src/t${i}.ts`,
      status: "todo",
      // Mixed priorities: the urgent ones start first whatever their number.
      priority: PRIORITIES[(n - i) % 4 === 0 ? 0 : i % 3 === 0 ? 1 : 2],
      ...(o.scouts === true ? { agent: "code-search" } : {}),
    });
  if (o.prepared !== false) await markPrepared(repo);

  const terminals: Terminal[] = [];
  const machines: MachineView[] = ["rog", "pc"].map((name) => ({
    host: name,
    id: name,
    name,
    state: "connected",
    target: name,
    version: "stand-in",
  }));
  const all = (v: boolean) => ({ "claude-code": v, antigravity: v });
  const fleet: StandinFleet = {
    base,
    fleetHome,
    repo,
    terminals,
    machines,
    logins: o.logins ?? { mac: all(true), rog: all(true), pc: all(true) },
    freeGb: o.freeGb ?? 8,
    runtime: createDirectorRuntime(),
    starts: [],
    deps: undefined as unknown as DirectorDeps,
    pass: async () => runDirectorPass(fleet.runtime, fleet.deps),
    finish: async (task) => {
      const t = terminals.find(
        (x) => x.labels[LABEL_TASK] === task && x.state !== "finished",
      );
      if (t !== undefined) t.state = "finished";
      await acceptItem(repo, task, "stand-in: accepted");
      await setItem(repo, task, { status: "done" });
    },
    // Windows lets go of a file a moment after its last reader ended (EBUSY): the removal is tried again.
    cleanup: () =>
      rmSync(base, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 250,
      }),
  };
  // The stand-in ROG and PC are Windows machines with the project on a drive, as the real ROG has it;
  // the Mac (another machine when the Director runs on the PC) keeps it under the home folder.
  const remoteRoots = o.remoteRoots ?? {
    mac: `/Users/standin/Code/${STANDIN_SPACEDOCK}`,
    rog: `C:\\Code\\GitHub\\${STANDIN_SPACEDOCK}`,
    pc: `C:\\Code\\GitHub\\${STANDIN_SPACEDOCK}`,
  };
  let addr = 0;
  const checks = (machine: string): Record<string, LoginResult> => {
    const out: Record<string, LoginResult> = {};
    for (const [cls, ok] of Object.entries(fleet.logins[machine] ?? {}))
      out[cls] = {
        signedIn: ok,
        detail: ok ? "stand-in: signed in" : "stand-in: the login check failed",
        at: new Date().toISOString(),
        // Antigravity's check answers with what the owner's store said (task P10.SS1.SH1.T229).
        ...(cls === "antigravity"
          ? { state: ok ? "signed-in" : "signed-out" }
          : {}),
      };
    return out;
  };
  fleet.deps = {
    fleetHome,
    self: "mac",
    awaitLogins: true,
    list: async () => ({ terminals: [...terminals], machines: [...machines] }),
    freeGb: async () => fleet.freeGb,
    freeGbOn: async () => fleet.freeGb,
    checkHere: async () => checks("mac"),
    checkOn: async (core) => checks(core),
    // No command ever leaves for a real machine of the same name.
    fleetctlOn: async () => ({ code: 127, out: "stand-in: no fleetctl there" }),
    // The real reader over a stand-in `fleetctl --fleet <machine> spacedock ls --json` answer.
    rootOn: (core, spacedock) =>
      spacedockRootOn(core, spacedock, async () => {
        const at = remoteRoots[core];
        return {
          code: 0,
          out: JSON.stringify(
            at === undefined
              ? []
              : [{ name: STANDIN_SPACEDOCK, path: at, exists: true }],
            null,
            2,
          ),
        };
      }),
    startTask: async (req) => {
      fleet.starts.push(req);
      addr += 1;
      const local = req.start.slot === "local";
      terminals.push({
        address: req.core === undefined ? `t${addr}` : `${req.core}/t${addr}`,
        argv: ["stand-in"],
        cols: 80,
        created_ms: Date.now(),
        cwd: repo,
        labels: {
          [CLASS_LABEL]: req.start.class,
          [LABEL_ROLE]: "commander",
          [LABEL_SPACEDOCK]: STANDIN_SPACEDOCK,
          [LABEL_TASK]: req.start.task.id,
          ...(local ? { [ROUTE_LABEL]: "local" } : {}),
        },
        rows: 24,
        state: "live",
      } as unknown as Terminal);
      // What a real dispatch does to the plan: the Task is in progress.
      await setItem(repo, req.start.task.id, { status: "doing" });
      return { ok: true };
    },
  };
  return fleet;
}

/** The fill of each machine, as `mac 5 cloud + 3 local` lines. */
export function fillLines(fleet: StandinFleet): string[] {
  const rows = new Map<
    string,
    { cloud: number; local: number; classes: Map<string, number> }
  >();
  for (const r of fleet.starts) {
    const m = r.start.machine;
    const row = rows.get(m) ?? { cloud: 0, local: 0, classes: new Map() };
    row[r.start.slot] += 1;
    row.classes.set(r.start.class, (row.classes.get(r.start.class) ?? 0) + 1);
    rows.set(m, row);
  }
  return [...rows].map(
    ([m, r]) =>
      `${m}: ${r.cloud} cloud + ${r.local} local (${[...r.classes].map(([c, k]) => `${c} ${k}`).join(", ")})`,
  );
}
