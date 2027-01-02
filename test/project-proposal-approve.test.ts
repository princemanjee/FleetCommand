// `fleetctl project proposal approve` writes the whole proposal into the plan, or nothing (task P36.SS7.SH1.T1).
// Every command goes through main(), against throwaway fleet homes and repositories.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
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
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  addItem,
  approvingProposal,
  authorizeItems,
  type NewItem,
  type Plan,
  type PlanItem,
  type PlanOptions,
  planPath,
  requirePlan,
  setItem,
  updatePlan,
} from "../src/plan-store.ts";
import type { Proposal } from "../src/project-proposal.ts";
import { writeProposal } from "../src/project-proposal-store.ts";

// The Projects page's own count of a project's progress.
const { progressOf } = await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "projectsmodel.js"),
  ).href
);

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-approve-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const savedHome = process.env.FLEET_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  delete process.env.FLEET_COMMANDER_TASK;
});

const sure = (title: string) => ({ title, from: [`${title}.ts`], sure: true });
const done = (title: string, date: string) => ({ ...sure(title), date });

function sample(): Proposal {
  return {
    areas: [
      {
        ...sure("Checkout"),
        features: [
          {
            ...sure("Card payment"),
            state: "there",
            done: [
              done("Take a card", "2026-03-04"),
              done("Print a receipt", "2026-05-06"),
            ],
            left: [
              {
                title: "Say why a card was refused",
                from: ["card.ts:88"],
                sure: false,
                why: "the note may be old",
              },
            ],
          },
        ],
      },
      {
        ...sure("Reports"),
        features: [
          {
            ...sure("Monthly sales"),
            state: "there",
            done: [done("Total a month", "2026-01-02")],
            left: [],
          },
          {
            ...sure("Yearly sales"),
            state: "new",
            done: [],
            left: [sure("Total a year")],
          },
        ],
      },
    ],
  };
}

interface Machine {
  home: string;
  dir: string;
}

let n = 0;
/** A throwaway fleet home with one throwaway repository, commissioned and registered there as "demo". */
function machine(): Machine {
  const root = join(base, `m${n++}`);
  const home = join(root, "home");
  const dir = join(root, "demo");
  mkdirSync(home, { recursive: true });
  mkdirSync(dir);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, ".gitignore"), "/.fleet/\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  process.env.FLEET_HOME = home;
  commission(dir);
  writeSpacedockRegistry(home, [{ name: "demo", path: dir }]);
  return { home, dir };
}

async function run(
  m: Machine,
  ...args: string[]
): Promise<{ code: number; out: string; err: string }> {
  process.env.FLEET_HOME = m.home;
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const approve = (m: Machine) =>
  run(m, "project", "proposal", "approve", "demo");

async function approved(m: Machine, p: Proposal): Promise<string> {
  await writeProposal(m.dir, p, { machine: "laptop" });
  const r = await approve(m);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.out;
}

const items = (m: Machine): PlanItem[] => requirePlan(m.dir).items;

/** The one item of this title. */
function titled(m: Machine, title: string): PlanItem {
  const hits = items(m).filter((i) => i.title === title);
  expect(hits.map((i) => i.title)).toEqual([title]);
  return hits[0] as PlanItem;
}

async function listed(m: Machine): Promise<PlanItem[]> {
  const r = await run(m, "plan", "list", "--root", m.dir, "--json");
  expect(r.code).toBe(0);
  const v = JSON.parse(r.out);
  return Array.isArray(v) ? v : v.items;
}

const PAST_THE_GATE = "the stand-in core starts nothing";

/** What `fleetctl dispatch <id>` says, with a stand-in core that answers only hello. */
async function dispatch(m: Machine, id: string): Promise<string> {
  process.env.FLEET_HOME = m.home;
  const err: string[] = [];
  const code = await runDispatchCommand([id, "--root", m.dir], {
    out: () => {},
    err: (l) => err.push(l),
    cwd: m.dir,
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
  expect(code).not.toBe(0);
  return err.join("\n");
}

/** A plan of five items, one of each level, made before the proposal. */
async function olderPlan(m: Machine): Promise<PlanItem[]> {
  expect((await run(m, "plan", "init", "--root", m.dir)).code).toBe(0);
  const add = async (i: NewItem) => (await addItem(m.dir, i)).id;
  const planet = await add({ level: "epic", title: "checkout" });
  const station = await add({
    level: "feature",
    parent: planet,
    title: "Card payment",
  });
  const ship = await add({
    level: "sprint",
    parent: station,
    title: "First round",
  });
  const task = await add({
    level: "task",
    parent: ship,
    title: "Say why a card was refused",
    desc: "the older plan's own words",
  });
  await add({ level: "item", parent: task, title: "Read the code" });
  const note = await run(m, "task", "note", task, "kept", "--root", m.dir);
  expect(note.code).toBe(0);
  return items(m);
}

test("an approved proposal is the plan: Planets, done Missions done with their dates, the rest in backlog", async () => {
  const m = machine();
  await approved(m, sample());

  const all = await listed(m);
  const of = (level: string) =>
    all.filter((i) => i.level === level).map((i) => [i.title, i.status]);
  expect(of("epic")).toEqual([
    ["Checkout", "doing"],
    ["Reports", "doing"],
  ]);
  expect(of("feature")).toEqual([
    ["Card payment", "doing"],
    ["Monthly sales", "done"],
    ["Yearly sales", "backlog"],
  ]);
  expect(of("task")).toEqual([
    ["Take a card", "done"],
    ["Print a receipt", "done"],
    ["Say why a card was refused", "backlog"],
    ["Total a month", "done"],
    ["Total a year", "backlog"],
  ]);
  expect(titled(m, "Take a card").completed).toStartWith("2026-03-04");
  expect(titled(m, "Monthly sales").completed).toStartWith("2026-01-02");
  const unsure = titled(m, "Say why a card was refused").desc;
  expect(unsure).toContain("card.ts:88");
  expect(unsure).toContain("the note may be old");
  expect(progressOf(items(m))).toEqual({ done: 3, total: 5, pct: 60 });
});

test("a plan that exists but is empty takes the done Missions too", async () => {
  const m = machine();
  expect((await run(m, "plan", "init", "--root", m.dir)).code).toBe(0);
  await approved(m, sample());
  expect(progressOf(items(m))).toEqual({ done: 3, total: 5, pct: 60 });
});

test("dispatch refuses a backlog Mission until the owner authorizes it", async () => {
  const m = machine();
  await approved(m, sample());
  const { id } = titled(m, "Total a year");
  expect(await dispatch(m, id)).toContain("waits for the owner's go");
  // From the project itself: this suite may run in an agent's isolated copy, where authorize refuses.
  const said: string[] = [];
  const io = { out: () => {}, err: (l: string) => said.push(l), cwd: m.dir };
  await runPlanCommand("task", ["authorize", id], { ...io, env: {} });
  expect(said).toEqual([]);
  expect(await dispatch(m, id)).toContain(PAST_THE_GATE);
});

test("over an older plan of five items all five stay, with their ids and their history", async () => {
  const m = machine();
  const older = await olderPlan(m);
  expect(older).toHaveLength(5);
  await approved(m, sample());
  const now = new Map(items(m).map((i) => [i.id, i]));
  for (const was of older) {
    const is = now.get(was.id) as PlanItem;
    for (const k of [
      "level",
      "parent",
      "title",
      "desc",
      "created",
      "ref",
      "notes",
    ] as const)
      expect(is?.[k]).toEqual(was[k] as never);
  }
  // Merged in: the older Planet holds the new work, and what both have is there once.
  expect(items(m).filter((i) => i.level === "epic")).toHaveLength(2);
  const planet = older[0] as PlanItem;
  expect(titled(m, "Take a card").id).toStartWith(`${planet.id}.`);
  titled(m, "Say why a card was refused");
});

test("work the older plan has open stays open though the proposal calls it done, and that is said", async () => {
  const m = machine();
  await olderPlan(m);
  const p = sample();
  const card = p.areas[0]?.features[0];
  if (card === undefined) throw new Error("no feature");
  card.left = [];
  card.done.push(done("Say why a card was refused", "2026-06-07"));
  const out = await approved(m, p);
  const kept = titled(m, "Say why a card was refused");
  expect(kept.status).toBe("backlog");
  expect(out).toContain(`${kept.id} "${kept.title}" is open in the plan`);
});

test("new work under a Planet he already started waits for a go of its own", async () => {
  const m = machine();
  const older = await olderPlan(m);
  await authorizeItems(m.dir, (older[0] as PlanItem).id, true);
  const p = sample();
  p.areas[0]?.features[0]?.left.push(sure("Retry a failed card"));
  await approved(m, p);
  // Any later save spreads a standing press.
  await setItem(m.dir, titled(m, "Reports").id, { desc: "later" });
  const { id } = titled(m, "Retry a failed card");
  expect(await dispatch(m, id)).toContain("waits for the owner's go");
});

test("the same proposal approved again changes nothing; a changed one adds only what is new", async () => {
  const m = machine();
  await approved(m, sample());
  await setItem(m.dir, titled(m, "Total a year").id, { title: "Sum a year" });
  const before = readFileSync(planPath(m.dir), "utf8");
  expect((await approve(m)).out).toContain("already in the plan");
  expect(readFileSync(planPath(m.dir), "utf8")).toBe(before);

  const p = sample();
  p.areas[1]?.features[0]?.left.push(sure("Chart a month"));
  p.areas[1]?.features.splice(1, 1);
  await approved(m, p);
  expect(items(m).filter((i) => i.level === "task")).toHaveLength(6);
  expect(titled(m, "Monthly sales").status).toBe("doing");
});

test("nothing is written when the plan cannot take it, or there is no proposal", async () => {
  const m = machine();
  const none = await approve(m);
  expect(none.code).toBe(1);
  expect(none.err).toContain("no proposal");

  await writeProposal(m.dir, sample(), { machine: "laptop" });
  mkdirSync(join(m.dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(m.dir), "{ not a plan");
  expect((await approve(m)).code).toBe(1);
  expect(readFileSync(planPath(m.dir), "utf8")).toBe("{ not a plan");
});

test("only the approval's own save adds a Mission as done, and never one the plan has", async () => {
  const m = machine();
  const older = await olderPlan(m);
  const old = older.find((i) => i.level === "task") as PlanItem;
  const before = readFileSync(planPath(m.dir), "utf8");
  const save = (o: PlanOptions, change: (all: PlanItem[]) => PlanItem[]) =>
    updatePlan(m.dir, o, (plan) => ({
      plan: { ...(plan as Plan), items: change((plan as Plan).items) },
      result: null,
    }));
  const finished = (i: PlanItem): PlanItem => ({ ...i, status: "done" });
  const fresh = finished({ ...old, id: `${old.parent}.T9`, ref: 9 });

  // One the plan has, in the approval's save; and a new one in any other save.
  await expect(
    save(approvingProposal({}), (all) =>
      all.map((i) => (i.id === old.id ? finished(i) : i)),
    ),
  ).rejects.toThrow("the owner has not accepted it");
  await expect(save({}, (all) => [...all, fresh])).rejects.toThrow(
    "the owner has not accepted it",
  );
  expect(readFileSync(planPath(m.dir), "utf8")).toBe(before);

  await approved(m, sample());
  expect(titled(m, "Take a card").status).toBe("done");
  expect(items(m).filter((i) => i.accepted !== undefined)).toEqual([]);

  const src = join(import.meta.dir, "..", "src");
  const users = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (f) =>
      f.endsWith(".ts") &&
      readFileSync(join(src, f), "utf8").includes("approvingProposal"),
  );
  expect(users.sort()).toEqual([
    "plan-store.ts",
    "project-proposal-approve.ts",
  ]);
});

test("an agent cannot approve", async () => {
  const m = machine();
  await writeProposal(m.dir, sample(), { machine: "laptop" });
  process.env.FLEET_COMMANDER_TASK = "P1.SS1.SH1.T1";
  const r = await approve(m);
  expect(r.code).toBe(1);
  expect(r.err).toContain("only the owner or the supervisor");
  expect(() => requirePlan(m.dir)).toThrow("no plan");
});
