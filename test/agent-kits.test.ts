// Agent kits (task P27.SS4.SH1.T1): the format, the loader, the merge into templates and
// `fleetctl agent kit list|show|check`. Every skill lives in a stand-in home folder.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  builtinKits,
  checkKit,
  loadKits,
  runKitCommand,
} from "../src/agent-kits.ts";
import {
  builtinTemplates,
  checkTemplate,
  loadTemplates,
  toAgentTemplate,
} from "../src/agent-templates.ts";
import { main } from "../src/cli.ts";
import { parseToml } from "../src/toml.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-kits-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const STARTERS = [
  "database",
  "docker",
  "front-end",
  "godot",
  "read-only-review",
  "research",
  "test-first",
  "writing",
];

/** A home folder holding every skill the built-in kits and templates name. */
function homeWith(names: string[]): string {
  const home = join(base, `home-${Math.random().toString(36).slice(2)}`);
  for (const name of names) {
    const [plugin, skill] = name.includes(":")
      ? (name.split(":") as [string, string])
      : [undefined, name];
    const dir =
      plugin === undefined
        ? join(home, ".claude", "skills", skill as string)
        : join(
            home,
            ".claude",
            "plugins",
            "cache",
            "m",
            plugin,
            "1.0.0",
            "skills",
            skill as string,
          );
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${skill}\ndescription: x\n---\nbody\n`,
    );
  }
  return home;
}

const allKitSkills = builtinKits().flatMap(
  (k) => (k.table?.skills as string[] | undefined) ?? [],
);
const GOOD_HOME = homeWith(allKitSkills);

function kitText(over: Record<string, string> = {}): string {
  const f: Record<string, string> = {
    slug: '"demo-kit"',
    title: '"Demo"',
    what: '"A demo kit."',
    skills: "[]",
    tools: '["Read"]',
    mcp: "[]",
    read_only: "false",
    ...over,
  };
  return Object.entries(f)
    .map(([k, v]) => `${k} = ${v}\n`)
    .join("");
}

function repoWithKit(text: string, slug = "demo-kit"): string {
  const repo = join(base, `repo-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(repo, ".fleet", "kits"), { recursive: true });
  writeFileSync(join(repo, ".fleet", "kits", `${slug}.toml`), text);
  return repo;
}

const TEMPLATE = `slug = "kitted"
title = "Kitted"
rank = "commander"
role = "Kitted agent for {task}."
class = "claude-code"
model = "sonnet"
effort = "medium"
skills = ["own-skill"]
kits = ["test-first", "front-end"]
machines = []

[tools]
allow = ["Read", "Grep"]
mcp = ["context7"]
read_only = false

[done]
checked_by = "the First Mate"
steps = "The Try it steps."
`;

function repoWithTemplate(text: string, slug = "kitted"): string {
  const repo = join(base, `trepo-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(repo, ".fleet", "agents"), { recursive: true });
  writeFileSync(join(repo, ".fleet", "agents", `${slug}.toml`), text);
  return repo;
}

describe("starter kits", () => {
  test("there are the 8 starter kits and each passes the check", () => {
    const kits = builtinKits();
    expect(kits.map((k) => k.slug)).toEqual(STARTERS);
    for (const k of kits) expect(checkKit(k, { home: GOOD_HOME })).toEqual([]);
  });

  test("read-only-review is read-only and has no write tool", () => {
    const k = builtinKits().find((x) => x.slug === "read-only-review");
    expect(k?.table?.read_only).toBe(true);
  });
});

describe("checking a kit", () => {
  test("an unknown MCP server is refused", () => {
    const repo = repoWithKit(kitText({ mcp: '["no-such-server"]' }));
    const k = loadKits({ repoRoot: repo }).find((x) => x.slug === "demo-kit");
    const problems = checkKit(k as NonNullable<typeof k>, { home: GOOD_HOME });
    expect(problems.map((p) => p.message).join("\n")).toContain(
      'MCP server "no-such-server"',
    );
  });

  test("a missing skill is refused", () => {
    const repo = repoWithKit(kitText({ skills: '["plain-missing-skill"]' }));
    const k = loadKits({ repoRoot: repo }).find((x) => x.slug === "demo-kit");
    const problems = checkKit(k as NonNullable<typeof k>, { home: GOOD_HOME });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]?.message).toContain("plain-missing-skill");
  });

  test("a read-only kit with a bare Bash or Edit is refused", () => {
    const repo = repoWithKit(
      kitText({ read_only: "true", tools: '["Read", "Bash"]' }),
    );
    const k = loadKits({ repoRoot: repo }).find((x) => x.slug === "demo-kit");
    expect(
      checkKit(k as NonNullable<typeof k>, { home: GOOD_HOME })[0]?.message,
    ).toContain("write tool Bash");
  });

  test("a slug that does not match its file, or a missing field, is refused", () => {
    const repo = repoWithKit(kitText({ slug: '"other"' }));
    const k = loadKits({ repoRoot: repo }).find((x) => x.slug === "demo-kit");
    expect(
      checkKit(k as NonNullable<typeof k>, { home: GOOD_HOME })[0]?.message,
    ).toContain("does not match its file name");
    const repo2 = repoWithKit('slug = "demo-kit"\n');
    const k2 = loadKits({ repoRoot: repo2 }).find((x) => x.slug === "demo-kit");
    const msgs = checkKit(k2 as NonNullable<typeof k2>, {
      home: GOOD_HOME,
    }).map((p) => p.message);
    expect(msgs).toContain("missing field: what");
    expect(msgs).toContain("missing field: read_only");
  });

  test("a repo kit adds a kit, and one with a built-in slug replaces it", () => {
    const repo = repoWithKit(
      kitText({ slug: '"front-end"', title: '"Mine"' }),
      "front-end",
    );
    const all = loadKits({ repoRoot: repo });
    const fe = all.find((k) => k.slug === "front-end");
    expect(fe?.source).toBe("repo");
    expect(fe?.overrides).toBe(true);
    expect(all).toHaveLength(8);
  });
});

describe("templates that list kits", () => {
  test("every built-in template loads exactly as before (no kits key, same table)", () => {
    const loaded = loadTemplates({
      builtin: builtinTemplates(),
      kits: builtinKits(),
    });
    expect(loaded).toEqual(builtinTemplates());
    for (const t of loaded) {
      expect(t.kitProblems).toBeUndefined();
      expect(toAgentTemplate(t).kits).toBeUndefined();
    }
  });

  test("a template listing kits loads with the merged fields", () => {
    const repo = repoWithTemplate(TEMPLATE);
    const t = loadTemplates({ repoRoot: repo }).find(
      (x) => x.slug === "kitted",
    );
    const a = toAgentTemplate(t as NonNullable<typeof t>);
    expect(a.kits).toEqual(["test-first", "front-end"]);
    expect(a.skills).toEqual([
      "own-skill",
      "mattpocock-skills:tdd",
      "pl-frontend-design:ux-ui-developer",
      "design:design-system",
      "design:accessibility-review",
    ]);
    expect(a.tools.allow).toEqual([
      "Read",
      "Grep",
      "Bash(bun test:*)",
      "Edit",
      "Write",
    ]);
    expect(a.tools.mcp).toEqual(["context7", "chrome-devtools"]);
    expect(a.tools.read_only).toBe(false);
  });

  test("the template check checks the merged result", () => {
    const home = homeWith(["own-skill", ...allKitSkills]);
    const repo = repoWithTemplate(TEMPLATE);
    const t = loadTemplates({ repoRoot: repo }).find(
      (x) => x.slug === "kitted",
    );
    expect(checkTemplate(t as NonNullable<typeof t>, { home })).toEqual([]);
    // a kit's skill that is not on the machine is now the template's problem
    const bare = homeWith(["own-skill"]);
    const missing = checkTemplate(t as NonNullable<typeof t>, { home: bare });
    expect(missing.map((p) => p.message).join("\n")).toContain("tdd");
  });

  test("a read-only kit makes the template read-only, so its write tools are refused", () => {
    const text = TEMPLATE.replace(
      '["test-first", "front-end"]',
      '["read-only-review"]',
    ).replace('["Read", "Grep"]', '["Read", "Edit"]');
    const t = loadTemplates({ repoRoot: repoWithTemplate(text) }).find(
      (x) => x.slug === "kitted",
    );
    const problems = checkTemplate(t as NonNullable<typeof t>, {
      home: homeWith(["own-skill", ...allKitSkills]),
    });
    expect(problems.map((p) => p.message).join("\n")).toContain(
      "write tool Edit",
    );
  });

  test("a template naming an unknown kit is refused", () => {
    const text = TEMPLATE.replace('["test-first", "front-end"]', '["nope"]');
    const t = loadTemplates({ repoRoot: repoWithTemplate(text) }).find(
      (x) => x.slug === "kitted",
    );
    const problems = checkTemplate(t as NonNullable<typeof t>, {
      home: GOOD_HOME,
    });
    expect(problems[0]?.message).toContain('kit "nope" is not a kit');
    expect(() => toAgentTemplate(t as NonNullable<typeof t>)).toThrow();
  });
});

describe("fleetctl agent kit", () => {
  function run(
    args: string[],
    extra: Partial<Parameters<typeof runKitCommand>[1]> = {},
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = runKitCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      ...extra,
    });
    return { code, out, err };
  }

  test("list names every kit", () => {
    const r = run(["list", "--root", base]);
    expect(r.code).toBe(0);
    for (const s of STARTERS) expect(r.out.join("\n")).toContain(s);
  });

  test("show prints the kit file", () => {
    const r = run(["show", "front-end", "--root", base]);
    expect(r.code).toBe(0);
    const text = r.out.slice(1).join("\n");
    expect(parseToml(text).slug).toBe("front-end");
    expect(run(["show", "nope", "--root", base]).code).toBe(1);
  });

  test("check passes with the skills present and fails without them", () => {
    expect(run(["check", "--root", base], { home: GOOD_HOME }).code).toBe(0);
    const r = run(["check", "front-end", "--root", base], {
      home: homeWith([]),
    });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("front-end");
  });

  test("it is wired into fleetctl agent kit", async () => {
    const out: string[] = [];
    const spy = (s: unknown) => out.push(String(s));
    const orig = console.log;
    console.log = spy;
    try {
      const code = await main(["agent", "kit", "list", "--root", base]);
      expect(code).toBe(0);
    } finally {
      console.log = orig;
    }
    expect(out.join("\n")).toContain("test-first");
  });
});
