// Plan task P28.SS2.SH1.T1: every orchestrator level starts from a six-field template. The
// built-in library has one for each level from Orchestrator to Captain, with the models and
// efforts of spec section 2 (.scratch/orchestration-layers/spec.md); the template check refuses
// one that allows Edit or Write; a start loads the level's template (the project's copy wins),
// launches with its class, model, effort and tools, and puts the "How you are built" block in
// the brief; `--class` and `--model` change one run only. Everything runs against a scripted
// core and throwaway repositories. The same command on macOS and Windows:
// bun test test/level-template.test.ts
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
import type { ShipClass } from "../src/adapters.ts";
import { startAdmiral } from "../src/admiral.ts";
import { runAdmiralCommand } from "../src/admiral-cli.ts";
import {
  builtinTemplates,
  EDIT_TOOLS,
  ORCHESTRATOR_RANKS,
  runTemplateCommand,
  TEMPLATE_RANKS,
  toAgentTemplate,
  validateTemplateTable,
} from "../src/agent-templates.ts";
import { startCaptain } from "../src/captain.ts";
import { runCaptainCommand } from "../src/captain-cli.ts";
import { CHAIN_RANKS } from "../src/chain.ts";
import { commission } from "../src/commission.ts";
import { claudeLimits } from "../src/harness-limits.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { prepareFirstMateFolder } from "../src/hq.ts";
import {
  builtBlockSection,
  LevelTemplateError,
  levelBuiltLines,
  levelLaunch,
  levelReportLines,
  loadLevelTemplate,
  TEMPLATE_LEVELS,
} from "../src/level-template.ts";
import {
  prepareOrchestratorFolder,
  startOrchestrator,
} from "../src/orchestrator.ts";
import { addItem } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import { parseToml, type TomlTable } from "../src/toml.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-level-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
// A home with no plugins: the templates' skills are "not on this machine", and nothing installs.
const OPTS = { home: base };
const LOAD = { home: base, install: false as const };

/** A stand-in for Claude Code that takes its limits the way the real class does. */
const CLAUDE: ShipClass = {
  name: "claude-code",
  description: "stand-in Claude Code",
  program: process.execPath,
  args: [join(import.meta.dir, "fixtures", "echo-commander.mjs")],
  modelFlag: "--model",
  cheapModel: "haiku",
  trustPrompts: [],
  limits: (l, ctx) => claudeLimits(l, ctx),
};
/** A second class, with no limits of its own, for `--class`. */
const CODEX: ShipClass = {
  ...CLAUDE,
  name: "codex",
  description: "stand-in Codex",
  limits: undefined,
};
const CLASSES = [CLAUDE, CODEX];

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repository with Planet P1, Space Station SS1 and a launched Ship `ship` of two Tasks. */
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Checkout" }, OPTS);
  await addItem(
    dir,
    { level: "feature", id: "SS1", parent: "P1", title: "Cart" },
    OPTS,
  );
  await addItem(
    dir,
    { level: "sprint", id: "ship", parent: "SS1", title: "Totals" },
    OPTS,
  );
  for (const i of [1, 2])
    await addItem(
      dir,
      { level: "task", id: `ship-t${i}`, parent: "ship", title: `task ${i}` },
      OPTS,
    );
  await launchShip(dir, "ship", OPTS);
  return dir;
}

/** The project's own copy of a built-in template, with some lines changed. */
function projectCopy(
  repo: string,
  slug: string,
  change: (text: string) => string,
): string {
  const text = builtinTemplates().find((t) => t.slug === slug)?.text;
  if (text === undefined) throw new Error(`no built-in template ${slug}`);
  const dir = join(repo, ".fleet", "agents");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${slug}.toml`);
  writeFileSync(file, change(text));
  return file;
}

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: {},
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

/** A scripted core: `terminal.run` makes an idle terminal and every call is kept. */
function fakeCore() {
  const terminals = new Map<string, Terminal>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let next = 1;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.get":
          return terminals.get(params.terminal) as Terminal;
        case "terminal.list":
          return {
            terminals: [...terminals.values()].filter((t) =>
              Object.entries(params?.labels ?? {}).every(
                ([k, v]) => t.labels[k] === v,
              ),
            ),
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run": {
          const t = term({
            address: `t${next++}`,
            name: params.name,
            cwd: params.cwd,
            labels: params.labels,
            status: { state: "idle" } as Terminal["status"],
          });
          terminals.set(t.address, t);
          return t;
        }
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
  const run = () =>
    calls.find((c) => c.method === "terminal.run")?.params as {
      argv: string[];
    };
  const sent = () =>
    calls.find((c) => c.method === "terminal.send")?.params.text as string;
  return { client, calls, run, sent };
}

const deps = {
  home: base,
  ledger: { home: base, mirrorDir: null },
  sleep: async () => {},
  now: (() => 0) as () => number,
};

async function cli(
  run: (
    args: string[],
    o: { out: (l: string) => void; err: (l: string) => void },
  ) => Promise<number>,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the built-in library has a template for every orchestrator level", () => {
  const byslug = new Map(builtinTemplates().map((t) => [t.slug, t]));

  test("Orchestrator, First Mate of a machine, Admiral, Commodore and Captain, each of its own rank", () => {
    expect([...TEMPLATE_LEVELS]).toEqual([
      "orchestrator",
      "machine",
      "admiral",
      "commodore",
      "captain",
    ]);
    for (const level of TEMPLATE_LEVELS) {
      const t = byslug.get(level);
      expect(t).toBeDefined();
      const table = t?.table as TomlTable;
      expect(validateTemplateTable(table, level)).toEqual([]);
      expect(table.rank).toBe(level);
      // The ranks are those of the chain (ticket 01, src/chain.ts).
      expect(CHAIN_RANKS as readonly string[]).toContain(level);
      expect(TEMPLATE_RANKS as readonly string[]).toContain(level);
    }
  });

  test("Opus and high effort for levels 1 to 4, Sonnet and medium for 5 and 6 (spec section 2)", () => {
    const of = (slug: string) => {
      const t = toAgentTemplate(byslug.get(slug) as never);
      return `${t.class} ${t.model} ${t.effort}`;
    };
    expect(of("orchestrator")).toBe("claude-code opus high");
    expect(of("machine")).toBe("claude-code opus high");
    expect(of("admiral")).toBe("claude-code opus high");
    expect(of("commodore")).toBe("claude-code sonnet medium");
    expect(of("captain")).toBe("claude-code sonnet medium");
  });

  test("each has the six fields and none allows a tool that edits files", () => {
    for (const level of TEMPLATE_LEVELS) {
      const t = toAgentTemplate(byslug.get(level) as never);
      expect(t.role).toContain("{task}");
      expect(t.role).toContain("edits no code");
      expect(t.skills.length).toBeGreaterThan(0);
      expect(t.done.steps).not.toBe("");
      for (const entry of t.tools.allow)
        expect(EDIT_TOOLS).not.toContain(entry.split("(")[0]);
      // An orchestrator talks to the fleet through fleetctl.
      expect(t.tools.allow.some((e) => e.startsWith("Bash"))).toBe(true);
    }
  });

  test("fleetctl agent template list shows one for every level, and show commodore its six fields", async () => {
    const list = await cli(runTemplateCommand, [
      "list",
      "--root",
      join(base, "no-such-repo"),
    ]);
    expect(list.code).toBe(0);
    for (const [slug, model, effort] of [
      ["orchestrator", "opus", "high"],
      ["machine", "opus", "high"],
      ["admiral", "opus", "high"],
      ["commodore", "sonnet", "medium"],
      ["captain", "sonnet", "medium"],
    ])
      expect(list.out).toMatch(
        new RegExp(
          `${slug}\\s+${slug}\\s+claude-code\\s+${model}\\s+${effort}\\s+built-in`,
        ),
      );
    const show = await cli(runTemplateCommand, [
      "show",
      "commodore",
      "--root",
      join(base, "no-such-repo"),
    ]);
    expect(show.code).toBe(0);
    for (const line of [
      'rank = "commodore"',
      "role = ",
      'class = "claude-code"',
      'model = "sonnet"',
      'effort = "medium"',
      "skills = [",
      "[tools]",
      "[done]",
    ])
      expect(show.out).toContain(line);
    expect(show.out).not.toMatch(/"(Edit|Write|MultiEdit|NotebookEdit)"/);
  });
});

describe("the template check refuses an orchestrator-level template that edits files", () => {
  const table = (slug: string): TomlTable =>
    parseToml(
      builtinTemplates().find((t) => t.slug === slug)?.text as string,
    ) as TomlTable;

  test("Edit, Write, MultiEdit and NotebookEdit are refused at every orchestrator rank, by name", () => {
    for (const rank of ORCHESTRATOR_RANKS)
      for (const tool of EDIT_TOOLS) {
        const g = table("captain");
        g.rank = rank;
        (g.tools as TomlTable).allow = ["Read", tool];
        const p = validateTemplateTable(g, "captain").join("\n");
        expect(p).toContain(
          `orchestrator-level template (rank ${rank}) allows ${tool}`,
        );
        expect(p).toContain("an orchestrator edits no code");
      }
  });

  test("a Commander or Fighter template may still allow Edit and Write", () => {
    for (const slug of ["builder", "data-entry"])
      expect(validateTemplateTable(table(slug), slug)).toEqual([]);
    const g = table("captain");
    g.rank = "commander";
    (g.tools as TomlTable).allow = ["Read", "Edit", "Write"];
    expect(validateTemplateTable(g, "captain")).toEqual([]);
  });

  test("fleetctl agent template check refuses the project's commodore copy that allows Edit", async () => {
    const root = join(base, "check-repo");
    projectCopy(root, "commodore", (t) =>
      t.replace('allow = ["Read",', 'allow = ["Edit", "Read",'),
    );
    const r = await cli(runTemplateCommand, [
      "check",
      "commodore",
      "--root",
      root,
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      "orchestrator-level template (rank commodore) allows Edit",
    );
    expect(r.out).not.toContain("template ok: commodore");
  });
});

describe("a level's template for one run", () => {
  test("the project's copy wins over the built-in one", async () => {
    const repo = join(base, "copy-repo");
    expect(loadLevelTemplate("captain", { ...LOAD }).template.effort).toBe(
      "medium",
    );
    projectCopy(repo, "captain", (t) =>
      t
        .replace('effort = "medium"', 'effort = "low"')
        .replace('model = "sonnet"', 'model = "haiku"'),
    );
    const b = loadLevelTemplate("captain", { ...LOAD, repoRoot: repo });
    expect(b.template.effort).toBe("low");
    expect(b.model).toBe("haiku");
    expect(b.className).toBe("claude-code");
  });

  test("--class and --model change one run only, as dispatch does; the template stays as it is", () => {
    const repo = join(base, "flags-repo");
    const file = projectCopy(repo, "admiral", (t) => t);
    const before = readFileSync(file, "utf8");
    const withModel = loadLevelTemplate("admiral", {
      ...LOAD,
      repoRoot: repo,
      model: "sonnet",
      classes: CLASSES,
    });
    expect(withModel.model).toBe("sonnet");
    expect(withModel.className).toBe("claude-code");
    expect(withModel.template.model).toBe("opus");
    // Another class picks its own model unless one is named.
    const withClass = loadLevelTemplate("admiral", {
      ...LOAD,
      repoRoot: repo,
      class: "codex",
      classes: CLASSES,
    });
    expect(withClass.className).toBe("codex");
    expect(withClass.model).toBeUndefined();
    // The next run, with no flag, is the template's own again.
    const plain = loadLevelTemplate("admiral", { ...LOAD, repoRoot: repo });
    expect(`${plain.className} ${plain.model}`).toBe("claude-code opus");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("a model its class does not have, a template of another rank and a template that edits are refused", () => {
    const bad = (f: () => unknown): LevelTemplateError => {
      try {
        f();
      } catch (e) {
        if (e instanceof LevelTemplateError) return e;
        throw e;
      }
      throw new Error("not refused");
    };
    const m = bad(() =>
      loadLevelTemplate("captain", { ...LOAD, model: "gpt-9" }),
    );
    expect(m.kind).toBe("model_not_allowed");
    expect(m.message).toContain("--model gpt-9");

    const repo = join(base, "rank-repo");
    projectCopy(repo, "captain", (t) =>
      t.replace('rank = "captain"', 'rank = "commander"'),
    );
    const r = bad(() =>
      loadLevelTemplate("captain", { ...LOAD, repoRoot: repo }),
    );
    expect(r.kind).toBe("wrong_rank");
    expect(r.message).toContain("has rank commander");

    const repo2 = join(base, "edit-repo");
    projectCopy(repo2, "captain", (t) =>
      t.replace('allow = ["Read",', 'allow = ["Write", "Read",'),
    );
    const e = bad(() =>
      loadLevelTemplate("captain", { ...LOAD, repoRoot: repo2 }),
    );
    expect(e.kind).toBe("bad_template");
    expect(e.message).toContain("allows Write");
    expect(e.message).toContain("fleetctl agent template check captain");
  });

  test("the older first-mate rank still starts the First Mate of a machine", () => {
    const repo = join(base, "mate-repo");
    projectCopy(repo, "machine", (t) =>
      t.replace('rank = "machine"', 'rank = "first-mate"'),
    );
    expect(
      loadLevelTemplate("machine", { ...LOAD, repoRoot: repo }).template.rank,
    ).toBe("first-mate");
  });

  test('the "How you are built" block names the template, the run\'s model and the effort', () => {
    const b = loadLevelTemplate("commodore", { ...LOAD });
    const lines = levelBuiltLines(b, "SS1 Cart");
    expect(lines[0]).toBe("How you are built");
    expect(lines[1]).toBe("  template: commodore");
    expect(lines[2]).toContain("1. rank and role: commodore.");
    expect(lines[2]).toContain("the feature agent of SS1 Cart");
    expect(lines[3]).toBe("  2. provider and model: claude-code, sonnet");
    expect(lines[4]).toBe("  3. effort: medium");
    expect(lines[5]).toContain("4. skills: mattpocock-skills:domain-modeling");
    // A skill this machine lacks is said, not hidden.
    expect(lines[5]).toContain("not on this machine, so you start without");
    expect(lines[6]).toContain(
      "5. tools and MCP: tools Read, Grep, Glob, Bash(fleetctl:*); MCP servers none",
    );
    expect(lines[7]).toContain("6. done means:");
    // `--model` for one run shows in the block.
    const opus = loadLevelTemplate("commodore", { ...LOAD, model: "opus" });
    expect(levelBuiltLines(opus, "SS1 Cart")[3]).toBe(
      "  2. provider and model: claude-code, opus",
    );
    // As a section of a Markdown contract.
    const md = builtBlockSection(lines);
    expect(md).toStartWith("## How you are built\n\n- template: commodore\n");
    expect(md).toContain("- 3. effort: medium\n");
  });

  // Review finding 1 (message 0003): `--tools` and `--strict-mcp-config` on `fleetctl hq` took
  // Agent, Skill, ToolSearch, AskUserQuestion, Monitor, Write and nearly every MCP server away
  // from the First Mate.
  test("the First Mate and the Orchestrator lose no built-in tool and no MCP server at launch", () => {
    for (const level of ["machine", "orchestrator"] as const) {
      const b = loadLevelTemplate(level, { ...LOAD });
      const l = levelLaunch(CLAUDE, b, { probe: () => null });
      const args = l.extraArgs;
      // The model and effort are the template's; its tool list is approved, nothing more.
      expect(l.model).toBe("opus");
      expect(args.slice(0, 2)).toEqual(["--effort", "high"]);
      expect(args).toContain(
        `--allowedTools=${b.template.tools.allow.join(",")}`,
      );
      expect(args).toHaveLength(3);
      // Nothing that removes a tool, a setting, a skill or an MCP server.
      for (const cut of [
        "--tools",
        "--disallowedTools",
        "--strict-mcp-config",
        "--mcp-config",
        "--no-chrome",
        "--chrome",
        "--setting-sources",
        "--settings",
        "--disable-slash-commands",
      ])
        expect(args.some((a) => a === cut || a.startsWith(`${cut}=`))).toBe(
          false,
        );
      expect(l.report.applied.join("\n")).toContain("the built-in tools stay");
      const block = levelBuiltLines(b, "x").join("\n");
      expect(block).toContain(
        "Your other built-in tools, your skills and your own MCP servers stay on.",
      );
      expect(block).not.toContain("are turned off");
    }
  });

  test("an Admiral, a Commodore and a Captain keep their built-in tools; only the tools that edit files are off", () => {
    for (const level of ["admiral", "commodore", "captain"] as const) {
      const b = loadLevelTemplate(level, { ...LOAD });
      const args = levelLaunch(CLAUDE, b, { probe: () => null }).extraArgs;
      expect(args.some((a) => a.startsWith("--tools"))).toBe(false);
      expect(args).toContain(
        "--disallowedTools=Edit,Write,MultiEdit,NotebookEdit",
      );
      expect(args).toContain("--strict-mcp-config");
      expect(levelBuiltLines(b, "x").join("\n")).toContain(
        "Your other built-in tools and your skills stay on; Edit, Write, MultiEdit, NotebookEdit are turned off.",
      );
    }
  });

  test("the launch carries the effort, the tools and the MCP servers, and keeps the user's own settings", () => {
    const b = loadLevelTemplate("captain", { ...LOAD });
    const l = levelLaunch(CLAUDE, b, { probe: () => null });
    expect(l.model).toBe("sonnet");
    const args = l.extraArgs.join(" ");
    expect(args).toContain("--effort medium");
    expect(args).not.toContain("--tools=");
    expect(args).toContain("--allowedTools=Read,Grep,Glob,Bash(fleetctl:*)");
    expect(args).toContain("--strict-mcp-config");
    // Its skills come from the user's plugins, so the launch is not a worker's strict one.
    expect(args).not.toContain("--setting-sources");
    expect(args).not.toContain("--disable-slash-commands");
    expect(l.report).toMatchObject({
      template: "captain",
      model: "sonnet",
      effort: "medium",
      notSupported: [],
    });
    expect(levelReportLines(l.report)[0]).toBe(
      "template captain: model sonnet, effort medium",
    );
    // A class that takes no limits says so and still starts.
    const c = levelLaunch(CODEX, b, { probe: () => null });
    expect(c.extraArgs).toEqual([]);
    expect(c.report.notSupported.join("\n")).toContain(
      "codex has no effort setting",
    );
    // A worker's launch is still the strict one: this rule is for orchestrator levels only.
    const worker = claudeLimits(
      { effort: "medium", tools: ["Read", "Edit"], mcp: [] },
      { readText: () => null },
    ).extraArgs.join(" ");
    expect(worker).toContain("--tools=Read,Edit");
    expect(worker).toContain("--setting-sources project,local");
  });
});

describe("each orchestrator's brief has the block naming its template", () => {
  test("a Captain: launched with its template's model, effort and tools, and its brief says so", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const build = loadLevelTemplate("captain", { ...LOAD, classes: CLASSES });
    const r = await startCaptain(
      core.client,
      { sprint: "ship", repo, shipClass: CLAUDE, model: build.model, build },
      deps,
    );
    expect(r.template).toMatchObject({
      template: "captain",
      model: "sonnet",
      effort: "medium",
    });
    const argv = core.run().argv.join(" ");
    expect(argv).toContain("--model sonnet");
    expect(argv).toContain("--effort medium");
    expect(argv).toContain("--allowedTools=Read,Grep,Glob,Bash(fleetctl:*)");
    const brief = core.sent();
    expect(brief).toContain("Captain's brief: ship");
    expect(brief).toContain("How you are built\n  template: captain\n");
    expect(brief).toContain("the sprint agent of ship Totals");
    expect(brief).toContain("2. provider and model: claude-code, sonnet");
    expect(brief).toContain("3. effort: medium");
    // The start says which skills it began without.
    expect(r.warnings.join("\n")).toContain(
      "template captain: started without",
    );
  });

  test("fleetctl captain start --model opus --headless changes that run only; captain brief shows the block", async () => {
    const repo = await sampleRepo();
    const captain = (args: string[]) =>
      cli(
        (a, io) =>
          runCaptainCommand(a, {
            ...io,
            home: base,
            classes: CLASSES,
            install: false,
            window: null,
          }),
        args,
      );
    const brief = await captain(["brief", "ship", "--repo", repo]);
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("How you are built\n  template: captain\n");
    expect(brief.out).toContain("2. provider and model: claude-code, sonnet");
    expect(brief.out).toContain("3. effort: medium");
    const opus = await captain([
      "brief",
      "ship",
      "--repo",
      repo,
      "--model",
      "opus",
    ]);
    expect(opus.out).toContain("2. provider and model: claude-code, opus");
    // The flag wrote nothing: the next brief is the template's own again.
    expect((await captain(["brief", "ship", "--repo", repo])).out).toBe(
      brief.out,
    );
    const bad = await captain([
      "brief",
      "ship",
      "--repo",
      repo,
      "--model",
      "x",
    ]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("model_not_allowed");
    // The project's copy wins.
    projectCopy(repo, "captain", (t) =>
      t.replace('effort = "medium"', 'effort = "low"'),
    );
    expect((await captain(["brief", "ship", "--repo", repo])).out).toContain(
      "3. effort: low",
    );
  });

  test("an Admiral: launched with its template, and admiral brief shows the block", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const build = loadLevelTemplate("admiral", { ...LOAD, classes: CLASSES });
    const r = await startAdmiral(
      core.client,
      { planet: "P1", repo, shipClass: CLAUDE, model: build.model, build },
      deps,
    );
    expect(r.template).toMatchObject({
      template: "admiral",
      model: "opus",
      effort: "high",
    });
    const argv = core.run().argv.join(" ");
    expect(argv).toContain("--model opus");
    expect(argv).toContain("--effort high");
    const brief = core.sent();
    expect(brief).toContain("Admiral's brief: P1");
    expect(brief).toContain("How you are built\n  template: admiral\n");
    expect(brief).toContain("the epic agent of P1 Checkout");
    expect(brief).toContain("2. provider and model: claude-code, opus");
    expect(brief).toContain("3. effort: high");

    const shown = await cli(
      (a, io) =>
        runAdmiralCommand(a, {
          ...io,
          home: base,
          classes: CLASSES,
          install: false,
        }),
      ["brief", "P1", "--repo", repo, "--model", "sonnet"],
    );
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("How you are built\n  template: admiral\n");
    expect(shown.out).toContain("2. provider and model: claude-code, sonnet");
  });

  test("the Orchestrator: its contract ends with the block, and it is launched with its template", async () => {
    const folder = join(base, "orchestrator");
    const core = fakeCore();
    const build = loadLevelTemplate("orchestrator", { ...LOAD });
    const r = await startOrchestrator(
      core.client,
      {
        shipClass: CLAUDE,
        model: build.model,
        folder,
        elsewhere: [],
        build,
      },
      { sleep: async () => {}, now: () => 0 },
    );
    expect(r.action).toBe("started");
    expect(r.template).toMatchObject({
      template: "orchestrator",
      model: "opus",
      effort: "high",
    });
    const argv = core.run().argv.join(" ");
    expect(argv).toContain("--model opus");
    expect(argv).toContain("--effort high");
    const contract = readFileSync(join(folder, "AGENTS.md"), "utf8");
    expect(contract).toContain("# The Orchestrator");
    expect(contract).toContain(
      "## How you are built\n\n- template: orchestrator\n",
    );
    expect(contract).toContain("- 2. provider and model: claude-code, opus");
    expect(contract).toContain("- 3. effort: high");
    expect(contract).toContain("deliverables for the whole mesh");
    // With no template given, the contract is as it was.
    const plain = join(base, "orchestrator-plain");
    prepareOrchestratorFolder(plain);
    expect(readFileSync(join(plain, "AGENTS.md"), "utf8")).not.toContain(
      "How you are built",
    );
  });

  test("the First Mate of a machine: its contract ends with the block, after the owner's orders", () => {
    const dir = join(base, "first-mate");
    const build = loadLevelTemplate("machine", { ...LOAD });
    expect(
      prepareFirstMateFolder(
        dir,
        undefined,
        ["Land at once."],
        levelBuiltLines(build, "this machine"),
      ),
    ).toBeUndefined();
    const contract = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(contract).toContain("## Owner's standing orders");
    expect(contract).toContain("- Land at once.");
    expect(contract).toContain("## How you are built\n\n- template: machine\n");
    expect(contract).toContain("the machine agent of this machine");
    expect(contract).toContain("- 2. provider and model: claude-code, opus");
    expect(contract).toContain("- 3. effort: high");
    expect(contract.indexOf("## How you are built")).toBeGreaterThan(
      contract.indexOf("## Owner's standing orders"),
    );
  });
});
