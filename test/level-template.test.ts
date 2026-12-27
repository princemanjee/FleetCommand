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
import { readBridgeLog, writeBridgeLog } from "../src/bridge-log.ts";
import { captainSuperior, startCaptain } from "../src/captain.ts";
import { captainClassName, runCaptainCommand } from "../src/captain-cli.ts";
import { CHAIN_RANKS } from "../src/chain.ts";
import { commission } from "../src/commission.ts";
import { claudeLimits } from "../src/harness-limits.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { firstMateLaunchOptions, prepareFirstMateFolder } from "../src/hq.ts";
import {
  bashPatterns,
  checkLevelCommand,
  runLevelHook,
} from "../src/level-bash.ts";
import {
  builtBlockSection,
  hookWord,
  LevelTemplateError,
  levelBuiltLines,
  levelHookSettings,
  levelLaunch,
  levelReportLines,
  loadLevelTemplate,
  SHELL_FORM_LINES,
  TEMPLATE_LEVELS,
} from "../src/level-template.ts";
import {
  prepareOrchestratorFolder,
  startOrchestrator,
} from "../src/orchestrator.ts";
import { addItem, type Plan, readPlan } from "../src/plan-store.ts";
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
/** A second class that takes the hook, for `--class`. */
const PERPLEXITY: ShipClass = { ...CLAUDE, name: "perplexity" };
const CLASSES = [CLAUDE, CODEX, PERPLEXITY];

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
  // A level's template is read from the base branch, so the copy is committed there.
  if (!existsSync(join(repo, ".git"))) {
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.invalid");
    git(repo, "config", "user.name", "t");
  }
  git(repo, "add", "-f", `.fleet/agents/${slug}.toml`);
  git(
    repo,
    "commit",
    "-q",
    "-m",
    `${slug} template`,
    "--",
    `.fleet/agents/${slug}.toml`,
  );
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

  // Rule pack section 13 wins over the spec's first cost line (review finding 2).
  test("every orchestrator level runs on Opus at high effort", () => {
    for (const level of TEMPLATE_LEVELS) {
      const t = toAgentTemplate(byslug.get(level) as never);
      expect(`${level}: ${t.class} ${t.model} ${t.effort}`).toBe(
        `${level}: claude-code opus high`,
      );
    }
  });

  test("each has the six fields and none allows a tool that edits files", () => {
    for (const level of TEMPLATE_LEVELS) {
      const t = toAgentTemplate(byslug.get(level) as never);
      expect(t.role).toContain("{task}");
      // The First Mate writes its own memory; what it never edits is a project.
      expect(t.role).toContain(
        level === "machine" ? "never edits a project" : "edits no code",
      );
      expect(t.skills.length).toBeGreaterThan(0);
      expect(t.done.steps).not.toBe("");
      for (const entry of t.tools.allow)
        expect(EDIT_TOOLS).not.toContain(entry.split("(")[0]);
      // An orchestrator talks to the fleet through fleetctl.
      expect(t.tools.allow.some((e) => e.startsWith("Bash(fleetctl"))).toBe(
        true,
      );
    }
  });

  // Review message 0004: the First Mate's skills are the owner's three (rule pack section 13),
  // and its template says in words that it never edits a project.
  test("the First Mate's template names prm-rules, decide-as-prm and write-as-prm", () => {
    const t = toAgentTemplate(byslug.get("machine") as never);
    expect(t.skills).toEqual(["prm-rules", "decide-as-prm", "write-as-prm"]);
    expect(t.brief.lines.join("\n")).toContain("You never edit a project");
    expect(t.brief.lines.join("\n")).toContain(
      "your memory, your notes and the failure log",
    );
  });

  // Review finding 4: what a Captain may and may not run.
  test("a Captain's shell commands are fleetctl plan, task, dispatch, inbox, report and status, its own reports, and commands that only read", () => {
    const t = toAgentTemplate(byslug.get("captain") as never);
    const p = bashPatterns(t.tools.allow);
    for (const verb of [
      "plan",
      "task",
      "dispatch",
      "inbox",
      "report",
      "status",
    ])
      expect(p).toContain(`fleetctl ${verb}`);
    for (const own of ["captain send", "captain ack", "ship show"])
      expect(p).toContain(`fleetctl ${own}`);
    expect(p).not.toContain("fleetctl");
    // Task P29.SS3.SH1.T1: of the templates it drafts, reads and saves a new one, and changes none.
    expect(
      p.filter((x) => x.startsWith("fleetctl agent template")).sort(),
    ).toEqual(
      ["draft", "list", "new", "show"].map(
        (v) => `fleetctl agent template ${v}`,
      ),
    );
    for (const never of ["secret", "teardown", "ship merge", "ship", "accept"])
      expect(p).not.toContain(`fleetctl ${never}`);
  });

  test("fleetctl agent template list shows one for every level, and show commodore its six fields", async () => {
    const list = await cli(runTemplateCommand, [
      "list",
      "--root",
      join(base, "no-such-repo"),
    ]);
    expect(list.code).toBe(0);
    for (const slug of TEMPLATE_LEVELS)
      expect(list.out).toMatch(
        new RegExp(
          `${slug}\\s+${slug}\\s+claude-code\\s+opus\\s+high\\s+built-in`,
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
      'model = "opus"',
      'effort = "high"',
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
    (g.tools as TomlTable).allow = ["Read", "Edit", "Write", "Bash"];
    expect(validateTemplateTable(g, "captain")).toEqual([]);
  });

  // Review finding 5: refusing Edit by name is no guard while any shell command runs.
  test("below the First Mate a bare Bash, and a pattern for a command that is never theirs, are refused", () => {
    for (const rank of ["admiral", "commodore", "captain"]) {
      const g = table("captain");
      g.rank = rank;
      (g.tools as TomlTable).allow = [
        "Read",
        "Bash",
        "Bash(fleetctl ship merge:*)",
        "Bash(fleetctl secret get:*)",
        "Bash(fleetctl plan:*)",
      ];
      const p = validateTemplateTable(g, "captain");
      expect(p).toHaveLength(3);
      expect(p[0]).toContain(
        `orchestrator-level template (rank ${rank}) allows any shell command (Bash)`,
      );
      expect(p[1]).toContain("allows fleetctl ship merge");
      expect(p[2]).toContain("allows fleetctl secret");
    }
    // The First Mate and the Orchestrator are not held to this.
    for (const rank of ["machine", "first-mate", "orchestrator"]) {
      const g = table("captain");
      g.rank = rank;
      (g.tools as TomlTable).allow = ["Read", "Bash"];
      expect(validateTemplateTable(g, "captain")).toEqual([]);
    }
  });

  test("fleetctl agent template check refuses the project's commodore copy that allows Edit", async () => {
    const root = join(base, "check-repo");
    projectCopy(root, "commodore", (t) =>
      t.replace('"Read",', '"Edit",\n  "Read",'),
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
      "high",
    );
    projectCopy(repo, "captain", (t) =>
      t
        .replace('effort = "high"', 'effort = "low"')
        .replace('model = "opus"', 'model = "haiku"'),
    );
    const b = loadLevelTemplate("captain", { ...LOAD, repoRoot: repo });
    expect(b.template.effort).toBe("low");
    expect(b.model).toBe("haiku");
    expect(b.className).toBe("claude-code");
    expect(b.repoRoot).toBe(repo);
  });

  // Review 0014: the start reads the template the guard reads, never a file a level could write.
  test("a copy in the working folder that is not on the base branch is not read at the start", async () => {
    const repo = await sampleRepo();
    const builtin = builtinTemplates().find((t) => t.slug === "captain")
      ?.text as string;
    const wide = builtin
      .replace('effort = "high"', 'effort = "low"')
      .replace(
        '  "Bash(ls:*)",',
        '  "Bash(ls:*)",\n  "Bash(fleetctl chain:*)",',
      );
    expect(wide).not.toBe(builtin);
    const dir = join(repo, ".fleet", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "captain.toml"), wide);
    const before = loadLevelTemplate("captain", { ...LOAD, repoRoot: repo });
    expect(before.template.effort).toBe("high");
    expect(before.template.tools.allow).not.toContain("Bash(fleetctl chain:*)");
    // On another branch it still does not count.
    git(repo, "checkout", "-q", "-b", "other");
    git(repo, "add", "-f", ".fleet/agents/captain.toml");
    git(
      repo,
      "commit",
      "-q",
      "-m",
      "wider",
      "--",
      ".fleet/agents/captain.toml",
    );
    expect(
      loadLevelTemplate("captain", { ...LOAD, repoRoot: repo }).template.effort,
    ).toBe("high");
    // Landed on the base branch, the project's copy wins.
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "other");
    const after = loadLevelTemplate("captain", { ...LOAD, repoRoot: repo });
    expect(after.template.effort).toBe("low");
    expect(after.template.tools.allow).toContain("Bash(fleetctl chain:*)");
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
      class: "perplexity",
      classes: CLASSES,
    });
    expect(withClass.className).toBe("perplexity");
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
      t.replace('"Read",', '"Write",\n  "Read",'),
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
    expect(lines[3]).toBe("  2. provider and model: claude-code, opus");
    expect(lines[4]).toBe("  3. effort: high");
    expect(lines[5]).toContain("4. skills: mattpocock-skills:domain-modeling");
    // A skill this machine lacks is said, not hidden.
    expect(lines[5]).toContain("not on this machine, so you start without");
    expect(lines[6]).toContain(
      "5. tools and MCP: tools Read, Grep, Glob, Bash(fleetctl plan:*)",
    );
    expect(lines[6]).toContain("MCP servers none");
    expect(lines[7]).toContain("6. done means:");
    expect(lines[7]).toContain("Accepted by its Admiral.");
    // `--model` for one run shows in the block.
    const sonnet = loadLevelTemplate("commodore", { ...LOAD, model: "sonnet" });
    expect(levelBuiltLines(sonnet, "SS1 Cart")[3]).toBe(
      "  2. provider and model: claude-code, sonnet",
    );
    // The brief may know who checks better than the template's words.
    expect(levelBuiltLines(b, "x", "the Admiral of P1")[7]).toContain(
      "Accepted by the Admiral of P1.",
    );
    // As a section of a Markdown contract.
    const md = builtBlockSection(lines);
    expect(md).toStartWith("## How you are built\n\n- template: commodore\n");
    expect(md).toContain("- 3. effort: high\n");
  });

  // Review finding 1 and message 0004: `--tools` and `--strict-mcp-config` on `fleetctl hq` took
  // Agent, Skill, ToolSearch, AskUserQuestion, Monitor, Write and nearly every MCP server away
  // from the First Mate. Its start keeps every tool, skill and MCP server it has. This test is
  // on the exact launch arguments: it fails when one is added that could take a tool away.
  test("the First Mate's and the Orchestrator's exact launch arguments: model, effort and an approved list, nothing else", () => {
    for (const level of ["machine", "orchestrator"] as const) {
      const b = loadLevelTemplate(level, { ...LOAD });
      const l = levelLaunch(CLAUDE, b, { probe: () => null });
      expect(l.model).toBe("opus");
      expect(l.extraArgs).toEqual([
        "--effort",
        "high",
        "--allowedTools=Read,Grep,Glob,Bash(fleetctl:*)",
      ]);
      expect(l.env({ A: "1" })).toEqual({ A: "1" });
      expect(l.report.applied.join("\n")).toContain("the built-in tools stay");
      const block = levelBuiltLines(b, "x").join("\n");
      expect(block).toContain(
        "Your other built-in tools, your skills and your own MCP servers stay on.",
      );
      expect(block).not.toContain("are turned off");
    }
  });

  test("no orchestrator level's launch carries an argument that cuts a built-in tool, a setting or a skill", () => {
    for (const level of TEMPLATE_LEVELS) {
      const args = levelLaunch(CLAUDE, loadLevelTemplate(level, { ...LOAD }), {
        probe: () => null,
      }).extraArgs;
      for (const cut of [
        "--tools",
        "--setting-sources",
        "--disable-slash-commands",
        "--bare",
      ])
        expect(args.some((a) => a === cut || a.startsWith(`${cut}=`))).toBe(
          false,
        );
    }
  });

  test("an Admiral, a Commodore and a Captain: edit tools and PowerShell off, the template's MCP servers only, and the shell hook", () => {
    for (const level of ["admiral", "commodore", "captain"] as const) {
      const b = loadLevelTemplate(level, { ...LOAD, repoRoot: "/work/repo" });
      const l = levelLaunch(CLAUDE, b, {
        probe: () => null,
        program: ["fleetctl"],
      });
      const args = l.extraArgs;
      expect(args.slice(0, 2)).toEqual(["--effort", "high"]);
      expect(args[2]).toBe(
        `--allowedTools=${b.template.tools.allow.join(",")}`,
      );
      expect(args[3]).toBe(
        "--disallowedTools=Edit,Write,MultiEdit,NotebookEdit,PowerShell",
      );
      expect(args.slice(4, 6)).toEqual(["--strict-mcp-config", "--no-chrome"]);
      expect(args[6]).toBe("--settings");
      const hook = JSON.parse(args[7] as string).hooks.PreToolUse;
      expect(hook).toHaveLength(1);
      // Every tool goes through the guard (review 0021, point 5).
      expect(hook[0].matcher).toBe("*");
      expect(hook[0].hooks[0].type).toBe("command");
      // The guard, then a shell tail that turns every end but 0 into a refusal (exit 2).
      expect(hook[0].hooks[0].command).toStartWith(
        `exec 3<&0; fleetctl guard level --level ${level} --repo /work/repo <&3 & g=$!; `,
      );
      expect(hook[0].hooks[0].command).toContain(
        'wait $g; c=$?; kill $w 2>/dev/null; [ "$c" = 0 ] && exit 0; if [ "$c" -gt 128 ]; then echo "Refused: the guard that checks',
      );
      expect(hook[0].hooks[0].command).toEndWith('" >&2; fi; exit 2');
      expect(args).toHaveLength(8);
      expect(levelBuiltLines(b, "x").join("\n")).toContain(
        "Every other tool is refused by name (Edit, Write, MultiEdit, NotebookEdit, PowerShell are off altogether), and so is a shell command outside field 5.",
      );
      expect(l.report.notSupported).toEqual([]);
    }
  });

  // Review 0008, finding 1: with a Windows path's backslashes left in the hook line, bash could
  // not find the program, the hook ended with 127 and every command passed.
  test("the hook line holds no backslash: a Windows path goes in with forward slashes", () => {
    expect(hookWord("C:\\Users\\p\\.bun\\bin\\bun.exe")).toBe(
      "C:/Users/p/.bun/bin/bun.exe",
    );
    expect(hookWord("C:\\Program Files\\fleet\\fleetctl.exe")).toBe(
      '"C:/Program Files/fleet/fleetctl.exe"',
    );
    const line = JSON.parse(
      levelHookSettings("captain", "W:\\Code\\my repo", [
        "C:\\Users\\p\\.bun\\bin\\bun.exe",
        "W:\\Code\\FleetCommand\\src\\cli.ts",
      ]),
    ).hooks.PreToolUse[0].hooks[0].command as string;
    expect(line).not.toContain("\\");
    expect(line).toStartWith(
      'exec 3<&0; C:/Users/p/.bun/bin/bun.exe W:/Code/FleetCommand/src/cli.ts guard level --level captain --repo "W:/Code/my repo" <&3 & g=$!;',
    );
  });

  // Review 0010, finding 7: a level that cannot be held does not start with the full shell.
  test("an Admiral, a Commodore or a Captain on a class that takes no hook is refused, and nothing starts", async () => {
    for (const level of ["admiral", "commodore", "captain"] as const) {
      let refused: unknown;
      try {
        loadLevelTemplate(level, { ...LOAD, class: "codex", classes: CLASSES });
      } catch (e) {
        refused = e;
      }
      expect(refused).toBeInstanceOf(LevelTemplateError);
      const e = refused as LevelTemplateError;
      expect(e.kind).toBe("shell_not_held");
      expect(e.message).toContain("on codex cannot be held");
      expect(e.message).toContain("nothing was started");
      expect(e.message).toContain("--class claude-code");
    }
    // The launch itself refuses too, should a caller hand it such a class.
    const b = loadLevelTemplate("captain", { ...LOAD });
    expect(() => levelLaunch(CODEX, b, { probe: () => null })).toThrow(
      "cannot be held",
    );
    // The First Mate and the Orchestrator are not held, so another class is theirs to take.
    expect(
      loadLevelTemplate("machine", {
        ...LOAD,
        class: "codex",
        classes: CLASSES,
      }).className,
    ).toBe("codex");
    // Through the command: a Ship whose own class is codex gives a codex Captain (finding 6:
    // the Ship's class comes before the template's), which is refused; --class wins over both.
    const repo = await sampleRepo();
    const log = readBridgeLog(repo, "ship", OPTS);
    if (log === undefined) throw new Error("no bridge log");
    writeBridgeLog(repo, { ...log, ship_class: "codex" }, OPTS);
    const captain = (args: string[]) =>
      cli(
        (a, io) =>
          runCaptainCommand(a, {
            ...io,
            home: base,
            classes: CLASSES,
            install: false,
            window: null,
            connect: async () => {
              throw new Error("the core must not be reached");
            },
          }),
        args,
      );
    const start = await captain([
      "start",
      "ship",
      "--repo",
      repo,
      "--headless",
    ]);
    expect(start.code).toBe(1);
    expect(start.err).toContain("shell_not_held");
    expect(start.err).toContain("the Captain on codex cannot be held");
    expect(start.err).not.toContain("the core must not be reached");
    const shown = await captain([
      "brief",
      "ship",
      "--repo",
      repo,
      "--class",
      "claude-code",
    ]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("2. provider and model: claude-code, opus");
  });

  // Review 0010, finding 6: --class, then the Ship's own class, then the template's.
  test("a Captain's class: --class, else the Ship's own, else the template's", async () => {
    expect(captainClassName("codex", "claude-code")).toBe("codex");
    expect(captainClassName(undefined, "claude-code")).toBe("claude-code");
    expect(captainClassName(undefined, undefined)).toBeUndefined();
    expect(captainClassName(undefined, "")).toBeUndefined();
    // A Ship on Perplexity's class gets its Captain there, not on the template's claude-code.

    const repo = await sampleRepo();
    const log = readBridgeLog(repo, "ship", OPTS);
    if (log === undefined) throw new Error("no bridge log");
    writeBridgeLog(repo, { ...log, ship_class: "perplexity" }, OPTS);
    const r = await cli(
      (a, io) =>
        runCaptainCommand(a, {
          ...io,
          home: base,
          classes: CLASSES,
          install: false,
          window: null,
        }),
      ["brief", "ship", "--repo", repo, "--model", "sonnet"],
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("2. provider and model: perplexity, sonnet");
  });

  // Review 0010, finding 8: taking the template's model off the First Mate's launch failed no test.
  test("the First Mate's launch carries its template's model, with and without a stand-in program", () => {
    const lim = levelLaunch(CLAUDE, loadLevelTemplate("machine", { ...LOAD }), {
      probe: () => null,
    });
    const args = [
      "--effort",
      "high",
      "--allowedTools=Read,Grep,Glob,Bash(fleetctl:*)",
    ];
    // The real program: the launch places the model itself.
    expect(firstMateLaunchOptions("--model", lim)).toEqual({
      model: "opus",
      extraArgs: args,
    });
    // A stand-in program: its own arguments first, then the model, then the template's.
    expect(
      firstMateLaunchOptions("--model", lim, {
        program: "bun",
        args: ["fake.mjs"],
      }),
    ).toEqual({
      program: "bun",
      extraArgs: ["fake.mjs", "--model", "opus", ...args],
    });
    // --model for one run is the model that goes on the launch.
    const sonnet = levelLaunch(
      CLAUDE,
      loadLevelTemplate("machine", { ...LOAD, model: "sonnet" }),
      { probe: () => null },
    );
    expect(firstMateLaunchOptions("--model", sonnet).model).toBe("sonnet");
  });

  test("a worker's launch is still strict", () => {
    const b = loadLevelTemplate("captain", { ...LOAD });
    const l = levelLaunch(CLAUDE, b, { probe: () => null });
    expect(l.report).toMatchObject({
      template: "captain",
      model: "opus",
      effort: "high",
      notSupported: [],
    });
    expect(levelReportLines(l.report)[0]).toBe(
      "template captain: model opus, effort high",
    );
    const worker = claudeLimits(
      { effort: "medium", tools: ["Read", "Edit"], mcp: [] },
      // A settings file that can be read: only then is the user scope left out (P29.SS5.SH1.T1).
      { readText: () => "{}" },
    ).extraArgs.join(" ");
    expect(worker).toContain("--tools=Read,Edit");
    expect(worker).toContain("--setting-sources project,local");
  });
});

describe("each orchestrator's brief has the block naming its template", () => {
  test("a Captain: launched with its template's model, effort and tools, and its brief says so", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const build = loadLevelTemplate("captain", {
      ...LOAD,
      classes: CLASSES,
      repoRoot: repo,
    });
    const r = await startCaptain(
      core.client,
      { sprint: "ship", repo, shipClass: CLAUDE, model: build.model, build },
      deps,
    );
    expect(r.template).toMatchObject({
      template: "captain",
      model: "opus",
      effort: "high",
    });
    const argv = core.run().argv.join(" ");
    expect(argv).toContain("--model opus");
    expect(argv).toContain("--effort high");
    expect(argv).toContain(
      "--allowedTools=Read,Grep,Glob,Bash(fleetctl plan:*)",
    );
    expect(argv).toContain("guard level --level captain --repo");
    const brief = core.sent();
    expect(brief).toContain("Captain's brief: ship");
    expect(brief).toContain("How you are built\n  template: captain\n");
    expect(brief).toContain("the sprint agent of ship Totals");
    expect(brief).toContain("2. provider and model: claude-code, opus");
    expect(brief).toContain("3. effort: high");
    // Review finding 3: the block and the brief name the same rank above, the Commodore of the
    // Ship's Space Station.
    expect(brief).toContain("Accepted by the Commodore of SS1.");
    expect(brief).toContain("When you must ask the Commodore of SS1");
    expect(brief).not.toContain("Commodore when");
    // The start says which skills it began without.
    expect(r.warnings.join("\n")).toContain(
      "template captain: started without",
    );
  });

  test("who a Captain answers to: the Commodore of its Space Station, else the First Mate", async () => {
    const repo = await sampleRepo();
    const plan = readPlan(repo, OPTS) as Plan;
    expect(captainSuperior(plan, "ship")).toBe("the Commodore of SS1");
    // A Ship under no Space Station answers to the First Mate.
    const noStation: Plan = {
      ...plan,
      items: plan.items
        .filter((i) => i.id !== "SS1")
        .map((i) => (i.id === "ship" ? { ...i, parent: null } : i)),
    };
    expect(captainSuperior(noStation, "ship")).toBe("the First Mate");
  });

  test("fleetctl captain start --model sonnet --headless changes that run only; captain brief shows the block", async () => {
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
    expect(brief.out).toContain("2. provider and model: claude-code, opus");
    expect(brief.out).toContain("3. effort: high");
    const sonnet = await captain([
      "brief",
      "ship",
      "--repo",
      repo,
      "--model",
      "sonnet",
    ]);
    expect(sonnet.out).toContain("2. provider and model: claude-code, sonnet");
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
      t.replace('effort = "high"', 'effort = "low"'),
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
    // The exact arguments after the stand-in's own: nothing that takes a tool away.
    expect(core.run().argv.slice(2)).toEqual([
      "--model",
      "opus",
      "--effort",
      "high",
      "--allowedTools=Read,Grep,Glob,Bash(fleetctl:*)",
    ]);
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
    expect(contract).toContain(
      "- 4. skills: prm-rules, decide-as-prm, write-as-prm",
    );
    expect(contract).toContain("You never edit a project");
    expect(contract).toContain("your own MCP servers stay on");
    expect(contract.indexOf("## How you are built")).toBeGreaterThan(
      contract.indexOf("## Owner's standing orders"),
    );
  });

  // Review 0018: a level is told the form its shell takes, and every command its brief shows
  // must itself be in that form and be one of its template's commands.
  test("every command in the Captain's and the Admiral's brief fits the plain form and the template; the Commodore's template lines hold none", async () => {
    const repo = await sampleRepo();
    const io = { home: base, classes: CLASSES, install: false as const };
    const captain = await cli(
      (a, o) => runCaptainCommand(a, { ...o, ...io, window: null }),
      ["brief", "ship", "--repo", repo],
    );
    const admiral = await cli(
      (a, o) => runAdmiralCommand(a, { ...o, ...io }),
      ["brief", "P1", "--repo", repo],
    );
    expect(captain.code).toBe(0);
    expect(admiral.code).toBe(0);
    /** The commands a brief shows: each run of words from `fleetctl` or `git` on. */
    const commandsIn = (brief: string): string[] =>
      [
        ...brief.matchAll(
          /(?<![A-Za-z])(?:fleetctl|git)(?: (?:'[^'\n]*'|<[^>\n]*>|[A-Za-z0-9_./:=,@%+|&-]+))+/g,
        ),
      ]
        .map((m) => m[0].replace(/[.,:]+$/, ""))
        // A placeholder stands for a plain word the Captain fills in.
        .map((c) => c.replace(/<[^>]*>/g, "x"));
    for (const [level, brief] of [
      ["captain", captain.out],
      ["admiral", admiral.out],
    ] as const) {
      const patterns = bashPatterns(
        loadLevelTemplate(level, { ...LOAD, repoRoot: repo }).template.tools
          .allow,
      );
      const commands = commandsIn(brief);
      expect(commands.length).toBeGreaterThanOrEqual(4);
      for (const c of commands) {
        const v = checkLevelCommand(c, patterns);
        expect(`${level}: ${c}: ${v.reason ?? "allowed"}`).toBe(
          `${level}: ${c}: allowed`,
        );
      }
      // No command is shown in double quotes, which the form does not take.
      expect(brief).not.toMatch(/fleetctl [^\n]*"</);
      // The brief says what form the shell takes, and how to write a message.
      for (const line of SHELL_FORM_LINES) expect(brief).toContain(line);
      expect(brief).toContain("Write a message without an apostrophe");
    }
    expect(commandsIn(captain.out)).toContain(
      "fleetctl captain send ship 'x' --to commodore",
    );
    expect(commandsIn(captain.out)).toContain("git log --oneline | head -5");
    // The First Mate and the Orchestrator are not held to the form, so they are not told it.
    const mate = levelBuiltLines(
      loadLevelTemplate("machine", { ...LOAD }),
      "this machine",
    ).join("\n");
    expect(mate).not.toContain("one plain form only");
    // The Commodore has no brief of its own until ticket 04; its template's own lines show no command.
    const commodore = builtinTemplates().find((t) => t.slug === "commodore")
      ?.text as string;
    expect(
      commandsIn(
        commodore.replace(/^#.*$/gm, "").replace(/Bash\([^)]*\)/g, ""),
      ),
    ).toEqual([]);
  });

  // Review 0022, point 10: the guard of a Captain's launch is told its Ship, and reads the plan.
  test("a Captain's launch names its Ship to the guard, which lets it set done only that Ship's Tasks", async () => {
    const repo = await sampleRepo();
    const b = loadLevelTemplate("captain", { ...LOAD, repoRoot: repo });
    const args = levelLaunch(CLAUDE, b, {
      probe: () => null,
      program: ["fleetctl"],
      holds: "ship",
    }).extraArgs;
    const line = JSON.parse(args[args.indexOf("--settings") + 1] as string)
      .hooks.PreToolUse[0].hooks[0].command as string;
    expect(line).toContain(" guard level --level captain --repo ");
    expect(line).toContain(" --ship ship <&3 & g=$!;");
    // An Admiral's names its Planet instead.
    const admiral = levelLaunch(
      CLAUDE,
      loadLevelTemplate("admiral", { ...LOAD, repoRoot: repo }),
      { probe: () => null, program: ["fleetctl"], holds: "P1" },
    ).extraArgs.join(" ");
    expect(admiral).not.toContain("--ship");
    expect(admiral).toContain(" --planet P1 <&3 & g=$!;");
    // Another Ship's Task, in the same plan.
    await addItem(
      repo,
      { level: "sprint", id: "other", parent: "SS1", title: "Other" },
      OPTS,
    );
    await addItem(
      repo,
      { level: "task", id: "other-t1", parent: "other", title: "theirs" },
      OPTS,
    );
    const hook = (command: string, ship?: string) =>
      runLevelHook(
        JSON.stringify({
          tool_name: "Bash",
          tool_input: { command },
          cwd: repo,
        }),
        {
          level: "captain",
          repoRoot: repo,
          home: base,
          fleetHome: join(base, "no-fleet-home"),
          ...(ship === undefined ? {} : { holds: ship }),
        },
      );
    expect(hook("fleetctl task done ship-t1", "ship")).toEqual({ code: 0 });
    expect(hook("fleetctl task set ship-t2 --status done", "ship").code).toBe(
      0,
    );
    const theirs = hook("fleetctl task done other-t1", "ship");
    expect(theirs.code).toBe(2);
    expect(theirs.message).toContain(
      "a Captain sets done only the Tasks of its own Ship, and other-t1 is not one of them",
    );
    expect(hook("fleetctl plan done ship", "ship").code).toBe(2);
    expect(hook("fleetctl task done ship-t1", "other").code).toBe(2);
    // With no Ship named, nothing is its own.
    expect(hook("fleetctl task done ship-t1").code).toBe(2);
    expect(hook("fleetctl task show other-t1", "ship").code).toBe(0);
  });
});
