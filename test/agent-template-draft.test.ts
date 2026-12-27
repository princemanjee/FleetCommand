// `fleetctl agent template draft` (task P27.SS4.SH1.T4; spec .scratch/settings-agents/spec.md, feature 4):
// one short call to a locked-down Haiku turns a sentence into a template draft. The call is faked
// here; the real one is only checked for the arguments it would run with. Skills live in a stand-in home.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AskDraft,
  DRAFT_ROUTE,
  draftArgv,
  runTemplateDraft,
} from "../src/agent-template-draft.ts";
import { runTemplateNew } from "../src/agent-template-new.ts";
import { planPath } from "../src/plan-store.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-template-draft-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const platform = process.platform as "win32";

function skill(dir: string, description: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: x\ndescription: ${description}\n---\nbody\n`,
  );
}

function fakeHome(name: string): string {
  const home = join(base, name);
  const plugins = join(home, ".claude", "plugins", "cache", "market");
  const s = (p: string, n: string, d: string) =>
    skill(join(plugins, p, "1.0.0", "skills", n), d);
  s("mattpocock-skills", "tdd", "Test-driven development, red green refactor.");
  s("mattpocock-skills", "codebase-design", "Keep modules small.");
  s("pl-code-review", "code-reviewer", "Reviews a diff.");
  skill(join(home, ".claude", "skills", "netcode-notes"), "Notes on netcode.");
  return home;
}

function project(name: string): string {
  const root = join(base, name);
  mkdirSync(root, { recursive: true });
  return root;
}

const JOB =
  "reviews Godot netcode for desync and proves it in a two-client run";

const goodReply = {
  slug: "godot-netcode",
  from: "back-end",
  kits: ["godot"],
  role: "Netcode reviewer for {task}: finds desync and proves it in a two-client run.",
  model: "sonnet",
  effort: "medium",
  skills: ["mattpocock-skills:tdd", "netcode-notes"],
  tools: ["Read", "Grep", "Bash(godot:*)"],
  mcp: ["context7"],
  read_only: false,
  done: "A two-client run shows the desync, then shows it gone.",
};

interface Seen {
  system: string;
  user: string;
}

function fakeAsk(reply: unknown, seen: Seen[] = []): AskDraft {
  return async (system, user) => {
    seen.push({ system, user });
    return {
      text: typeof reply === "string" ? reply : JSON.stringify(reply),
      model: "claude-haiku-5-5",
      usage: { input: 1200, cached: 0, cacheWrite: 0, output: 300 },
    };
  };
}

async function run(
  args: string[],
  home: string,
  root: string,
  ask: AskDraft,
  record?: (r: unknown) => void,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTemplateDraft(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home,
    platform,
    cwd: root,
    ask,
    record: (r) => (record === undefined ? undefined : record(r)),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const filesIn = (root: string): string[] => {
  const dir = join(root, ".fleet", "agents");
  return existsSync(dir) ? readdirSync(dir) : [];
};

describe("template draft", () => {
  const home = fakeHome("home");

  test("prints a draft made of names that exist, with its check, and writes nothing", async () => {
    const root = project("good");
    const r = await run([JOB, "--root", root], home, root, fakeAsk(goodReply));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain('slug = "godot-netcode"');
    expect(r.out).toContain('kits = [ "godot" ]');
    expect(r.out).toContain("mattpocock-skills:tdd");
    expect(r.out).toMatch(/check: ok/);
    expect(r.out).toContain("draft only: nothing written");
    expect(r.out).toContain("fleetctl agent template new godot-netcode");
    expect(filesIn(root)).toEqual([]);
  });

  test("names that do not exist are dropped and listed, and the rest still checks", async () => {
    const root = project("invented");
    const reply = {
      ...goodReply,
      from: "ghost-template",
      kits: ["godot", "no-such-kit"],
      skills: ["mattpocock-skills:tdd", "made-up-skill", "plug:nothing"],
      tools: ["Read", "TeleportTool"],
      mcp: ["context7", "imaginary-server"],
    };
    const r = await run([JOB, "--root", root], home, root, fakeAsk(reply));
    expect(r.code).toBe(0);
    expect(r.out).toContain("dropped (not found):");
    for (const n of [
      "template ghost-template",
      "kit no-such-kit",
      "skill made-up-skill",
      "skill plug:nothing",
      "tool TeleportTool",
      "MCP server imaginary-server",
    ])
      expect(r.out).toContain(n);
    expect(r.out).not.toContain('"made-up-skill"');
    expect(r.out).not.toContain('imaginary-server"');
    expect(r.out).toMatch(/check: ok/);
    expect(filesIn(root)).toEqual([]);
  });

  test("--json shows the route (haiku, low, no tools, no MCP), the draft, the dropped names and the check", async () => {
    const root = project("json");
    const r = await run(
      [JOB, "--json", "--root", root],
      home,
      root,
      fakeAsk({ ...goodReply, kits: ["nope"] }),
    );
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.call).toEqual({
      class: "claude-code",
      model: "haiku",
      effort: "low",
      tools: [],
      mcp: [],
    });
    expect(j.job).toBe(JOB);
    expect(j.saved).toBe(false);
    expect(j.draft.slug).toBe("godot-netcode");
    expect(j.draft.kits).toEqual([]);
    expect(j.dropped).toEqual([{ kind: "kit", name: "nope" }]);
    expect(j.check.ok).toBe(true);
    expect(j.tokens.output).toBe(300);
    expect(filesIn(root)).toEqual([]);
  });

  test("the real call runs on haiku at low effort with no tools and no MCP servers", () => {
    expect(DRAFT_ROUTE).toEqual({
      class: "claude-code",
      model: "haiku",
      effort: "low",
      tools: [],
      mcp: [],
    });
    const a = draftArgv("SYSTEM");
    const at = (flag: string) => a[a.indexOf(flag) + 1];
    expect(at("--model")).toBe("haiku");
    expect(at("--effort")).toBe("low");
    expect(at("--tools")).toBe("");
    expect(a).toContain("--strict-mcp-config");
    expect(at("--mcp-config")).toBe('{"mcpServers":{}}');
    expect(a).toContain("--no-session-persistence");
    expect(at("--system-prompt")).toBe("SYSTEM");
  });

  test("the prompt carries the job and the templates, kits, skills, tools and MCP servers", async () => {
    const root = project("prompt");
    const seen: Seen[] = [];
    await run([JOB, "--root", root], home, root, fakeAsk(goodReply, seen));
    const all = `${seen[0]?.system}\n${seen[0]?.user}`;
    expect(seen).toHaveLength(1);
    expect(seen[0]?.user).toContain(JOB);
    for (const n of [
      "back-end",
      "builder",
      "godot",
      "read-only-review",
      "mattpocock-skills:tdd",
      "Test-driven development",
      "netcode-notes",
      "Grep",
      "context7",
    ])
      expect(all).toContain(n);
  });

  test("--from starts the draft from that template; an unknown --from stops before any call", async () => {
    const root = project("from");
    const seen: Seen[] = [];
    const ok = await run(
      [JOB, "--from", "builder", "--root", root],
      home,
      root,
      fakeAsk({ ...goodReply, from: undefined }, seen),
    );
    expect(ok.code).toBe(0);
    expect(ok.out).toContain(
      "fleetctl agent template new godot-netcode --from builder",
    );
    expect(seen[0]?.user).toContain("builder");

    const bad = await run(
      [JOB, "--from", "ghost", "--root", root],
      home,
      root,
      fakeAsk(goodReply, seen),
    );
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("no template named ghost");
    expect(seen).toHaveLength(1);
  });

  test("with the model unreachable it says so plainly, prints no draft and exits 1", async () => {
    const root = project("down");
    const down: AskDraft = async () => {
      throw new Error("could not start claude: spawn claude ENOENT");
    };
    const r = await run([JOB, "--root", root], home, root, down);
    expect(r.code).toBe(1);
    expect(r.err).toContain("could not reach the model");
    expect(r.err).toContain("spawn claude ENOENT");
    expect(r.out).toBe("");
    expect(filesIn(root)).toEqual([]);
  });

  test("an answer that is not a JSON template exits 1 and says so", async () => {
    const root = project("prose");
    const r = await run(
      [JOB, "--root", root],
      home,
      root,
      fakeAsk("Sure! Here is a template for you."),
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("did not answer with a template as JSON");
    expect(r.out).toBe("");
  });

  test("a reply in a code fence is read; a slug that is already a template gets a free one", async () => {
    const root = project("fence");
    const r = await run(
      [JOB, "--root", root],
      home,
      root,
      fakeAsk(
        "```json\n" +
          JSON.stringify({ ...goodReply, slug: "builder" }) +
          "\n```",
      ),
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain('slug = "builder-2"');
  });

  test("a draft that fails the check says so, exits 1 and still writes nothing", async () => {
    const root = project("failing");
    const r = await run(
      [JOB, "--root", root],
      home,
      root,
      fakeAsk({
        ...goodReply,
        model: "gpt-9",
        read_only: true,
        tools: ["Read", "Edit"],
      }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("check: failed");
    expect(r.out).toContain('model "gpt-9" is not a model of class');
    expect(filesIn(root)).toEqual([]);
  });

  test("the call's tokens are handed to the recorder", async () => {
    const root = project("tokens");
    const got: unknown[] = [];
    await run([JOB, "--root", root], home, root, fakeAsk(goodReply), (r) =>
      got.push(r),
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      model: "claude-haiku-5-5",
      tokens: { input: 1200, output: 300 },
    });
  });

  test("template new with the draft's own fields and --dry-run passes the same check", async () => {
    const root = project("roundtrip");
    const r = await run(
      [JOB, "--json", "--root", root],
      home,
      root,
      fakeAsk(goodReply),
    );
    const d = JSON.parse(r.out).draft;
    const out: string[] = [];
    const code = await runTemplateNew(
      [
        d.slug,
        "--from",
        d.from,
        ...d.kits.flatMap((k: string) => ["--kit", k]),
        "--model",
        d.model,
        "--effort",
        d.effort,
        "--skills",
        d.skills.join(","),
        "--tools",
        d.tools.join(","),
        "--mcp",
        d.mcp.join(","),
        "--dry-run",
        "--root",
        root,
      ],
      { out: (l) => out.push(l), err: () => {}, home, platform, cwd: root },
    );
    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(/check: ok/);
  });

  test("a job in words is required", async () => {
    const root = project("usage");
    const r = await run(["--root", root], home, root, fakeAsk(goodReply));
    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage: fleetctl agent template draft");
  });
});

// Task P29.SS3.SH1.T1: finished Tasks of one kind as the examples of a specialized template.
describe("template draft --from <tasks>", () => {
  const home = fakeHome("from-tasks-home");
  const ids = [1, 2, 3, 4].map((n) => `P1.SS1.SH1.T${n}`);
  const root = project("from-tasks");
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
        ...ids.map((id) => [id, "task", "P1.SS1.SH1"]),
      ].map(([id, level, parent], i) => ({
        id,
        level,
        parent,
        title: `Add a FleetView tile for thing${i}`,
        status: "backlog",
        desc: `Shows thing${i}.`,
        ...(level === "task" ? { ref: i, after: [], priority: "normal" } : {}),
        // The first three Tasks are done and accepted; the fourth is the next of the kind.
        ...(level === "task" && i < 6
          ? {
              status: "done",
              accepted: { words: "good", at: "2026-12-20T00:00:00Z" },
            }
          : {}),
      })),
    }),
  );
  const reply = {
    ...goodReply,
    slug: "tile-builder",
    from: null,
    tools: ["Read", "Edit", "Bash(bun test:*)", "WebFetch"],
  };

  test("puts the three Tasks in the call, saves nothing, and prints a save as a trial", async () => {
    const seen: Seen[] = [];
    const r = await run(
      ["--from", ids.slice(0, 3).join(","), "--root", root],
      home,
      root,
      fakeAsk(reply, seen),
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    for (const id of ids.slice(0, 3)) expect(seen[0]?.user).toContain(id);
    expect(seen[0]?.user).toContain("Shows thing4.");
    expect(seen[0]?.user).toContain('Start from the template "builder"');
    expect(seen[0]?.user.endsWith("MCP servers: ")).toBe(true);
    expect(r.out).toContain("tool WebFetch");
    expect(r.out).toContain("MCP server context7");
    expect(r.out).toContain(`--scope project --trial ${ids[3]}`);
    expect(filesIn(root)).toEqual([]);
  });

  test("refuses fewer than three, and a Task the plan lacks", async () => {
    const two = await run(
      ["--from", ids.slice(0, 2).join(",")],
      home,
      root,
      fakeAsk(reply),
    );
    expect(two.code).toBe(1);
    expect(two.err).toContain("3 different Tasks");
    const gone = await run(
      ["--from", `${ids[0]},${ids[1]},P9.T9`],
      home,
      root,
      fakeAsk(reply),
    );
    expect(gone.code).toBe(1);
    expect(gone.err).toContain("no Task P9.T9");
  });
});
