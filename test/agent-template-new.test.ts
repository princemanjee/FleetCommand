// `fleetctl agent template new` (task P27.SS4.SH1.T2, ADR 0013 / D4): builds a template from a
// starting template (or blank) and kits, prints it and its check, and saves it with --scope
// project|fleet through the same writer as `template set`. A template that fails the check is never
// saved, and --dry-run writes nothing. Every skill lives in a stand-in home folder.
import { afterAll, describe, expect, test } from "bun:test";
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
import { runTemplateNew } from "../src/agent-template-new.ts";
import {
  loadTemplates,
  runTemplateCommand,
  savedTemplatePath,
  toAgentTemplate,
} from "../src/agent-templates.ts";
import { main } from "../src/cli.ts";
import { planPath } from "../src/plan-store.ts";
import { parseToml } from "../src/toml.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-template-new-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const platform = process.platform as "win32";

function skill(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
}

/** A home holding the skills the builder template and the kits used here name. */
function fakeHome(name: string, withReviewer = true): string {
  const home = join(base, name);
  const plugins = join(home, ".claude", "plugins", "cache", "market");
  skill(join(plugins, "mattpocock-skills", "1.0.0", "skills", "tdd"));
  skill(
    join(plugins, "mattpocock-skills", "1.0.0", "skills", "codebase-design"),
  );
  if (withReviewer)
    skill(join(plugins, "pl-code-review", "1.0.0", "skills", "code-reviewer"));
  return home;
}

function project(name: string): string {
  const root = join(base, name);
  mkdirSync(root, { recursive: true });
  return root;
}

async function run(args: string[], home: string, root: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTemplateNew(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home,
    platform,
    cwd: root,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const savedFile = (root: string, slug: string, home: string) =>
  savedTemplatePath(root, slug, { platform, home });

describe("template new --dry-run", () => {
  const home = fakeHome("dry-home");

  test("new godot-netcode --from back-end --kit godot --model opus prints a full template and its check, writes nothing", async () => {
    const root = project("dry-godot");
    const r = await run(
      [
        "godot-netcode",
        "--from",
        "back-end",
        "--kit",
        "godot",
        "--model",
        "opus",
        "--dry-run",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain('slug = "godot-netcode"');
    expect(r.out).toContain('model = "opus"');
    expect(r.out).toContain('kits = [ "godot" ]');
    expect(r.out).toContain("Bash(godot:*)");
    // The starting template's own fields carry over.
    expect(r.out).toContain('class = "claude-code"');
    expect(r.out).toContain("[done]");
    expect(r.out).toMatch(/check: ok/);
    expect(existsSync(savedFile(root, "godot-netcode", home))).toBe(false);
  });

  test("a check that fails is printed with its problems, exits 1 and writes nothing", async () => {
    const root = project("dry-bad");
    const r = await run(
      ["probe", "--from", "builder", "--model", "gpt-9", "--dry-run"],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("check: failed");
    expect(r.out).toContain('model "gpt-9" is not a model of class');
    expect(existsSync(savedFile(root, "probe", home))).toBe(false);
  });

  test("--rank sets the rank (the builder page's rank choice) and a rank that does not exist fails the check", async () => {
    const root = project("dry-rank");
    const ok = await run(
      ["probe", "--from", "builder", "--rank", "lieutenant", "--dry-run"],
      home,
      root,
    );
    expect(ok.out).toContain('rank = "lieutenant"');
    const bad = await run(
      ["probe", "--from", "builder", "--rank", "ensign", "--dry-run"],
      home,
      root,
    );
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('rank "ensign" must be one of');
  });

  test("a read-only kit on a template with write tools drops the write tools and says so", async () => {
    const root = project("dry-readonly");
    const r = await run(
      ["probe", "--from", "builder", "--kit", "read-only-review", "--dry-run"],
      home,
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("read_only = true");
    expect(r.out).toContain("pl-code-review:code-reviewer");
    expect(r.out).toContain("dropped the write tools: Edit, Write, Bash");
    expect(r.out).not.toMatch(/allow = .*"Edit"/);
    expect(r.out).toMatch(/check: ok/);
  });

  test("an explicit write tool on a read-only template is refused, not dropped", async () => {
    const root = project("dry-readonly-explicit");
    const r = await run(
      [
        "probe",
        "--from",
        "builder",
        "--kit",
        "read-only-review",
        "--tools",
        "Read,Edit",
        "--dry-run",
      ],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("read_only template has the write tool Edit");
  });

  test("--kit may repeat or be a comma list, and an unknown kit is named and refused", async () => {
    const root = project("dry-kits");
    const two = await run(
      [
        "probe",
        "--from",
        "builder",
        "--kit",
        "godot",
        "--kit",
        "test-first",
        "--dry-run",
      ],
      home,
      root,
    );
    expect(two.out).toContain('kits = [ "godot", "test-first" ]');
    const comma = await run(
      ["probe", "--from", "builder", "--kit", "godot,test-first", "--dry-run"],
      home,
      root,
    );
    expect(comma.out).toContain('kits = [ "godot", "test-first" ]');
    const bad = await run(
      ["probe", "--from", "builder", "--kit", "nope", "--dry-run"],
      home,
      root,
    );
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('kit "nope" is not a kit');
  });

  test("--json gives the template fields, the check and saved: false", async () => {
    const root = project("dry-json");
    const r = await run(
      ["probe", "--from", "builder", "--kit", "godot", "--dry-run", "--json"],
      home,
      root,
    );
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.slug).toBe("probe");
    expect(j.saved).toBe(false);
    expect(j.check.ok).toBe(true);
    expect(j.fields.kits).toEqual(["godot"]);
    expect(j.text).toContain('slug = "probe"');
  });
});

describe("template new: building the template", () => {
  const home = fakeHome("build-home");

  test("blank start: needs its fields from flags and kits, and the check says what is missing", async () => {
    const root = project("blank-bad");
    const r = await run(["fresh", "--dry-run"], home, root);
    expect(r.code).toBe(1);
    expect(r.out).toContain("check: failed");
    expect(r.out).toContain("field role must be");
    expect(r.out).toContain("skills is empty");
  });

  test("blank start with role, skills and a kit passes", async () => {
    const root = project("blank-good");
    const r = await run(
      [
        "fresh",
        "--role",
        "Netcode agent for {task}.",
        "--skills",
        "mattpocock-skills:tdd",
        "--kit",
        "godot",
        "--dry-run",
      ],
      home,
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain('rank = "commander"');
    expect(r.out).toContain('class = "claude-code"');
    expect(r.out).toContain("Bash(godot:*)");
  });

  test("the new template takes its own slug and title, not the starting template's", async () => {
    const root = project("slug-title");
    const r = await run(
      ["probe", "--from", "builder", "--title", "Probe agent", "--dry-run"],
      home,
      root,
    );
    expect(r.out).toContain('slug = "probe"');
    expect(r.out).toContain('title = "Probe agent"');
    expect(r.out).not.toContain('slug = "builder"');
  });

  test("a slug that is not lower-case words is refused", async () => {
    const root = project("slug-bad");
    const r = await run(
      ["Bad_Slug", "--from", "builder", "--dry-run"],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("lower-case words joined by -");
  });

  test("a slug that is already a template is refused (use template set)", async () => {
    const root = project("slug-taken");
    const r = await run(
      ["builder", "--from", "back-end", "--dry-run"],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("already a template");
    expect(r.err).toContain("template set");
  });

  test("an unknown --from is named", async () => {
    const root = project("from-bad");
    const r = await run(["probe", "--from", "nope", "--dry-run"], home, root);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no template named nope");
  });

  test("a missing skill is a failed check, per the machine's skills library", async () => {
    const lacking = fakeHome("no-reviewer", false);
    const root = project("skill-missing");
    const r = await run(
      ["probe", "--from", "builder", "--kit", "read-only-review", "--dry-run"],
      lacking,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("pl-code-review:code-reviewer");
  });

  test("usage: no slug, or a bad scope", async () => {
    const root = project("usage");
    const none = await run([], home, root);
    expect(none.code).toBe(1);
    expect(none.err).toContain("Usage: fleetctl agent template new");
    const scope = await run(
      ["probe", "--from", "builder", "--scope", "world"],
      home,
      root,
    );
    expect(scope.code).toBe(1);
    expect(scope.err).toContain("scope must be 'project' or 'fleet'");
  });
});

describe("template new: saving", () => {
  const home = fakeHome("save-home");

  test("--scope project writes the project's own file and show reads it", async () => {
    const root = project("save-project");
    const r = await run(
      [
        "probe",
        "--from",
        "builder",
        "--kit",
        "read-only-review",
        "--scope",
        "project",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("saved");
    const file = savedFile(root, "probe", home);
    expect(existsSync(file)).toBe(true);
    const table = parseToml(readFileSync(file, "utf8"));
    expect(table.slug).toBe("probe");
    expect(table.kits).toEqual(["read-only-review"]);
    expect((table.tools as { read_only: boolean }).read_only).toBe(true);

    const out: string[] = [];
    const code = await runTemplateCommand(["show", "probe", "--root", root], {
      out: (l) => out.push(l),
      err: () => {},
      home,
      platform,
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain('slug = "probe"');
    expect(out.join("\n")).toContain("repo copy");
  });

  test("the default scope is the project", async () => {
    const root = project("save-default");
    const r = await run(["probe", "--from", "builder"], home, root);
    expect(r.code).toBe(0);
    expect(existsSync(savedFile(root, "probe", home))).toBe(true);
  });

  test("a saved template loads, passes the check and is the template a dispatch with --agent <slug> reads", async () => {
    const root = project("save-dispatch");
    const r = await run(
      [
        "godot-netcode",
        "--from",
        "back-end",
        "--kit",
        "godot",
        "--model",
        "opus",
      ],
      home,
      root,
    );
    expect(r.code).toBe(0);
    const found = loadTemplates({ repoRoot: root, platform, home }).find(
      (t) => t.slug === "godot-netcode",
    );
    expect(found).toBeDefined();
    const typed = toAgentTemplate(found as NonNullable<typeof found>);
    expect(typed.model).toBe("opus");
    expect(typed.class).toBe("claude-code");
    expect(typed.tools.allow).toContain("Bash(godot:*)");
  });

  test("a template that fails the check is not saved", async () => {
    const root = project("save-bad");
    const r = await run(
      ["probe", "--from", "builder", "--effort", "xhigh", "--scope", "project"],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("check: failed");
    expect(r.out).toContain("not saved");
    expect(existsSync(savedFile(root, "probe", home))).toBe(false);
  });

  test("a failing --scope fleet writes no Task and no file", async () => {
    const root = project("save-bad-fleet");
    const r = await run(
      ["probe", "--from", "builder", "--model", "gpt-9", "--scope", "fleet"],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("not saved");
    expect(existsSync(savedFile(root, "probe", home))).toBe(false);
  });

  test("--scope fleet writes no template file and says it needs a FleetCommand repo when there is none", async () => {
    const root = project("save-fleet-none");
    const r = await run(
      ["probe", "--from", "builder", "--scope", "fleet", "--why", "wanted"],
      home,
      root,
    );
    expect(existsSync(savedFile(root, "probe", home))).toBe(false);
    expect(r.code).toBe(1);
    expect(r.err).toContain("FleetCommand");
  });

  test("--scope fleet writes no template file and adds one FleetCommand Task holding the whole template and the reason", async () => {
    // A fleet home inside a FleetCommand checkout: <repo>/.fleet/home, with <repo>/.git.
    const repo = join(base, "fleet-x", "FleetCommand");
    mkdirSync(join(repo, ".git"), { recursive: true });
    const fleetHome = join(repo, ".fleet", "home");
    const plugins = join(fleetHome, ".claude", "plugins", "cache", "market");
    skill(join(plugins, "mattpocock-skills", "1.0.0", "skills", "tdd"));
    const root = project("save-fleet");
    const r = await run(
      [
        "godot-netcode",
        "--from",
        "builder",
        "--kit",
        "godot",
        "--scope",
        "fleet",
        "--why",
        "Godot netcode work needs it",
      ],
      fleetHome,
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Task \S+ created in FleetCommand's plan/);
    expect(existsSync(savedFile(root, "godot-netcode", fleetHome))).toBe(false);
    const planText = readFileSync(
      join(repo, ".fleet", "ledger", "plan.json"),
      "utf8",
    );
    expect(planText).toContain("godot-netcode");
    expect(planText).toContain("Godot netcode work needs it");
  });

  test("--json after a save says where it went", async () => {
    const root = project("save-json");
    const r = await run(["probe", "--from", "builder", "--json"], home, root);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.saved).toBe(true);
    expect(j.scope).toBe("project");
    expect(j.path).toBe(savedFile(root, "probe", home));
  });
});

describe("main routes `agent template new`", () => {
  test("through the command line entry", async () => {
    const out: string[] = [];
    const code = await main(
      [
        "agent",
        "template",
        "new",
        "probe",
        "--from",
        "builder",
        "--dry-run",
        "--root",
        join(base, "nowhere"),
      ],
      (l) => out.push(l),
      () => {},
    );
    // The real home may lack the builder's skill, so the exit code is not the point: it ran.
    expect(typeof code).toBe("number");
    expect(out.join("\n")).toContain('slug = "probe"');
  });
});

// Task P29.SS3.SH1.T1: `--trial`, and what a level agent may save.
describe("a level agent saves only a narrow trial template", () => {
  const home = fakeHome("level-home");
  const TASK = "P1.SS1.SH1.T1";

  function planned(name: string): string {
    const root = project(name);
    mkdirSync(dirname(planPath(root)), { recursive: true });
    writeFileSync(
      planPath(root),
      JSON.stringify({
        title: "t",
        project: "p",
        labels: {
          epic: "Planet",
          feature: "Space Station",
          sprint: "Ship",
          task: "Task",
          item: "Target",
        },
        items: [
          ["P1", "epic", null],
          ["P1.SS1", "feature", "P1"],
          ["P1.SS1.SH1", "sprint", "P1.SS1"],
          [TASK, "task", "P1.SS1.SH1"],
        ].map(([id, level, parent]) => ({
          id,
          level,
          parent,
          title: "a title",
          status: "backlog",
          desc: "",
          ...(level === "task"
            ? { ref: 1, after: [], priority: "normal" }
            : {}),
        })),
      }),
    );
    return root;
  }

  async function as(role: string | undefined, root: string, args: string[]) {
    const out: string[] = [];
    const code = await runTemplateNew([...args, "--root", root], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      home,
      platform,
      cwd: root,
      callerLabels: async () =>
        role === undefined
          ? undefined
          : { "fleet.role": role, "fleet.ship": "P1.SS1.SH1" },
    });
    return { code, out: out.join("\n") };
  }

  const NARROW = ["tile-builder", "--from", "builder", "--trial", TASK];

  test("a Captain saves a narrowed copy of builder as a trial", async () => {
    const root = planned("level-ok");
    const r = await as("captain", root, [
      ...NARROW,
      "--tools",
      "Read,Edit,Bash(bun test:*)",
    ]);
    expect(r.code).toBe(0);
    expect(
      readFileSync(savedFile(root, "tile-builder", home), "utf8"),
    ).toContain(`trial = "${TASK}"`);
  });

  test.each([
    ["a scope other than project", [...NARROW, "--scope", "fleet"], "project"],
    [
      "a slug that is built in",
      ["builder", "--trial", TASK],
      "already a template",
    ],
    ["a rank above commander", [...NARROW, "--rank", "captain"], "captain"],
    [
      "a tool builder lacks",
      [...NARROW, "--tools", "Read,WebFetch"],
      "does not have the tool WebFetch",
    ],
    [
      "an MCP server builder lacks",
      [...NARROW, "--mcp", "context7"],
      "does not have the MCP server context7",
    ],
    ["a kit", [...NARROW, "--kit", "godot"], 'no setting "kits"'],
    [
      "another class",
      [...NARROW, "--class", "codex", "--model", "gpt-5"],
      "is not builder's",
    ],
    ["no trial", ["tile-builder", "--from", "builder"], "add --trial"],
  ])("refuses %s", async (what, args, words) => {
    const root = planned(`level-${what.replace(/ /g, "-")}`);
    const r = await as("captain", root, args);
    expect(r.code).toBe(1);
    expect(r.out).toContain(words);
    expect(existsSync(join(root, ".fleet", "agents"))).toBe(false);
  });

  test("refuses a slug the project has saved already", async () => {
    const root = planned("level-saved");
    expect((await as("captain", root, NARROW)).code).toBe(0);
    const again = await as("captain", root, NARROW);
    expect(again.code).toBe(1);
    expect(again.out).toContain("already a template");
  });

  test("an Admiral and a Commodore are held the same; the First Mate and the owner are not", async () => {
    const wide = ["wide", "--from", "builder", "--tools", "Read,WebFetch"];
    for (const role of ["admiral", "commodore"])
      expect((await as(role, planned(`level-${role}`), wide)).code).toBe(1);
    expect((await as(undefined, planned("level-owner"), wide)).code).toBe(0);
  });

  test("--trial names a Task of the plan", async () => {
    const r = await as(undefined, planned("level-no-task"), [
      "x-builder",
      "--from",
      "builder",
      "--trial",
      "P9.T9",
    ]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not a Task of this plan");
  });
});
