import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  acceptItem,
  nextId,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
  validatePlan,
} from "../src/plan-store.ts";

// Each command asks git for the repository root, which is slow on a loaded machine.
setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-plan-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fixtureFile = join(import.meta.dir, "fixtures", "plan-sample.json");
const fixtureText = readFileSync(fixtureFile, "utf8");
const fixture = JSON.parse(fixtureText) as Plan;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A throwaway git repository, commissioned unless told otherwise. */
function sampleRepo(commissioned = true): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  if (commissioned) commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

interface Run {
  code: number;
  out: string[];
  err: string[];
}

async function fleetctl(root: string, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  // `--root` is a plan option and goes after the verb.
  const [group, verb, ...rest] = args;
  const code = await main(
    [group as string, verb as string, "--root", root, ...rest],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

async function ok(root: string, ...args: string[]): Promise<string[]> {
  const r = await fleetctl(root, ...args);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  return r.out;
}

async function loaded(): Promise<string> {
  const repo = sampleRepo();
  await ok(repo, "plan", "import", fixtureFile);
  return repo;
}

describe("plan shape", () => {
  test("the fixture is a valid plan", () => {
    expect(validatePlan(fixture)).toEqual([]);
  });

  test("bad plans are refused with the item and key named", () => {
    const edit = (id: string, key: string, value: unknown): string[] => {
      const p = structuredClone(fixture);
      const item = p.items.find((i) => i.id === id) as unknown as Record<
        string,
        unknown
      >;
      item[key] = value;
      return validatePlan(p);
    };
    const T1 = "P1.SS1.SH2.T1";
    expect(edit(T1, "status", "yolo")).toEqual([
      `${T1}.status: expected one of "backlog", "todo", "doing", "review", "blocked", "done"`,
    ]);
    expect(edit(T1, "level", "story")[0]).toStartWith(
      `${T1}.level: expected one of "epic"`,
    );
    expect(edit(T1, "priority", "asap")[0]).toStartWith(
      `${T1}.priority: expected one of "urgent"`,
    );
    expect(edit(T1, "parent", "P1.SS1.SH9")).toEqual([
      `${T1}.parent: no such item P1.SS1.SH9`,
    ]);
    expect(edit(T1, "parent", "P1")).toEqual([
      `${T1}.parent: a task belongs under a sprint, not an epic`,
    ]);
    expect(edit(T1, "after", ["P1.SS1.SH2.T2"])).toEqual([
      "after: cycle P1.SS1.SH2.T1 -> P1.SS1.SH2.T2 -> P1.SS1.SH2.T1",
    ]);
    expect(edit(T1, "after", ["P1.SS1.SH2"])).toEqual([
      `${T1}.after: P1.SS1.SH2 is not a task`,
    ]);
    expect(edit("P1", "ref", 9)).toEqual(["P1.ref: only a task has this key"]);
    // A key this fleetctl does not know is a newer fleetctl's, never a problem (task P30.SS1.SH1.T73).
    expect(edit("P1", "extra", 9)).toEqual([]);
    expect(edit("P1", "title", "multi\nline")[0]).toContain("single line");
    expect(edit("P1", "id", "P9 x/../y")[0]).toContain(
      'invalid id "P9 x/../y"',
    );

    const dup = structuredClone(fixture);
    dup.items.push(structuredClone(dup.items[0] as PlanItem));
    expect(validatePlan(dup)[0]).toContain("duplicate id P1");
    const noLabels = { ...fixture, labels: {} };
    expect(validatePlan(noLabels)).toHaveLength(5);
    expect(validatePlan([])).toEqual(["the plan is not a JSON object"]);
    expect(validatePlan({ ...fixture, items: 3 })).toEqual([
      "items: expected an array",
    ]);
  });

  test("next ids follow the plan's own numbering", () => {
    expect(nextId(fixture, "epic", null)).toBe("P2");
    expect(nextId(fixture, "feature", "P1")).toBe("P1.SS2");
    expect(nextId(fixture, "sprint", "P1.SS1")).toBe("P1.SS1.SH3");
    expect(nextId(fixture, "task", "P1.SS1.SH2")).toBe("P1.SS1.SH2.T3");
    expect(nextId(fixture, "item", "P1.SS1.SH2.T1")).toBe("P1.SS1.SH2.T1.TG1");
  });
});

describe("import and export", () => {
  test("import then export reproduces the plan value for value, with LF endings", async () => {
    const repo = sampleRepo();
    expect(await ok(repo, "plan", "import", fixtureFile)).toEqual([
      `imported ${fixture.items.length} items`,
    ]);
    const stored = readFileSync(planPath(repo), "utf8");
    expect(stored.includes("\r")).toBe(false);
    expect(JSON.parse(stored)).toEqual(fixture);
    // Same key order and same array order too, not only the same values.
    expect(JSON.stringify(JSON.parse(stored))).toBe(JSON.stringify(fixture));

    const out = await ok(repo, "plan", "export");
    expect(JSON.parse(out.join("\n"))).toEqual(fixture);
    expect(JSON.stringify(JSON.parse(out.join("\n")))).toBe(
      JSON.stringify(fixture),
    );

    const dest = join(base, "exported.json");
    expect((await ok(repo, "plan", "export", dest))[0]).toStartWith(
      "exported to ",
    );
    expect(readFileSync(dest, "utf8")).toBe(stored);
    // An exported file can be imported again unchanged.
    const again = sampleRepo();
    await ok(again, "plan", "import", dest);
    expect(readFileSync(planPath(again), "utf8")).toBe(stored);
  });

  test("a second import needs --replace and does not touch the store without it", async () => {
    const repo = await loaded();
    const before = readFileSync(planPath(repo), "utf8");
    const r = await fleetctl(repo, "plan", "import", fixtureFile);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("pass --replace");
    expect(readFileSync(planPath(repo), "utf8")).toBe(before);
    expect(
      await ok(repo, "plan", "import", fixtureFile, "--replace"),
    ).toHaveLength(1);
  });

  test("an invalid plan file is refused and nothing is written", async () => {
    const repo = sampleRepo();
    const bad = join(base, "bad.json");
    writeFileSync(
      bad,
      fixtureText.replace('"status": "doing"', '"status": "yolo"'),
    );
    const r = await fleetctl(repo, "plan", "import", bad);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("P1.status: expected one of");
    expect(existsSync(planPath(repo))).toBe(false);
    writeFileSync(bad, "{not json");
    expect((await fleetctl(repo, "plan", "import", bad)).err[0]).toContain(
      "not valid JSON",
    );
    expect(
      (await fleetctl(repo, "plan", "import", join(base, "nope.json"))).err[0],
    ).toContain("cannot read");
  });

  test("a repository that is not commissioned, or has no plan, says what to do", async () => {
    const plain = sampleRepo(false);
    expect(
      (await fleetctl(plain, "plan", "import", fixtureFile)).err[0],
    ).toContain("run fleetctl commission first");
    const empty = sampleRepo();
    for (const verb of [
      ["plan", "list"],
      ["plan", "export"],
      ["plan", "show", "P1"],
    ] as const) {
      const msg = (await fleetctl(empty, ...verb)).err[0] ?? "";
      expect(msg).toContain("no plan in this repository yet");
      expect(msg).toContain("fleetctl plan init");
      expect(msg).toContain("fleetctl plan import <file>");
    }
    expect(
      (await fleetctl(empty, "plan", "add", "--level", "epic", "--title", "x"))
        .code,
    ).toBe(1);
    expect(readPlan(empty)).toBeUndefined();
  });
});

describe("commands", () => {
  test("list filters by level, status and parent", async () => {
    const repo = await loaded();
    expect(await ok(repo, "plan", "list", "--level", "epic")).toEqual([
      "P1  epic  doing  Phase 0: Decisions",
    ]);
    const done = await ok(repo, "plan", "list", "--status", "done");
    expect(done.map((l) => l.split(/\s+/)[0])).toEqual([
      "P1.SS1.SH1",
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T1.TG1",
    ]);
    const kids = await ok(repo, "plan", "list", "--parent", "P1.SS1");
    expect(kids.map((l) => l.split(/\s+/)[0])).toEqual([
      "P1.SS1.SH1",
      "P1.SS1.SH2",
    ]);
    expect(await ok(repo, "plan", "list")).toHaveLength(fixture.items.length);
    expect(
      (await fleetctl(repo, "plan", "list", "--status", "stuck")).err[0],
    ).toContain('--status: expected one of "backlog"');
    expect(
      (await fleetctl(repo, "plan", "list", "--parent", "nope")).err[0],
    ).toContain("no such item: nope");
  });

  test("show prints every field, with the level's display name", async () => {
    const repo = await loaded();
    expect(await ok(repo, "plan", "show", "P1.SS1.SH2.T2")).toEqual([
      "id: P1.SS1.SH2.T2",
      "level: task (Mission)",
      "parent: P1.SS1.SH2",
      "title: Test the tool",
      "status: backlog",
      "priority: normal",
      "ref: 3",
      "after: P1.SS1.SH1.T1, P1.SS1.SH2.T1",
      "children: 1",
      "desc: Test it.",
    ]);
    expect((await ok(repo, "plan", "show", "P1"))[1]).toBe(
      "level: epic (Planet)",
    );
    expect((await fleetctl(repo, "plan", "show", "P9")).err[0]).toContain(
      "no such item: P9",
    );
  });

  test("add makes ids and defaults, and the plan stays valid", async () => {
    const repo = await loaded();
    expect(
      await ok(repo, "plan", "add", "--level", "epic", "--title", "Phase 1"),
    ).toEqual(["added P2"]);
    expect(
      await ok(
        repo,
        "plan",
        "add",
        "--level",
        "feature",
        "--parent",
        "P2",
        "--title",
        "Station",
      ),
    ).toEqual(["added P2.SS1"]);
    expect(
      await ok(
        repo,
        "task",
        "add",
        "--parent",
        "P1.SS1.SH2",
        "--title",
        "Ship it",
        "--after",
        "P1.SS1.SH2.T1, P1.SS1.SH2.T2",
        "--priority",
        "low",
        "--desc",
        "Do it.",
      ),
    ).toEqual([
      "agent builder (suggested: no template's role or skills matched, so builder; change it with fleetctl plan set P1.SS1.SH2.T3 --agent <slug>)",
      "added P1.SS1.SH2.T3",
    ]);
    const plan = readPlan(repo) as Plan;
    expect(validatePlan(plan)).toEqual([]);
    const added = plan.items.at(-1) as { created?: string };
    expect(Number.isNaN(Date.parse(added.created ?? ""))).toBe(false);
    const { created: _created, ...rest } = added as Record<string, unknown>;
    expect(rest).toEqual({
      id: "P1.SS1.SH2.T3",
      level: "task",
      parent: "P1.SS1.SH2",
      title: "Ship it",
      status: "backlog",
      desc: "Do it.",
      ref: 4,
      after: ["P1.SS1.SH2.T1", "P1.SS1.SH2.T2"],
      priority: "low",
      agent: "builder",
      // Added under the try-it steps rule (src/try-it-steps.ts).
      detail: { try_steps: "checked" },
      detail_sources: { try_steps: "recorded" },
    });
    expect(
      await ok(
        repo,
        "plan",
        "add",
        "--level",
        "item",
        "--parent",
        "P1.SS1.SH2.T3",
        "--title",
        "t",
      ),
    ).toEqual(["added P1.SS1.SH2.T3.TG1"]);
  });

  test("add refuses what would break the plan", async () => {
    const repo = await loaded();
    const bad = async (msg: string, ...args: string[]) => {
      const r = await fleetctl(repo, "plan", "add", ...args);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(msg);
    };
    await bad("add needs --title", "--level", "epic");
    await bad("add needs --level", "--title", "x");
    await bad("a task needs a parent", "--level", "task", "--title", "x");
    await bad(
      "an epic has no parent",
      "--level",
      "epic",
      "--parent",
      "P1",
      "--title",
      "x",
    );
    await bad(
      "P1 is an epic, and a task's parent must be a sprint",
      "--level",
      "task",
      "--parent",
      "P1",
      "--title",
      "x",
    );
    await bad(
      "no such item P8",
      "--level",
      "feature",
      "--parent",
      "P8",
      "--title",
      "x",
    );
    await bad(
      "no such task P1.SS1.SH9.T1",
      "--level",
      "task",
      "--parent",
      "P1.SS1.SH2",
      "--title",
      "x",
      "--after",
      "P1.SS1.SH9.T1",
    );
    await bad(
      "already exists",
      "--level",
      "epic",
      "--title",
      "x",
      "--id",
      "P1",
    );
    await bad(
      "belong to tasks only",
      "--level",
      "item",
      "--parent",
      "P1.SS1.SH2.T1",
      "--title",
      "x",
      "--assignee",
      "geordi",
    );
    await bad(
      "--ref: expected a whole number",
      "--level",
      "task",
      "--parent",
      "P1.SS1.SH2",
      "--title",
      "x",
      "--ref",
      "two",
    );
    await bad(
      "--priority: expected one of",
      "--level",
      "task",
      "--parent",
      "P1.SS1.SH2",
      "--title",
      "x",
      "--priority",
      "asap",
    );
    await bad("unknown option --nope", "--nope", "1");
    await bad("--title needs a value", "--title");
    await bad(
      "following the plan's numbering",
      "--level",
      "epic",
      "--title",
      "t",
      "--id",
      "P9 x/../y",
    );
    await bad(
      "following the plan's numbering",
      "--level",
      "epic",
      "--title",
      "t",
      "--id",
      "bogus",
    );
    await bad(
      "following the plan's numbering",
      "--level",
      "feature",
      "--parent",
      "P1",
      "--title",
      "t",
      "--id",
      "SS2",
    );
    await bad("single line", "--level", "epic", "--title", "multi\nline");
    await bad("single line", "--level", "epic", "--title", "multi\r\nline");
    expect(readPlan(repo)).toEqual(fixture);
  });

  test("set changes fields and reports no change when nothing differs", async () => {
    const repo = await loaded();
    const id = "P1.SS1.SH2.T1";
    expect(
      await ok(
        repo,
        "plan",
        "set",
        id,
        "--title",
        "Build it",
        "--priority=urgent",
        "--ref",
        "7",
      ),
    ).toEqual([`updated ${id}: title, ref, priority`]);
    expect(await ok(repo, "plan", "set", id, "--title", "Build it")).toEqual([
      `no change: ${id}`,
    ]);
    expect(await ok(repo, "plan", "set", id, "--after=")).toEqual([
      `updated ${id}: after`,
    ]);
    const t = (readPlan(repo) as Plan).items.find((i) => i.id === id);
    expect(t).toMatchObject({
      title: "Build it",
      priority: "urgent",
      ref: 7,
      after: [],
    });
    expect(Object.keys(t as object)).toEqual([
      "id",
      "level",
      "parent",
      "title",
      "status",
      "desc",
      "edited",
      "ref",
      "after",
      "priority",
    ]);
    const bad = async (msg: string, ...args: string[]) => {
      const r = await fleetctl(repo, "plan", "set", ...args);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(msg);
    };
    await bad("needs at least one option", id);
    await bad("only a task has this key", "P1", "--ref", "3");
    await bad("--title cannot be empty", id, "--title", " ");
    await bad("single line", id, "--title", "multi\nline");
    await bad("a task cannot follow itself", id, "--after", id);
    await bad("no such item: P1.SS1.SH2.T9", "P1.SS1.SH2.T9", "--title", "x");
  });

  test("start, done and block move the status; repeats change nothing; done stays done", async () => {
    const repo = await loaded();
    const id = "P1.SS1.SH2.T1";
    expect(await ok(repo, "task", "start", id)).toEqual([
      `${id}: backlog -> doing`,
    ]);
    expect(await ok(repo, "task", "start", id)).toEqual([
      `no change: ${id} is already doing`,
    ]);
    expect(await ok(repo, "task", "block", id)).toEqual([
      `${id}: doing -> blocked`,
    ]);
    expect(await ok(repo, "plan", "start", id)).toEqual([
      `${id}: blocked -> doing`,
    ]);
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, id, "accepted for the test");
    expect(await ok(repo, "task", "done", id)).toEqual([
      `${id}: doing -> done`,
    ]);
    expect(await ok(repo, "task", "done", id)).toEqual([
      `no change: ${id} is already done`,
    ]);
    for (const verb of ["start", "block"]) {
      const r = await fleetctl(repo, "task", verb, id);
      expect(r.code).toBe(1);
      expect(r.err[0]).toContain("already done");
    }
    expect(await ok(repo, "task", "set", id, "--status", "review")).toEqual([
      `updated ${id}: status`,
    ]);
    expect(
      (readPlan(repo) as Plan).items.find((i) => i.id === id)?.status,
    ).toBe("review");
  });

  test("task commands refuse items of other levels and take no --level", async () => {
    const repo = await loaded();
    for (const verb of ["show", "start", "done", "block"]) {
      const r = await fleetctl(repo, "task", verb, "P1.SS1.SH2");
      expect(r.code).toBe(1);
      expect(r.err[0]).toContain("P1.SS1.SH2 is a sprint, not a task");
    }
    // B24r: the article follows the level name (`an epic`, not `a epic`).
    const shown = await fleetctl(repo, "task", "show", "P1");
    expect(shown.code).toBe(1);
    expect(shown.err[0]).toContain("P1 is an epic, not a task");
    expect(
      (await fleetctl(repo, "task", "set", "P1", "--title", "x")).err[0],
    ).toContain("is an epic, not a task");
    expect(
      (await fleetctl(repo, "task", "add", "--level", "epic", "--title", "x"))
        .err[0],
    ).toContain("takes no --level");
    const list = await ok(repo, "task", "list");
    expect(list).toHaveLength(3);
    expect(list.every((l) => l.includes("  task  "))).toBe(true);
    expect((await fleetctl(repo, "task", "import", fixtureFile)).code).toBe(1);
  });

  test("an unknown verb prints the usage and exits 1", async () => {
    const err: string[] = [];
    expect(
      await main(
        ["plan", "nope"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err[0]).toStartWith("Usage: fleetctl plan import");
    expect(
      await main(
        ["task"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
  });

  test("a relative file and a repository found from the current folder work", async () => {
    const repo = sampleRepo();
    const sub = join(repo, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, "p.json"), fixtureText);
    const prev = process.cwd();
    process.chdir(sub);
    try {
      const out: string[] = [];
      expect(await main(["plan", "import", "p.json"], (l) => out.push(l))).toBe(
        0,
      );
      expect(out).toEqual([`imported ${fixture.items.length} items`]);
      expect(readPlan(repo)).toEqual(fixture);
    } finally {
      process.chdir(prev);
    }
  });
});

describe("concurrency across processes", () => {
  test("6 separate processes x 25 adds give 150 new tasks with distinct ids and a valid plan", async () => {
    const repo = await loaded();
    const goFile = join(base, "go-plan");
    const writer = join(import.meta.dir, "plan-writer.ts");
    const procs = Array.from({ length: 6 }, (_, w) =>
      spawn(
        process.execPath,
        [writer, repo, "P1.SS1.SH2", String(w), "25", goFile],
        { stdio: "inherit" },
      ),
    );
    writeFileSync(goFile, "go");
    const codes = await Promise.all(
      procs.map(
        (p) => new Promise<number | null>((res) => p.on("exit", (c) => res(c))),
      ),
    );
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    const plan = readPlan(repo) as Plan;
    expect(validatePlan(plan)).toEqual([]);
    expect(plan.items).toHaveLength(fixture.items.length + 150);
    expect(new Set(plan.items.map((i) => i.id)).size).toBe(plan.items.length);
    expect(
      new Set(plan.items.flatMap((i) => (i.ref === undefined ? [] : [i.ref])))
        .size,
    ).toBe(3 + 150);
    expect(existsSync(`${planPath(repo)}.lock`)).toBe(false);
  }, 120_000);
});

describe("dates and the block reason", () => {
  test("created, started and completed are recorded, and block takes a reason", async () => {
    const repo = await loaded();
    const id = "P1.SS1.SH2.T3";
    await ok(
      repo,
      "task",
      "add",
      "--parent",
      "P1.SS1.SH2",
      "--id",
      id,
      "--title",
      "Dated",
    );
    const item = () =>
      (readPlan(repo) as Plan).items.find((i) => i.id === id) as PlanItem;
    expect(Number.isNaN(Date.parse(item().created ?? ""))).toBe(false);
    expect(item().started).toBeUndefined();
    await ok(repo, "task", "start", id);
    const started = item().started;
    expect(Number.isNaN(Date.parse(started ?? ""))).toBe(false);
    await ok(repo, "task", "block", id, "--reason", "waiting for the licence");
    expect(item().blocked_reason).toBe("waiting for the licence");
    await ok(repo, "task", "start", id);
    expect(item().blocked_reason).toBeUndefined();
    expect(item().started).toBe(started);
    expect(item().completed).toBeUndefined();
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, id, "accepted for the test");
    await ok(repo, "task", "done", id);
    expect(Number.isNaN(Date.parse(item().completed ?? ""))).toBe(false);
    expect(validatePlan(readPlan(repo) as Plan)).toEqual([]);
    const bad = await fleetctl(repo, "task", "start", id, "--reason", "x");
    expect(bad.code).not.toBe(0);
  });
});

describe("task assignee (plan task 164)", () => {
  test("task add and set record the agent a task is for, `none` takes it off", async () => {
    const repo = await loaded();
    const id = "P1.SS1.SH2";
    const added = await ok(
      repo,
      "task",
      "add",
      "--parent",
      id,
      "--title",
      "for ty",
      "--assignee",
      "ty",
    );
    const tid = (added.at(-1) as string).replace("added ", "");
    expect(readPlan(repo)?.items.find((i) => i.id === tid)?.assignee).toBe(
      "ty",
    );
    expect((await ok(repo, "task", "show", tid)).join("\n")).toContain(
      "assignee: ty",
    );
    expect(await ok(repo, "task", "set", tid, "--assignee", "ada")).toEqual([
      `updated ${tid}: assignee`,
    ]);
    expect(await ok(repo, "task", "set", tid, "--assignee", "none")).toEqual([
      `updated ${tid}: assignee`,
    ]);
    expect(
      readPlan(repo)?.items.find((i) => i.id === tid)?.assignee,
    ).toBeUndefined();
    const bad = await fleetctl(repo, "task", "set", tid, "--assignee", "a b");
    expect(bad.code).toBe(1);
    const epic = await fleetctl(repo, "plan", "set", "P1", "--assignee", "ty");
    expect(epic.code).toBe(1);
  });
});
