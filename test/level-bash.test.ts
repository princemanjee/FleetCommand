// Plan task P28.SS2.SH1.T1, review findings 4 and 5: the shell of an orchestrator below the
// First Mate is held to the commands its template names. Refusing Edit and Write by name guards
// nothing while any shell command runs, so `fleetctl guard level` judges each command before it
// runs. These tests run the rule and the hook as the harness calls it; no core and no model.
// The same command on macOS and Windows: bun test test/level-bash.test.ts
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
import { builtinTemplates, toAgentTemplate } from "../src/agent-templates.ts";
import { runGuardCommand } from "../src/command-guard-cli.ts";
import {
  bashPatterns,
  checkLevelCommand,
  commandParts,
  LEVEL_DENIED_COMMANDS,
  runLevelHook,
} from "../src/level-bash.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-level-bash-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const patternsOf = (slug: string): string[] =>
  bashPatterns(
    toAgentTemplate(builtinTemplates().find((t) => t.slug === slug) as never)
      .tools.allow,
  );
const CAPTAIN = patternsOf("captain");
const ok = (c: string, p = CAPTAIN) => checkLevelCommand(c, p).allowed;
const why = (c: string, p = CAPTAIN) => checkLevelCommand(c, p).reason ?? "";

/** What Claude Code sends the hook before a shell command. */
const call = (command: string, tool = "Bash"): string =>
  JSON.stringify({ tool_name: tool, tool_input: { command } });

describe("what a Captain's shell may run", () => {
  test("the fleetctl verbs it needs: plan, task, dispatch, inbox, report, status and its own reports", () => {
    for (const c of [
      "fleetctl plan show",
      "fleetctl plan add --level task --parent SH1 --title x",
      "fleetctl task list",
      "fleetctl task show T1",
      "fleetctl dispatch T1 --agent builder",
      "fleetctl inbox list SH1",
      'fleetctl report working "two Tasks dispatched"',
      "fleetctl status",
      "fleetctl status --task T1",
      'fleetctl captain send SH1 "T1 is done" --to admiral',
      "fleetctl captain ack SH1 1",
      "fleetctl ship show SH1",
      "fleetctl.exe status",
      '"fleetctl" status',
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
  });

  test("commands that only read", () => {
    for (const c of [
      "git status",
      "git log --oneline -5",
      "git diff main...HEAD",
      "git show HEAD:README.md",
      "ls -la docs",
      "cat docs/development.md",
      "fleetctl status 2>&1",
      "fleetctl task list 2>/dev/null",
      "git log --oneline | cat",
      "fleetctl status && fleetctl inbox list SH1",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
  });

  test("never a secret, a teardown, a merge or an accept, however it is written", () => {
    for (const c of [
      "fleetctl secret get GITHUB_TOKEN",
      "fleetctl teardown T1",
      "fleetctl ship merge T1",
      "fleetctl task accept T1 looks good",
      "fleetctl accept T1",
      "fleetctl land T1",
      "fleetctl guard off",
      "fleetctl.exe ship merge T1",
      "fleetctl   ship   merge T1",
      "fleetctl status && fleetctl ship merge T1",
      "fleetctl status; fleetctl teardown T1",
      "fleetctl status | fleetctl secret get X",
      "git status\nfleetctl task accept T1 ok",
    ]) {
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
    }
    expect(why("fleetctl ship merge T1")).toContain(
      "fleetctl ship merge is run only by the First Mate or the owner",
    );
    // `task` is a Captain's, `task accept` is not.
    expect(ok("fleetctl task set T1 --status todo")).toBe(true);
    expect(why("fleetctl task accept T1 ok")).toContain("fleetctl task accept");
    // Nothing a template says lifts them.
    for (const d of LEVEL_DENIED_COMMANDS)
      expect(ok(`${d} x`, ["fleetctl", d])).toBe(false);
  });

  test("nothing that changes a file or the repository", () => {
    for (const c of [
      "rm -rf src",
      "git commit -am x",
      "git push",
      "git checkout main",
      "git reset --hard",
      "npm install",
      "bun test",
      "python -c \"open('a','w').write('x')\"",
      "sed -i s/a/b/ a.txt",
      "cp a b",
      "mv a b",
      "touch a",
      "echo x > a.txt",
      "cat a >> b",
      "cat < secrets.txt",
      "fleetctl status > out.txt",
      "ls $(rm -rf src)",
      "ls `rm -rf src`",
      'cat "$(rm x)"',
      "git status && rm -rf src",
      "git log; touch a",
      "ls | xargs rm",
      "ls & rm a",
      "fleetctl ship launch SH2",
      "fleetctl captain stop SH1",
      "fleetctl",
      "gitx status",
      "git statusx",
      "cat 'unclosed",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
    expect(why("rm -rf src")).toContain(
      '"rm -rf src" is not one of the commands your template allows',
    );
    expect(why("echo x > a.txt")).toContain("sends output to a file");
    expect(why("ls $(rm x)")).toContain("runs another command inside itself");
  });

  test("a quoted line is one argument: its separators and marks are text, a substitution in double quotes is not", () => {
    expect(ok('fleetctl report working "done; next: T2 > T3 | all good"')).toBe(
      true,
    );
    expect(ok("fleetctl report working 'costs $(5) `each`'")).toBe(true);
    expect(ok('fleetctl report working "ran $(rm -rf src)"')).toBe(false);
    expect(commandParts("a && b || c; d | e\nf")).toEqual({
      parts: ["a", "b", "c", "d", "e", "f"],
    });
    expect(commandParts("  ")).toEqual({ parts: [] });
    expect(ok("")).toBe(true);
  });
});

describe("an Admiral and a Commodore", () => {
  test("order and read, and dispatch nothing", () => {
    for (const slug of ["admiral", "commodore"]) {
      const p = patternsOf(slug);
      expect(ok("fleetctl plan show", p)).toBe(true);
      expect(ok('fleetctl captain send SH1 "hold" --to captain', p)).toBe(true);
      expect(ok(`fleetctl ${slug} send P1 "x" --to first-mate`, p)).toBe(true);
      expect(ok("fleetctl chain P1", p)).toBe(true);
      expect(ok("git log -3", p)).toBe(true);
      expect(ok("fleetctl dispatch T1", p)).toBe(false);
      expect(ok("fleetctl captain start SH1", p)).toBe(false);
      expect(ok("fleetctl ship merge T1", p)).toBe(false);
      expect(ok("rm a", p)).toBe(false);
    }
  });
});

describe("the hook Claude Code runs before each shell command (fleetctl guard level)", () => {
  test("0 lets a command run; 2 refuses it and tells the agent what to do", () => {
    expect(runLevelHook(call("fleetctl status"), { level: "captain" })).toEqual(
      {
        code: 0,
      },
    );
    const r = runLevelHook(call("fleetctl ship merge T1"), {
      level: "captain",
    });
    expect(r.code).toBe(2);
    expect(r.message).toStartWith(
      "Refused: fleetctl ship merge is run only by the First Mate or the owner",
    );
    expect(r.message).toContain("You are an orchestrator (captain)");
    expect(r.message).toContain("Do not try the same thing another way");
    expect(runLevelHook(call("rm -rf src"), { level: "admiral" }).code).toBe(2);
    expect(
      runLevelHook(call("rm x", "PowerShell"), { level: "captain" }).code,
    ).toBe(2);
    // Another tool is not this hook's to judge.
    expect(
      runLevelHook(JSON.stringify({ tool_name: "Read", tool_input: {} }), {
        level: "captain",
      }).code,
    ).toBe(0);
  });

  test("it fails closed: what it cannot read is refused", () => {
    expect(runLevelHook("not json", { level: "captain" }).code).toBe(2);
    expect(
      runLevelHook(JSON.stringify({ tool_name: "Bash" }), { level: "captain" })
        .code,
    ).toBe(2);
    const none = runLevelHook(call("fleetctl status"), { level: "ensign" });
    expect(none.code).toBe(2);
    expect(none.message).toContain("your template cannot be read");
    // A project copy that fails its check is not a way round the rule.
    const repo = join(base, "broken");
    mkdirSync(join(repo, ".fleet", "agents"), { recursive: true });
    writeFileSync(join(repo, ".fleet", "agents", "captain.toml"), "slug = ");
    expect(
      runLevelHook(call("fleetctl status"), {
        level: "captain",
        repoRoot: repo,
      }).code,
    ).toBe(2);
  });

  test("the project's copy of the template decides what runs", () => {
    const repo = join(base, "narrow");
    mkdirSync(join(repo, ".fleet", "agents"), { recursive: true });
    const text = (
      builtinTemplates().find((t) => t.slug === "captain")?.text as string
    ).replace('  "Bash(fleetctl dispatch:*)",\n', "");
    writeFileSync(join(repo, ".fleet", "agents", "captain.toml"), text);
    const o = { level: "captain", repoRoot: repo };
    expect(runLevelHook(call("fleetctl plan show"), o).code).toBe(0);
    expect(runLevelHook(call("fleetctl dispatch T1"), o).code).toBe(2);
    expect(
      runLevelHook(call("fleetctl dispatch T1"), { level: "captain" }).code,
    ).toBe(0);
  });

  test("fleetctl guard level reads the call from standard input and exits 0 or 2", async () => {
    const run = async (args: string[], stdin: string) => {
      const err: string[] = [];
      const code = await runGuardCommand(args, {
        out: () => {},
        err: (l) => err.push(l),
        stdin: async () => stdin,
      });
      return { code, err: err.join("\n") };
    };
    const level = ["level", "--level", "captain"];
    expect(await run(level, call("git log -1"))).toEqual({ code: 0, err: "" });
    const no = await run(level, call("fleetctl teardown T1"));
    expect(no.code).toBe(2);
    expect(no.err).toContain("Refused: fleetctl teardown");
    const usage = await run(["level"], call("git log"));
    expect(usage.code).toBe(1);
    expect(usage.err).toContain("fleetctl guard level --level");
  });
});
