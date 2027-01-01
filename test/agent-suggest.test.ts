// Task P23.SS1.SH1.T7: the First Mate picks a template for every Task. `fleetctl plan add`
// suggests one from the Task's title, description and skills and records it; the one-time
// `fleetctl plan backfill-agents [--dry-run]` sets one on every open Task of every plan and marks
// each plan, after which dispatch refuses a Task with no template (that refusal is tested in
// test/dispatch-template.test.ts). Repos are temporary folders; no program runs.
import { afterAll, describe, expect, test } from "bun:test";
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
import {
  agentsBackfilled,
  backfillMarkerPath,
  backfillPlan,
  CHOSEN_BY_NAME,
  stem,
  suggestableTemplates,
  suggestTemplate,
  wordsOf,
} from "../src/agent-suggest.ts";
import { builtinTemplates, toAgentTemplate } from "../src/agent-templates.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  findItem,
  importPlan,
  type Plan,
  planPath,
  requirePlan,
} from "../src/plan-store.ts";

const base = realpathSync(
  mkdtempSync(join(tmpdir(), "fleetctl-agent-suggest-")),
);
afterAll(() => rmSync(base, { recursive: true, force: true }));

const BUILTIN = builtinTemplates().map(toAgentTemplate);
const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const SPRINT = "P1.SS1.SH1";
const item = (o: Record<string, unknown>) => ({
  status: "backlog",
  desc: "",
  ...o,
});
function plan(tasks: Record<string, unknown>[]): Plan {
  return {
    title: "suggest test plan",
    project: "T",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      item({ id: "P1", level: "epic", title: "E", parent: null }),
      item({ id: "P1.SS1", level: "feature", title: "F", parent: "P1" }),
      item({ id: SPRINT, level: "sprint", title: "S", parent: "P1.SS1" }),
      ...tasks.map((t, i) =>
        item({
          id: `${SPRINT}.T${i + 1}`,
          level: "task",
          parent: SPRINT,
          ref: i + 1,
          after: [],
          priority: "normal",
          ...t,
        }),
      ),
    ],
  } as unknown as Plan;
}

let n = 0;
async function repo(tasks: Record<string, unknown>[] = []): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(plan(tasks)), { home: base });
  return dir;
}

async function fleetctl(args: string[], spacedocks?: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("plan", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: base,
    cwd: base,
    homePull: async () => ({ state: "skipped", line: "" }) as never,
    ...(spacedocks === undefined ? {} : { spacedocks: () => spacedocks }),
  });
  return { code, out, err, text: out.join("\n") };
}

// ---------------------------------------------------------------- the word match

describe("the suggestion", () => {
  test("words are stemmed and the shared words are dropped", () => {
    expect(stem("queries")).toBe("query");
    expect(stem("migrations")).toBe("migration");
    expect(stem("indexes")).toBe("index");
    expect([...wordsOf("Add a Postgres index for the lobby query")]).toEqual([
      "postgre",
      "index",
      "lobby",
      "query",
    ]);
  });

  test("a database Task gets database; a matching role or skill wins", () => {
    const s = suggestTemplate(BUILTIN, {
      title: "Add a Postgres index for the lobby query",
    });
    expect(s).toEqual({ slug: "database", words: ["query"] });
    expect(
      suggestTemplate(BUILTIN, {
        title: "Dockerfile and Compose for the server",
      }).slug,
    ).toBe("docker-compose");
    expect(
      suggestTemplate(BUILTIN, { title: "Review the auth for security faults" })
        .slug,
    ).toBe("security-review");
    // The description and the skills count too.
    expect(
      suggestTemplate(BUILTIN, {
        title: "Lobby work",
        desc: "Check the screens in a browser.",
      }).slug,
    ).toBe("front-end");
    expect(
      suggestTemplate(BUILTIN, {
        title: "Lobby work",
        skills: ["mattpocock-skills:research"],
      }).slug,
    ).toBe("researcher");
  });

  test("builder when nothing matches, or when two templates tie", () => {
    expect(
      suggestTemplate(BUILTIN, {
        title:
          "Agent templates: the First Mate picks a template for every Task",
      }),
    ).toEqual({ slug: "builder", words: [] });
    // "design" is in three templates (database, IAM, front-end): a third of a point each, not enough.
    expect(suggestTemplate(BUILTIN, { title: "Design it" }).slug).toBe(
      "builder",
    );
    // A word every description uses decides nothing: "nothing" is not "changes nothing".
    expect(
      suggestTemplate(BUILTIN, {
        title: "Nothing is queued",
        desc: "Report it.",
      }).slug,
    ).toBe("builder");
  });

  test("one stray description word is not enough; the same word in the title is", () => {
    // A ticket's "Migration:" heading in the description once made every such Task a database one.
    const desc =
      "Migration: moves the diff onto the new tab. Try it: 1. open it.";
    expect(suggestTemplate(BUILTIN, { title: "Changes tab", desc }).slug).toBe(
      "builder",
    );
    expect(suggestTemplate(BUILTIN, { title: "Lobby migration" }).slug).toBe(
      "database",
    );
  });

  test("only Commander templates are suggested", () => {
    // "runs the tests ... reports what failed" is the test-runner Lieutenant's role.
    const s = suggestTemplate(BUILTIN, {
      title: "Report what failed in the tests",
    });
    expect(BUILTIN.find((t) => t.slug === s.slug)?.rank).toBe("commander");
    expect(
      suggestableTemplates({ repoRoot: base }).every(
        (t) => t.rank === "commander",
      ),
    ).toBe(true);
  });

  test("the agents chosen by name are never suggested, and change no other suggestion", () => {
    for (const slug of CHOSEN_BY_NAME)
      expect(BUILTIN.map((t) => t.slug)).toContain(slug);
    const others = BUILTIN.filter((t) => !CHOSEN_BY_NAME.has(t.slug));
    for (const title of [
      "FleetView: a Planet shows the project it is in",
      "Pi Ship Class through OmniRoute",
      "Hindsight: the memory service keeps the fleet's lessons",
      "Update the docs of the lobby",
      "Grill the lobby work, then spec and tickets",
      "The design of the lobby processes and infrastructure",
      "A retrospective on the whole project",
    ]) {
      const s = suggestTemplate(BUILTIN, { title });
      expect([title, s]).toEqual([title, suggestTemplate(others, { title })]);
      expect(CHOSEN_BY_NAME.has(s.slug ?? "")).toBe(false);
    }
    expect(
      suggestTemplate(BUILTIN, { title: "Update the docs of the lobby" }).slug,
    ).toBe("docs-writer");
  });

  test("a repo's own template takes part", async () => {
    const dir = await repo();
    mkdirSync(join(dir, ".fleet", "agents"), { recursive: true });
    writeFileSync(
      join(dir, ".fleet", "agents", "lobby.toml"),
      readFileSync(
        join(import.meta.dir, "..", "agents", "templates", "builder.toml"),
        "utf8",
      )
        .replace('slug = "builder"', 'slug = "lobby"')
        .replace("Builder agent: builds", "Lobby agent: matchmaking for"),
    );
    const t = suggestableTemplates({ repoRoot: dir, home: base });
    expect(suggestTemplate(t, { title: "Fix lobby matchmaking" }).slug).toBe(
      "lobby",
    );
  });
});

// ---------------------------------------------------------------- plan add

describe("plan add records a suggested template", () => {
  test("plan add without --agent prints and records agent database", async () => {
    const dir = await repo();
    const r = await fleetctl([
      "add",
      "--level",
      "task",
      "--title",
      "Add a Postgres index for the lobby query",
      "--parent",
      SPRINT,
      "--root",
      dir,
    ]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toStartWith("agent database (suggested from: query;");
    expect(r.out[0]).toContain(`fleetctl plan set ${SPRINT}.T1 --agent <slug>`);
    // FleetView reads the new id from the last line.
    expect(r.out.at(-1)).toBe(`added ${SPRINT}.T1`);
    expect(
      findItem(requirePlan(dir, { home: base }), `${SPRINT}.T1`).agent,
    ).toBe("database");
    // The First Mate changes it with plan set --agent.
    const set = await fleetctl([
      "set",
      `${SPRINT}.T1`,
      "--agent",
      "back-end",
      "--root",
      dir,
    ]);
    expect(set.code).toBe(0);
    expect(
      findItem(requirePlan(dir, { home: base }), `${SPRINT}.T1`).agent,
    ).toBe("back-end");
  });

  test("an --agent given is kept and nothing is suggested; other levels get none", async () => {
    const dir = await repo();
    const r = await fleetctl([
      "add",
      "--level",
      "task",
      "--title",
      "Add a Postgres index",
      "--parent",
      SPRINT,
      "--agent",
      "back-end",
      "--root",
      dir,
    ]);
    expect(r.out).toEqual([`added ${SPRINT}.T1`]);
    expect(
      findItem(requirePlan(dir, { home: base }), `${SPRINT}.T1`).agent,
    ).toBe("back-end");
    const sprint = await fleetctl([
      "add",
      "--level",
      "sprint",
      "--title",
      "Database work",
      "--parent",
      "P1.SS1",
      "--root",
      dir,
    ]);
    expect(sprint.out).toEqual(["added P1.SS1.SH2"]);
    expect(
      findItem(requirePlan(dir, { home: base }), "P1.SS1.SH2").agent,
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------- the backfill

describe("plan backfill-agents", () => {
  const TASKS = [
    { title: "Add a Postgres index for the lobby query" },
    { title: "Polish the screens", agent: "back-end" },
    { title: "Old database migration", status: "done" },
    { title: "Something general" },
  ];

  test("backfillPlan: every open Task gets one template; done Tasks and named ones are left", () => {
    const r = backfillPlan(plan(TASKS), BUILTIN);
    expect(r.rows.map((x) => [x.id, x.slug, x.state])).toEqual([
      [`${SPRINT}.T1`, "database", "set"],
      [`${SPRINT}.T2`, "back-end", "kept"],
      [`${SPRINT}.T4`, "builder", "set"],
    ]);
    const items = r.plan?.items ?? [];
    expect(items.find((i) => i.id === `${SPRINT}.T3`)?.agent).toBeUndefined();
    expect(backfillPlan(r.plan as Plan, BUILTIN).plan).toBeUndefined();
  });

  test("--dry-run lists a template for every open Task and changes nothing", async () => {
    const dir = await repo(TASKS);
    const before = readFileSync(planPath(dir, { home: base }), "utf8");
    const r = await fleetctl(["backfill-agents", "--dry-run", "--root", dir]);
    expect(r.code).toBe(0);
    expect(r.text).toContain(`${dir}: 3 open Tasks`);
    expect(r.text).toMatch(
      new RegExp(`${SPRINT}.T1 +database +\\(would set; matched query\\)`),
    );
    expect(r.text).toMatch(
      new RegExp(`${SPRINT}.T2 +back-end +\\(already set\\)`),
    );
    expect(r.text).toMatch(
      new RegExp(`${SPRINT}.T4 +builder +\\(would set; nothing matched\\)`),
    );
    expect(r.text).not.toContain(`${SPRINT}.T3`);
    expect(r.text).toContain(
      "would set 2 Tasks, 1 already named a template; nothing changed",
    );
    expect(readFileSync(planPath(dir, { home: base }), "utf8")).toBe(before);
    expect(existsSync(backfillMarkerPath(dir, { home: base }))).toBe(false);
    expect(agentsBackfilled(dir, { home: base })).toBe(false);
  });

  test("a real run sets every open Task, prints each choice and marks the plan; again changes nothing", async () => {
    const dir = await repo(TASKS);
    const r = await fleetctl(["backfill-agents", "--root", dir]);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(
      new RegExp(`${SPRINT}.T1 +database +\\(set; matched query\\)`),
    );
    expect(r.text).toContain("set 2 Tasks, 1 already named a template");
    const p = requirePlan(dir, { home: base });
    expect(findItem(p, `${SPRINT}.T1`).agent).toBe("database");
    expect(findItem(p, `${SPRINT}.T2`).agent).toBe("back-end");
    expect(findItem(p, `${SPRINT}.T3`).agent).toBeUndefined();
    expect(findItem(p, `${SPRINT}.T4`).agent).toBe("builder");
    expect(agentsBackfilled(dir, { home: base })).toBe(true);
    const again = await fleetctl(["backfill-agents", "--root", dir]);
    expect(again.text).toContain("set 0 Tasks, 3 already named a template");
  });

  test("with no --root it goes over every plan on this machine, skipping a folder with no plan", async () => {
    const a = await repo([{ title: "Speed up the lobby query" }]);
    const b = await repo([{ title: "Review the auth for security faults" }]);
    const empty = join(base, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q");
    commission(empty);
    const r = await fleetctl(
      ["backfill-agents", "--dry-run", "--json"],
      [a, empty, b],
    );
    expect(r.code).toBe(0);
    const j = JSON.parse(r.text) as {
      dryRun: boolean;
      plans: { root: string; rows?: { slug: string }[]; skipped?: string }[];
    };
    expect(j.dryRun).toBe(true);
    expect(
      j.plans.map((p) => [p.root, p.skipped ?? p.rows?.map((x) => x.slug)]),
    ).toEqual([
      [a, ["database"]],
      [empty, "no plan"],
      [b, ["security-review"]],
    ]);
  });

  test("the task group has no backfill-agents", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runPlanCommand("task", ["backfill-agents"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
    });
    expect(code).toBe(1);
  });
});
