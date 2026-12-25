// Task P10.SS1.SH1.T148: the edit guard for OpenCode and Antigravity workers, and the report-time
// check for a harness with no enforced hook. Real calls: the hook command dispatch writes into
// `.agents/hooks.json` is run as agy runs it (agy's JSON on standard input, its answer read from
// standard output), and the OpenCode plugin dispatch writes is imported and its
// `tool.execute.before` called as OpenCode calls it.
//   bun test test/heredoc-harnesses.test.ts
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
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  AGY_HOOK_NAME,
  commandOf,
  installGuard,
  OPENCODE_PLUGIN_FILE,
} from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import {
  berthHasEnforcedGuard,
  commandsOfLine,
  HEREDOC_FLAGGED_EVENT,
  heredocWritesIn,
} from "../src/heredoc-report.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { report } from "../src/report.ts";
import { transcriptDirName } from "../src/item-detail.ts";
import { commitBerthWork, proveBerth } from "./berth-work.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-hd-harness-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string): string => {
  const d = join(base, `${name}${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

function findSh(): string {
  if (process.platform !== "win32") return "sh";
  const onPath = spawnSync("where", ["sh"], { encoding: "utf8" });
  if (onPath.status === 0) return onPath.stdout.split(/\r?\n/)[0] as string;
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  const root = resolve(String(exec.stdout ?? "").trim(), "..", "..", "..");
  for (const rel of [
    ["bin", "sh.exe"],
    ["usr", "bin", "sh.exe"],
  ]) {
    const candidate = join(root, ...rel);
    if (existsSync(candidate)) return candidate;
  }
  return "sh";
}

const HEREDOC = "cat > src/a.ts <<'EOF'\nexport const a = 1;\nEOF";

describe("Antigravity: .agents/hooks.json", () => {
  const home = fresh("home");
  const repo = fresh("repo");
  git(repo, "init", "-q");
  commission(repo, { home });
  const berth = join(repo, ".fleet", "spacedock", "cmd-P1.T1");
  mkdirSync(join(berth, ".agents"), { recursive: true });
  git(berth, "init", "-q");
  // An existing hook of the owner's stays.
  writeFileSync(
    join(berth, ".agents", "hooks.json"),
    JSON.stringify({ mine: { PreInvocation: [{ command: "x" }] } }),
  );
  const install = () =>
    installGuard({ berth, repo, task: "P1.T1", harness: "antigravity" });
  const installed = install();
  install(); // twice: replaced, never doubled
  const doc = JSON.parse(
    readFileSync(join(berth, ".agents", "hooks.json"), "utf8"),
  );

  test("writes a PreToolUse hook on run_command beside the existing hooks", () => {
    expect(installed?.file).toBe(join(berth, ".agents", "hooks.json"));
    expect(Object.keys(doc).sort()).toEqual([AGY_HOOK_NAME, "mine"].sort());
    const g = doc[AGY_HOOK_NAME].PreToolUse;
    expect(g).toHaveLength(1);
    expect(g[0].matcher).toBe("run_command");
    expect(g[0].hooks[0].command).toContain("guard hook");
    expect(g[0].hooks[0].command).toContain("--harness antigravity");
  });

  test("the file is kept out of the berth's commits", () => {
    expect(git(berth, "status", "--porcelain")).not.toContain("hooks.json");
  });

  const hookCommand: string = doc[AGY_HOOK_NAME].PreToolUse[0].hooks[0].command;
  const call = (commandLine: string) => {
    const r = spawnSync(findSh(), ["-c", hookCommand], {
      cwd: join(berth, ".agents"),
      input: JSON.stringify({
        conversationId: "c",
        hookEventName: "PreToolUse",
        cwd: berth,
        toolCall: {
          id: "toolu_01",
          name: "run_command",
          args: { CommandLine: commandLine },
        },
        stepIdx: 1,
      }),
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
      timeout: 60_000,
    });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr };
  };

  test("a heredoc file write is denied: exit 0 with decision deny on standard output", () => {
    const r = call(HEREDOC);
    expect(r.code).toBe(0);
    const answer = JSON.parse(r.out);
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("Edit guard: refused");
    expect(answer.reason).toContain("edit tool");
    const rec = readLedger(ledgerPath(repo, { home })).records.filter(
      (x) => x.kind === "guard.refused",
    );
    expect(
      rec.some((x) => {
        const d = x.data as { rule?: string; harness?: string; tool?: string };
        return (
          d.rule === "heredoc-file-write" &&
          d.harness === "antigravity" &&
          d.tool === "run_command"
        );
      }),
    ).toBe(true);
  });

  test("a wrecking command is denied with the command guard's words", () => {
    const answer = JSON.parse(call("rm -rf ~").out);
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("Command guard: refused");
  });

  test("an ordinary command and a heredoc that writes nothing get {} (no decision, normal checks)", () => {
    expect(call("git status").out).toBe("{}");
    expect(call("git commit -F - <<'EOF'\nAdd it\nEOF").out).toBe("{}");
  });

  test("input it cannot read lets the call go on", () => {
    const r = spawnSync(findSh(), ["-c", hookCommand], {
      cwd: berth,
      input: "not json",
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
      timeout: 60_000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("{}");
  });

  test("commandOf reads agy's CommandLine", () => {
    expect(commandOf({ toolCall: { args: { CommandLine: "ls" } } })).toBe("ls");
  });
});

describe("OpenCode: the plugin dispatch writes", () => {
  const home = fresh("home");
  const repo = fresh("repo");
  git(repo, "init", "-q");
  commission(repo, { home });
  const berth = join(repo, ".fleet", "spacedock", "cmd-P1.T2");
  mkdirSync(berth, { recursive: true });
  git(berth, "init", "-q");
  const installed = installGuard({
    berth,
    repo,
    task: "P1.T2",
    harness: "opencode",
  });

  test("is written under .opencode/plugins and .opencode/plugin, and kept out of commits", () => {
    expect(installed?.file).toBe(
      join(berth, ".opencode", "plugins", OPENCODE_PLUGIN_FILE),
    );
    expect(
      existsSync(join(berth, ".opencode", "plugin", OPENCODE_PLUGIN_FILE)),
    ).toBe(true);
    expect(git(berth, "status", "--porcelain")).not.toContain(".opencode");
  });

  test("a second install replaces the file and never doubles it", () => {
    const file = join(berth, ".opencode", "plugins", OPENCODE_PLUGIN_FILE);
    const before = readFileSync(file, "utf8");
    installGuard({ berth, repo, task: "P1.T2", harness: "opencode" });
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(before.match(/FleetCommandGuard/g)).toHaveLength(1);
  });

  const prior = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  afterAll(() => {
    if (prior === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = prior;
  });
  const load = async () => {
    const mod = await import(
      `${pathToFileURL(installed?.file as string).href}?t=${n++}`
    );
    return mod.FleetCommandGuard({ directory: berth }) as Promise<{
      "tool.execute.before": (
        input: { tool: string },
        output: { args: Record<string, unknown> },
      ) => Promise<void>;
    }>;
  };

  test("a bash heredoc file write throws the guard's words", async () => {
    const hooks = await load();
    await expect(
      hooks["tool.execute.before"](
        { tool: "bash" },
        { args: { command: HEREDOC } },
      ),
    ).rejects.toThrow(/Edit guard: refused.*edit tool/);
    const rec = readLedger(ledgerPath(repo, { home })).records.filter(
      (x) => x.kind === "guard.refused",
    );
    expect(
      rec.some((x) => (x.data as { harness?: string }).harness === "opencode"),
    ).toBe(true);
  });

  test("a wrecking command throws the command guard's words", async () => {
    const hooks = await load();
    await expect(
      hooks["tool.execute.before"](
        { tool: "bash" },
        { args: { command: "rm -rf ~" } },
      ),
    ).rejects.toThrow(/Command guard: refused/);
  });

  test("an ordinary command, a heredoc that writes nothing and another tool run", async () => {
    const hooks = await load();
    const before = hooks["tool.execute.before"];
    await before({ tool: "bash" }, { args: { command: "git status" } });
    await before(
      { tool: "bash" },
      { args: { command: "git commit -F - <<'EOF'\nAdd it\nEOF" } },
    );
    await before({ tool: "edit" }, { args: { filePath: "a.ts" } });
    await before({ tool: "bash" }, { args: {} });
  });
});

describe("a harness with no hook gets none written", () => {
  test("gemini: nothing", () => {
    const berth = fresh("berth");
    expect(
      installGuard({ berth, repo: "/r", task: "T1", harness: "gemini" }),
    ).toBeNull();
    expect(existsSync(join(berth, ".agents"))).toBe(false);
    expect(existsSync(join(berth, ".opencode"))).toBe(false);
  });
});

// ---- The report-time check --------------------------------------------------------------------

const claudeLine = (tool: string, command: string) =>
  JSON.stringify({
    type: "assistant",
    message: {
      id: "m",
      content: [{ type: "tool_use", id: "t", name: tool, input: { command } }],
    },
  });
const agyLine = (CommandLine: string) =>
  JSON.stringify({
    created_at: "2026-12-18T00:00:00Z",
    tool_calls: [{ name: "run_command", args: { CommandLine } }],
  });
const codexLine = (command: string[]) =>
  JSON.stringify({
    type: "response_item",
    payload: {
      type: "function_call",
      name: "shell",
      arguments: JSON.stringify({ command }),
    },
  });

describe("heredocWritesIn: the commands in an agent's transcript", () => {
  test("reads Claude Code, Antigravity and Codex lines", () => {
    expect(commandsOfLine(JSON.parse(claudeLine("Bash", "ls")))).toEqual([
      "ls",
    ]);
    expect(commandsOfLine(JSON.parse(claudeLine("Read", "ls")))).toEqual([]);
    expect(commandsOfLine(JSON.parse(agyLine("pwd")))).toEqual(["pwd"]);
    expect(
      commandsOfLine(JSON.parse(codexLine(["bash", "-lc", "echo hi"]))),
    ).toEqual(["echo hi"]);
  });

  test("flags a heredoc file write in each shape and nothing else", () => {
    const text = [
      claudeLine("Bash", HEREDOC),
      claudeLine("Bash", "git commit -F - <<'EOF'\nx\nEOF"),
      claudeLine("Bash", "git status"),
      claudeLine("PowerShell", "@'\nx\n'@ | Set-Content -Path src\\a.ts"),
      agyLine("cat <<EOF > notes.md\nhello\nEOF"),
      codexLine(["bash", "-lc", "cat >> README.md <<'EOF'\nmore\nEOF"]),
      "not json",
    ].join("\n");
    const flags = heredocWritesIn([{ path: "t.jsonl", text }]);
    expect(flags).toHaveLength(4);
    expect(flags[0]?.source).toBe("t.jsonl#1");
    expect(flags.every((f) => f.reason.length > 0)).toBe(true);
  });

  test("a write to a temp file is not flagged", () => {
    expect(
      heredocWritesIn([
        {
          path: "t.jsonl",
          text: claudeLine("Bash", "cat > /tmp/x <<EOF\nx\nEOF"),
        },
      ]),
    ).toEqual([]);
  });
});

describe("berthHasEnforcedGuard", () => {
  test("true for Claude Code, Antigravity and OpenCode berths; false for Codex's untrusted file and none", () => {
    for (const [harness, expected] of [
      ["claude-code", true],
      ["antigravity", true],
      ["opencode", true],
      ["codex", false],
      ["gemini", false],
    ] as const) {
      const berth = fresh("b");
      git(berth, "init", "-q");
      installGuard({ berth, repo: "/r", task: "T1", harness });
      expect(berthHasEnforcedGuard(berth)).toBe(expected);
    }
  });
});

describe("a done report flags a heredoc-written file when the berth has no enforced hook", () => {
  /** A spacedock with a berth `cmd-P1.T9`, and a fake Claude Code projects folder holding its transcript. */
  function setup(harness: string, lines: string[]) {
    const root = fresh("space");
    git(root, "init", "-q");
    git(root, "config", "user.email", "t@example.invalid");
    git(root, "config", "user.name", "t");
    writeFileSync(join(root, "a.txt"), "a\n");
    git(root, "add", "a.txt");
    git(root, "commit", "-q", "-m", "init");
    const berth = join(root, ".fleet", "spacedock", "cmd-P1.T9");
    mkdirSync(join(root, ".fleet", "spacedock"), { recursive: true });
    git(root, "worktree", "add", "-q", "-b", "fleet/cmd/P1.T9", berth);
    installGuard({ berth, repo: root, task: "P1.T9", harness });
    commitBerthWork(berth);
    const projects = fresh("projects");
    const top = git(berth, "rev-parse", "--show-toplevel").trim();
    const dir = join(projects, transcriptDirName(top));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "s.jsonl"), `${lines.join("\n")}\n`);
    return { root, berth, projects, mirror: fresh("mirror") };
  }
  const opts = (s: { berth: string; projects: string; mirror: string }) => ({
    cwd: s.berth,
    mirrorDir: s.mirror,
    push: false,
    transcripts: s.projects,
    heredocScan: { claudeProjects: s.projects },
  });

  test("Gemini (no hook): flagged in the result and in the ledger; the report still lands", async () => {
    const s = setup("gemini", [claudeLine("Bash", HEREDOC)]);
    const r = await report(
      { state: "done", line: "finished", proof: await proveBerth(s.berth) },
      opts(s),
    );
    expect(r.record.kind).toBe("ship.report");
    expect(r.heredocWrites).toHaveLength(1);
    expect(r.heredocWrites?.[0]).toContain("src/a.ts");
    const flagged = readLedger(ledgerPath(s.root)).records.filter(
      (x) => x.kind === HEREDOC_FLAGGED_EVENT,
    );
    expect(flagged).toHaveLength(1);
    expect((flagged[0]?.data as { count: number }).count).toBe(1);
  });

  test("Claude Code (hook enforced): not scanned, nothing flagged", async () => {
    const s = setup("claude-code", [claudeLine("Bash", HEREDOC)]);
    const r = await report(
      { state: "done", line: "finished", proof: await proveBerth(s.berth) },
      opts(s),
    );
    expect(r.heredocWrites).toBeUndefined();
  });

  test("no heredoc write, or a state other than done: nothing flagged", async () => {
    const clean = setup("gemini", [claudeLine("Bash", "git status")]);
    expect(
      (
        await report(
          { state: "done", line: "ok", proof: await proveBerth(clean.berth) },
          opts(clean),
        )
      ).heredocWrites,
    ).toBeUndefined();
    const working = setup("gemini", [claudeLine("Bash", HEREDOC)]);
    expect(
      (await report({ state: "working", line: "ok" }, opts(working)))
        .heredocWrites,
    ).toBeUndefined();
  });

  test("heredocScan null skips the check", async () => {
    const s = setup("gemini", [claudeLine("Bash", HEREDOC)]);
    const r = await report(
      { state: "done", line: "ok", proof: await proveBerth(s.berth) },
      { ...opts(s), heredocScan: null },
    );
    expect(r.heredocWrites).toBeUndefined();
  });
});
