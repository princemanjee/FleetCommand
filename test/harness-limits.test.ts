// Task P23.SS1.SH1.T3: the launch arguments for a template's effort, tool allow list and MCP
// servers, one Ship Class at a time, and what the dispatch result says for each flag a
// program does not have. Stand-in settings files and a stand-in `agy models`; no program runs.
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
import {
  buildArgv,
  findShipClass,
  harnessLimits,
  SHIP_CLASSES,
} from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { limitsLines, runDispatchCommand } from "../src/dispatch-cli.ts";
import {
  AGY_AGENT_NAME,
  codexUserServers,
  type HarnessLimits,
  type LimitsContext,
  mergeOpencodeConfig,
  opencodeMajor,
  opencodeUserServers,
} from "../src/harness-limits.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-limits-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** The template of try-it step 1: Read, Grep and Glob, low effort, no MCP server. */
const SEARCH: HarnessLimits = {
  effort: "low",
  tools: ["Read", "Grep", "Glob"],
  mcp: [],
  readOnly: true,
};

const CODEX_TOML = [
  "[tui]",
  "x = 1",
  "[mcp_servers.rea]",
  'command = "rea"',
  "[mcp_servers.hindsight]",
  'url = "http://example.invalid/mcp/"',
  '[mcp_servers."odd name"]',
  'command = "x"',
].join("\n");

const OPENCODE_JSONC = `{
  // the owner's servers
  "mcp": { "rea": { "type": "local", "command": ["rea", "mcp"] }, "hindsight": { "type": "remote", "url": "http://x/" }, },
  "agent": { "local": {} }
}`;

/** The owner's `~/.claude/settings.json`, stood in: a hook he keeps, and things that stay off. */
const CLAUDE_USER_SETTINGS = JSON.stringify({
  includeCoAuthoredBy: true,
  model: "opus",
  enabledPlugins: { "x@y": true },
  permissions: { allow: ["Bash(*)"] },
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "echo failure-log" }] }],
  },
});

/** The strict arguments (task P23.SS1.SH1.T4) every claude-code launch ends with: no skills. */
const STRICT_TAIL = [
  "--setting-sources",
  "project,local",
  "--settings",
  JSON.stringify({
    attribution: { commit: "", pr: "" },
    includeCoAuthoredBy: false,
    hooks: JSON.parse(CLAUDE_USER_SETTINGS).hooks,
  }),
  "--disable-slash-commands",
];

/** A context whose settings files are the stand-ins above, keyed by file name. */
function ctx(o: Partial<LimitsContext> = {}): LimitsContext {
  return {
    platform: "linux",
    home: "/stand-in/home",
    env: {},
    readText: (p) =>
      p.endsWith("config.toml")
        ? CODEX_TOML
        : p.endsWith("opencode.jsonc")
          ? OPENCODE_JSONC
          : p.endsWith(".claude/settings.json")
            ? CLAUDE_USER_SETTINGS
            : null,
    probe: () => null,
    ...o,
  };
}

const limitsOf = (cls: string, l: HarnessLimits, c = ctx()) =>
  harnessLimits(findShipClass(cls), l, c);

describe("claude-code", () => {
  test("effort, tools and no MCP server", () => {
    const r = limitsOf("claude-code", SEARCH);
    expect(r.extraArgs).toEqual([
      "--effort",
      "low",
      "--tools=Read,Grep,Glob",
      "--allowedTools=Read,Grep,Glob",
      "--strict-mcp-config",
      // The built-in Chrome server survives --strict-mcp-config; it is turned off.
      "--no-chrome",
      ...STRICT_TAIL,
    ]);
    expect(r.notSupported).toEqual([]);
  });

  test("a command pattern is allowed as written; the tool is its name", () => {
    const r = limitsOf("claude-code", {
      tools: ["Read", "Bash(bun test:*)", "Bash(bun run check:*)"],
    });
    expect(r.extraArgs).toEqual([
      "--tools=Read,Bash",
      "--allowedTools=Read,Bash(bun test:*),Bash(bun run check:*)",
      ...STRICT_TAIL,
    ]);
  });

  test("a named server is the only one, through --mcp-config; Chrome is --chrome", () => {
    const r = limitsOf("claude-code", {
      mcp: ["context7", "claude-in-chrome"],
    });
    expect(r.extraArgs[0]).toBe("--strict-mcp-config");
    const cfg = JSON.parse(
      r.extraArgs[r.extraArgs.indexOf("--mcp-config") + 1] as string,
    );
    expect(Object.keys(cfg.mcpServers)).toEqual(["context7"]);
    expect(cfg.mcpServers.context7.command).toBe("npx");
    expect(r.extraArgs).toContain("--chrome");
  });

  test("npx runs through cmd on Windows", () => {
    const r = limitsOf(
      "claude-code",
      { mcp: ["context7"] },
      ctx({ platform: "win32" }),
    );
    const cfg = JSON.parse(
      r.extraArgs[r.extraArgs.indexOf("--mcp-config") + 1] as string,
    );
    expect(cfg.mcpServers.context7.command).toBe("cmd.exe");
  });

  test("a server another argument already gives (a REA task's) is not given twice", () => {
    const r = limitsOf(
      "claude-code",
      { mcp: ["rea"] },
      ctx({ given: ["rea"] }),
    );
    expect(r.extraArgs).toEqual([
      "--strict-mcp-config",
      "--no-chrome",
      ...STRICT_TAIL,
    ]);
  });

  test("an unknown server and an unknown effort are said, not set", () => {
    const r = limitsOf("claude-code", { effort: "huge", mcp: ["nope"] });
    expect(r.extraArgs).toEqual([
      "--strict-mcp-config",
      "--no-chrome",
      ...STRICT_TAIL,
    ]);
    expect(r.notSupported).toEqual([
      "effort huge: claude-code takes low, medium, high, xhigh, max",
      "MCP server nope: FleetCommand cannot start it",
    ]);
  });

  test("the arguments follow the model in the launch argv", () => {
    const cls = findShipClass("claude-code");
    const r = harnessLimits(cls, SEARCH, ctx());
    expect(buildArgv(cls, { model: "haiku", extraArgs: r.extraArgs })).toEqual([
      "claude",
      "--model",
      "haiku",
      "--effort",
      "low",
      "--tools=Read,Grep,Glob",
      "--allowedTools=Read,Grep,Glob",
      "--strict-mcp-config",
      "--no-chrome",
      ...STRICT_TAIL,
    ]);
  });

  test("strict: only project and local settings; the owner's hooks come back, the user's model, plugins and permissions do not; no co-author line", () => {
    const r = limitsOf("claude-code", SEARCH);
    expect(r.extraArgs).toContain("--setting-sources");
    expect(r.extraArgs[r.extraArgs.indexOf("--setting-sources") + 1]).toBe(
      "project,local",
    );
    const kept = JSON.parse(
      r.extraArgs[r.extraArgs.indexOf("--settings") + 1] as string,
    );
    expect(Object.keys(kept).sort()).toEqual([
      "attribution",
      "hooks",
      "includeCoAuthoredBy",
    ]);
    // The owner's file said true; a worker never credits a co-author.
    expect(kept.includeCoAuthoredBy).toBe(false);
    expect(kept.attribution).toEqual({ commit: "", pr: "" });
  });

  test("a template with skills keeps slash commands on; one with none turns them off", () => {
    const none = limitsOf("claude-code", SEARCH);
    expect(none.extraArgs).toContain("--disable-slash-commands");
    const some = limitsOf("claude-code", SEARCH, ctx({ skills: ["tdd"] }));
    expect(some.extraArgs).not.toContain("--disable-slash-commands");
    expect(some.applied.join("\n")).toContain("skills: only tdd");
  });

  test("an unreadable or missing user settings file still gives the no-co-author lines", () => {
    const r = limitsOf(
      "claude-code",
      SEARCH,
      ctx({ readText: () => "{ not json" }),
    );
    const kept = JSON.parse(
      r.extraArgs[r.extraArgs.indexOf("--settings") + 1] as string,
    );
    expect(kept).toEqual({
      attribution: { commit: "", pr: "" },
      includeCoAuthoredBy: false,
    });
  });
});

describe("perplexity", () => {
  test("as claude-code, and --chrome is not added twice", () => {
    const r = limitsOf("perplexity", { ...SEARCH, mcp: ["claude-in-chrome"] });
    expect(r.extraArgs).toEqual([
      "--effort",
      "low",
      "--tools=Read,Grep,Glob",
      "--allowedTools=Read,Grep,Glob",
      "--strict-mcp-config",
      ...STRICT_TAIL,
    ]);
    expect(findShipClass("perplexity").args).toContain("--chrome");
  });
});

describe("antigravity", () => {
  const berth = "/berth";
  // `agy models` as agy 1.6 prints it on the PC.
  const list = [
    "Fetching available models...",
    "gemini-4-hydrogen-low\tGemini Hydrogen (Low)",
    "gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)",
    "gemini-4-neon-high\tGemini Neon (High)",
  ].join("\n");

  test("a list agy did not print (not signed in) is said as unreadable", () => {
    const r = limitsOf(
      "antigravity",
      { effort: "low" },
      ctx({
        model: "Gemini Hydrogen",
        probe: () => "Error: authentication required",
      }),
    );
    expect(r.model).toBeUndefined();
    expect(r.notSupported).toEqual([
      "effort low: agy's model list could not be read, so Gemini Hydrogen runs at its own effort",
    ]);
  });

  test("effort goes in the model's name when agy lists it", () => {
    const r = limitsOf(
      "antigravity",
      { effort: "low" },
      ctx({ model: "Gemini Hydrogen", probe: () => list }),
    );
    expect(r.model).toBe("Gemini Hydrogen (Low)");
    expect(r.extraArgs).toEqual([]);
  });

  test("a model agy does not list at that effort keeps its own, and says so", () => {
    const r = limitsOf(
      "antigravity",
      { effort: "high" },
      ctx({ model: "Gemini Hydrogen", probe: () => list }),
    );
    expect(r.model).toBeUndefined();
    expect(r.notSupported).toEqual([
      "effort high: agy has no model Gemini Hydrogen (High), so Gemini Hydrogen runs at its own effort",
    ]);
  });

  test("no model: --effort", () => {
    expect(limitsOf("antigravity", { effort: "medium" }).extraArgs).toEqual([
      "--effort",
      "medium",
    ]);
  });

  test("tools and no MCP: a custom agent in the Berth, started with --agent", () => {
    const r = limitsOf("antigravity", SEARCH, ctx({ berth }));
    // No model asked for: agy's default model takes --effort.
    expect(r.extraArgs).toEqual(["--effort", "low", "--agent", AGY_AGENT_NAME]);
    const file = r.files.find((f) => f.path.endsWith(`${AGY_AGENT_NAME}.md`));
    expect(file?.path).toBe(`/berth/.agents/agents/${AGY_AGENT_NAME}.md`);
    expect(file?.content).toContain("inheritMcp: false");
    expect(file?.content).toContain("mainAgent: true");
    expect(file?.content).toContain("tools:\n  - read_file\n---");
    expect(r.files.some((f) => f.path.endsWith(".gitignore"))).toBe(true);
    expect(r.notSupported).toEqual([
      "tools Grep, Glob: agy 1.6 has no such tool for a custom agent",
    ]);
  });

  test("a command pattern and a named server are said", () => {
    const r = limitsOf(
      "antigravity",
      { tools: ["Bash(bun test:*)"], mcp: ["context7"] },
      ctx({ berth }),
    );
    expect(r.notSupported).toEqual([
      "MCP servers context7: agy cannot be given one for a single launch; none given",
      "command patterns (bun test): agy runs any command once run_command is allowed",
    ]);
  });
});

describe("codex", () => {
  test("effort, read-only sandbox, the user's servers off and apps off", () => {
    const r = limitsOf("codex", SEARCH);
    expect(r.extraArgs).toEqual([
      "-c",
      'model_reasoning_effort="low"',
      "--sandbox",
      "read-only",
      "-c",
      "mcp_servers.rea.enabled=false",
      "-c",
      "mcp_servers.hindsight.enabled=false",
      "-c",
      "mcp_servers.odd name.enabled=false",
      "--disable",
      "apps",
    ]);
    expect(r.notSupported).toEqual([
      "tools Read, Grep, Glob: codex has no per-tool allow list; not enforced",
    ]);
  });

  test("CODEX_HOME is where the settings are read", () => {
    const seen: string[] = [];
    limitsOf(
      "codex",
      { mcp: [] },
      ctx({
        env: { CODEX_HOME: "/codex-home" },
        readText: (p) => {
          seen.push(p);
          return null;
        },
      }),
    );
    expect(seen).toEqual(["/codex-home/config.toml"]);
  });

  test("a named server is kept on and given; max effort is said", () => {
    const r = limitsOf("codex", { effort: "max", mcp: ["rea"] });
    expect(r.extraArgs).not.toContain("mcp_servers.rea.enabled=false");
    expect(r.extraArgs).toContain('mcp_servers.rea.command="rea"');
    expect(r.extraArgs).toContain("mcp_servers.rea.enabled=true");
    expect(r.notSupported[0]).toBe(
      "effort max: codex takes minimal, low, medium, high, xhigh",
    );
  });

  test("the server names in a config.toml", () => {
    expect(codexUserServers(CODEX_TOML)).toEqual([
      "rea",
      "hindsight",
      "odd name",
    ]);
  });
});

describe("opencode", () => {
  test("--variant, an agent with only the allowed tools, the user's servers off", () => {
    const r = limitsOf("opencode", SEARCH);
    expect(r.extraArgs).toEqual(["--variant", "low", "--agent", "fleet"]);
    expect(r.opencodeConfig).toEqual({
      mcp: { rea: { enabled: false }, hindsight: { enabled: false } },
      agent: {
        fleet: {
          mode: "primary",
          description: "FleetCommand worker started from an agent template",
          tools: { "*": false, read: true, grep: true, glob: true, list: true },
        },
      },
    });
    expect(r.notSupported).toEqual([]);
  });

  test("a command pattern is held by permission.bash", () => {
    const r = limitsOf("opencode", { tools: ["Read", "Bash(bun test:*)"] });
    const agents = r.opencodeConfig?.agent as Record<
      string,
      Record<string, unknown>
    >;
    const agent = agents.fleet as Record<string, unknown>;
    expect(agent.permission).toEqual({
      bash: { "bun test*": "allow", "*": "deny" },
    });
  });

  test("merged into the route's settings, keeping its provider and model", () => {
    const route = JSON.stringify({ model: "starfleet/x", provider: { s: 1 } });
    const merged = JSON.parse(
      mergeOpencodeConfig(route, { mcp: { rea: { enabled: false } } }),
    );
    expect(merged).toEqual({
      model: "starfleet/x",
      provider: { s: 1 },
      mcp: { rea: { enabled: false } },
    });
  });

  test("OpenCode 2: no --variant, servers under mcp.servers, shell for Bash", () => {
    // `opencode run --help` of 2.4.3: the variant is part of the model.
    const help2 =
      "--model, -m string  Model to use in the format provider/model#variant";
    const r = limitsOf(
      "opencode",
      { ...SEARCH, tools: ["Read", "Bash(bun test:*)"] },
      ctx({
        probe: () => help2,
        given: ["fleet-ask"],
        readText: (p) =>
          p.endsWith("opencode.json")
            ? JSON.stringify({
                mcp: {
                  old: { type: "remote", url: "x" },
                  servers: { hindsight: {} },
                },
              })
            : null,
      }),
    );
    expect(r.extraArgs).toEqual(["--agent", "fleet"]);
    expect(r.opencodeConfig?.mcp).toEqual({
      servers: { hindsight: { disabled: true } },
    });
    const agents = r.opencodeConfig?.agent as Record<
      string,
      Record<string, unknown>
    >;
    expect(agents.fleet?.tools).toEqual({
      "*": false,
      read: true,
      shell: true,
      "fleet-ask_*": true,
    });
    expect(r.notSupported).toEqual([
      "effort low: OpenCode 2 has no --variant, and a model variant differs per model; not set",
      "command patterns (bun test): OpenCode 2 runs any command once shell is allowed",
    ]);
  });

  test("which OpenCode, from its run help", () => {
    expect(opencodeMajor(null)).toBe(1);
    expect(opencodeMajor("--variant  model variant")).toBe(1);
    expect(opencodeMajor("provider/model#variant")).toBe(2);
  });

  test("the server names in an opencode.jsonc", () => {
    expect(opencodeUserServers(OPENCODE_JSONC)).toEqual(["rea", "hindsight"]);
  });
});

describe("pi", () => {
  test("--tools; no MCP client; the effort is said, not passed", () => {
    const r = limitsOf("pi", SEARCH);
    expect(r.extraArgs).toEqual([
      "--tools",
      "read,grep,find,ls,ask_owner,report_status",
    ]);
    expect(r.applied).toContain("MCP servers: none (pi has no MCP client)");
    // The route's provider file says supportsReasoningEffort: false; Pi then sends none.
    expect(r.notSupported).toEqual([
      "effort low: pi's OmniRoute route sends no reasoning effort to the model",
    ]);
  });

  test("a named server and a command pattern are said", () => {
    const r = limitsOf("pi", {
      tools: ["Read", "Bash(bun test:*)"],
      mcp: ["context7"],
    });
    expect(r.extraArgs).toEqual([
      "--tools",
      "read,bash,ask_owner,report_status",
    ]);
    expect(r.notSupported).toEqual([
      "command patterns (bun test): pi runs any command once bash is allowed",
      "MCP servers context7: pi has no MCP client; none given",
    ]);
  });
});

describe("classes that take none of it", () => {
  for (const name of ["gemini", "hermes", "kimi"])
    test(`${name}: every limit is said not supported, nothing is set`, () => {
      const r = limitsOf(name, SEARCH);
      expect(r.extraArgs).toEqual([]);
      expect(r.notSupported).toEqual([
        `effort low: ${name} has no effort setting`,
        `tools Read, Grep, Glob: ${name} has no tool allow list; not enforced`,
        `MCP servers: ${name} cannot turn its MCP servers off for one launch`,
      ]);
    });

  test("every class gives an answer and none throws", () => {
    for (const cls of SHIP_CLASSES)
      expect(() =>
        harnessLimits(cls, SEARCH, ctx({ berth: "/b" })),
      ).not.toThrow();
  });
});

describe("the dispatch result", () => {
  test("prints what was set and what is not supported", () => {
    expect(
      limitsLines({
        template: "code-search",
        applied: ["effort low (--effort)"],
        notSupported: ["tools Grep: none"],
      }),
    ).toEqual([
      "template code-search: effort low (--effort)",
      "template code-search: not supported: tools Grep: none",
    ]);
  });
});

// ---------------------------------------------------------------- through dispatchTask

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}
const TASK = "P1.SS1.SH1.T1";
const item = (o: Record<string, unknown>) => ({
  status: "backlog",
  desc: "",
  ...o,
});
const PLAN = {
  title: "limits test plan",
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
    item({
      id: TASK,
      level: "task",
      title: "Search",
      parent: "P1.SS1.SH1",
      desc: "find it. Try it: 1. run the search and read the answer.",
      ref: 1,
      after: [],
      priority: "high",
    }),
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
  ],
} as unknown as Plan;

let n = 0;
async function repo(): Promise<string> {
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
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  // A Commander template of the repo's own with the limits of try-it step 1 (the built-in
  // `code-search` is a Fighter template, which dispatch refuses).
  mkdirSync(join(dir, ".fleet", "agents"), { recursive: true });
  writeFileSync(join(dir, ".fleet", "agents", "searcher.toml"), SEARCHER_TOML);
  writeFileSync(
    join(dir, ".fleet", "agents", "editor.toml"),
    SEARCHER_TOML.replace('slug = "searcher"', 'slug = "editor"').replace(
      "read_only = true",
      "read_only = false",
    ),
  );
  return dir;
}

const SKILLS_LIB = join(base, "skills-lib");
mkdirSync(join(SKILLS_LIB, "stand-in"), { recursive: true });
writeFileSync(
  join(SKILLS_LIB, "stand-in", "SKILL.md"),
  "---\nname: stand-in\ndescription: A stand-in skill.\n---\n\nBody.\n",
);

const SEARCHER_TOML = `slug = "searcher"
title = "Searcher"
rank = "commander"
role = "Searches for {task}."
class = "claude-code"
model = "haiku"
effort = "low"
skills = ["stand-in"]
machines = []

[tools]
allow = ["Read", "Grep", "Glob"]
mcp = []
read_only = true

[done]
checked_by = "the First Mate"
steps = "The Task's Try it steps."
`;

function fakeCore() {
  const runs: Record<string, unknown>[] = [];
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
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
  return { client, runs };
}

const deps = (probe?: (argv: string[]) => string | null) => ({
  home: base,
  ledger: { home: base, mirrorDir: null },
  sleep: async () => {},
  now: () => 0,
  ...(probe === undefined ? {} : { probe }),
});

/** A fake core session for `fleetctl dispatch` through the command line. */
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

async function cli(args: string[]) {
  const dir = await repo();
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
      // Stand-in program: the result must not depend on which agent programs this machine has.
      local: { which: (p: string) => `/stand-in/${p}` },
    },
  );
  return { code, out, err, argv: core.runs[0]?.argv as string[] | undefined };
}

describe("fleetctl dispatch --agent", () => {
  test("the template's class, model and limits; the result names each", async () => {
    const r = await cli(["--agent", "searcher"]);
    expect(r.code).toBe(0);
    expect(r.argv?.slice(0, 3)).toEqual(["claude", "--model", "haiku"]);
    expect(r.argv).toContain("--tools=Read,Grep,Glob");
    expect(r.out).toContain("template searcher: effort low (--effort)");
    expect(r.out).toContain(
      "template searcher: MCP servers: none (--strict-mcp-config)",
    );
  });

  test("another class: what it cannot take is said, and the dispatch goes on", async () => {
    const r = await cli(["--agent", "editor", "--class", "gemini"]);
    expect(r.code).toBe(0);
    // (Windows starts the npm shim's node, so the program is not checked by name.)
    expect(r.argv).not.toContain("--effort");
    // The template's model belongs to its own class, so the other class picks its own.
    expect(r.argv).not.toContain("haiku");
    expect(r.out).toContain(
      "template editor: not supported: effort low: gemini has no effort setting",
    );
  });

  test("an unknown template is refused before anything starts", async () => {
    const r = await cli(["--agent", "nope"]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      'unknown_template: no agent template "nope"',
    );
    expect(r.argv).toBeUndefined();
  });
});

describe("dispatchTask with a template's limits", () => {
  test("claude-code: the arguments are on the launch and the result says what was set", async () => {
    const dir = await repo();
    const core = fakeCore();
    const r = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo: dir,
        kind: "build",
        shipClass: findShipClass("claude-code"),
        model: "haiku",
        limits: { template: "code-search", ...SEARCH },
      },
      deps(),
    );
    const argv = core.runs[0]?.argv as string[];
    for (const a of [
      "--effort",
      "low",
      "--tools=Read,Grep,Glob",
      "--strict-mcp-config",
    ])
      expect(argv).toContain(a);
    expect(r.limits?.template).toBe("code-search");
    expect(r.limits?.notSupported).toEqual([]);
  });

  test("antigravity: the agent file is in the Berth and the model carries the effort", async () => {
    const dir = await repo();
    const core = fakeCore();
    const r = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo: dir,
        kind: "build",
        shipClass: findShipClass("antigravity"),
        model: "Gemini Hydrogen",
        limits: SEARCH,
      },
      // The help probe (versionFlags) and `agy models` both go through deps.probe.
      deps((argv) =>
        argv.includes("models")
          ? "gemini-4-hydrogen-low\tGemini Hydrogen (Low)"
          : null,
      ),
    );
    const argv = core.runs[0]?.argv as string[];
    expect(argv).toContain("Gemini Hydrogen (Low)");
    expect(argv).toContain("--agent");
    const file = join(
      r.berth.path,
      ".agents",
      "agents",
      `${AGY_AGENT_NAME}.md`,
    );
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("inheritMcp: false");
    expect(r.limits?.notSupported).toContain(
      "tools Grep, Glob: agy 1.6 has no such tool for a custom agent",
    );
  });

  test("gemini: nothing is added and the result says not supported, no failure", async () => {
    const dir = await repo();
    const core = fakeCore();
    const r = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo: dir,
        kind: "build",
        shipClass: findShipClass("gemini"),
        limits: SEARCH,
      },
      { ...deps(), local: { which: (p: string) => `/stand-in/${p}` } },
    );
    expect(r.limits?.notSupported.length).toBe(3);
    expect(core.runs.length).toBe(1);
  });
});
