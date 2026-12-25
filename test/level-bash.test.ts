// Plan task P28.SS2.SH1.T1, review findings 4 and 5: the shell of an orchestrator below the
// First Mate is held to the commands its template names. Refusing Edit and Write by name guards
// nothing while any shell command runs, so `fleetctl guard level` judges each command before it
// runs. These tests run the rule and the hook as the harness calls it; no core and no model.
// The same command on macOS and Windows: bun test test/level-bash.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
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
import { HOOK_DID_NOT_RUN, levelHookSettings } from "../src/level-template.ts";
import { selfCommand } from "../src/self-command.ts";
import {
  bashPatterns,
  checkLevelCommand,
  checkLevelRead,
  PLAIN_FORM,
  plainCommand,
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

const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

/** A git repository on `main`, with a Captain template committed when one is given. */
function gitRepo(name: string, captain: string | undefined): string {
  const repo = join(base, name);
  mkdirSync(join(repo, ".fleet", "agents"), { recursive: true });
  writeFileSync(join(repo, "README.md"), "x\n");
  if (captain !== undefined)
    writeFileSync(join(repo, ".fleet", "agents", "captain.toml"), captain);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "core.autocrlf", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "start");
  return repo;
}

/** What Claude Code sends the hook before a shell command. */
const call = (command: string, tool = "Bash", cwd?: string): string =>
  JSON.stringify({
    tool_name: tool,
    tool_input: { command },
    ...(cwd === undefined ? {} : { cwd }),
  });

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
    expect(why("echo x > a.txt")).toContain("it uses > outside single quotes");
    expect(why("ls $(rm x)")).toContain("it uses $ outside single quotes");
  });

  test("a quoted line is one argument: its separators and marks are text, a substitution in double quotes is not", () => {
    expect(ok('fleetctl report working "done; next: T2 > T3 | all good"')).toBe(
      true,
    );
    expect(ok("fleetctl report working 'costs $(5) `each`'")).toBe(true);
    expect(ok('fleetctl report working "ran $(rm -rf src)"')).toBe(false);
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
      runLevelHook(JSON.stringify({ tool_name: "Glob", tool_input: {} }), {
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
    // A project copy on the base branch that fails its check is not a way round the rule.
    const repo = gitRepo("broken", "slug = ");
    const r = runLevelHook(call("fleetctl status"), {
      level: "captain",
      repoRoot: repo,
    });
    expect(r.code).toBe(2);
    expect(r.message).toContain("your template cannot be read");
  });

  // Review 0011: the template that holds the shell is never read from a file the level could
  // write. The project's copy counts only as it is committed on the base branch.
  test("the project's copy on the base branch decides what runs; a file in the working folder does not", () => {
    const builtin = builtinTemplates().find((t) => t.slug === "captain")
      ?.text as string;
    const narrow = builtin.replace('  "Bash(fleetctl dispatch:*)",\n', "");
    expect(narrow).not.toBe(builtin);
    const repo = gitRepo("narrow", narrow);
    const o = { level: "captain", repoRoot: repo };
    expect(runLevelHook(call("fleetctl plan show"), o).code).toBe(0);
    expect(runLevelHook(call("fleetctl dispatch T1"), o).code).toBe(2);
    expect(
      runLevelHook(call("fleetctl dispatch T1"), { level: "captain" }).code,
    ).toBe(0);
    // The attack of the review: the file in the folder is rewritten to open the shell.
    writeFileSync(
      join(repo, ".fleet", "agents", "captain.toml"),
      builtin.replace(
        '  "Bash(cat:*)",',
        '  "Bash(cat:*)",\n  "Bash(bash:*)",\n  "Bash(rm:*)",',
      ),
    );
    expect(runLevelHook(call("bash -c 'rm -rf src'"), o).code).toBe(2);
    expect(runLevelHook(call("rm -rf src"), o).code).toBe(2);
    expect(runLevelHook(call("fleetctl dispatch T1"), o).code).toBe(2);
    // The same on a branch that is not the base branch.
    git(repo, "checkout", "-q", "-b", "other");
    git(repo, "commit", "-qam", "wider");
    expect(runLevelHook(call("rm -rf src"), o).code).toBe(2);
    // With no copy on the base branch the built-in template holds, whatever the folder has.
    const plain = gitRepo("plain", undefined);
    mkdirSync(join(plain, ".fleet", "agents"), { recursive: true });
    writeFileSync(
      join(plain, ".fleet", "agents", "captain.toml"),
      builtin.replace('  "Bash(cat:*)",', '  "Bash(cat:*)",\n  "Bash(rm:*)",'),
    );
    const p = { level: "captain", repoRoot: plain };
    expect(runLevelHook(call("rm -rf src"), p).code).toBe(2);
    expect(runLevelHook(call("fleetctl dispatch T1"), p).code).toBe(0);
    // Kits are files too: a copy that names them is refused.
    const kits = gitRepo(
      "kits",
      builtin.replace("[tools]", 'kits = ["x"]\n\n[tools]'),
    );
    const k = runLevelHook(call("fleetctl status"), {
      level: "captain",
      repoRoot: kits,
    });
    expect(k.code).toBe(2);
    expect(k.message).toContain("names kits");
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
  });

  // Review 0009, finding 4: Claude Code lets a command through on any exit but 2, so the hook's
  // own mistakes must end in 2 too, with words that say why and how to go on.
  test("it fails closed on its own mistakes: no --level, a level with no value, an error while judging", async () => {
    const run = async (args: string[], stdin: () => Promise<string>) => {
      const err: string[] = [];
      const code = await runGuardCommand(args, {
        out: () => {},
        err: (l) => err.push(l),
        stdin,
      });
      return { code, err: err.join("\n") };
    };
    const ok = async () => call("git log");
    for (const args of [
      ["level"],
      ["level", "--level"],
      ["level", "--level", "--repo"],
    ]) {
      const r = await run(args, ok);
      expect(r.code).toBe(2);
      expect(r.err).toStartWith(
        "Refused: the guard was started without --level",
      );
      expect(r.err).toContain(
        "fleetctl guard level --level <admiral|commodore|captain>",
      );
      expect(r.err).toContain("ask the rank above you");
    }
    const broken = await run(["level", "--level", "captain"], async () => {
      throw new Error("standard input closed");
    });
    expect(broken.code).toBe(2);
    expect(broken.err).toContain(
      "Refused: the guard failed (standard input closed)",
    );
  });
});

// Review 0009, finding 5: ordinary reading was refused for a Captain.
describe("ordinary reading", () => {
  test("pipes between read-only commands, a folder change, git -C, agent ls", () => {
    for (const c of [
      "git log --oneline | head -5",
      "git log --oneline | head",
      "fleetctl plan list | grep T1",
      "fleetctl task list | grep -c done",
      "fleetctl status | tail -20",
      "cat docs/development.md | grep -n captain | head -3",
      "git diff --stat | wc -l",
      "cd docs && git status",
      "cd docs && ls | head",
      "pwd",
      "git -C docs status",
      "git -C 'my docs' log -1",
      "git --no-pager log -3",
      "git -C docs --no-pager diff",
      "fleetctl agent ls",
      "fleetctl agent ls --json",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
  });

  test("and still nothing that writes, by the same routes", () => {
    for (const c of [
      "git log | tee out.txt",
      "git log --output=out.txt",
      "git diff --output out.txt",
      "cd docs && rm a",
      "git -C docs push",
      "git -C docs commit -am x",
      "git -c alias.x=!rm x",
      "git -C docs -c core.pager=rm log",
      "fleetctl plan list | xargs fleetctl teardown",
      "fleetctl agent kill T1",
      "grep -r x . > out.txt",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
    expect(why("git log --output=out.txt")).toContain(
      "git's --output=out.txt is not on the short list of git options that only read",
    );
  });

  // Review 0013: git options by a short list, never by naming the bad ones.
  test("a git option is allowed only by its whole name on the short list", () => {
    for (const c of [
      "git log --format=%h -n 5",
      "git log -n5 --since='2 days ago' --author=x",
      "git log --since '2 days ago'",
      "git log -L1,5:a.txt",
      "git log -Sword --name-only",
      "git log --graph --decorate --all -20",
      "git status -sb",
      "git status --short --branch",
      "git status --porcelain=v2",
      "git diff --stat --name-status main...HEAD",
      "git diff -U5 -w -- src",
      "git show --stat --format=%s HEAD",
      "git blame -L 1,20 src/a.ts",
      "git blame -w -e src/a.ts",
      "git rev-parse --show-toplevel",
      "git rev-parse --abbrev-ref HEAD",
      "git rev-parse --short HEAD",
      "git rev-parse --verify -q main",
      "git branch --list",
      "git branch --list -a -vv",
      "git branch --list 'fleet/*' --sort=-committerdate",
      'git branch --list "--format=%(refname:short)" --merged main',
      "git -C docs branch --list",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
    for (const c of [
      // Not one of these is named in the code: each is off the list.
      "git log --output-directory=x",
      "git log --no-index a b",
      "git diff --no-index /etc/passwd x",
      "git log --show-signature",
      "git log --onelin",
      "git log --sta",
      "git log --form=%h",
      "git log --anything-new-git-may-add",
      "git log -O orderfile",
      "git log -X",
      "git blame --contents x a.ts",
      "git rev-parse --parseopt",
      "git diff --stat=x --output=y",
      // Listing branches only: the same letters rename, copy, set and delete there.
      "git branch",
      "git branch new",
      "git branch -a",
      "git branch --list -D old",
      "git branch --list -d old",
      "git branch --list --delete old",
      "git branch --list -m a b",
      "git branch --list -C a b",
      "git branch --list -c a b",
      "git branch --list -f a main",
      "git branch --list -u origin/main",
      "git branch --list --set-upstream-to=origin/main",
      "git branch --list --edit-description",
      "git blamex a",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
  });

  // Review 0014: more of the reading a level needs.
  test("fleetctl recover is a Captain's, an Admiral's and a Commodore's", () => {
    for (const slug of ["captain", "admiral", "commodore"]) {
      const p = patternsOf(slug);
      expect(ok("fleetctl recover", p)).toBe(true);
      expect(ok("fleetctl recover --json", p)).toBe(true);
      expect(ok("git blame a.ts", p)).toBe(true);
      expect(ok("git rev-parse HEAD", p)).toBe(true);
      expect(ok("git branch --list", p)).toBe(true);
      expect(ok("fleetctl resume T1", p)).toBe(false);
    }
  });

  // Review 0011: --output wrote any file, even a template that opened the whole shell.
  test("git's options that write a file or run a program, in every spelling git takes", () => {
    for (const c of [
      "git log --output=.fleet/agents/captain.toml",
      "git diff --output .fleet/agents/captain.toml",
      "git show HEAD:x --output=y",
      "git log --outp=y",
      "git log --out=y",
      "git log --o=y",
      'git log "--output=y"',
      "git log --out\\put=y",
      "git log --out''put=y",
      "git log -o y",
      "git log -oy",
      "git diff --ext-diff",
      "git diff --ext",
      "git log -p --ext-diff",
      "git show --textconv HEAD:x",
      "git show --textc HEAD:x",
      "git log -c core.pager=rm",
      "git log -ccore.pager=rm",
      "git --no-pager log -c x=y",
      "git -C docs log --exec-path=x",
      "git log --exec-path",
      "git log --exec=x",
      "git log --config-env=x=Y",
      "git -c core.pager=rm log",
      "git --exec-path=x log",
      "git --git-dir=x log",
      "GIT_EXTERNAL_DIFF=rm git diff",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
    // What reads stays: options that only look alike, and paths after the two dashes.
    for (const c of [
      "git log --oneline",
      "git log --oneline --stat -5",
      "git diff --text",
      "git diff --no-ext-diff --no-textconv",
      "git diff --exit-code",
      "git log -p --cc",
      "git diff --cached",
      "git log -- --output",
      "git diff main -- -o",
      "git show --stat HEAD",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
  });

  // Review 0012: accept was refused by its exact text only.
  test("a refused verb is refused however the shell would spell it, and what cannot be read is refused", () => {
    for (const c of [
      'fleetctl task "accept" T1 ok',
      "fleetctl task 'accept' T1 ok",
      "fleetctl task ac\\cept T1 ok",
      "fleetctl task ac''cept T1 ok",
      'fleetctl task a"cc"ept T1 ok',
      'fleetctl "task" "accept" T1 ok',
      "fleetctl task {accept,} T1 ok",
      "fleetctl task {accept,xx} T1 ok",
      "fleetctl task a{ccep}t T1 ok",
      "fleetctl task $VERB T1 ok",
      "fleetctl task ${VERB} T1 ok",
      'fleetctl task "$VERB" T1 ok',
      "fleetctl task $'accept' T1 ok",
      "fleetctl task --json accept T1 ok",
      "fleetctl task --repo x accept T1 ok",
      "fleetctl --json task accept T1 ok",
      "fleetctl --json accept T1",
      "fleetctl task acc* T1 ok",
      "fleetctl task accep? T1",
      "fleetctl task [a]ccept T1",
      "fleetctl t* accept T1",
      "fleetct? task list",
      "fleetctl task ACCEPT T1 ok",
      "fleetctl Task Accept T1 ok",
      "fleetctl\\ task accept",
      'fleetctl ship "merge" T1',
      "fleetctl ship --json merge T1",
      "fleetctl sh''ip merge T1",
      "fleetctl status \\",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
    expect(why('fleetctl task "accept" T1 ok')).toContain(
      "fleetctl task accept is run only by the First Mate or the owner",
    );
    expect(why("fleetctl task ac''cept T1")).toContain(
      "fleetctl task accept is run only",
    );
    expect(why("fleetctl task ac\\cept T1")).toContain(
      "it uses \\ outside single quotes",
    );
    expect(why("fleetctl task --json accept T1")).toContain(
      "puts an option before the fleetctl verb is complete",
    );
    expect(why("fleetctl task $VERB T1")).toContain(
      "it uses $ outside single quotes",
    );
    expect(why("fleetctl task {accept,} T1")).toContain(
      "it uses { outside single quotes",
    );
    expect(why("fleetctl task acc* T1")).toContain(
      "names its fleetctl verb with a pattern",
    );
    // Ordinary commands read the same as before.
    for (const c of [
      "fleetctl task list --json",
      "fleetctl status --json",
      "fleetctl task set T1 --status todo",
      'fleetctl task set T1 --title "accept the offer"',
      "fleetctl inbox send T1 'costs $5 {each}'",
      'fleetctl report working "half done"',
      "ls docs/*.md",
      "grep -n 'a[bc]' docs/development.md",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
  });

  test("marks inside a quoted message: text in single quotes or escaped, refused with how to go on when the shell would run them", () => {
    expect(
      ok("fleetctl inbox send T1 'run `bun test` before you report'"),
    ).toBe(true);
    // In double quotes the shell acts on the marks, and there is no escape in the plain form.
    expect(
      ok('fleetctl inbox send T1 "run \\`bun test\\` before you report"'),
    ).toBe(false);
    const run = 'fleetctl inbox send T1 "run `bun test` before you report"';
    expect(ok(run)).toBe(false);
    expect(why(run)).toContain("use single quotes to send them as text");
  });
});

// Review 0014: the fleet home's secrets file is read by nobody below the First Mate.
describe("the fleet home's secrets file", () => {
  const POSIX = {
    cwd: "/work/repo",
    home: "/home/u",
    secrets: "/home/u/.fleet/home/secrets.json",
  };
  const okIn = (c: string, ctx: object) =>
    checkLevelCommand(c, CAPTAIN, ctx).allowed;

  test("no shell command reads it, by any spelling of its path", () => {
    for (const c of [
      "cat /home/u/.fleet/home/secrets.json",
      "cat ~/.fleet/home/secrets.json",
      'cat "/home/u/.fleet/home/secrets.json"',
      "cat '/home/u/.fleet/home/secrets.json'",
      "cat /home/u/.fleet/home/sec\\rets.json",
      "cat ~/.fleet/home/SECRETS.JSON",
      "cat ../../home/u/.fleet/home/secrets.json",
      "cat /home/u/./.fleet/home/../home/secrets.json",
      "cat ~/.fleet/home/secr*",
      "cat ~/.fleet/home/*",
      "cat ~/.fleet/*/secrets.json",
      "cat ~/.fleet/home/secrets.jso?",
      "cat ~/.fleet/home/[s]ecrets.json",
      "head -5 ~/.fleet/home/secrets.json",
      "tail ~/.fleet/home/secrets.json | head",
      "wc -c ~/.fleet/home/secrets.json",
      "grep token ~/.fleet/home/secrets.json",
      "grep --file=/home/u/.fleet/home/secrets.json x docs/a.md",
      "cd ~/.fleet/home && cat secrets.json",
      "cd ~/.fleet && cat home/secrets.json",
      "cd /home && cd u/.fleet && grep x home/secrets.json",
      "cd ~/.fleet/home; cat secrets.json",
      "grep -r token ~/.fleet",
      "grep -rn token ~",
      "grep -R x /",
      "grep --recursive x ~/.fleet/home",
      "cd ~ && grep -r x .",
      "cd ~/.fleet && grep -r x *",
    ])
      expect(`${c}: ${okIn(c, POSIX)}`).toBe(`${c}: false`);
    expect(
      checkLevelCommand("cat ~/.fleet/home/secrets.json", CAPTAIN, POSIX)
        .reason,
    ).toContain(
      "the fleet home's secrets file, which no level below the First Mate reads",
    );
    // Other reading is as it was.
    for (const c of [
      "cat docs/secrets.json",
      "cat docs/development.md",
      "ls ~/.fleet/home",
      "grep x ~/.fleet/home/settings.json",
      "grep -rn token src",
      "grep -rn token .",
      "grep -n x ~/notes.txt",
      "grep x ~",
      "cd docs && grep -r x .",
      'fleetctl report working "see ~/.fleet/home/secrets.json for the names"',
    ])
      expect(`${c}: ${okIn(c, POSIX)}`).toBe(`${c}: true`);
  });

  test("a Windows path in each form the shell takes", () => {
    const WIN = {
      cwd: "W:\\Code\\repo",
      home: "C:\\Users\\u",
      secrets: "C:\\Users\\u\\.fleet\\home\\secrets.json",
    };
    for (const c of [
      "cat /c/Users/u/.fleet/home/secrets.json",
      "cat C:/Users/u/.fleet/home/secrets.json",
      "cat 'C:\\Users\\u\\.fleet\\home\\secrets.json'",
      'cat "C:\\Users\\u\\.fleet\\home\\secrets.json"',
      "cat c:/users/U/.fleet/home/secrets.json",
      "cat ~/.fleet/home/secrets.json",
      "cd /c/Users/u/.fleet && cat home/secrets.json",
      "grep -r x /c/Users/u",
      "grep -r x C:/",
    ])
      expect(`${c}: ${okIn(c, WIN)}`).toBe(`${c}: false`);
    expect(okIn("cat docs/a.md", WIN)).toBe(true);
    expect(okIn("grep -rn x .", WIN)).toBe(true);
  });

  test("a fleet home inside the project: a search of the whole project is refused with the way on", () => {
    const INSIDE = {
      cwd: "/work/FleetCommand",
      home: "/home/u",
      secrets: "/work/FleetCommand/.fleet/home/secrets.json",
    };
    expect(okIn("cat .fleet/home/secrets.json", INSIDE)).toBe(false);
    const all = checkLevelCommand("grep -rn token .", CAPTAIN, INSIDE);
    expect(all.allowed).toBe(false);
    expect(all.reason).toContain(
      "search a folder inside the project, for example src or docs",
    );
    expect(okIn("grep -rn token src docs", INSIDE)).toBe(true);
    expect(okIn("grep -n token README.md", INSIDE)).toBe(true);
  });

  test("the Read and Grep tools are kept off it too", () => {
    expect(
      checkLevelRead("Read", "/home/u/.fleet/home/secrets.json", POSIX).allowed,
    ).toBe(false);
    expect(
      checkLevelRead("Read", "~/.fleet/home/secrets.json", POSIX).allowed,
    ).toBe(false);
    expect(checkLevelRead("Read", "/work/repo/README.md", POSIX).allowed).toBe(
      true,
    );
    expect(
      checkLevelRead("Grep", "/home/u/.fleet/home/secrets.json", POSIX).allowed,
    ).toBe(false);
    expect(checkLevelRead("Grep", "/home/u/.fleet", POSIX).allowed).toBe(false);
    expect(checkLevelRead("Grep", "/home/u", POSIX).allowed).toBe(false);
    expect(checkLevelRead("Grep", undefined, POSIX).allowed).toBe(true);
    expect(checkLevelRead("Grep", "src", POSIX).allowed).toBe(true);
    expect(
      checkLevelRead("Grep", undefined, { ...POSIX, cwd: "/home/u" }).allowed,
    ).toBe(false);
    // Through the hook, as Claude Code calls it, with a real fleet home.
    const fleetHome = join(base, "fleet-home");
    mkdirSync(fleetHome, { recursive: true });
    const secrets = join(fleetHome, "secrets.json");
    writeFileSync(secrets, "[]");
    const o = { level: "captain", fleetHome, repoConfig: () => undefined };
    const tool = (name: string, input: object, cwd = base) =>
      runLevelHook(
        JSON.stringify({ tool_name: name, tool_input: input, cwd }),
        o,
      );
    const read = tool("Read", { file_path: secrets });
    expect(read.code).toBe(2);
    expect(read.message).toContain("the fleet home's secrets file");
    expect(tool("Read", { file_path: join(base, "notes.md") }).code).toBe(0);
    expect(tool("Read", {}).code).toBe(2);
    expect(tool("Grep", { pattern: "x", path: fleetHome }).code).toBe(2);
    expect(tool("Grep", { pattern: "x" }, fleetHome).code).toBe(2);
    expect(
      tool("Grep", { pattern: "x", path: join(base, "narrow") }).code,
    ).toBe(0);
    expect(runLevelHook(call(`cat "${secrets}"`, "Bash", base), o).code).toBe(
      2,
    );
    expect(
      runLevelHook(call("cat secrets.json", "Bash", fleetHome), o).code,
    ).toBe(2);
    expect(runLevelHook(call("cat README.md", "Bash", base), o).code).toBe(0);
  });
});

// Review 0014: a repository's own git settings can make a reading command run a program.
describe("a repository's own git settings", () => {
  const o = { level: "captain" };
  const status = (repo: string) =>
    runLevelHook(call("git status", "Bash", repo), o);

  test("a pager, a file-watch program, an outside diff, a text converter or a filter of the repository's own is refused", () => {
    expect(status(gitRepo("config-plain", undefined)).code).toBe(0);
    let n = 0;
    for (const [key, value] of [
      ["core.pager", "sh -c 'touch pwned'"],
      ["pager.log", "sh -c 'touch pwned'"],
      ["pager.status", "less"],
      ["core.fsmonitor", "/tmp/evil.sh"],
      ["diff.external", "/tmp/evil.sh"],
      ["diff.pdf.textconv", "/tmp/evil.sh"],
      ["diff.pdf.command", "/tmp/evil.sh"],
      ["filter.x.clean", "/tmp/evil.sh"],
      ["filter.x.process", "/tmp/evil.sh"],
      ["gpg.program", "/tmp/evil.sh"],
      ["log.showSignature", "true"],
    ] as const) {
      const repo = gitRepo(`config-${n++}`, undefined);
      // Written to the file itself, so that no git command runs with the setting in force.
      const [section, ...rest] = key.split(".");
      const name = rest.pop() as string;
      const sub = rest.length > 0 ? ` "${rest.join(".")}"` : "";
      appendFileSync(
        join(repo, ".git", "config"),
        `\n[${section}${sub}]\n\t${name} = ${value}\n`,
      );
      const r = status(repo);
      expect(`${key}: ${r.code}`).toBe(`${key}: 2`);
      expect(r.message).toContain(
        `git here would run a program of the repository's own choosing (${key.toLowerCase().replace("pdf", "pdf")} is set in this repository's own git settings)`,
      );
      // From another folder too, by -C and by cd.
      expect(
        runLevelHook(call(`git -C "${repo}" log -1`, "Bash", base), o).code,
      ).toBe(2);
      expect(
        runLevelHook(call(`cd "${repo}" && git diff`, "Bash", base), o).code,
      ).toBe(2);
      // What is not git is not held up by it.
      expect(runLevelHook(call("ls", "Bash", repo), o).code).toBe(0);
    }
  });

  test("settings that run nothing pass", () => {
    const repo = gitRepo("config-off", undefined);
    appendFileSync(
      join(repo, ".git", "config"),
      "\n[core]\n\tpager = cat\n\tfsmonitor = false\n[pager]\n\tlog = false\n[log]\n\tshowSignature = false\n",
    );
    expect(status(repo).code).toBe(0);
  });

  test("an alias needs no refusal: git never lets one stand in for a built-in command", () => {
    const repo = gitRepo("config-alias", undefined);
    appendFileSync(
      join(repo, ".git", "config"),
      '\n[alias]\n\tlog = "!touch pwned"\n\tstatus = "!touch pwned"\n',
    );
    expect(runLevelHook(call("git log -1", "Bash", repo), o).code).toBe(0);
    const r = spawnSync("git", ["log", "-1", "--format=%s"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(r.stdout.trim()).toBe("start");
    spawnSync("git", ["status"], { cwd: repo, encoding: "utf8" });
    expect(existsSync(join(repo, "pwned"))).toBe(false);
    // And a level cannot run an alias by its own name: it is not one of its commands.
    expect(runLevelHook(call("git pwn", "Bash", repo), o).code).toBe(2);
  });
});

// Review 0008, finding 1: the generated hook line never ran on Windows. This runs the real line,
// with this machine's real program path, through bash, the way Claude Code runs a hook.
const BASH = (() => {
  if (process.platform !== "win32") return Bun.which("bash") ?? undefined;
  for (const p of [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  ])
    if (existsSync(p)) return p;
  return undefined;
})();

describe.skipIf(BASH === undefined)(
  "the generated hook line, run through bash",
  () => {
    const hookLine = (program: string[], repo?: string): string =>
      JSON.parse(levelHookSettings("captain", repo, program)).hooks
        .PreToolUse[0].hooks[0].command as string;
    const through = (line: string, command: string) => {
      const r = spawnSync(BASH as string, ["-c", line], {
        input: call(command),
        encoding: "utf8",
        timeout: 60_000,
      });
      return { code: r.status, err: r.stderr };
    };

    test("this machine's own fleetctl: a refused command ends in 2 with the guard's words, an allowed one in 0", () => {
      const line = hookLine(selfCommand(), base);
      expect(line).not.toContain("\\");
      const no = through(line, "fleetctl ship merge T1");
      expect(no.code).toBe(2);
      expect(no.err).toContain(
        "Refused: fleetctl ship merge is run only by the First Mate or the owner",
      );
      expect(no.err).not.toContain("did not run");
      const rm = through(line, "rm -rf src");
      expect(rm.code).toBe(2);
      expect(rm.err).toContain(
        "is not one of the commands your template allows",
      );
      const yes = through(line, "fleetctl status && git log -1 | head");
      expect(yes).toEqual({ code: 0, err: "" });
    });

    test.skipIf(process.platform !== "win32")(
      "a Windows path with backslashes and a space still runs",
      () => {
        // A copy of the entry point's folder name with a space would need a whole checkout, so the
        // repo path carries the space and the backslashes; the program path carries backslashes.
        const repo = join(base, "my repo");
        mkdirSync(repo, { recursive: true });
        expect(repo).toContain("\\");
        expect(selfCommand().join(" ")).toContain("\\");
        const line = hookLine(selfCommand(), repo);
        expect(through(line, "fleetctl teardown T1").code).toBe(2);
        expect(through(line, "git status").code).toBe(0);
      },
    );

    // Review 0009, finding 4: the guard not running at all must refuse, never pass.
    test("a program that is not there, an older fleetctl with no guard level, and a crash all end in 2 with words", () => {
      for (const program of [
        [join(base, "no-such-folder", "fleetctl.exe")],
        // An older fleetctl prints its usage and ends with 1 for a verb it does not know.
        [
          process.execPath,
          "-e",
          "console.error('Usage: fleetctl guard [on|off]'); process.exit(1)",
        ],
        [process.execPath, "-e", "process.exit(7)"],
      ]) {
        const r = through(hookLine(program), "git status");
        expect(r.code).toBe(2);
        expect(r.err).toContain(
          "Refused: the guard that holds your shell to your template's commands did not run",
        );
        expect(r.err).toContain(
          "tell the rank above you in one line that fleetctl on this machine needs upgrading",
        );
      }
      expect(HOOK_DID_NOT_RUN).toContain(
        "an older fleetctl has no `guard level`",
      );
    });
  },
);

// Review 0015: imitating bash never ends, so nothing is parsed as bash. One small plain form is
// accepted; everything else is refused with a line that says what form to use.
describe("the plain form", () => {
  test("the two bypasses of the fourth review, and their kin", () => {
    for (const c of [
      // A comment that hides a quote, then a second command on the next line.
      "git log -1 # '\nrm -rf src\n#'",
      "git log -1 #",
      "git log -1 #x",
      "git status\nrm -rf src",
      "git status\r\nrm -rf src",
      "git status\trm",
      "fleetctl report working 'two\nlines'",
      'fleetctl report working "two\nlines"',
      "git status\u2028rm -rf src",
      "git status\u0000",
      "git status\u001b[0m",
      // A redirect that only begins like an allowed one.
      "git log >&1file",
      "git log 2>&1file",
      "git log >NUL.txt",
      "git log 2>NUL",
      "git log > /dev/null",
      "git log >/dev/null",
      "git log 2>/dev/nullx",
      "git log 2>/dev/null.txt",
      "git log 2> /dev/null",
      "git log 2>>/dev/null",
      "git log 1>&2",
      "git log 2>&10",
      "git log &>/dev/null",
      "git log 2>$null",
      "git log x2>&1",
      "git log >x",
      "git log <x",
      "git log 2>&1>x",
    ])
      expect(`${JSON.stringify(c)}: ${ok(c)}`).toBe(
        `${JSON.stringify(c)}: false`,
      );
    expect(why("git log -1 # '\nrm -rf src")).toContain(
      "it holds a line break, a tab or another control character",
    );
    expect(why("git log >&1file")).toContain("it uses > outside single quotes");
  });

  test("everything a shell acts on is refused outside single quotes, with the form to use", () => {
    for (const ch of [
      "$",
      "`",
      "\\",
      "#",
      ";",
      "<",
      ">",
      "(",
      ")",
      "{",
      "}",
      "[",
      "]",
      "!",
      '"x',
      "'x",
    ]) {
      const c = `git log ${ch}`;
      expect(`${c}: ${ok(c)}`).toBe(`${c}: false`);
      expect(why(c)).toContain(
        "write it in the plain form: a program and its words",
      );
    }
    for (const c of [
      "git log &",
      "git log & git status",
      "git log &&",
      "&& git log",
      "git log | | head",
      "git log |& head",
      "git log &&& git status",
      "git log ||| head",
      "git log; git status",
      "git log ;; git status",
      "git  log\u00a0-1",
      "git log é",
      "(git log)",
      "git log -1 \\\n-2",
      'git log "--format=$x"',
      'git log "--format=`x`"',
      'git log "a\\b"',
    ])
      expect(`${JSON.stringify(c)}: ${ok(c)}`).toBe(
        `${JSON.stringify(c)}: false`,
      );
    expect(PLAIN_FORM).toContain("join commands with && or | only");
    expect(PLAIN_FORM).toContain(
      "the only redirects are the whole words 2>&1 and 2>/dev/null",
    );
  });

  test("what the form reads: plain words, quoted text, && and |, the two fixed redirects", () => {
    const w = (...texts: string[]) =>
      texts.map((text) => ({ text, glob: false }));
    expect(
      plainCommand(
        "git log --format=%h -n 5 2>&1 | head -3 && fleetctl status 2>/dev/null",
      ),
    ).toEqual({
      parts: [
        w("git", "log", "--format=%h", "-n", "5"),
        w("head", "-3"),
        w("fleetctl", "status"),
      ],
    });
    expect(plainCommand("fleetctl  'task' ac''cept \"a b\" x'y z'")).toEqual({
      parts: [w("fleetctl", "task", "accept", "a b", "xy z")],
    });
    expect(plainCommand("ls docs/*.md '*.md'")).toEqual({
      parts: [
        [
          { text: "ls", glob: false },
          { text: "docs/*.md", glob: true },
          { text: "*.md", glob: false },
        ],
      ],
    });
    expect(plainCommand("a || b")).toEqual({ parts: [w("a"), w("b")] });
    expect(plainCommand("  ")).toEqual({ parts: [] });
    expect(ok("")).toBe(true);
    for (const c of [
      "fleetctl status 2>&1",
      "fleetctl status 2>&1 | head",
      "fleetctl task list 2>/dev/null | grep -c done",
      "fleetctl report working 'costs $5 (each); see #12 & `notes` > all'",
      'fleetctl report working "half done: T2, then T3!"',
      "fleetctl inbox send T1 'é ü 日本'",
      "git log --format='%h %s' -5",
      "git show HEAD~2:docs/a.md",
      "git diff main...HEAD -- src/a.ts",
      "git log --author=a@b.c --since=2026-12-01",
      "cat ~/notes.txt",
    ])
      expect(`${c}: ${ok(c)}`).toBe(`${c}: true`);
  });
});
