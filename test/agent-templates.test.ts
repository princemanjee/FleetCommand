// Agent templates (task P23.SS1.SH1.T1): the format, the loader and `fleetctl agent template`.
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTemplateNew } from "../src/agent-template-new.ts";
import {
  builtinTemplates,
  checkTemplate,
  loadTemplates,
  runTemplateCommand,
  toAgentTemplate,
  validateTemplateTable,
} from "../src/agent-templates.ts";
import { main } from "../src/cli.ts";
import { builtBlockLines } from "../src/dispatch-template.ts";
import { resolvePluginSkill } from "../src/skills.ts";
import { runSkillsLint } from "../src/skills-lint.ts";
import { parseToml } from "../src/toml.ts";

const here = dirname(fileURLToPath(import.meta.url));
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-templates-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const GOOD = `slug = "demo"
title = "Demo"
rank = "commander"
role = "Demo agent for {task}."
class = "claude-code"
model = "sonnet"
effort = "medium"
skills = ["plain-skill"]
machines = []

[tools]
allow = ["Read", "Edit", "Bash"]
mcp = []
read_only = false

[done]
checked_by = "the First Mate"
steps = "The Try it steps."
`;

/** A fake home with a plain skill and plugin skills in the cache and the synced folder. */
function fakeHome(name: string): string {
  const home = join(base, name);
  const skill = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
  };
  skill(join(home, ".claude", "skills", "plain-skill"));
  skill(
    join(home, ".claude/plugins/cache/market/plug/1.0.0/skills/deep/er/tdd"),
  );
  skill(join(home, ".claude/plugins/synced/some-id/other~g2/skills/syn-skill"));
  return home;
}

function table(text: string) {
  return parseToml(text);
}
function without(text: string, line: string): string {
  return text.replace(`${line}\n`, "");
}
const home = fakeHome("home");
const lib = { home, platform: process.platform as "win32" };

describe("validateTemplateTable", () => {
  test("a complete template has no problems", async () => {
    expect(validateTemplateTable(table(GOOD), "demo")).toEqual([]);
  });

  test("a missing effort is named", async () => {
    const p = validateTemplateTable(
      table(without(GOOD, 'effort = "medium"')),
      "demo",
    );
    expect(p).toEqual(["missing field: effort"]);
  });

  test.each([
    ["slug", 'slug = "demo"'],
    ["rank", 'rank = "commander"'],
    ["role", 'role = "Demo agent for {task}."'],
    ["class", 'class = "claude-code"'],
    ["model", 'model = "sonnet"'],
    ["skills", 'skills = ["plain-skill"]'],
    ["tools.allow", 'allow = ["Read", "Edit", "Bash"]'],
    ["tools.mcp", "mcp = []"],
    ["done.steps", 'steps = "The Try it steps."'],
  ])("a missing %s is named", (field, line) => {
    const p = validateTemplateTable(table(without(GOOD, line)), "demo");
    expect(p).toContain(`missing field: ${field}`);
  });

  test("a model the class does not have is refused", async () => {
    const p = validateTemplateTable(
      table(GOOD.replace('model = "sonnet"', 'model = "gpt-6-luna"')),
      "demo",
    );
    expect(p).toEqual([
      'model "gpt-6-luna" is not a model of class claude-code',
    ]);
  });

  test("an unknown class is refused", async () => {
    const p = validateTemplateTable(
      table(GOOD.replace('class = "claude-code"', 'class = "nope"')),
      "demo",
    );
    expect(p.join("\n")).toContain('class "nope" is not a Ship Class');
  });

  test("xhigh effort is for the first-mate rank only", async () => {
    const p = validateTemplateTable(
      table(GOOD.replace('effort = "medium"', 'effort = "xhigh"')),
      "demo",
    );
    expect(p.join("\n")).toContain("first-mate rank only");
    // An orchestrator rank edits no code (task P28.SS2.SH1.T1), so its tool list has no Edit.
    for (const rank of ["first-mate", "machine", "orchestrator"]) {
      const ok = validateTemplateTable(
        table(
          GOOD.replace('effort = "medium"', 'effort = "xhigh"')
            .replace('rank = "commander"', `rank = "${rank}"`)
            .replace('"Read", "Edit", "Bash"', '"Read", "Bash"'),
        ),
        "demo",
      );
      expect(ok).toEqual([]);
    }
  });

  test("an effort the harness cannot take is refused", async () => {
    const codex = GOOD.replace('class = "claude-code"', 'class = "codex"')
      .replace('model = "sonnet"', 'model = "gpt-6-luna"')
      .replace('effort = "medium"', 'effort = "max"')
      .replace('rank = "commander"', 'rank = "first-mate"')
      .replace('"Read", "Edit", "Bash"', '"Read", "Bash"');
    expect(validateTemplateTable(table(codex), "demo")).toEqual([
      'effort "max" is not taken by class codex',
    ]);
  });

  test("empty skills are allowed for a lieutenant only", async () => {
    const empty = GOOD.replace('skills = ["plain-skill"]', "skills = []");
    expect(validateTemplateTable(table(empty), "demo").join("\n")).toContain(
      "only a lieutenant template may have no skills",
    );
    expect(
      validateTemplateTable(
        table(empty.replace('rank = "commander"', 'rank = "lieutenant"')),
        "demo",
      ),
    ).toEqual([]);
  });

  test("an unknown MCP server is refused", async () => {
    const p = validateTemplateTable(
      table(GOOD.replace("mcp = []", 'mcp = ["mystery"]')),
      "demo",
    );
    expect(p.join("\n")).toContain(
      'MCP server "mystery" is not one FleetCommand knows',
    );
  });

  test("a read_only template with Edit on its tool list is refused", async () => {
    const p = validateTemplateTable(
      table(GOOD.replace("read_only = false", "read_only = true")),
      "demo",
    );
    expect(p).toContain(
      "read_only template has the write tool Edit on its tool list (Edit)",
    );
    expect(p.join("\n")).toContain("write tool Bash");
  });

  test("a read_only template may run a Bash pattern", async () => {
    const text = GOOD.replace("read_only = false", "read_only = true").replace(
      'allow = ["Read", "Edit", "Bash"]',
      'allow = ["Read", "Grep", "Bash(bun test:*)"]',
    );
    expect(validateTemplateTable(table(text), "demo")).toEqual([]);
  });

  test("a slug that differs from the file name is refused", async () => {
    expect(validateTemplateTable(table(GOOD), "other")).toEqual([
      'slug "demo" does not match its file name "other"',
    ]);
  });

  test("a machine that is not pc, mac or rog is refused", async () => {
    const p = validateTemplateTable(
      table(GOOD.replace("machines = []", 'machines = ["vax"]')),
      "demo",
    );
    expect(p.join("\n")).toContain('machine "vax"');
  });
});

describe("checkTemplate and skills", () => {
  const load = (text: string) =>
    loadTemplates({ builtin: [], repoRoot: undefined }).concat(
      loadFrom(text),
    )[0];
  function loadFrom(text: string) {
    const root = join(base, `repo-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(join(root, ".fleet", "agents", "demo.toml"), text);
    return loadTemplates({ builtin: [], repoRoot: root });
  }

  test("a template whose skills exist passes", async () => {
    const t = load(GOOD);
    expect(t).toBeDefined();
    expect(checkTemplate(t as never, lib)).toEqual([]);
  });

  test("a missing skill is refused with the skill and the template named", async () => {
    const t = load(GOOD.replace("plain-skill", "does-not-exist"));
    const p = checkTemplate(t as never, lib);
    expect(p).toHaveLength(1);
    expect(p[0]?.slug).toBe("demo");
    expect(p[0]?.message).toContain('skill "does-not-exist"');
    expect(p[0]?.message).toContain("template demo");
  });

  test("a plugin skill resolves at any depth in the plugin cache", async () => {
    const t = load(GOOD.replace("plain-skill", "plug:tdd"));
    expect(checkTemplate(t as never, lib)).toEqual([]);
  });

  test("a plugin skill resolves in the synced plugin folder (a ~g2 copy too)", async () => {
    const t = load(GOOD.replace("plain-skill", "other:syn-skill"));
    expect(checkTemplate(t as never, lib)).toEqual([]);
  });

  test("a plugin skill that is not there is refused", async () => {
    const t = load(GOOD.replace("plain-skill", "plug:nothing-here"));
    const p = checkTemplate(t as never, lib);
    expect(p[0]?.message).toContain('skill "plug:nothing-here"');
    expect(p[0]?.message).toContain("template demo");
  });

  test("an invalid plugin skill name is refused", async () => {
    const t = load(GOOD.replace("plain-skill", "a:b:c"));
    expect(checkTemplate(t as never, lib)[0]?.message).toContain(
      "invalid plugin skill name",
    );
  });

  test("a file that is not TOML is refused", async () => {
    const t = load("slug = = broken");
    expect(checkTemplate(t as never, lib)[0]?.message).toContain(
      "not valid TOML",
    );
  });

  test("resolvePluginSkill finds mattpocock-style nested skills", async () => {
    expect(resolvePluginSkill("plug:tdd", { home })?.skillFile).toContain(
      join("plug", "1.0.0", "skills", "deep", "er", "tdd", "SKILL.md"),
    );
    expect(resolvePluginSkill("plug:missing", { home })).toBeUndefined();
  });
});

describe("loader", () => {
  test("a repo template with the same slug as a built-in one wins, and list says so", async () => {
    const root = join(base, "repo-override");
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(
      join(root, ".fleet", "agents", "builder.toml"),
      GOOD.replace('slug = "demo"', 'slug = "builder"'),
    );
    const all = loadTemplates({ repoRoot: root });
    const builder = all.filter((t) => t.slug === "builder");
    expect(builder).toHaveLength(1);
    expect(builder[0]?.source).toBe("repo");
    expect(builder[0]?.overrides).toBe(true);

    const out: string[] = [];
    const code = await runTemplateCommand(["list", "--root", root], {
      out: (l) => out.push(l),
      err: () => {},
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(
      /builder .*repo copy \(overrides built-in\)/,
    );
  });

  test("list prints slug, rank, harness, model and effort of the built-in library", async () => {
    const out: string[] = [];
    await runTemplateCommand(["list", "--root", join(base, "no-such-repo")], {
      out: (l) => out.push(l),
      err: () => {},
    });
    expect(out[0]).toMatch(/SLUG\s+RANK\s+HARNESS\s+MODEL\s+EFFORT/);
    expect(out.join("\n")).toMatch(
      /builder\s+commander\s+claude-code\s+sonnet\s+medium\s+built-in/,
    );
  });

  test("a repo-only template is listed as a repo copy", async () => {
    const root = join(base, "repo-extra");
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(join(root, ".fleet", "agents", "demo.toml"), GOOD);
    const out: string[] = [];
    await runTemplateCommand(["list", "--root", root], {
      out: (l) => out.push(l),
      err: () => {},
    });
    expect(out.join("\n")).toMatch(/demo .*repo copy /);
    expect(out.join("\n")).not.toContain("overrides");
  });

  test("toAgentTemplate gives the typed fields", async () => {
    const b = builtinTemplates().find((t) => t.slug === "builder");
    const t = toAgentTemplate(b as never);
    expect(t.rank).toBe("commander");
    expect(t.tools.allow).toContain("Edit");
    expect(t.skills).toEqual(["mattpocock-skills:tdd"]);
  });
});

describe("fleetctl agent template check", () => {
  function repoWith(text: string, name = "demo"): string {
    const root = join(base, `cli-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(join(root, ".fleet", "agents", `${name}.toml`), text);
    return root;
  }
  async function check(root: string, slug: string) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runTemplateCommand(["check", slug, "--root", root], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      ...lib,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  test("a template missing effort prints the field and exits non-zero", async () => {
    const r = await check(repoWith(without(GOOD, 'effort = "medium"')), "demo");
    expect(r.code).toBe(1);
    expect(r.err).toContain("missing field: effort");
    expect(r.err).toContain("template demo");
  });

  test("a missing skill prints the skill and the template and exits non-zero", async () => {
    const r = await check(
      repoWith(GOOD.replace("plain-skill", "does-not-exist")),
      "demo",
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("does-not-exist");
    expect(r.err).toContain("template demo");
  });

  test("a read_only template with Edit is refused", async () => {
    const r = await check(
      repoWith(GOOD.replace("read_only = false", "read_only = true")),
      "demo",
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("write tool Edit");
  });

  test("a good template passes", async () => {
    const r = await check(repoWith(GOOD), "demo");
    expect(r.code).toBe(0);
    expect(r.out).toContain("template ok: demo (repo)");
  });

  test("an unknown slug is refused", async () => {
    const r = await check(repoWith(GOOD), "ghost");
    expect(r.code).toBe(1);
    expect(r.err).toContain("no template named ghost");
  });

  test("show prints the file and bad usage prints the usage", async () => {
    const root = repoWith(GOOD);
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runTemplateCommand(["show", "demo", "--root", root], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      }),
    ).toBe(0);
    expect(out.join("\n")).toContain('slug = "demo"');
    expect(
      await runTemplateCommand(["show"], {
        out: () => {},
        err: (l) => err.push(l),
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl agent template");
  });

  test("main routes `agent template list`", async () => {
    const out: string[] = [];
    const code = await main(
      ["agent", "template", "list", "--root", join(base, "nowhere")],
      (l) => out.push(l),
      () => {},
    );
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("builder");
  });
});

describe("fleetctl lint skills checks templates", () => {
  test("a repo template naming a missing skill fails the lint", async () => {
    const root = join(base, "lint-repo");
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(
      join(root, ".fleet", "agents", "demo.toml"),
      GOOD.replace("plain-skill", "does-not-exist"),
    );
    spawnSync("git", ["init", "-q", root]);
    const err: string[] = [];
    const code = runSkillsLint(["--root", root], {
      out: () => {},
      err: (l) => err.push(l),
      cwd: root,
      home,
      fleetHome: join(base, "fleet-home"),
      env: {},
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("does-not-exist");
    expect(err.join("\n")).toContain("template demo");
  });
});

describe("the embedded built-in copy", () => {
  test("is up to date with agents/templates/*.toml", async () => {
    const r = spawnSync(
      process.execPath,
      ["scripts/embed-agent-templates.ts", "--check"],
      { cwd: join(here, ".."), encoding: "utf8" },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  test("every built-in template passes the field checks", async () => {
    for (const t of builtinTemplates())
      expect(
        validateTemplateTable(t.table ?? {}, t.slug),
        `template ${t.slug}`,
      ).toEqual([]);
    expect(
      readFileSync(
        join(here, "..", "agents", "templates", "builder.toml"),
        "utf8",
      ),
    ).toContain('slug = "builder"');
  });
});

describe("the premade agents (P32.SS1.SH2.T35)", () => {
  const GRILL = [
    "mattpocock-skills:grilling",
    "mattpocock-skills:grill-with-docs",
    "mattpocock-skills:domain-modeling",
    "mattpocock-skills:to-spec",
    "mattpocock-skills:to-tickets",
  ];
  const DIAGNOSE = ["mattpocock-skills:diagnosing-bugs"];
  const PREMADE: [string, string, string, string, string[]][] = [
    ["new-project", "New Project agent", "fable", "high", GRILL],
    ["register-project", "Register agent", "fable", "high", GRILL],
    [
      "deregister-project",
      "De-register agent",
      "opus",
      "high",
      ["mattpocock-skills:handoff"],
    ],
    [
      "retrospective",
      "Retrospective agent",
      "fable",
      "medium",
      ["mattpocock-skills:retro"],
    ],
    ["hindsight", "Hindsight agent", "sonnet", "medium", DIAGNOSE],
    ["omniroute", "OmniRoute agent", "sonnet", "medium", DIAGNOSE],
    [
      "fleet-architect",
      "FleetCommand architect",
      "opus",
      "high",
      ["mattpocock-skills:codebase-design"],
    ],
    [
      "agent-builder",
      "Agent builder",
      "opus",
      "high",
      ["mattpocock-skills:writing-for-agents"],
    ],
  ];
  const loaded = (slug: string) =>
    builtinTemplates().find((t) => t.slug === slug) as never;

  test("premade: all eight are in the list as built-in", async () => {
    const out: string[] = [];
    await runTemplateCommand(["list", "--root", join(base, "no-such-repo")], {
      out: (l) => out.push(l),
      err: () => {},
    });
    for (const [slug, , model, effort] of PREMADE)
      expect(out.join("\n")).toMatch(
        new RegExp(
          `^${slug}\\s+commander\\s+claude-code\\s+${model}\\s+${effort}\\s+built-in`,
          "m",
        ),
      );
  });

  test.each(PREMADE)(
    "premade: %s passes the check with its model and skills",
    (slug, title, model, effort, skills) => {
      // A home with this template's skills only, so the result is the same on every machine.
      const withSkills = join(base, `premade-${slug}`);
      for (const name of skills) {
        const [plugin, skill] = name.split(":") as [string, string];
        const dir = join(
          withSkills,
          ".claude/plugins/cache/market",
          plugin,
          "1.0.0/skills",
          skill,
        );
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
      }
      expect(
        checkTemplate(loaded(slug), {
          home: withSkills,
          builtinDir: null,
          env: {},
        }),
      ).toEqual([]);
      expect(toAgentTemplate(loaded(slug))).toMatchObject({
        title,
        rank: "commander",
        class: "claude-code",
        model,
        effort,
        skills,
      });
      // A Commander has no Skill tool: its brief gives the file of each skill, and it may read them.
      const brief = (home: string) =>
        builtBlockLines({
          template: toAgentTemplate(loaded(slug)),
          source: "task",
          className: "claude-code",
          model,
          title: "Do it",
          home,
        }).join("\n");
      expect(toAgentTemplate(loaded(slug)).tools.allow).toContain("Read");
      for (const name of skills) {
        const [plugin, skill] = name.split(":") as [string, string];
        expect(brief(withSkills)).toContain(
          `${skill}: ${join(withSkills, ".claude/plugins/cache/market", plugin, "1.0.0/skills", skill, "SKILL.md")}`,
        );
        expect(brief(join(base, "no-skills"))).toContain(
          `${skill}: not on this machine`,
        );
      }
      expect(brief(withSkills)).not.toContain("{skill_files}");
    },
  );

  test("premade: Agent builder may only try a template out, never save one", async () => {
    const { tools } = toAgentTemplate(loaded("agent-builder"));
    expect(
      tools.allow.filter((t) => /agent template (?!list|show|draft)/.test(t)),
    ).toEqual(["Bash(fleetctl agent template new --dry-run:*)"]);
    // The flag holds in that place, also written with a value.
    for (const flags of [["--dry-run"], ["--dry-run=false"], []]) {
      const root = join(base, `try-out${flags.join("")}`);
      mkdirSync(root, { recursive: true });
      const code = await runTemplateNew(
        [
          ...flags,
          ...["tried", "--from", "builder", "--skills", "plain-skill"],
          ...["--root", root],
        ],
        {
          out: () => {},
          err: () => {},
          ...lib,
          callerLabels: async () => undefined,
        },
      );
      // With no flag the same words save it, so it is the flag that holds it back.
      expect([
        flags,
        code,
        existsSync(join(root, ".fleet", "agents", "tried.toml")),
      ]).toEqual([flags, 0, flags.length === 0]);
    }
  });

  test("premade: De-register says it asks agents to stop, not that it stops them", () => {
    const t = toAgentTemplate(loaded("deregister-project"));
    expect(t.role).toContain("asks its agents to commit and stop");
    expect(t.role).not.toContain("agents stopped");
  });

  test("premade: none has the whole shell, and only New Project writes files", () => {
    for (const [slug] of PREMADE) {
      const { tools } = toAgentTemplate(loaded(slug));
      expect([slug, tools.allow.includes("Bash")]).toEqual([slug, false]);
      expect([slug, tools.read_only]).toEqual([slug, slug !== "new-project"]);
    }
  });

  test("premade: the service agents have no tool that reads a secret, deletes, spends or restarts", () => {
    for (const slug of ["hindsight", "omniroute"])
      expect(
        toAgentTemplate(loaded(slug)).tools.allow.filter((t) =>
          /secret|docker|ensure|(lesson|config|route|provider|services):|lesson rm|config set|route (start|stop|complete|harden|check|prove)|provider (add|rm)|(sync|local-coder):/.test(
            t,
          ),
        ),
      ).toEqual([]);
  });
});

describe("the brief gives every template its skills as files (P32.SS1.SH2.T39)", () => {
  const withSkills = builtinTemplates()
    .map((t) => toAgentTemplate(t))
    .filter((t) => t.skills.length > 0);
  const one = (slug: string) => {
    const t = withSkills.find((x) => x.slug === slug);
    if (t === undefined) throw new Error(`no template ${slug} with skills`);
    return t;
  };
  const brief = (
    t: (typeof withSkills)[number],
    home: string,
    missingSkills?: string[],
  ) =>
    builtBlockLines({
      template: t,
      source: "task",
      className: t.class,
      model: t.model,
      title: "Do it",
      home,
      missingSkills,
    }).join("\n");

  // A home with every skill the built-in templates list, so the result is the same on every machine.
  const full = join(base, "all-skills");
  const fileOf = (name: string) => {
    const [plugin, skill] = name.split(":") as [string, string | undefined];
    const dir =
      skill === undefined
        ? join(".claude/skills", plugin)
        : join(".claude/plugins/cache/market", plugin, "1.0.0/skills", skill);
    return join(full, dir, "SKILL.md");
  };
  for (const name of new Set(withSkills.flatMap((t) => t.skills))) {
    mkdirSync(dirname(fileOf(name)), { recursive: true });
    writeFileSync(fileOf(name), "---\nname: x\n---\nbody\n");
  }

  test.each(withSkills.map((t) => [t.slug, t] as const))(
    "%s: a file for each skill, once, or that it is not on this machine",
    (_slug, t) => {
      expect(t.tools.allow).toContain("Read");
      const here = brief(t, full);
      expect(here).not.toContain("not on this machine");
      for (const name of t.skills)
        expect(here.split(fileOf(name))).toHaveLength(2);
      const bare = brief(t, join(base, "no-skills"));
      expect(bare).not.toContain("SKILL.md");
      const without = /not on this machine, so you start without: (.*)/.exec(
        bare,
      )?.[1];
      expect(without?.split(", ")).toEqual(t.skills);
    },
  );

  test("a tool list with no Read gets no file, and is told to work from the brief", () => {
    for (const slug of ["builder", "new-project"]) {
      const t = one(slug);
      const text = brief(
        { ...t, tools: { ...t.tools, allow: ["Grep", "Glob"] } },
        full,
      );
      expect(text).not.toContain("SKILL.md");
      expect(text).toContain("you cannot read files, so work from this brief");
    }
  });

  test("a skill that is not here is said, beside the files of the others", () => {
    const t = one("database");
    const text = brief(
      { ...t, skills: [...t.skills, "no-plugin:gone"] },
      full,
      ["no-plugin:gone"],
    );
    expect(text).toContain(fileOf("mattpocock-skills:tdd"));
    expect(text).toContain(
      "; not on this machine, so you start without: no-plugin:gone; read a skill's file",
    );
  });
});

describe("agent template --json (P27.SS3.SH1.T1)", () => {
  const run = async (
    args: string[],
    machines?: { name: string; home: string }[],
  ) => {
    const out: string[] = [];
    const code = await runTemplateCommand(args, {
      out: (l) => out.push(l),
      err: () => {},
      builtinDir: null,
      ...(machines === undefined
        ? {}
        : {
            machines: machines.map((m) => ({
              name: m.name,
              skills: { home: m.home, builtinDir: null, env: {} },
            })),
          }),
    });
    return { code, json: JSON.parse(out.join("\n")) };
  };

  test("list --json gives all built-in templates plus the project's own, each with its source", async () => {
    const root = join(base, "json-list");
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(join(root, ".fleet", "agents", "demo.toml"), GOOD);
    writeFileSync(
      join(root, ".fleet", "agents", "builder.toml"),
      GOOD.replace('slug = "demo"', 'slug = "builder"'),
    );
    const { code, json } = await run(["list", "--json", "--root", root]);
    expect(code).toBe(0);
    const rows = json.templates as { slug: string; source: string }[];
    const builtin = builtinTemplates().length;
    expect(builtin).toBe(28);
    expect(rows).toHaveLength(builtin + 1);
    expect(rows.find((r) => r.slug === "demo")?.source).toBe("project");
    expect(rows.find((r) => r.slug === "builder")?.source).toBe(
      "project-override",
    );
    expect(rows.filter((r) => r.source === "built-in")).toHaveLength(
      builtin - 1,
    );
  });

  test("show --json names the missing skill and the machine, and counts the per-turn load", async () => {
    const root = join(base, "json-show");
    mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
    writeFileSync(
      join(root, ".fleet", "agents", "demo.toml"),
      GOOD.replace(
        'skills = ["plain-skill"]',
        'skills = ["plain-skill", "a", "b"]',
      ).replace("mcp = []", 'mcp = ["context7"]'),
    );
    const has = fakeHome("json-has");
    const lacks = join(base, "json-lacks");
    mkdirSync(lacks, { recursive: true });
    const { json } = await run(
      ["show", "demo", "--json", "--root", root],
      [
        { name: "mac", home: has },
        { name: "rog", home: lacks },
      ],
    );
    expect(json.source).toBe("project");
    expect(json.check.ok).toBe(false);
    const miss = json.check.problems.find(
      (p: { skill?: string; machine?: string }) =>
        p.skill === "plain-skill" && p.machine === "rog",
    );
    expect(miss.kind).toBe("missing-skill");
    expect(
      json.skills.find((s: { name: string }) => s.name === "plain-skill")
        .machines,
    ).toEqual([
      { machine: "mac", found: true },
      { machine: "rog", found: false },
    ]);
    expect(json.load).toEqual({ skills: 3, tools: 3, mcp_servers: 1 });
    expect(json.fields.role).toContain("Demo agent");
  });
});
