// Task P33.SS1.SH2.T8: a ticket is split into new ones in one save, or not at all; with an agent at work on it (T3) the
// agent keeps one of them and each other one is to start on a copy of its conversation.
// The same command on macOS and Windows: bun test test/task-split.test.ts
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
import { SHIP_CLASSES } from "../src/adapters.ts";
import { getBerth } from "../src/berth.ts";
import { loadCharter } from "../src/charter.ts";
import { taskFiles } from "../src/clashes.ts";
import { commission } from "../src/commission.ts";
import { spacedockNameOf } from "../src/dispatch.ts";
import { thisSector } from "../src/fleet-home.ts";
import { copyOrder } from "../src/fork.ts";
import { holdTask } from "../src/hold.ts";
import { type InboxCore, listInbox } from "../src/inbox.ts";
import { appendEvent } from "../src/ledger.ts";
import type { Platform } from "../src/paths.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  authorizeItems,
  findItem,
  isAuthorized,
  type Plan,
  type PlanItem,
  planPath,
  prepareTask,
  requirePlan,
  setItem,
  setLandsWith,
  updatePlan,
  validatePlan,
} from "../src/plan-store.ts";
import { judgedSteps } from "../src/proof.ts";
import { keepsLine } from "../src/task-split.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-split-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

interface StandIn {
  address: string;
  state: string;
  labels: Record<string, string>;
}

/** herdr-core with these terminals and these other machines. */
const standIn =
  (terminals: StandIn[], machines: object[] = []) =>
  async (): Promise<InboxCore> => ({
    client: {
      call: async (method: string, p: { labels?: Record<string, string> }) => {
        if (method !== "terminal.list") throw new Error(`no ${method} here`);
        const want = Object.entries(p.labels ?? {});
        return {
          machines,
          terminals: terminals.filter((t) =>
            want.every(([k, v]) => t.labels[k] === v),
          ),
        };
      },
    } as unknown as InboxCore["client"],
    close: () => {},
  });

type Deps = Partial<Parameters<typeof runPlanCommand>[2]>;

async function run(
  repo: string,
  group: "plan" | "task",
  args: string[],
  more: Deps = {},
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

async function ok(repo: string, group: "plan" | "task", ...args: string[]) {
  const r = await run(repo, group, args);
  if (r.code !== 0) throw new Error(`${args.join(" ")}: ${r.err}`);
  return r.out;
}

const SHIP = "P1.SS1.SH1";
const T = (k: number) => `${SHIP}.T${k}`;
const DESC =
  "Build both halves.\nTry it: 1. Run `bun test a.test.ts` 2. Run `bun test b.test.ts`\nFiles: src/a.ts, src/b.ts";

function git(repo: string, ...a: string[]) {
  const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** One Ship: T1, the ticket to split T2 (after T1, with two Targets), T3 (after T2) and T4. */
async function project() {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await ok(repo, "plan", "init");
  const add = (level: string, title: string, ...more: string[]) =>
    ok(repo, "plan", "add", "--level", level, "--title", title, ...more);
  await add("epic", "Planet");
  await add("feature", "Station", "--parent", "P1");
  await add("sprint", "Ship", "--parent", "P1.SS1");
  const ticket = (title: string, ...more: string[]) =>
    ok(repo, "task", "add", "--title", title, "--parent", SHIP, ...more);
  await ticket("First");
  await ticket(
    "Both halves",
    ...["--desc", DESC, "--after", T(1), "--priority", "high"],
    ...["--agent", "builder", "--machine", "mac"],
  );
  await ticket("Waits", "--after", T(2));
  await ticket("Last");
  await add("item", "Half a", "--parent", T(2));
  await add("item", "Half b", "--parent", T(2));
  return repo;
}

const item = (repo: string, id: string) => findItem(requirePlan(repo), id);
const text = (repo: string) => readFileSync(planPath(repo), "utf8");

/** The plan's item `id` with `more` set, as a write of its own. */
const patch = (repo: string, id: string, more: Partial<PlanItem>) =>
  updatePlan(repo, {}, (p) => ({
    plan: {
      ...(p as Plan),
      items: (p as Plan).items.map((i) =>
        i.id === id ? { ...i, ...more } : i,
      ),
    },
    result: null,
  }));

const wasOf = (i: PlanItem) => ({
  title: i.title,
  desc: i.desc,
  status: i.status,
  ...(i.prepared === undefined ? {} : { prepared: i.prepared.at }),
});

interface Part {
  title: string;
  desc?: string;
  steps: (number | string)[];
  files: string[];
  targets: string[];
  after_previous?: boolean;
}

/** A split of T2 in two with everything placed. */
function halves(repo: string, more: object = {}) {
  const a: Part = {
    title: "Half a",
    desc: "The first half.",
    steps: [1],
    files: ["src/a.ts"],
    targets: [`${T(2)}.TG1`],
  };
  const b: Part = {
    title: "Half b",
    desc: "The second half.",
    steps: [2],
    files: ["src/b.ts"],
    targets: [`${T(2)}.TG2`],
  };
  return {
    a,
    b,
    file: { was: wasOf(item(repo, T(2))), tickets: [a, b], ...more },
  };
}

async function split(
  repo: string,
  file: object = halves(repo).file,
  more: Deps = {},
  id = T(2),
  ...flags: string[]
) {
  const f = join(repo, ".fleet", "split.json");
  writeFileSync(f, JSON.stringify(file));
  return run(repo, "task", ["split", id, "--file", f, ...flags], more);
}

/** The split is refused with these words, and the plan's file is as it was. */
async function refused(
  repo: string,
  file: object,
  words: string[],
  more: Deps = {},
  id = T(2),
) {
  const before = text(repo);
  const r = await split(repo, file, more, id);
  for (const w of words) expect(r.err).toContain(w);
  expect(r.code).toBe(1);
  expect(text(repo)).toBe(before);
}

/** A branch of the ticket with `count` commits. */
function branchOf(repo: string, id: string, count: number) {
  git(repo, "checkout", "-q", "-b", `fleet/cmd/${id}`);
  for (let i = 0; i < count; i++)
    git(repo, "commit", "-q", "--allow-empty", "-m", `work ${i}`);
  git(repo, "checkout", "-q", "main");
}

const ask = (repo: string, origin: string) =>
  holdTask(repo, {
    origin,
    prompt: "Which?",
    options: ["a", "b"],
    reasons: "r",
    noAuto: true,
  });

describe("a Backlog ticket nobody has started", () => {
  test("becomes two right after it, and is closed as split", async () => {
    const repo = await project();
    const r = await split(repo);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const rows = (await ok(repo, "plan", "list", "--parent", SHIP))
      .split("\n")
      .map((l) => l.split(/\s+/)[0]);
    expect(rows).toEqual([T(1), T(2), T(5), T(6), T(3), T(4)]);
    const old = item(repo, T(2));
    expect(old.status).toBe("done");
    expect(old.withdrawn?.why).toBe(`split into ${T(5)}, ${T(6)}`);
    expect(old.desc.split("\n")[0]).toMatch(
      /^Split on \d+ \w{3} \d{4} into P1\.SS1\.SH1\.T5 and P1\.SS1\.SH1\.T6\.$/,
    );
    expect(old.desc.endsWith(DESC)).toBe(true);
    expect(old.notes?.at(-1)?.text).toBe(`Split into ${T(5)} and ${T(6)}.`);
    expect(validatePlan(requirePlan(repo))).toEqual([]);
  });

  test("each new one has its own steps, files and Target, and what the original had", async () => {
    const repo = await project();
    await split(repo);
    for (const [k, half] of [
      [5, "a"],
      [6, "b"],
    ] as const) {
      const i = item(repo, T(k));
      expect(i).toMatchObject({
        title: `Half ${half}`,
        status: "backlog",
        parent: SHIP,
        after: [T(1)],
        priority: "high",
        agent: "builder",
        machine: "mac",
      });
      expect(i.desc).toStartWith(`The ${half === "a" ? "first" : "second"}`);
      expect(i.desc).toEndWith(`\n\nSplit from ${T(2)}.`);
      expect(taskFiles(i.desc)).toEqual([`src/${half}.ts`]);
      const steps = judgedSteps(i);
      expect(steps.length).toBe(1);
      expect(steps[0]?.text).toContain(`bun test ${half}.test.ts`);
      expect(i.notes?.map((x) => x.text)).toEqual([
        `Split from ${T(2)}; its comments are there.`,
      ]);
      const target = item(repo, `${T(2)}.TG${k - 4}`);
      expect([target.parent, target.status]).toEqual([T(k), "backlog"]);
    }
    const refs = requirePlan(repo).items.flatMap((i) => i.ref ?? []);
    expect(new Set(refs).size).toBe(refs.length);
  });

  test("what waited for it waits for both; the second waits for the first when asked", async () => {
    const repo = await project();
    const { b, file } = halves(repo);
    b.after_previous = true;
    const r = await split(repo, file);
    expect(item(repo, T(3)).after).toEqual([T(5), T(6)]);
    expect(item(repo, T(5)).after).toEqual([T(1)]);
    expect(item(repo, T(6)).after).toEqual([T(1), T(5)]);
    expect(r.out).toContain(T(3));
  });

  test("a done Target stays with it; one not needed is closed with it", async () => {
    const repo = await project();
    await setItem(repo, `${T(2)}.TG1`, { status: "done" });
    const { a, b, file } = halves(repo, {
      not_needed: { targets: [`${T(2)}.TG2`] },
    });
    a.targets = [];
    b.targets = [];
    expect((await split(repo, file)).code).toBe(0);
    for (const k of [1, 2])
      expect(item(repo, `${T(2)}.TG${k}`)).toMatchObject({
        parent: T(2),
        status: "done",
      });
  });

  test("new steps can be typed, and are held to the rule of task add", async () => {
    const repo = await project();
    const { a, file } = halves(repo);
    a.steps = [1, "It looks good"];
    await refused(repo, file, ["ticket 1", "names no command"]);
    a.steps = [1, "Run `bun test c.test.ts`"];
    expect((await split(repo, file)).code).toBe(0);
    expect(judgedSteps(item(repo, T(5))).map((s) => s.step)).toEqual([1, 2]);
  });

  test("a prepared one is split by the steps it was prepared with, and its parts are not prepared", async () => {
    const repo = await project();
    await prepareTask(repo, T(2), {
      agent: "builder",
      try: ["Run `bun test p.test.ts`", "Run `bun test q.test.ts`"],
    });
    const { file } = halves(repo);
    const { prepared: _, ...was } = file.was;
    await refused(repo, { ...file, was }, ["changed since", "prepared"]);
    expect((await split(repo, file)).code).toBe(0);
    expect(judgedSteps(item(repo, T(6)))[0]?.text).toContain("q.test.ts");
    expect(item(repo, T(6)).prepared).toBeUndefined();
  });

  test("a part can be split again", async () => {
    const repo = await project();
    await split(repo);
    const file = {
      was: wasOf(item(repo, T(5))),
      tickets: [
        { title: "Quarter", steps: [1], targets: [`${T(2)}.TG1`] },
        { title: "Other quarter" },
      ],
    };
    const r = await split(repo, file, {}, T(5));
    expect(r.err).toBe("");
    const desc = item(repo, T(7)).desc;
    expect(desc).toContain(`Split from ${T(5)}.`);
    expect(desc).not.toContain(`Split from ${T(2)}.`);
    expect(r.out).toContain(`${T(8)} does not say which files`);
  });
});

describe("the owner's word to start", () => {
  test("is taken back with the split and not carried over", async () => {
    const repo = await project();
    await authorizeItems(repo, T(2), true);
    const r = await split(repo);
    expect(item(repo, T(2)).authorized?.off).toBe(true);
    expect(item(repo, T(5)).authorized).toBeUndefined();
    expect(r.out).toContain("word to start");
  });

  test("given on the Ship it covers the parts as any ticket added there, unless the ticket's own was taken back", async () => {
    const repo = await project();
    await authorizeItems(repo, SHIP, true);
    const r = await split(repo);
    expect(item(repo, T(5)).authorized?.at).toBeDefined();
    expect(item(repo, T(5)).authorized?.off).toBeUndefined();
    expect(r.out).toContain("will start");

    const other = await project();
    await authorizeItems(other, SHIP, true);
    await authorizeItems(other, T(2), false);
    await split(other);
    for (const k of [5, 6])
      expect(item(other, T(k)).authorized?.off).toBe(true);
  });
});

describe("refused, with nothing written", () => {
  test("a step or an open Target with no place, by name", async () => {
    const repo = await project();
    const { b, file } = halves(repo);
    b.steps = [];
    await refused(repo, file, ["step 2", "bun test b.test.ts"]);
    const r = await split(repo, { ...file, not_needed: { steps: [2] } });
    expect(r.code).toBe(0);

    const other = await project();
    const h = halves(other);
    h.a.targets = [];
    await refused(other, h.file, [`${T(2)}.TG1`, "Half a"]);
  });

  test("a step or a Target given twice, or one it does not have", async () => {
    const repo = await project();
    const { b, file } = halves(repo);
    b.steps = [1, 2];
    await refused(repo, file, ["step 1", "ticket 1", "ticket 2"]);
    b.steps = [2, 3];
    await refused(repo, file, ["no step 3"]);
    b.steps = [2];
    b.targets.push("P9");
    await refused(repo, file, ["P9"]);
  });

  test("a ticket that changed since the file was made", async () => {
    const repo = await project();
    const { file } = halves(repo);
    await setItem(repo, T(2), { title: "Both halves, renamed" });
    await refused(repo, file, ["changed since the file was made", "title"]);
    await setItem(repo, T(2), { title: "Both halves", status: "todo" });
    await refused(repo, file, ["changed since the file was made", "todo"]);
  });

  test("done, in review, withdrawn, a decision, a REA task, and what is no ticket", async () => {
    const repo = await project();
    const { file } = halves(repo);
    await setItem(repo, T(2), { status: "review" });
    await refused(repo, file, ["in review"]);
    await ok(repo, "task", "withdraw", T(4), "not wanted");
    await refused(repo, file, ["withdrawn"], {}, T(4));
    await refused(repo, file, ["not a task"], {}, SHIP);
    const held = await ask(repo, T(1));
    await refused(repo, file, ["is a decision"], {}, held.id);
    await patch(repo, T(3), { kind: "rea", program: "x", feature: "y" });
    await refused(repo, file, ["REA task"], {}, T(3));
  });

  test("a file that is not one says what is wrong with it", async () => {
    const repo = await project();
    const { a, b, file } = halves(repo);
    await refused(repo, { ...file, tickets: [a] }, ["at least two"]);
    await refused(repo, { ...file, more: 1 }, ['"more"']);
    await refused(repo, { tickets: [a, b] }, ["was"]);
    const second = (more: object) => ({
      ...file,
      tickets: [a, { ...b, ...more }],
    });
    await refused(repo, second({ title: " " }), ["ticket 2", "title"]);
    await refused(repo, second({ title: "x".repeat(201) }), ["ticket 2"]);
    await refused(repo, second({ desc: "x\nFiles: y" }), ['"files"']);
    await refused(repo, second({ desc: "x\nTry it: y" }), ['"steps"']);
    await refused(repo, second({ files: ["a, b"] }), ["ticket 2", "a, b"]);
  });

  test("an agent runs it", async () => {
    const repo = await project();
    const callerRole = async () => "commander";
    await refused(repo, halves(repo).file, ["the owner or the supervisor"], {
      callerRole,
    });
  });
});

const SESSION = "11111111-2222-3333-4444-555555555555";
const agent = (repo: string, state = "live", address = "t7"): StandIn => ({
  address,
  state,
  labels: {
    "fleet.task": T(2),
    "fleet.spacedock": spacedockNameOf(
      loadCharter(repo).charter,
      repo,
      process.platform as Platform,
    ),
    "fleet.role": "commander",
  },
});

/** The project with a stand-in agent at work on T2: its isolated copy, its records and its conversation. */
async function atWork(
  o: { cls?: string; push?: boolean; dirty?: boolean } = {},
) {
  const { cls = "claude-code", push = true, dirty = false } = o;
  const repo = await project();
  const origin = join(base, `origin${n}.git`);
  git(base, "init", "-q", "--bare", origin);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".fleet/\n");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  const { berth } = getBerth(repo, T(2));
  git(berth.path, "commit", "-q", "--allow-empty", "-m", "work");
  if (push) git(berth.path, "push", "-q", "origin", `HEAD:fleet/cmd/${T(2)}`);
  if (dirty) writeFileSync(join(berth.path, "new.txt"), "x\n");
  const home = join(base, `user${n}`);
  const dir = berth.path.replace(/[^A-Za-z0-9]/g, "-");
  mkdirSync(join(home, ".claude", "projects", dir), { recursive: true });
  writeFileSync(
    join(home, ".claude", "projects", dir, `${SESSION}.jsonl`),
    `${JSON.stringify({ type: "user", uuid: "u", message: { content: "Remember ALPHA." } })}\n${JSON.stringify({ type: "assistant", uuid: "a", message: { id: "m", content: [{ type: "text", text: "OK" }] } })}\n`,
  );
  const data = { task: T(2), class: cls, berth: berth.path, model: "opus" };
  const log = (kind: string, more: object) =>
    appendEvent(repo, { kind, data: { ...data, ...more } });
  await log("ship.session", { session: SESSION, sector: thisSector() });
  await log("ship.dispatch", { terminal: "t7", kind: "build" });
  await setItem(repo, T(2), { status: "doing", machine: "mac" });
  const asked: string[] = [];
  const more: Deps = {
    core: standIn([agent(repo)]),
    split: {
      fork: {
        home,
        probe: () => "--resume --fork-session --session-id",
        classes: SHIP_CLASSES.map((c) => ({
          ...c,
          requireProgram: false,
          versionFlags: undefined,
        })),
      },
    },
    directorNow: async (root) => {
      asked.push(root);
      return {
        words: [
          { spacedock: "x", id: T(5), state: "starting", words: "on mac" },
        ],
      };
    },
  };
  const { a, b, file } = halves(repo);
  const c: Part = {
    title: "The rest",
    steps: ["Run `bun test c.test.ts`"],
    files: ["src/c.ts"],
    targets: [],
  };
  const three = { ...file, tickets: [{ ...a, stays: true }, b, c] };
  return { repo, berth: berth.path, more, asked, a, b, c, file, three };
}
const inbox = (repo: string) => listInbox(repo, T(2)).map((m) => m.line);

describe("an agent at work on it", () => {
  test("keeps one piece under the ticket's own id; the others are ordered to start on a copy of its conversation", async () => {
    const { repo, berth, more, asked, three } = await atWork();
    const pushed = git(berth, "rev-parse", "HEAD");
    const r = await split(repo, three, more);
    expect([r.code, r.err]).toEqual([0, ""]);
    const kept = item(repo, T(2));
    expect(kept).toMatchObject({ title: "Half a", status: "doing" });
    expect(kept.withdrawn).toBeUndefined();
    expect(kept.desc).toStartWith("Split on ");
    expect(kept.desc).toContain("The first half.");
    expect(kept.desc).not.toContain("Build both halves");
    expect(taskFiles(kept.desc)).toEqual(["src/a.ts"]);
    expect(judgedSteps(kept).map((s) => s.text.trim())).toEqual([
      "Run `bun test a.test.ts`",
    ]);
    expect(kept.notes?.at(-1)?.text).toContain(`Both halves\n${DESC}`);
    expect(item(repo, `${T(2)}.TG1`).parent).toBe(T(2));
    expect(item(repo, `${T(2)}.TG2`).parent).toBe(T(5));
    for (const k of [5, 6]) {
      const i = item(repo, T(k));
      expect(copyOrder(i)).toEqual({
        from: T(2),
        commit: pushed,
        class: "claude-code",
        model: "opus",
      });
      expect(i).toMatchObject({ status: "backlog", machine: "mac" });
      expect(isAuthorized(i)).toBe(true);
    }
    expect(item(repo, T(5)).authorized?.at).not.toBe(
      item(repo, T(6)).authorized?.at as string,
    );
    // Only two agents are ordered, and not one for all that is in the Ship.
    expect(item(repo, T(4)).authorized).toBeUndefined();
    expect(item(repo, T(3)).after).toEqual([T(2), T(5), T(6)]);
    expect(validatePlan(requirePlan(repo))).toEqual([]);
    expect(asked).toEqual([repo]);
    expect(r.out).toContain(`${T(5)} "Half b": its start is under way on mac`);
    expect(r.out).toContain(`${T(6)} "The rest": waits for`);
    // Its own work is as it was.
    expect(git(berth, "rev-parse", "HEAD")).toBe(pushed);
  });

  test("the agent is told what it keeps and what is not its own any more", async () => {
    const { repo, more, three } = await atWork();
    await split(repo, three, more);
    const [line = "", ...rest] = inbox(repo);
    expect(rest).toEqual([]);
    for (const w of ["Half a", T(5), "Half b", T(6), "The rest"])
      expect(line).toContain(w);
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: T(i),
      title: "x".repeat(200),
    }));
    for (const l of [1, 3, 9, 40])
      expect(
        keepsLine({ id: T(2), made: many.slice(0, l) }, "y".repeat(200)).length,
      ).toBeLessThanOrEqual(500);
  });

  test("with none marked as staying, or one marked and no agent there, it is refused", async () => {
    const { repo, more, file, three } = await atWork();
    await refused(
      repo,
      file,
      ["an agent is working on", "t7", '"stays"'],
      more,
    );
    const gone = { ...more, core: standIn([agent(repo, "finished")]) };
    await refused(repo, three, ["no agent is working on"], gone);
    const [a, b] = three.tickets;
    const both = { ...three, tickets: [a, { ...b, stays: true }] };
    await refused(repo, both, ["one ticket stays"], more);
    const late = { ...three, tickets: [b, { ...a, after_previous: true }] };
    await refused(repo, late, ["cannot wait"], more);
    expect(inbox(repo)).toEqual([]);
  });

  test("only the owner splits: every agent and the First Mate are refused, with an agent at work too", async () => {
    const { repo, more, asked, three } = await atWork();
    for (const role of ["commander", "captain", "first-mate", "orchestrator"]) {
      const io = { ...more, callerRole: async () => role };
      await refused(repo, three, ["refused", "only the owner"], io);
      const check = await run(repo, "task", ["split", T(2), "--check"], io);
      expect([check.code, check.out]).toEqual([1, ""]);
    }
    expect([asked, inbox(repo)]).toEqual([[], []]);
  });

  test("work that is not pushed is said before the save, with what the others start from", async () => {
    const { repo, more, three } = await atWork({ dirty: true });
    const before = text(repo);
    const check = await run(repo, "task", ["split", T(2), "--check"], more);
    expect(check.out).toContain("not pushed yet");
    expect(check.out).toContain("its last pushed commit");
    expect(text(repo)).toBe(before);
    await refused(repo, three, ["not pushed yet", "start_as_said"], more);
    const r = await split(repo, { ...three, start_as_said: true }, more);
    expect([r.code, r.err]).toEqual([0, ""]);

    const none = await atWork({ push: false });
    await refused(none.repo, none.three, ["from main"], none.more);
    await split(none.repo, { ...none.three, start_as_said: true }, none.more);
    expect(copyOrder(item(none.repo, T(5)))?.commit).toBeUndefined();
  });

  test("a program whose conversation cannot be copied is said too, and the others start with their brief", async () => {
    const { repo, more, three } = await atWork({ cls: "hermes" });
    await refused(repo, three, ["cannot be copied", "ACP"], more);
    await split(repo, { ...three, start_as_said: true }, more);
    const order = copyOrder(item(repo, T(5)));
    expect(order?.fresh).toContain("ACP");
    expect(order?.class).toBeUndefined();
  });

  test("on another machine it is that machine that says what the others start from", async () => {
    const { repo, more, three } = await atWork();
    const core = standIn([agent(repo, "live", "rog/t3")]);
    const asked: string[] = [];
    const there = {
      agent: {
        address: "t3",
        machine: "rog",
        order: { from: T(2), class: "codex" },
        says: [],
      },
    };
    const checkOn = async (m: string) => {
      asked.push(m);
      return JSON.stringify(there);
    };
    const io = { ...more, core, split: { ...more.split, checkOn } };
    expect((await split(repo, three, io)).err).toBe("");
    expect(asked).toEqual(["rog"]);
    expect(item(repo, T(5)).machine).toBe("rog");
    expect(copyOrder(item(repo, T(5)))?.class).toBe("codex");
  });

  test("a Director that does not answer leaves the split and the orders as they are", async () => {
    const { repo, more, three } = await atWork();
    const directorNow = async () => {
      throw new Error("no core");
    };
    const r = await split(repo, three, { ...more, directorNow });
    expect(r.code).toBe(0);
    expect(r.err).toContain("no core");
    expect(isAuthorized(item(repo, T(5)))).toBe(true);
  });

  test("--no-wait saves and ends: the others stand authorized for the Director's next look", async () => {
    const { repo, more, asked, three } = await atWork();
    const r = await split(repo, three, more, T(2), "--no-wait", "--json");
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(asked).toEqual([]);
    expect(JSON.parse(r.out).starts).toEqual([]);
    for (const k of [5, 6]) {
      expect(isAuthorized(item(repo, T(k)))).toBe(true);
      expect(copyOrder(item(repo, T(k)))?.from).toBe(T(2));
    }
    expect(inbox(repo)).toHaveLength(1);
  });

  test("a prepared one keeps only the steps that stay with it", async () => {
    const { repo, more, three } = await atWork();
    const steps = ["Run `bun test p.test.ts`", "Run `bun test q.test.ts`"];
    await patch(repo, T(2), {
      prepared: { at: "2026-12-30T00:00:00.000Z", try: steps },
    });
    await split(repo, { ...three, was: wasOf(item(repo, T(2))) }, more);
    expect(item(repo, T(2)).prepared?.try).toEqual(steps.slice(0, 1));
    expect(judgedSteps(item(repo, T(5)))[0]?.text).toContain("q.test.ts");
  });

  test("a live terminal is an agent whatever the status says; a finished one is none", async () => {
    const repo = await project();
    const { file } = halves(repo);
    const core = standIn([agent(repo)]);
    await refused(repo, file, ["an agent is working on"], { core });
    const gone = { core: standIn([agent(repo, "finished")]) };
    expect((await split(repo, file, gone)).code).toBe(0);
  });

  test("when it was started and nobody can say whether one is, it is refused", async () => {
    const repo = await project();
    await setItem(repo, T(2), { status: "doing", machine: "rog" });
    const { file } = halves(repo);
    const core = async () => {
      throw new Error("no core runs");
    };
    await refused(repo, file, ["cannot tell", "no core runs"], { core });
    const away = standIn([], [{ name: "rog", state: "unreachable" }]);
    await refused(repo, file, ["cannot tell", "rog"], { core: away });
    // One that never started has no agent to ask for.
    const other = await project();
    expect((await split(other, halves(other).file, { core })).code).toBe(0);
  });
});

describe("a branch with work and no agent", () => {
  test("the ticket is not closed and keeps its branch; what waited for it waits for all", async () => {
    const repo = await project();
    await authorizeItems(repo, T(2), true);
    branchOf(repo, T(2), 2);
    const r = await split(repo);
    expect(r.err).toBe("");
    expect(r.out).toContain("2 commits");
    expect(r.out).toContain(`stay with ${T(2)}`);
    const old = item(repo, T(2));
    expect(old.status).toBe("backlog");
    expect(old.withdrawn).toBeUndefined();
    expect(old.authorized?.off).toBe(true);
    // Started again, it says no more than what is left of it: the rest is in the new ones.
    expect(old.desc).toStartWith("Split on ");
    expect(old.desc).not.toContain("Build both halves");
    expect(judgedSteps(old)).toEqual([]);
    expect(old.notes?.at(-1)?.text).toContain(DESC);
    expect(item(repo, T(3)).after).toEqual([T(2), T(5), T(6)]);
  });

  test("a branch with nothing of its own does not keep it open", async () => {
    const repo = await project();
    branchOf(repo, T(2), 0);
    await split(repo);
    expect(item(repo, T(2)).withdrawn).toBeDefined();
  });

  test("work not committed in its isolated copy keeps it open too", async () => {
    const repo = await project();
    const { berth } = getBerth(repo, T(2));
    writeFileSync(join(berth.path, "a.txt"), "changed\n");
    const r = await split(repo);
    expect(r.err).toBe("");
    expect(r.out).toContain("not committed");
    expect(item(repo, T(2)).withdrawn).toBeUndefined();
  });
});

describe("open questions, blocks and ties", () => {
  test("an open question stops it until it is answered or closed as not needed", async () => {
    const repo = await project();
    const q = await ask(repo, T(2));
    const { file } = halves(repo);
    await refused(repo, file, [q.id, "close_questions"]);
    const r = await split(repo, { ...file, close_questions: true });
    expect(r.err).toBe("");
    expect(item(repo, q.id).hold).toMatchObject({
      state: "answered",
      answer: { by: "first-mate" },
    });
    expect(item(repo, T(2)).withdrawn).toBeDefined();
  });

  test("a question stays with a ticket that stays open", async () => {
    const repo = await project();
    const q = await ask(repo, T(2));
    branchOf(repo, T(2), 1);
    const r = await split(repo);
    expect(r.out).toContain(`stays with ${T(2)}: ${q.id}`);
    expect(item(repo, q.id).hold).toMatchObject({
      state: "open",
      origin: T(2),
    });
  });

  test("a blocked one is closed and its block is named", async () => {
    const repo = await project();
    await ok(repo, "plan", "block", T(2), "--reason", "waits for a login");
    const r = await split(repo);
    expect(r.out).toContain("waits for a login");
    expect(item(repo, T(5)).status).toBe("backlog");
  });

  test("one that was to land with it still names it, and is said", async () => {
    const repo = await project();
    await setLandsWith(repo, T(4), T(2));
    const r = await split(repo);
    expect(item(repo, T(4)).lands_with).toBe(T(2));
    expect(r.out).toContain(`${T(4)} was to land with`);
  });
});

describe("the plan around it", () => {
  test("in a closed Planet the parts stay in the same Ship, marked as a split", async () => {
    const repo = await project();
    await ok(repo, "plan", "add", "--level", "epic", "--title", "Next");
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    expect((await split(repo)).err).toBe("");
    expect(item(repo, T(5))).toMatchObject({
      parent: SHIP,
      detail: { split_from: T(2), closed_exception: "split" },
    });
    // It is still closed for a new find.
    const find = ["add", "--title", "A find", "--parent", SHIP];
    expect((await run(repo, "task", find)).err).toContain("is closed");
  });

  test("a ticket moved to another Ship is split there", async () => {
    const repo = await project();
    const ship = ["--level", "sprint", "--title", "S2", "--parent", "P1.SS1"];
    await ok(repo, "plan", "add", ...ship);
    await patch(repo, T(2), { parent: "P1.SS1.SH2" });
    await split(repo);
    expect(item(repo, "P1.SS1.SH2.T1").title).toBe("Half a");
  });

  test("a ticket of an ask keeps waiting for the owner's go in its parts", async () => {
    const repo = await project();
    await patch(repo, T(2), { detail: { ask_from: T(1) } });
    await split(repo);
    expect(item(repo, T(6)).detail?.ask_from).toBe(T(1));
  });

  test("another machine renamed it meanwhile: one of each ticket, and the rename stands", async () => {
    const repo = await project();
    const before = requirePlan(repo);
    await split(repo);
    const theirs: Plan = {
      ...before,
      items: before.items.map((i) =>
        i.id === T(2) ? { ...i, title: "Renamed there" } : i,
      ),
    };
    const { plan } = mergePlans(before, requirePlan(repo), theirs, {
      machine: "mac",
    });
    expect(validatePlan(plan)).toEqual([]);
    expect(plan.items.filter((i) => i.level === "task").length).toBe(6);
    expect(findItem(plan, T(2))).toMatchObject({
      title: "Renamed there",
      status: "done",
    });
    expect(findItem(plan, T(3)).after).toEqual([T(5), T(6)]);
    expect(findItem(plan, `${T(2)}.TG1`).parent).toBe(T(5));
  });

  test("the file can come on standard input, as a window on another machine sends it", async () => {
    const repo = await project();
    const sent = Buffer.from(JSON.stringify(halves(repo).file));
    const r = await run(repo, "task", ["split", T(2), "--file", "-"], {
      readStdin: () => new Uint8Array(sent),
    });
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(item(repo, T(5)).title).toBe("Half a");
  });

  test("--json says what became of everything", async () => {
    const repo = await project();
    const r = await split(repo, undefined, {}, T(2), "--json");
    expect(JSON.parse(r.out)).toMatchObject({
      id: T(2),
      closed: true,
      made: [
        { id: T(5), title: "Half a" },
        { id: T(6), title: "Half b" },
      ],
      followers: [T(3)],
    });
  });
});
