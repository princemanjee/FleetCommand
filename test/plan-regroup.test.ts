// Task P33.SS1.SH2.T5: many items put under other Planets, Space Stations and Ships in one save, or none of them.
// The same command on macOS and Windows: bun test test/plan-regroup.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { commission } from "../src/commission.ts";
import { type InboxCore, listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { foldPlan } from "../src/plan-fold.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  followShip,
  PLAN_REGROUP_EVENT,
  type RegroupFile,
  regroup,
} from "../src/plan-regroup.ts";
import {
  findItem,
  type Plan,
  type PlanItem,
  planPath,
  requirePlan,
  validatePlan,
} from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import { buildFleet } from "../src/topology.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-regroup-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

interface StandIn {
  address: string;
  state: string;
  labels: Record<string, string>;
}

/** herdr-core with these terminals; one whose address starts with "off/" cannot be reached. */
function standIn(terminals: StandIn[]): () => Promise<InboxCore> {
  return async () => ({
    client: {
      call: async (method: string, p: Record<string, unknown>) => {
        const want = Object.entries((p.labels ?? {}) as object);
        if (method === "terminal.list")
          return {
            terminals: terminals.filter((t) =>
              want.every(([k, v]) => t.labels[k] === v),
            ),
          };
        if (method !== "terminal.label") throw new Error(`no ${method} here`);
        const t = terminals.find((x) => x.address === p.terminal);
        if (t === undefined || t.address.startsWith("off/"))
          throw new Error("machine not reachable");
        Object.assign(t.labels, p.labels);
        return t;
      },
    } as unknown as InboxCore["client"],
    close: () => {},
  });
}

type Deps = Partial<Parameters<typeof runPlanCommand>[2]>;

async function run(
  repo: string,
  args: string[],
  more: Deps = {},
  group: "plan" | "task" = "plan",
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(group, [...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: repo,
    env: {},
    callerRole: async () => undefined,
    core: standIn([]),
    ...more,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function ok(repo: string, ...args: string[]) {
  const r = await run(repo, args);
  if (r.code !== 0) throw new Error(`${args.join(" ")}: ${r.err}`);
  return r.out;
}

const add = (repo: string, level: string, title: string, parent?: string) =>
  ok(
    repo,
    ...["add", "--level", level, "--title", title],
    ...(parent === undefined ? [] : ["--parent", parent]),
  );

let n = 0;
/** P1 with two Ships (four and two tickets) and P2 with one empty Ship. */
async function project() {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  const git = (...a: string[]) => spawnSync("git", a, { cwd: repo });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "init");
  commission(repo);
  await ok(repo, "init");
  for (const p of ["P1", "P2"]) {
    await add(repo, "epic", `Planet ${p}`);
    await add(repo, "feature", `Station of ${p}`, p);
    await add(repo, "sprint", `Ship of ${p}`, `${p}.SS1`);
  }
  await add(repo, "sprint", "Second Ship", "P1.SS1");
  for (let i = 1; i <= 4; i++) await add(repo, "task", `Ticket ${i}`, OLD);
  for (let i = 1; i <= 2; i++)
    await add(repo, "task", `Other ${i}`, "P1.SS1.SH2");
  return repo;
}

const OLD = "P1.SS1.SH1";
const NEW = "P2.SS1.SH1";
const T = (k: number) => `${OLD}.T${k}`;
const above = (id: string) => id.split(".").slice(0, -1).join(".") || null;
const move = (id: string, to: string | null, more: object = {}) => ({
  id,
  to,
  was: { parent: above(id) },
  ...more,
});

/** `plan regroup` with `file` written beside the repository. */
function regroupWith(repo: string, file: unknown, more: Deps = {}) {
  const path = join(base, `file${n++}.json`);
  writeFileSync(
    path,
    typeof file === "string" ? file : JSON.stringify(file, null, 1),
  );
  return run(repo, ["regroup", "--file", path], more);
}

const stored = (repo: string) => readFileSync(planPath(repo), "utf8");
const parentOf = (repo: string, id: string) =>
  findItem(requirePlan(repo), id).parent;
const records = (repo: string) =>
  readLedger(ledgerPath(repo)).records.filter(
    (r) => r.kind === PLAN_REGROUP_EVENT,
  );

const NEW_PLANET = [
  { key: "planet", level: "epic", title: "Split off" },
  { key: "station", level: "feature", title: "Station", parent: "planet" },
  { key: "ship", level: "sprint", title: "Ship", parent: "station" },
];

describe("plan regroup", () => {
  test("adds a Planet and moves three tickets and a Ship into it, each with its old id", async () => {
    const repo = await project();
    const r = await regroupWith(repo, {
      new: NEW_PLANET,
      moves: [
        ...[1, 2, 3].map((k) => move(T(k), "ship")),
        move("P1.SS1.SH2", "station"),
      ],
    });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("P3 (Split off)");
    expect(r.out).toContain("3 tickets");
    expect(await ok(repo, "list", "--parent", "P3.SS1.SH1")).toMatch(
      /P1\.SS1\.SH1\.T1.*\n.*P1\.SS1\.SH1\.T2.*\n.*P1\.SS1\.SH1\.T3/,
    );
    expect(parentOf(repo, "P1.SS1.SH2")).toBe("P3.SS1");
    expect(parentOf(repo, "P1.SS1.SH2.T1")).toBe("P1.SS1.SH2");
    expect(parentOf(repo, T(4))).toBe(OLD);
    expect(validatePlan(requirePlan(repo))).toEqual([]);

    // One record says what moved from where to where.
    expect(records(repo)).toHaveLength(1);
    expect(records(repo)[0]?.data).toMatchObject({
      made: [
        { id: "P3", level: "epic", parent: null },
        { id: "P3.SS1", level: "feature", parent: "P3" },
        { id: "P3.SS1.SH1", level: "sprint", parent: "P3.SS1" },
      ],
      moved: [
        { id: T(1), from: OLD, to: "P3.SS1.SH1" },
        { id: T(2), from: OLD, to: "P3.SS1.SH1" },
        { id: T(3), from: OLD, to: "P3.SS1.SH1" },
        { id: "P1.SS1.SH2", from: "P1.SS1", to: "P3.SS1" },
      ],
    });
  });

  test("the file can come on standard input, as a window on another machine sends it", async () => {
    const repo = await project();
    const sent = Buffer.from(JSON.stringify({ moves: [move(T(1), NEW)] }));
    const r = await run(repo, ["regroup", "--file", "-"], {
      readStdin: () => new Uint8Array(sent),
    });
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(parentOf(repo, T(1))).toBe(NEW);
  });

  test("the next ticket of the old Ship never takes a moved one's id", async () => {
    const repo = await project();
    await regroupWith(repo, { moves: [2, 3, 4].map((k) => move(T(k), NEW)) });
    expect(await add(repo, "task", "Next", OLD)).toContain(T(5));
  });

  test("a wrong move, last of twelve: refused by name, and the plan's file is as it was", async () => {
    const repo = await project();
    for (let i = 5; i <= 11; i++) await add(repo, "task", `Ticket ${i}`, OLD);
    const before = stored(repo);
    const good = Array.from({ length: 11 }, (_, i) => move(T(i + 1), NEW));
    const one = "P1.SS1.SH2.T1";
    const wrong = [
      [move(one, "P2.SS1"), "a ticket goes into a Ship"],
      [move(one, T(1)), "a ticket goes into a Ship"],
      [move(one, null), "a ticket goes into a Ship"],
      [move("P1.SS1", "P1.SS1.SH2"), "into itself"],
      [move("P1.SS1", "P1.SS1"), "into itself"],
      [move("P1.SS1.SH2", "P9"), "no such item P9"],
      [move("P1.SS1.SH2.T9", NEW), "no longer in the plan"],
      [move(T(1), NEW), "twice"],
      [
        move(one, NEW, { place: { above: "P1.SS1.SH2.T2" } }),
        "P1.SS1.SH2.T2 is not",
      ],
    ] as const;
    for (const [last, why] of wrong) {
      const r = await regroupWith(repo, {
        new: NEW_PLANET,
        moves: [...good, last],
      });
      expect(r.code).toBe(1);
      expect(r.err).toContain(`move 12 of 12, ${last.id}`);
      expect(r.err).toContain(why);
      expect(stored(repo)).toBe(before);
    }
    expect(records(repo)).toEqual([]);
  });

  test("a file that is not one says what is wrong with it, and writes nothing", async () => {
    const repo = await project();
    const before = stored(repo);
    const bad: [unknown, string][] = [
      ["{", "not valid JSON"],
      [{}, "nothing"],
      [{ moves: [{ id: T(1), to: NEW }] }, "was.parent"],
      [{ moves: [{ ...move(T(1), NEW), pace: "top" }] }, "pace"],
      [{ moves: [{ ...move(T(1), NEW), place: "middle" }] }, "place"],
      [{ new: [{ key: "a", level: "task", title: "x" }] }, "level"],
      [{ new: [{ key: "P1", level: "epic", title: "x" }] }, "P1"],
      [{ new: [NEW_PLANET[0], NEW_PLANET[0]] }, "planet"],
      [{ new: [NEW_PLANET[1]] }, "planet"],
      [{ new: [{ key: "a", level: "epic", title: " " }] }, "title"],
    ];
    for (const [file, why] of bad) {
      const r = await regroupWith(repo, file);
      expect(r.err).toContain(why);
      expect(r.code).toBe(1);
      expect(stored(repo)).toBe(before);
    }
  });

  test("a ticket that changed since the file was made stops the save", async () => {
    const repo = await project();
    const file = {
      moves: [
        move(T(1), NEW),
        move(T(2), NEW, { was: { parent: OLD, status: "backlog" } }),
      ],
    };
    // Its parent, changed by hand.
    const first = stored(repo);
    const plan = JSON.parse(first) as Plan;
    findItem(plan, T(2)).parent = "P1.SS1.SH2";
    writeFileSync(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    const byHand = stored(repo);
    const r = await regroupWith(repo, file);
    expect(r.code).toBe(1);
    expect(r.err).toContain(T(2));
    expect(r.err).toContain("it is in P1.SS1.SH2 now");
    expect(stored(repo)).toBe(byHand);
    // Its status.
    writeFileSync(planPath(repo), first);
    await ok(repo, "set", T(2), "--status", "todo");
    const s = await regroupWith(repo, file);
    expect(s.err).toContain(T(2));
    expect(s.err).toContain("it is todo now");
    expect(parentOf(repo, T(1))).toBe(OLD);
  });

  test("a move into a closed Planet is refused with the Planet it should go to; out of it and inside it is fine", async () => {
    const repo = await project();
    await ok(repo, "set", "P1", "--closed", "P2");
    await add(repo, "task", "New", NEW);
    const before = stored(repo);
    for (const m of [
      move(`${NEW}.T1`, OLD),
      move(NEW, "P1.SS1"),
      move("P2.SS1", "P1"),
    ]) {
      const r = await regroupWith(repo, { moves: [m] });
      expect(r.code).toBe(1);
      expect(r.err).toContain(m.id);
      expect(r.err).toContain("P1 is closed for new Tasks");
      expect(r.err).toContain("P2 (Planet P2)");
      expect(stored(repo)).toBe(before);
    }
    const r = await regroupWith(repo, {
      moves: [move(T(1), NEW), move(T(2), "P1.SS1.SH2")],
    });
    expect(r.err).toBe("");
    expect(parentOf(repo, T(1))).toBe(NEW);
    expect(parentOf(repo, T(2))).toBe("P1.SS1.SH2");
  });

  test("an agent may not regroup the plan", async () => {
    const repo = await project();
    const labels = { "fleet.role": "commander", "fleet.task": T(1) };
    const r = await regroupWith(
      repo,
      { moves: [move(T(1), NEW)] },
      { callerLabels: async () => labels },
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("refused");
    expect(parentOf(repo, T(1))).toBe(OLD);
  });

  test("refuses every agent as task split does, by its terminal and by its isolated copy", async () => {
    const repo = await project();
    const before = stored(repo);
    const berth = join(repo, ".fleet", "spacedock", "cmd-x");
    mkdirSync(join(repo, ".fleet", "spacedock"), { recursive: true });
    spawnSync("git", ["worktree", "add", "-q", berth, "-b", "x"], {
      cwd: repo,
    });
    const agents: Deps[] = [
      ...["commander", "captain", "fighter"].map((role) => ({
        callerRole: async () => role,
      })),
      { cwd: berth },
    ];
    for (const more of agents) {
      const r = await regroupWith(repo, { moves: [move(T(1), NEW)] }, more);
      expect(r.code).toBe(1);
      expect(r.err).toContain("refused");
      expect(r.err).toContain("moves items to other Planets");
      // One in an isolated copy with no role is refused by this guard alone.
      if (more.cwd !== undefined) expect(r.err).toContain("isolated copy");
      expect(stored(repo)).toBe(before);
    }
    // The owner's window: no agent's terminal, and not in an isolated copy.
    const r = await regroupWith(repo, { moves: [move(T(1), NEW)] });
    expect(r.err).toBe("");
    expect(parentOf(repo, T(1))).toBe(NEW);
  });

  test("moved back, and to where it stands already", async () => {
    const repo = await project();
    await regroupWith(repo, { moves: [move(T(1), NEW)] });
    const back = { id: T(1), to: OLD, was: { parent: NEW } };
    expect((await regroupWith(repo, { moves: [back] })).code).toBe(0);
    expect(parentOf(repo, T(1))).toBe(OLD);
    // Nothing to save, and no record.
    const before = stored(repo);
    const r = await regroupWith(repo, { moves: [move(T(1), OLD)] });
    expect(r.out).toContain("no change");
    expect(stored(repo)).toBe(before);
    expect(records(repo)).toHaveLength(2);
  });
});

/** A plan in memory: P1 (Ships 1 and 2) and P2 (one Ship), with `tickets`, and `more` on the items above them. */
function planOf(
  tickets: (Partial<PlanItem> & { id: string })[],
  more: (Partial<PlanItem> & { id: string })[] = [],
): Plan {
  const one = (id: string, level: PlanItem["level"]): PlanItem => ({
    id,
    level,
    parent: above(id),
    title: `T of ${id}`,
    status: "backlog",
    desc: "",
    created: "2026-12-01T00:00:00.000Z",
    ...more.find((x) => x.id === id),
  });
  return {
    title: "p",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      one("P1", "epic"),
      one("P1.SS1", "feature"),
      one(OLD, "sprint"),
      one("P1.SS1.SH2", "sprint"),
      one("P2", "epic"),
      one("P2.SS1", "feature"),
      one(NEW, "sprint"),
      ...tickets.map((t, i) => ({
        ...one(t.id, "task"),
        ref: i + 1,
        after: [],
        ...t,
      })),
    ],
  };
}

const AT = "2026-12-31T15:00:00.000Z";
const file = (...moves: object[]) => ({ new: [], moves }) as RegroupFile;
const under = (plan: Plan, id: string) => findItem(plan, id).parent;

describe("what a move does to the plan", () => {
  test("a place puts it there; its old order does not follow it", () => {
    const plan = planOf([
      { id: T(1), order: 5000 },
      { id: `${NEW}.T1` },
      { id: `${NEW}.T2` },
    ]);
    const orderAfter = (place: object) =>
      regroup(plan, file(move(T(1), NEW, { place })), AT)
        .plan.items.filter((i) => i.parent === NEW)
        .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9))
        .map((i) => i.id);
    expect(orderAfter({ above: `${NEW}.T1` })[0]).toBe(T(1));
    expect(orderAfter({ below: `${NEW}.T1` })[1]).toBe(T(1));
    expect(orderAfter({ top: true })[0]).toBe(T(1));
    expect(orderAfter({ bottom: true })[2]).toBe(T(1));
    const plain = regroup(plan, file(move(T(1), NEW)), AT).plan;
    expect(findItem(plain, T(1)).order).toBeUndefined();
    // And an older copy does not bring it back.
    const met = mergePlans(plan, plain, plan, { machine: "mac", now: AT });
    expect(findItem(met.plan, T(1)).order).toBeUndefined();
  });

  test("its open decision goes with it", () => {
    const plan = planOf([
      { id: T(1) },
      {
        id: `${T(1)}.D1`,
        parent: OLD,
        status: "blocked",
        hold: {
          origin: T(1),
          prompt: "Which?",
          options: ["a", "b"],
          reasons: "a",
          state: "open",
        },
      },
    ]);
    const next = regroup(plan, file(move(T(1), NEW)), AT).plan;
    expect(under(next, `${T(1)}.D1`)).toBe(NEW);
    expect(validatePlan(next)).toEqual([]);
  });

  test("a finished ticket keeps its acceptance; the statuses above follow what is in them", () => {
    const at = "2026-12-05T00:00:00.000Z";
    const done = {
      status: "done" as const,
      completed: at,
      accepted: { words: "good", at },
    };
    const plan = planOf(
      [{ id: T(1), ...done }, { id: T(2) }],
      ["P1", "P1.SS1", OLD].map((id) => ({ id, status: "doing" })),
    );
    const next = regroup(plan, file(move(T(1), NEW)), AT).plan;
    expect(findItem(next, T(1))).toMatchObject(done);
    expect(findItem(next, "P2").status).toBe("done");
    expect(findItem(next, OLD).status).toBe("backlog");
  });

  test("a launched Ship none of whose tickets has begun stays doing", () => {
    const plan = planOf(
      [{ id: T(1) }, { id: T(2) }, { id: `${NEW}.T1` }],
      [OLD, NEW].map((id) => ({ id, status: "doing" })),
    );
    const next = regroup(plan, file(move(T(1), NEW)), AT).plan;
    for (const id of [OLD, NEW])
      expect(findItem(next, id).status).toBe("doing");
  });

  test("an open ticket moved into a finished Ship opens it again", () => {
    const over = {
      status: "done" as const,
      completed: "2026-12-20T00:00:00.000Z",
    };
    const up = ["P2", "P2.SS1", NEW];
    const plan = planOf(
      [{ id: T(1) }, { id: `${NEW}.T1`, ...over }],
      up.map((id) => ({ id, ...over })),
    );
    const next = regroup(plan, file(move(T(1), NEW)), AT).plan;
    for (const id of up) expect(findItem(next, id).status).toBe("doing");
    expect(findItem(next, `${NEW}.T1`).status).toBe("done");
  });
});

describe("two machines", () => {
  const OPTS = { machine: "mac", now: AT };
  const plan = planOf([{ id: T(1) }, { id: T(2) }]);
  const mine = regroup(plan, file(move(T(1), NEW)), AT).plan;
  const theirs: Plan = {
    ...plan,
    items: plan.items.map((i) =>
      i.id === T(1)
        ? { ...i, title: "Edited there", edited: { title: AT } }
        : i,
    ),
  };

  test("another machine edits a moved ticket: one ticket, in its new place, with that edit", () => {
    for (const [a, z] of [
      [mine, theirs],
      [theirs, mine],
    ] as const) {
      const r = mergePlans(plan, a, z, OPTS);
      expect(r.plan.items).toHaveLength(plan.items.length);
      expect(findItem(r.plan, T(1))).toMatchObject({
        parent: NEW,
        title: "Edited there",
      });
      expect(r.added).toEqual([]);
      expect(r.renamed).toEqual([]);
    }
  });

  test("a machine that lost the plan both last agreed on brings no second copy of what moved", () => {
    // Both tickets have the same title, so the title alone does not say which is which.
    const same: Plan = {
      ...plan,
      items: plan.items.map((i) =>
        i.level === "task" ? { ...i, title: "x" } : i,
      ),
    };
    const moves = file(move(T(1), NEW), move("P1.SS1.SH2", "P2.SS1"));
    const home = regroup(same, moves, AT).plan;
    const r = foldPlan(home, same, { from: "pc", ...OPTS });
    expect(r.plan.items.map((i) => i.id).sort()).toEqual(
      plan.items.map((i) => i.id).sort(),
    );
    expect(under(r.plan, T(1))).toBe(NEW);
    expect(under(r.plan, "P1.SS1.SH2")).toBe("P2.SS1");
  });
});

describe("the agent on a moved ticket and the Captains", () => {
  const agent = (
    address: string,
    task: string,
    spacedock: string,
  ): StandIn => ({
    address,
    state: "live",
    labels: {
      "fleet.role": "commander",
      "fleet.class": "claude-code",
      "fleet.task": task,
      "fleet.ship": OLD,
      "fleet.spacedock": spacedock,
      branch: `fleet/cmd/${task}`,
    },
  });
  const nameOf = (repo: string) => repo.split(/[\\/]/).at(-1) as string;

  test("the topology shows it under its new Ship, on the same branch, and both Captains are told", async () => {
    const repo = await project();
    const name = nameOf(repo);
    for (const ship of [OLD, NEW]) await launchShip(repo, ship);
    const mine = agent("t1", T(1), name);
    const stays = agent("t2", T(2), name);
    const elsewhere = agent("t3", T(1), "another-project");
    const all = [mine, stays, elsewhere];
    const r = await regroupWith(
      repo,
      { moves: [move(T(1), NEW)] },
      { core: standIn(all) },
    );
    expect(r.err).toBe("");
    const dock = buildFleet(
      "local",
      true,
      [{ name, path: repo, exists: true } as never],
      () =>
        [OLD, NEW].map((sprint) => ({
          sprint,
          branch: "",
          commanding_officer: { rank: "captain" },
        })) as never,
      all,
    ).spacedocks[0];
    expect(
      dock?.ships.map((s) => [s.id, s.commanders.map((c) => c.task)]),
    ).toEqual([
      [OLD, [T(2)]],
      [NEW, [T(1)]],
    ]);
    expect(mine.labels.branch).toBe(`fleet/cmd/${T(1)}`);
    expect(elsewhere.labels["fleet.ship"]).toBe(OLD);
    const told = (ship: string) =>
      listInbox(repo, ship)
        .map((m) => m.line)
        .join("\n");
    expect(told(OLD)).toContain(`${T(1)} (now in ${NEW})`);
    expect(told(NEW)).toContain(`${T(1)} (from ${OLD})`);
  });

  test("a machine that cannot be reached does not stop the save; the label follows at the next report", async () => {
    const repo = await project();
    const t = agent("off/t1", T(1), nameOf(repo));
    const r = await regroupWith(
      repo,
      { moves: [move(T(1), NEW)] },
      { core: standIn([t]) },
    );
    expect(r.code).toBe(0);
    expect(r.err).toContain("next report");
    expect(parentOf(repo, T(1))).toBe(NEW);
    const own = { ...t, address: "t1" };
    await followShip(repo, T(1), standIn([own]));
    expect(own.labels["fleet.ship"]).toBe(NEW);
  });

  test("no core to ask: saved all the same, and said", async () => {
    const repo = await project();
    const core = async () => {
      throw new Error("no core runs");
    };
    const r = await regroupWith(repo, { moves: [move(T(1), NEW)] }, { core });
    expect(r.code).toBe(0);
    expect(r.err).toContain("no core runs");
    expect(parentOf(repo, T(1))).toBe(NEW);
  });
});
