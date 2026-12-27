// Task P23.SS1.SH1.T5: `fleetctl dispatch --agent`, the Task `agent` field, a card's template, the
// brief's "How you are built" block, and every refusal of spec section 6 that dispatch makes
// before anything is created. A fake core stands in for the terminal core; no program runs.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { findShipClass } from "../src/adapters.ts";
import { writeBackfillMarker } from "../src/agent-suggest.ts";
import {
  type AgentTemplate,
  allTemplateSkills,
  builtinTemplates,
  checkTemplate,
  loadTemplates,
  toAgentTemplate,
} from "../src/agent-templates.ts";
import { autoDispatchArgs } from "../src/auto-unblock.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { dispatchArgv } from "../src/director.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import {
  assertDispatchable,
  builtBlockLines,
  chooseTemplateSlug,
  hasTryItSteps,
  runChoice,
} from "../src/dispatch-template.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { loopDispatchArgs } from "../src/loops.ts";
import {
  findItem,
  importPlan,
  type Plan,
  requirePlan,
} from "../src/plan-store.ts";
import { joinAgent, readRoster, runRosterCommand } from "../src/roster.ts";
import type { PluginInstaller } from "../src/template-skills.ts";
import { parseToml } from "../src/toml.ts";
import { workflowDispatchArgs } from "../src/workflow-run.ts";

setDefaultTimeout(120_000);
const base = realpathSync(
  mkdtempSync(join(tmpdir(), "fleetctl-dispatch-tpl-")),
);
const fleetHome = join(base, "fleet-home");
mkdirSync(fleetHome, { recursive: true });
const SAVED_FLEET_HOME = process.env.FLEET_HOME;
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (SAVED_FLEET_HOME === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = SAVED_FLEET_HOME;
  rmSync(base, { recursive: true, force: true });
});

// ---------------------------------------------------------------- stand-in skills

/** A home holding every skill the built-in templates name, so the template check passes anywhere. */
function writeSkill(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Stand-in for ${name}.\n---\n\nBody.\n`,
  );
}
for (const { name } of allTemplateSkills(builtinTemplates())) {
  const [plugin, skill] = name.includes(":")
    ? (name.split(":") as [string, string])
    : [undefined, name];
  writeSkill(
    plugin === undefined
      ? join(base, ".claude", "skills", skill as string)
      : join(
          base,
          ".claude",
          "plugins",
          "cache",
          "market",
          plugin,
          "1.0.0",
          "skills",
          skill as string,
        ),
    name,
  );
}
const SKILLS_LIB = join(base, "skills-lib");
for (const s of ["stand-in", "tdd", "supabase-postgres-best-practices"])
  writeSkill(join(SKILLS_LIB, s), s);

// ---------------------------------------------------------------- a repo, a plan, a fake core

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}
const TASK = "P1.SS1.SH1.T1";
const WITH_TRY_IT = "build it. Try it: 1. run it and look at the answer.";
const item = (o: Record<string, unknown>) => ({
  status: "backlog",
  desc: "",
  ...o,
});
function planWith(task: Record<string, unknown> = {}): Plan {
  return {
    title: "template test plan",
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
      item({ id: "P1.SS1.SH1", level: "sprint", title: "S", parent: "P1.SS1" }),
      // Work already done: a running project, which the plan gate lets go on (task P30.SS1.SH1.T40).
      item({
        id: "P1.SS1.SH1.T90",
        level: "task",
        title: "Built before",
        parent: "P1.SS1.SH1",
        status: "done",
        ref: 90,
        after: [],
        priority: "normal",
      }),
      item({
        id: TASK,
        level: "task",
        title: "Make the schema",
        parent: "P1.SS1.SH1",
        desc: WITH_TRY_IT,
        ref: 1,
        after: [],
        priority: "high",
        ...task,
      }),
    ],
  } as unknown as Plan;
}

const COMMANDER_TOML = (
  slug: string,
  extra = "",
  tools = "",
) => `slug = "${slug}"
title = "${slug}"
rank = "commander"
role = "Role of ${slug} for {task}."
class = "claude-code"
model = "sonnet"
effort = "medium"
skills = ["stand-in"]
machines = []
${extra}
[tools]
allow = ["Read", "Edit", "Grep"]
mcp = []
read_only = false
${tools}
[done]
checked_by = "the First Mate"
steps = "The Try it steps of ${slug}."

[brief]
lines = ["A craft line of ${slug}."]
`;

let n = 0;
async function repo(
  task: Record<string, unknown> = {},
  templates: Record<string, string> = {},
): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(planWith(task)), { home: base });
  mkdirSync(join(dir, ".fleet", "agents"), { recursive: true });
  for (const [slug, text] of Object.entries({
    alpha: COMMANDER_TOML("alpha"),
    beta: COMMANDER_TOML("beta"),
    gamma: COMMANDER_TOML("gamma"),
    ...templates,
  }))
    writeFileSync(join(dir, ".fleet", "agents", `${slug}.toml`), text);
  return dir;
}

function fakeCore() {
  const runs: Record<string, unknown>[] = [];
  const sends: Record<string, unknown>[] = [];
  let live: Record<string, unknown> | undefined;
  const client = {
    call: (async (method: string, params: Record<string, unknown>) => {
      switch (method) {
        case "terminal.list":
          return { terminals: [], hidden_finished: 0, machines: [] };
        case "terminal.run":
          runs.push(params);
          live = {
            address: "t9",
            argv: params.argv,
            cols: 200,
            created_ms: 0,
            cwd: params.cwd,
            labels: params.labels,
            rows: 120,
            screen: "exact",
            state: "live",
            name: params.name,
            status: { state: "idle" },
          };
          return live;
        case "terminal.get":
          return live;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          sends.push(params);
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
  return { client, runs, sends };
}

function fakeSession(core: ReturnType<typeof fakeCore>): HcSession {
  return {
    request: (method: string, params?: object) =>
      method === "hello"
        ? Promise.resolve({
            generation: 1,
            core: {},
            features: [],
            methods: [],
          })
        : (
            core.client.call as unknown as (
              m: string,
              p?: object,
            ) => Promise<unknown>
          )(method, params),
    close: () => {},
  } as unknown as HcSession;
}

/** `fleetctl dispatch TASK ...` through the command line on a fresh repo. */
async function cli(
  args: string[],
  task: Record<string, unknown> = {},
  templates: Record<string, string> = {},
  /** Runs on the repo before the dispatch (task P23.SS1.SH1.T7: the backfill's mark). */
  before?: (dir: string) => void,
  /** The plugin installer (task P10.SS1.SH1.T177); default: never install. */
  installPlugin: PluginInstaller | false = false,
) {
  const dir = await repo(task, templates);
  before?.(dir);
  const core = fakeCore();
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDispatchCommand(
    [TASK, "--root", dir, "--no-window", ...args],
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
      connect: async () => fakeSession(core),
      homePull: async () => ({ state: "skipped", line: "" }),
      skillsDir: SKILLS_LIB,
      sandbox: { fleetHome },
      installPlugin,
    },
  );
  return {
    dir,
    code,
    out,
    err,
    errText: err.join("\n"),
    core,
    argv: core.runs[0]?.argv as string[] | undefined,
    brief: core.sends[0] === undefined ? "" : JSON.stringify(core.sends[0]),
  };
}

/** What nothing was created: no terminal started, no berth. */
function expectNothingCreated(r: Awaited<ReturnType<typeof cli>>): void {
  expect(r.core.runs.length).toBe(0);
  expect(r.core.sends.length).toBe(0);
}

// ---------------------------------------------------------------- precedence

describe("which template a dispatch uses", () => {
  const roster = [{ name: "dana", template: "gamma" }] as never;

  test("--agent, then the Task's agent field, then the assignee's card", () => {
    expect(
      chooseTemplateSlug("alpha", { agent: "beta", assignee: "dana" }, roster),
    ).toEqual({ slug: "alpha", source: "flag" });
    expect(
      chooseTemplateSlug(
        undefined,
        { agent: "beta", assignee: "dana" },
        roster,
      ),
    ).toEqual({ slug: "beta", source: "task" });
    expect(chooseTemplateSlug(undefined, { assignee: "dana" }, roster)).toEqual(
      { slug: "gamma", source: "card" },
    );
    expect(chooseTemplateSlug(undefined, {}, roster)).toBeUndefined();
    expect(
      chooseTemplateSlug(undefined, { assignee: "nobody" }, roster),
    ).toBeUndefined();
  });

  test("through the command: the flag wins over the Task and the card", async () => {
    joinAgent("dana");
    expect(
      runRosterCommand("card", ["dana", "--template", "gamma"], {
        out: () => {},
        err: (l) => {
          throw new Error(l);
        },
      }),
    ).toBe(0);
    const flag = await cli(["--agent", "alpha"], {
      agent: "beta",
      assignee: "dana",
    });
    expect(flag.code).toBe(0);
    expect(flag.out.join("\n")).toContain("template alpha (--agent)");
    const task = await cli([], { agent: "beta", assignee: "dana" });
    expect(task.out.join("\n")).toContain("template beta (the agent field of");
    const card = await cli([], { assignee: "dana" });
    expect(card.out.join("\n")).toContain(
      "template gamma (the assignee's card)",
    );
  });

  test("a card's template shows on the card and can be taken off", () => {
    const out: string[] = [];
    runRosterCommand("card", ["dana"], {
      out: (l) => out.push(l),
      err: () => {},
    });
    expect(out.join("\n")).toContain("template gamma");
    runRosterCommand("card", ["dana", "--template", "none"], {
      out: () => {},
      err: () => {},
    });
    expect(
      readRoster().find((a) => a.name === "dana")?.template,
    ).toBeUndefined();
  });

  test("a card's template must be a slug", () => {
    const err: string[] = [];
    const code = runRosterCommand(
      "card",
      ["dana", "--template", "Not A Slug"],
      {
        out: () => {},
        err: (l) => err.push(l),
      },
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("not an agent template slug");
  });
});

// ---------------------------------------------------------------- the Task's agent field

describe("the Task agent field", () => {
  test("plan add and plan set take --agent; plan show prints it", async () => {
    const dir = await repo();
    const run = async (...a: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main(
        [...a],
        (l) => out.push(l),
        (l) => err.push(l),
      );
      return { code, out: out.join("\n"), err: err.join("\n") };
    };
    const set = await run(
      "plan",
      "set",
      TASK,
      "--agent",
      "database",
      "--root",
      dir,
    );
    expect(set.code).toBe(0);
    expect(set.out).toContain("updated");
    const show = await run("plan", "show", TASK, "--root", dir);
    expect(show.out).toContain("agent: database");
    const bad = await run(
      "plan",
      "set",
      TASK,
      "--agent",
      "Bad Slug",
      "--root",
      dir,
    );
    expect(bad.code).not.toBe(0);
    expect(findItem(requirePlan(dir, { home: base }), TASK).agent).toBe(
      "database",
    );
    const off = await run(
      "plan",
      "set",
      TASK,
      "--agent",
      "none",
      "--root",
      dir,
    );
    expect(off.code).toBe(0);
    expect(
      findItem(requirePlan(dir, { home: base }), TASK).agent,
    ).toBeUndefined();
    const add = await run(
      "plan",
      "add",
      "--level",
      "task",
      "--title",
      "Another",
      "--parent",
      "P1.SS1.SH1",
      "--agent",
      "builder",
      "--root",
      dir,
    );
    expect(add.code).toBe(0);
    expect(
      requirePlan(dir, { home: base }).items.find((i) => i.title === "Another")
        ?.agent,
    ).toBe("builder");
  });
});

// ---------------------------------------------------------------- the brief and the detail

describe("a dispatched Commander", () => {
  test("the brief's How you are built block shows the six fields", async () => {
    const r = await cli(["--agent", "alpha"]);
    expect(r.code).toBe(0);
    const brief = JSON.parse(r.brief).text as string | undefined;
    const text = brief ?? r.brief;
    expect(text).toContain("How you are built");
    expect(text).toContain("template: alpha");
    expect(text).toContain(
      "1. rank and role: commander. Role of alpha for Make the schema.",
    );
    expect(text).toContain("2. provider and model: claude-code, sonnet");
    expect(text).toContain("3. effort: medium");
    expect(text).toContain("4. skills: stand-in");
    expect(text).toContain(
      "5. tools and MCP: tools Read, Edit, Grep; MCP servers none",
    );
    expect(text).toContain("6. done means: The Try it steps of alpha.");
    expect(text).toContain("A craft line of alpha.");
    // The launch takes the template's model and effort.
    expect(r.argv).toContain("sonnet");
    expect(r.argv).toContain("--effort");
  });

  test("the run's detail records the template used", async () => {
    const r = await cli(["--agent", "beta"]);
    expect(r.code).toBe(0);
    const it = findItem(requirePlan(r.dir, { home: base }), TASK);
    expect(it.detail?.template).toBe("beta");
  });

  test("--model overrides one run, inside the class's models", async () => {
    const r = await cli(["--agent", "alpha", "--model", "opus"]);
    expect(r.code).toBe(0);
    expect(r.argv).toContain("opus");
    expect(r.brief).toContain("claude-code, opus");
    const bad = await cli(["--agent", "alpha", "--model", "Gemini Neon"]);
    expect(bad.code).toBe(1);
    expect(bad.errText).toContain("model_not_allowed");
    expectNothingCreated(bad);
  });

  test("with no template named it uses builder and warns", async () => {
    const r = await cli([]);
    expect(r.code).toBe(0);
    expect(r.err.join("\n")).toContain("no agent template named");
    expect(r.err.join("\n")).toContain("using builder");
    expect(r.out.join("\n")).toContain("template builder (no template named)");
    expect(r.brief).toContain(
      "template: builder (the default; no template was named)",
    );
    const it = findItem(requirePlan(r.dir, { home: base }), TASK);
    expect(it.detail?.template).toBe("builder");
  });

  test("once the backfill has run, a Task with no template is refused instead of using builder (task P23.SS1.SH1.T7)", async () => {
    const mark = (dir: string) =>
      writeBackfillMarker(dir, { at: "2026-12-19T00:00:00Z", set: 0, kept: 1 });
    const r = await cli([], {}, {}, mark);
    expect(r.code).toBe(1);
    expect(r.errText).toContain("no_template");
    expect(r.errText).toContain("the backfill has run on this plan");
    expect(r.errText).toContain(`fleetctl plan set ${TASK} --agent <slug>`);
    expectNothingCreated(r);
    // A named template still dispatches after the backfill.
    const named = await cli([], { agent: "alpha" }, {}, mark);
    expect(named.code).toBe(0);
    expect(named.errText).not.toContain("using builder");
    const flag = await cli(["--agent", "beta"], {}, {}, mark);
    expect(flag.code).toBe(0);
  });

  test("with no template and no try-it steps the fallback only warns", async () => {
    const r = await cli([], { desc: "no steps here" });
    expect(r.code).toBe(0);
    expect(r.err.join("\n")).toContain("no try-it steps");
  });
});

// ---------------------------------------------------------------- the refusals

describe("dispatch refuses before anything is created", () => {
  test("an unknown template: says what to run", async () => {
    const r = await cli(["--agent", "nope"]);
    expect(r.code).toBe(1);
    expect(r.errText).toContain('unknown_template: no agent template "nope"');
    expect(r.errText).toContain("fleetctl agent template list");
    expectNothingCreated(r);
  });

  test("a template that fails its check: says what to run", async () => {
    const r = await cli(
      ["--agent", "broken"],
      {},
      {
        broken: COMMANDER_TOML("broken").replace(
          'effort = "medium"',
          'effort = "extreme"',
        ),
      },
    );
    expect(r.code).toBe(1);
    expect(r.errText).toContain("bad_template");
    expect(r.errText).toContain("fleetctl agent template check broken");
    expectNothingCreated(r);
  });

  test("a template with a malformed skill name fails its check", async () => {
    const r = await cli(
      ["--agent", "malformed"],
      {},
      {
        malformed: COMMANDER_TOML("malformed").replace(
          '["stand-in"]',
          '["a:b:c"]',
        ),
      },
    );
    expect(r.code).toBe(1);
    expect(r.errText).toContain("bad_template");
    expect(r.errText).toContain('invalid skill name "a:b:c"');
    expectNothingCreated(r);
  });

  test("a skill the Task itself names is required: missing, it refuses (task P10.SS1.SH1.T177)", async () => {
    const plain = await cli(["--agent", "alpha"], {
      skills: ["not-installed-anywhere"],
    });
    expect(plain.code).toBe(1);
    expect(plain.errText).toContain("missing_skill");
    expect(plain.errText).toContain("not-installed-anywhere");
    expectNothingCreated(plain);
  });
});

// ---------------------------------------------------------------- wanted skills (task P10.SS1.SH1.T177)

describe("a template's skills are wanted: a missing one does not refuse the dispatch", () => {
  const LACKING = {
    lacking: COMMANDER_TOML("lacking").replace(
      '["stand-in"]',
      '["stand-in", "absent-plugin:tdd", "not-installed-anywhere"]',
    ),
  };
  const dispatchEvent = (dir: string) =>
    readLedger(join(dir, ".fleet", "ledger", "events.jsonl")).records.find(
      (x) => x.kind === "ship.dispatch",
    );

  test("it starts without them; the brief, the warning and the ledger name each", async () => {
    const r = await cli(["--agent", "lacking"], {}, LACKING);
    expect(r.code).toBe(0);
    expect(r.core.runs.length).toBe(1);
    expect(r.brief).toContain(
      "4. skills: stand-in, absent-plugin:tdd, not-installed-anywhere; not on this machine, so you start without: absent-plugin:tdd, not-installed-anywhere",
    );
    expect(r.errText).toContain(
      "template lacking: started without absent-plugin:tdd, not-installed-anywhere, not on this machine",
    );
    expect(r.errText).toContain("fleetctl lint skills lists it");
    const ev = dispatchEvent(r.dir);
    expect(ev?.data).toMatchObject({
      template: "lacking",
      skills_missing: ["absent-plugin:tdd", "not-installed-anywhere"],
    });
    expect(
      (ev?.data as Record<string, unknown>).plugins_installed,
    ).toBeUndefined();
  });

  test("a template with every skill present says nothing about missing skills", async () => {
    const r = await cli(["--agent", "alpha"]);
    expect(r.code).toBe(0);
    expect(r.brief).not.toContain("not on this machine");
    expect(r.errText).not.toContain("started without");
    expect(
      (dispatchEvent(r.dir)?.data as Record<string, unknown>).skills_missing,
    ).toBeUndefined();
  });

  test("the plugin is installed when a known marketplace lists it, and the run has the skill", async () => {
    const pluginsDir = join(base, ".claude", "plugins");
    const marketDir = join(base, "markets", "test-market");
    mkdirSync(join(marketDir, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(marketDir, ".claude-plugin", "marketplace.json"),
      JSON.stringify({
        name: "test-market",
        plugins: [{ name: "installable-plugin", source: "./p" }],
      }),
    );
    writeFileSync(
      join(pluginsDir, "known_marketplaces.json"),
      JSON.stringify({ "test-market": { installLocation: marketDir } }),
    );
    const calls: string[] = [];
    const installer: PluginInstaller = (plugin, market) => {
      calls.push(`${plugin}@${market}`);
      writeSkill(
        join(pluginsDir, "cache", market, plugin, "1.0.0", "skills", "tdd"),
        `${plugin}:tdd`,
      );
      return { ok: true, detail: "installed" };
    };
    try {
      const r = await cli(
        ["--agent", "inst"],
        {},
        {
          inst: COMMANDER_TOML("inst").replace(
            '["stand-in"]',
            '["installable-plugin:tdd", "absent-plugin:tdd"]',
          ),
        },
        undefined,
        installer,
      );
      expect(r.code).toBe(0);
      // Only the plugin a marketplace lists is installed; the other stays missing.
      expect(calls).toEqual(["installable-plugin@test-market"]);
      expect(r.errText).toContain(
        "template inst: installed plugin installable-plugin@test-market",
      );
      expect(r.brief).toContain(
        "not on this machine, so you start without: absent-plugin:tdd",
      );
      expect(r.brief).not.toContain("start without: installable-plugin");
      expect(dispatchEvent(r.dir)?.data).toMatchObject({
        skills_missing: ["absent-plugin:tdd"],
        plugins_installed: ["installable-plugin@test-market"],
      });
    } finally {
      rmSync(join(pluginsDir, "known_marketplaces.json"), { force: true });
      rmSync(join(pluginsDir, "cache", "test-market"), {
        recursive: true,
        force: true,
      });
    }
  });

  test("a failed install still starts, and says why the plugin is missing", async () => {
    const pluginsDir = join(base, ".claude", "plugins");
    const marketDir = join(base, "markets", "fail-market");
    mkdirSync(join(marketDir, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(marketDir, ".claude-plugin", "marketplace.json"),
      JSON.stringify({ plugins: [{ name: "flaky-plugin" }] }),
    );
    writeFileSync(
      join(pluginsDir, "known_marketplaces.json"),
      JSON.stringify({ "fail-market": { installLocation: marketDir } }),
    );
    try {
      const r = await cli(
        ["--agent", "flaky"],
        {},
        {
          flaky: COMMANDER_TOML("flaky").replace(
            '["stand-in"]',
            '["flaky-plugin:tdd"]',
          ),
        },
        undefined,
        () => ({ ok: false, detail: "no network" }),
      );
      expect(r.code).toBe(0);
      expect(r.errText).toContain(
        "plugin install failed: flaky-plugin@fail-market: no network",
      );
      expect(r.brief).toContain("start without: flaky-plugin:tdd");
    } finally {
      rmSync(join(pluginsDir, "known_marketplaces.json"), { force: true });
    }
  });

  test("lint and template check still flag the missing skill", async () => {
    const r = await cli(["--agent", "lacking"], {}, LACKING);
    expect(r.code).toBe(0);
    const problems = checkTemplate(
      loadTemplates({ repoRoot: r.dir, home: base }).find(
        (t) => t.slug === "lacking",
      ) as never,
      { home: base, skillsDir: SKILLS_LIB },
    ).map((p) => p.message);
    expect(problems.join("\n")).toContain('skill "absent-plugin:tdd"');
    expect(problems.join("\n")).toContain('skill "not-installed-anywhere"');
  });
});

describe("dispatch refuses before anything is created: rank, class, machine, try-it", () => {
  test("a Fighter template for a Commander (test-runner)", async () => {
    const r = await cli(["--agent", "test-runner"]);
    expect(r.code).toBe(1);
    expect(r.errText).toContain("wrong_rank");
    expect(r.errText).toContain("Fighter template");
    expect(r.errText).toContain("fleetctl fighter launch --agent test-runner");
    expectNothingCreated(r);
  });

  test("a read-only template on a class that cannot enforce it", async () => {
    const readOnly = COMMANDER_TOML("reader")
      .replace("read_only = false", "read_only = true")
      .replace('allow = ["Read", "Edit", "Grep"]', 'allow = ["Read", "Grep"]');
    const scout = ["--agent", "reader", "--kind", "scout"];
    const ok = await cli(scout, {}, { reader: readOnly });
    expect(ok.code).toBe(0);
    const r = await cli(
      [...scout, "--class", "gemini"],
      {},
      { reader: readOnly },
    );
    expect(r.code).toBe(1);
    expect(r.errText).toContain("read_only_class");
    expect(r.errText).toContain("cannot hold a read-only tool list");
    expectNothingCreated(r);
  });

  test("a template for another machine", async () => {
    const dir = await repo();
    const core = fakeCore();
    const t = template(
      COMMANDER_TOML("macs", 'machines = ["mac"]').replace(
        "machines = []\n",
        "",
      ),
    );
    await expect(
      dispatchTask(
        core.client,
        {
          task: TASK,
          repo: dir,
          kind: "build",
          shipClass: findShipClass("claude-code"),
          template: { template: t, source: "flag", tryIt: true },
        },
        { home: base, machine: "pc", ledger: { home: base, mirrorDir: null } },
      ),
    ).rejects.toThrow(/runs only on mac and this machine is pc/);
    expect(core.runs.length).toBe(0);
  });

  test("a Task with no try-it steps names what is missing", async () => {
    const r = await cli(["--agent", "alpha"], { desc: "build it, no steps" });
    expect(r.code).toBe(1);
    expect(r.errText).toContain("no_try_it");
    expect(r.errText).toContain("no try-it steps in its description");
    expect(r.errText).toContain(`fleetctl plan set ${TASK} --desc`);
    expectNothingCreated(r);
  });

  test("the Task's own agent field is refused the same way", async () => {
    const r = await cli([], { agent: "test-runner" });
    expect(r.code).toBe(1);
    expect(r.errText).toContain("wrong_rank");
    expectNothingCreated(r);
  });
});

// ---------------------------------------------------------------- tools that cannot write

// Task P30.SS2.SH5.T4: a Task that must change files does not start on a template that can only read. What must is
// read from the Task's `Files:` line or the kind, never guessed from its words.
describe("a Task whose files a running Task changes (task P30.SS1.SH1.T92)", () => {
  const files = { desc: `${WITH_TRY_IT}\nFiles: src/a.ts, docs/` };
  const running = (dir: string) => {
    const file = join(dir, ".fleet", "ledger", "plan.json");
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const other = plan.items.find((i: { id: string }) => i.id === TASK);
    plan.items.push({
      ...other,
      id: "P1.SS1.SH1.T2",
      ref: 2,
      status: "doing",
      desc: "Files: src/a.ts",
    });
    writeFileSync(file, JSON.stringify(plan));
  };

  test("dispatch refuses it with the Task and the file, and starts it with a written reason", async () => {
    const no = await cli(["--agent", "alpha"], files, {}, running);
    expect(no.code).toBe(1);
    expect(no.errText).toContain("clash: ");
    expect(no.errText).toContain("P1.SS1.SH1.T2 (doing) changes src/a.ts");
    expectNothingCreated(no);

    const why = "T2 only reads it now";
    const yes = await cli(
      ["--agent", "alpha", "--despite-clash", why],
      files,
      {},
      running,
    );
    expect(yes.errText).toContain(`reason recorded: "${why}"`);
    expect(yes.code).toBe(0);
    expect(yes.core.runs).toHaveLength(1);
    const ledger = readFileSync(
      join(yes.dir, ".fleet", "ledger", "events.jsonl"),
      "utf8",
    );
    expect(ledger).toContain("task.clash_override");
    expect(ledger).toContain(why);
  });

  test("one that does not say what it changes starts, and is asked for the list", async () => {
    const r = await cli(["--agent", "alpha"]);
    expect(r.code).toBe(0);
    expect(r.errText).toContain(`fleetctl plan set ${TASK} --files`);
  });
});

// Task P28.SS4.SH1.T1.
describe("a prepared Task", () => {
  const prepared = {
    at: "2026-12-27T10:00:00.000Z",
    model: "haiku",
    read: ["docs/a.md"],
    try: ["bun test"],
  };
  const task = { agent: "alpha", desc: "Build it.", prepared };
  const modelOf = (r: Awaited<ReturnType<typeof cli>>) =>
    r.argv?.[r.argv.indexOf("--model") + 1];

  test("starts on the model and with the steps it was prepared with", async () => {
    const r = await cli([], task);
    expect([r.code, r.errText]).toEqual([0, expect.any(String)]);
    expect(modelOf(r)).toBe("haiku");
    expect(r.brief).toContain("Read first");
    expect(r.brief).toContain("1. bun test");
  });

  test("--model, another template and another class each win over its model", async () => {
    expect(modelOf(await cli(["--model", "opus"], task))).toBe("opus");
    expect(modelOf(await cli(["--agent", "builder"], task))).not.toBe("haiku");
    const other = await cli(["--class", "antigravity"], task);
    expect(other.argv?.join(" ")).not.toContain("haiku");
  });

  test("one nobody prepared still starts by hand", async () => {
    const r = await cli([], { agent: "alpha", desc: WITH_TRY_IT });
    expect(r.code).toBe(0);
    expect(r.brief).not.toContain("Read first");
  });
});

describe("a Task that must change files needs a template that can write", () => {
  const readOnlyToml = (slug: string) =>
    COMMANDER_TOML(slug)
      .replace("read_only = false", "read_only = true")
      .replace('allow = ["Read", "Edit", "Grep"]', 'allow = ["Read", "Grep"]');
  const reader = readOnlyToml("reader");
  const FILES = `${WITH_TRY_IT}\nFiles: src/camera.ts, test/`;
  const wakes = () => {
    const dir = join(fleetHome, "watcher", "wake", "pending");
    return existsSync(dir)
      ? readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"))
      : [];
  };

  test("a Task with a Files line is refused, told which template fits, and starts on it", async () => {
    const r = await cli(["--agent", "reader"], { desc: FILES }, { reader });
    expect(r.code).toBe(1);
    expect(r.errText).toContain("cannot_write");
    expect(r.errText).toContain("its Files line names files");
    expect(r.errText).toContain("template reader can only read");
    expect(r.errText).toContain("use template builder");
    expect(r.errText).toContain(`fleetctl plan set ${TASK} --agent builder`);
    expect(r.errText).toContain("take the Files line out");
    expectNothingCreated(r);
    const fits = await cli(["--agent", "builder"], { desc: FILES }, { reader });
    expect(fits.code).toBe(0);
  });

  test("--kind build is refused too, and told how to start as a scout", async () => {
    const r = await cli(
      ["--agent", "reader", "--kind", "build"],
      {},
      { reader },
    );
    expect(r.code).toBe(1);
    expect(r.errText).toContain("--kind build was asked for");
    expect(r.errText).toContain(`fleetctl dispatch ${TASK} --kind scout`);
  });

  test("with neither, it starts as a scout and the First Mate is told, whatever its words say", async () => {
    for (const desc of [
      `It never writes to README.md. ${WITH_TRY_IT}`,
      `Put what you find in notes/review.md. ${WITH_TRY_IT}`,
    ]) {
      const before = wakes().length;
      const r = await cli([], { agent: "reader", desc }, { reader });
      expect(r.code).toBe(0);
      expect(r.brief).toContain("(scout)");
      expect(wakes().length).toBe(before + 1);
      expect(wakes().join("\n")).toContain("has no Files line");
      // And the agent is told to report it, should it find it must write after all.
      expect(r.brief).toContain("fleetctl report blocked");
      expect(r.brief).toContain("--key cannot-write");
    }
  });

  test("a named --kind scout starts and tells nobody; a tool list with no write tool is the same", async () => {
    const looks = COMMANDER_TOML("looks").replace(
      'allow = ["Read", "Edit", "Grep"]',
      'allow = ["Read", "Grep", "Bash(git log:*)"]',
    );
    const before = wakes().length;
    const r = await cli(["--agent", "looks", "--kind", "scout"], {}, { looks });
    expect(r.code).toBe(0);
    expect(wakes().length).toBe(before);
    const files = await cli(["--agent", "looks"], { desc: FILES }, { looks });
    expect(files.errText).toContain("cannot_write");
  });

  test("a findings or REA Task writes its report, so a template that can only read is refused", async () => {
    for (const task of [
      { kind: "rea" },
      { kind: "rea", findings: "docs/camera.md" },
    ]) {
      const r = await cli(["--agent", "reader"], task, { reader });
      expect(r.code).toBe(1);
      expect(r.errText).toContain("it writes a findings report");
      expectNothingCreated(r);
    }
  });

  test("a review is never told to use builder", async () => {
    const r = await cli([], { agent: "security-review", desc: FILES });
    expect(r.code).toBe(1);
    expect(r.errText).toContain("cannot_write");
    expect(r.errText).not.toContain("builder");
    expect(r.errText).toContain("take the Files line out");
    expect(r.errText).toContain("fleetctl agent template new");
  });

  test("the template named is one that runs on this machine", async () => {
    const builder = COMMANDER_TOML("builder").replace(
      "machines = []",
      `machines = ["${process.platform === "win32" ? "mac" : "pc"}"]`,
    );
    const r = await cli(
      ["--agent", "reader"],
      { desc: FILES },
      { reader, builder },
    );
    expect(r.errText).toContain("cannot_write");
    expect(r.errText).not.toContain("use template builder");
  });

  // Every automatic start, with the arguments that caller really passes, on the built-in researcher.
  const root = "ROOT";
  const callers: [string, () => string[]][] = [
    [
      "the Director",
      () =>
        dispatchArgv(
          {
            start: {
              class: "claude-code",
              task: { id: TASK, root, spacedock: "s" },
            },
          } as never,
          fleetHome,
        ).filter((a) => a !== "--json"),
    ],
    ["auto-start", () => autoDispatchArgs(TASK, root)],
    ["a loop", () => loopDispatchArgs(TASK, root, {})],
    ["a workflow", () => workflowDispatchArgs(TASK, root, {})],
    [
      "FleetView's Start",
      () => ["dispatch", TASK, "--root", root, "--class", "claude-code"],
    ],
  ];
  for (const [name, argv] of callers)
    test(`${name} starts a researcher Task`, async () => {
      const all = argv();
      const own = new Set(["--root", root, TASK, "--no-window"]);
      const flags = all
        .slice(all.indexOf("dispatch") + 1)
        .filter((a) => !own.has(a));
      expect(flags).not.toContain("--kind");
      const r = await cli(flags, { agent: "researcher" });
      expect(r.errText).not.toContain("cannot_write");
      expect(r.code).toBe(0);
      expect(r.core.runs.length).toBe(1);
    });
});

// ---------------------------------------------------------------- the pieces

function template(text: string): AgentTemplate {
  const table = parseToml(text);
  return toAgentTemplate({
    slug: table.slug as string,
    source: "repo",
    path: `${table.slug}.toml`,
    text,
    overrides: false,
    table,
  });
}

describe("the pieces", () => {
  test("hasTryItSteps wants steps after the words", () => {
    expect(hasTryItSteps("Try it: 1. run it")).toBe(true);
    expect(hasTryItSteps("x\n\nTry it\n1. run it")).toBe(true);
    expect(hasTryItSteps("Try it:")).toBe(false);
    expect(hasTryItSteps("nothing")).toBe(false);
  });

  test("a template's mac matches the Mac by its sector, OS and fleet names (T180)", () => {
    const base_ = template(COMMANDER_TOML("t"));
    const ctx = {
      shipClass: findShipClass("claude-code"),
      machine: "macos",
      item: { id: TASK, desc: WITH_TRY_IT },
      tryIt: true,
    };
    const mac = { ...base_, machines: ["mac"] };
    for (const here of ["macos", "darwin", "macstudios-mac-studio", "MacOS"])
      expect(() =>
        assertDispatchable(mac, { ...ctx, machine: here }),
      ).not.toThrow();
    for (const here of ["windows", "prince-desktop"])
      expect(() => assertDispatchable(mac, { ...ctx, machine: here })).toThrow(
        /runs only on mac/,
      );
    expect(() =>
      assertDispatchable(
        { ...base_, machines: ["pc"] },
        { ...ctx, machine: "windows" },
      ),
    ).not.toThrow();
  });

  test("assertDispatchable and runChoice refuse each with a kind", () => {
    const base_ = template(COMMANDER_TOML("t"));
    const cls = findShipClass("claude-code");
    const ctx = {
      shipClass: cls,
      machine: "mac",
      item: { id: TASK, desc: WITH_TRY_IT },
      tryIt: true,
    };
    expect(() => assertDispatchable(base_, ctx)).not.toThrow();
    expect(() =>
      assertDispatchable({ ...base_, rank: "lieutenant" }, ctx),
    ).toThrow(/Fighter template/);
    expect(() =>
      assertDispatchable({ ...base_, rank: "captain" }, ctx),
    ).toThrow(/captain template/);
    expect(() =>
      assertDispatchable({ ...base_, machines: ["rog"] }, ctx),
    ).toThrow(/runs only on rog/);
    expect(() =>
      assertDispatchable(
        { ...base_, tools: { ...base_.tools, read_only: true } },
        { ...ctx, shipClass: findShipClass("gemini") },
      ),
    ).toThrow(/cannot hold a read-only tool list/);
    expect(() =>
      assertDispatchable(base_, { ...ctx, item: { id: TASK, desc: "x" } }),
    ).toThrow(/no try-it steps/);
    expect(() =>
      assertDispatchable(base_, {
        ...ctx,
        item: { id: TASK, desc: "x" },
        tryIt: false,
      }),
    ).not.toThrow();
    expect(runChoice(base_, {}, findShipClass)).toEqual({
      className: "claude-code",
      model: "sonnet",
    });
    expect(runChoice(base_, { model: "opus" }, findShipClass).model).toBe(
      "opus",
    );
    expect(() => runChoice(base_, { model: "gpt-5" }, findShipClass)).toThrow(
      /no such model/,
    );
  });

  test("builtBlockLines puts the six fields in section 13's order", () => {
    const lines = builtBlockLines({
      template: template(COMMANDER_TOML("t")),
      source: "flag",
      className: "claude-code",
      model: undefined,
      title: "Do it",
    });
    expect(lines[0]).toBe("How you are built");
    expect(lines.filter((l) => /^ {2}[1-6]\. /.test(l)).length).toBe(6);
    expect(lines.join("\n")).toContain("the harness's own model");
  });
});

describe("a trial template (task P29.SS3.SH1.T1)", () => {
  const trial = (on: string) => ({
    delta: COMMANDER_TOML("delta", `trial = "${on}"\n`),
  });

  test("is refused for every Task but the one it is proven on", async () => {
    const r = await cli(["--agent", "delta"], {}, trial("P1.SS1.SH1.T90"));
    expect(r.code).toBe(1);
    expect(r.errText).toContain("trial_template");
    expect(r.errText).toContain("used only for P1.SS1.SH1.T90");
    expectNothingCreated(r);
  });

  test("starts the Task it is proven on, and warns when the Task does not name it", async () => {
    const named = await cli([], { agent: "delta" }, trial(TASK));
    expect(named.code).toBe(0);
    expect(named.errText).not.toContain("is on trial");
    const flag = await cli(["--agent", "delta"], {}, trial(TASK));
    expect(flag.code).toBe(0);
    expect([...flag.out, ...flag.err].join("\n")).toContain(
      "accepting it will not end the trial",
    );
  });
});

describe("cheaper routes by proof (task P29.SS4.SH1.T1)", () => {
  const LADDERED = COMMANDER_TOML(
    "ladder",
    'routes = ["claude-code:haiku", "claude-code:sonnet"]',
  );
  const run = async (args: string[] = []) =>
    cli(["--agent", "ladder", ...args], {}, { ladder: LADDERED });
  const dispatched = (dir: string) =>
    readLedger(ledgerPath(dir)).records.find((r) => r.kind === "ship.dispatch")
      ?.data;

  test("dispatch starts on the current step and the brief names it and why", async () => {
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.argv?.join(" ")).toContain("--model haiku");
    expect(r.brief).toContain(
      "claude-code, haiku; step-down mode: step 1 of 2 of the ladder, 0 of 3 proven passes",
    );
    expect(dispatched(r.dir)?.route_ladder).toBe(true);
    // The run is on the plan, which travels to the machine that accepts it.
    expect(
      findItem(requirePlan(r.dir, { home: base }), TASK) as object,
    ).toMatchObject({
      detail: {
        route_run: [
          "ladder",
          "claude-code:haiku",
          expect.any(String),
          "counts",
        ],
      },
      detail_sources: { route_run: "recorded" },
    });
  });

  test("a model named on the dispatch wins and does not count", async () => {
    const r = await run(["--model", "opus"]);
    expect(r.code).toBe(0);
    expect(r.argv?.join(" ")).toContain("--model opus");
    expect(r.brief).toContain("so it does not count for the ladder");
    expect(dispatched(r.dir)?.template).toBe("ladder");
    expect(dispatched(r.dir)?.route_ladder).toBeUndefined();
  });

  test("a prepared model takes the ladder out: the template's own class, even beside a step of another", async () => {
    // The step is on another class than the template's own.
    const other = COMMANDER_TOML(
      "ladder",
      'routes = ["opencode:omniroute/qwen3-coder"]',
    );
    const r = await cli(
      [],
      {
        agent: "ladder",
        prepared: {
          by: "captain",
          at: "2026-01-01T00:00:00.000Z",
          model: "opus",
          targets: [],
          read: [],
          try: ["look at it"],
        },
      },
      { ladder: other },
    );
    expect(r.errText).not.toContain("model_not_allowed");
    expect(r.code).toBe(0);
    expect(r.argv?.join(" ")).toContain("--model opus");
    expect(r.brief).toContain(
      "claude-code, opus; the Task was prepared with model opus",
    );
    expect(dispatched(r.dir)?.template).toBe("ladder");
    expect(dispatched(r.dir)?.route_ladder).toBeUndefined();
  });

  test("a step whose class is signed out waits with the reason", async () => {
    mkdirSync(join(fleetHome, "director"), { recursive: true });
    const book = join(fleetHome, "director", "logins.json");
    const signedOut = {
      "claude-code": { signedIn: false, detail: "no login", at: "" },
    };
    writeFileSync(
      book,
      JSON.stringify({
        machines: { mac: signedOut, pc: signedOut, rog: signedOut },
      }),
    );
    try {
      const r = await run();
      expect(r.code).toBe(1);
      expect(r.errText).toContain("route_waits");
      expect(r.errText).toContain("claude-code is signed out");
      expectNothingCreated(r);
    } finally {
      rmSync(book);
    }
  });

  test("a template with no routes starts as before and records no ladder", async () => {
    const r = await cli(["--agent", "alpha"]);
    expect(r.code).toBe(0);
    expect(r.argv?.join(" ")).toContain("--model sonnet");
    expect(r.brief).toContain("2. provider and model: claude-code, sonnet\\n");
    expect(dispatched(r.dir)?.template).toBe("alpha");
    expect(dispatched(r.dir)?.route_ladder).toBeUndefined();
    expect(
      findItem(requirePlan(r.dir, { home: base }), TASK).detail?.route_run,
    ).toBeUndefined();
  });
});
