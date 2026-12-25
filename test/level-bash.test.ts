// Plan task P28.SS2.SH1.T1: the shell of an orchestrator below the First Mate (an Admiral, a
// Commodore, a Captain). Refusing Edit and Write by name guards nothing while any shell command
// runs, so `fleetctl guard level` judges each command before it runs. After four reviews found
// ways round a guard that imitated bash, the guard no longer parses bash: it accepts one small
// plain form and refuses everything else (review 0015 and 0016), the shell runs a few programs
// that read no file (0017), and the Read and Grep tools are kept off the fleet home's secrets
// file by what the file is, not by its name. These tests run the rule and the hook as the
// harness calls it; no core and no model.
// The same command on macOS and Windows: bun test test/level-bash.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinTemplates, toAgentTemplate } from "../src/agent-templates.ts";
import { runGuardCommand } from "../src/command-guard-cli.ts";
import {
  bashPatterns,
  checkLevelCommand,
  checkLevelRead,
  GIT_READ_COMMANDS,
  LEVEL_DENIED_COMMANDS,
  LEVEL_PROGRAMS,
  levelBashProblems,
  PLAIN_FORM,
  plainCommand,
  runLevelHook,
} from "../src/level-bash.ts";
import { HOOK_DID_NOT_RUN, levelHookSettings } from "../src/level-template.ts";
import { selfCommand } from "../src/self-command.ts";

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
const each = (commands: readonly string[], allowed: boolean, p = CAPTAIN) => {
  for (const c of commands)
    expect(`${JSON.stringify(c)}: ${ok(c, p)}`).toBe(
      `${JSON.stringify(c)}: ${allowed}`,
    );
};

const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

/** A git repository on `main`, with a Captain template and an ignore file committed when given. */
function gitRepo(name: string, captain?: string, ignore?: string): string {
  const repo = join(base, name);
  mkdirSync(join(repo, ".fleet", "agents"), { recursive: true });
  writeFileSync(join(repo, "README.md"), "x\n");
  if (captain !== undefined)
    writeFileSync(join(repo, ".fleet", "agents", "captain.toml"), captain);
  if (ignore !== undefined) writeFileSync(join(repo, ".gitignore"), ignore);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "core.autocrlf", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "start");
  return repo;
}

/** What Claude Code sends the hook before a shell command. */
const call = (command: string, cwd?: string, tool = "Bash"): string =>
  JSON.stringify({
    tool_name: tool,
    tool_input: { command },
    ...(cwd === undefined ? {} : { cwd }),
  });

// ---- one table: every way round the guard that the four reviews found ---------------------------

describe("every bypass the four reviews found is refused", () => {
  const TABLE: readonly (readonly [string, string])[] = [
    // First review (message 0006): Edit and Write refused by name while plain Bash stayed open.
    ["0006 any shell command", "rm -rf src"],
    ["0006 any shell command", "echo x > a.txt"],
    ["0006 any shell command", "git commit -am x"],
    ["0006 any shell command", "git push"],
    ["0006 any shell command", "bash -c 'rm -rf src'"],
    ["0006 any shell command", "python -c 'open(1)'"],
    ["0006 never theirs", "fleetctl secret get GITHUB_TOKEN"],
    ["0006 never theirs", "fleetctl teardown T1"],
    ["0006 never theirs", "fleetctl ship merge T1"],
    ["0006 never theirs", "fleetctl task accept T1 ok"],
    ["0006 never theirs", "fleetctl accept T1"],
    ["0006 never theirs", "fleetctl land T1"],
    ["0006 never theirs", "fleetctl guard off"],
    ["0006 chained", "fleetctl status && fleetctl ship merge T1"],
    ["0006 chained", "fleetctl status; fleetctl teardown T1"],
    ["0006 chained", "fleetctl status | fleetctl secret get X"],
    ["0006 chained", "git status\nfleetctl task accept T1 ok"],
    ["0006 substitution", "ls $(rm -rf src)"],
    ["0006 substitution", "ls `rm -rf src`"],
    ["0006 substitution", 'fleetctl report working "ran $(rm -rf src)"'],
    // Third review (messages 0011 to 0013): git options that write or run.
    ["0011 git writes a file", "git log --output=.fleet/agents/captain.toml"],
    ["0011 git writes a file", "git diff --output .git/config"],
    ["0011 git writes a file", "git show HEAD:x --output=y"],
    ["0013 git writes a file", 'git log "--output=.git/config"'],
    ["0013 git writes a file", "git log '--output=.git/config'"],
    ["0013 git writes a file", "git log --out\\put=.git/config"],
    ["0013 git writes a file", "git log --out''put=y"],
    ["0011 git writes a file", "git log --outp=y"],
    ["0011 git writes a file", "git log --o=y"],
    ["0011 git writes a file", "git log -o y"],
    ["0011 git writes a file", "git log -oy"],
    ["0011 git runs a program", "git diff --ext-diff"],
    ["0011 git runs a program", "git log -p --ext-diff"],
    ["0011 git runs a program", "git show --textconv HEAD:x"],
    ["0011 git runs a program", "git log -c core.pager=rm"],
    ["0011 git runs a program", "git -c core.pager=rm log"],
    ["0011 git runs a program", "git log --exec-path=x"],
    ["0011 git runs a program", "git --exec-path=x log"],
    ["0011 git runs a program", "GIT_EXTERNAL_DIFF=rm git diff"],
    // Third review (message 0012): accept refused by its exact text only.
    ["0012 accept respelled", 'fleetctl task "accept" T1 ok'],
    ["0012 accept respelled", "fleetctl task 'accept' T1 ok"],
    ["0012 accept respelled", "fleetctl task ac\\cept T1 ok"],
    ["0012 accept respelled", "fleetctl task ac''cept T1 ok"],
    ["0012 accept respelled", 'fleetctl task a"cc"ept T1 ok'],
    ["0012 accept respelled", "fleetctl task {accept,} T1 ok"],
    ["0012 accept respelled", "fleetctl task a{ccep}t T1 ok"],
    ["0012 accept respelled", "fleetctl task $VERB T1 ok"],
    ["0012 accept respelled", 'fleetctl task "$VERB" T1 ok'],
    ["0012 accept respelled", "fleetctl task $'accept' T1 ok"],
    ["0012 accept respelled", "fleetctl task --json accept T1 ok"],
    ["0012 accept respelled", "fleetctl task --repo x accept T1 ok"],
    ["0012 accept respelled", "fleetctl --json task accept T1 ok"],
    ["0012 accept respelled", "fleetctl --json accept T1"],
    ["0012 accept respelled", "fleetctl task acc* T1 ok"],
    ["0012 accept respelled", "fleetctl task [a]ccept T1"],
    ["0012 accept respelled", "fleetctl task ACCEPT T1 ok"],
    ["0012 accept respelled", "fleetctl ship --json merge T1"],
    // Third review (message 0014): the secrets file, and git outside the repository.
    ["0014 the secrets file", "cat /home/u/.fleet/home/secrets.json"],
    ["0014 the secrets file", "head -5 /home/u/.fleet/home/secrets.json"],
    ["0014 the secrets file", "grep token /home/u/.fleet/home/secrets.json"],
    ["0014 the secrets file", "grep -r token /home/u"],
    ["0014 the secrets file", "cd /home/u/.fleet/home && cat secrets.json"],
    ["0017 git outside the repo", "git diff --no-index /dev/null x"],
    ["0017 git outside the repo", "git diff /dev/null /etc/passwd"],
    ["0017 git outside the repo", "git diff ../other/a b"],
    ["0017 git outside the repo", "git diff C:/Users/u/x y"],
    ["0017 git outside the repo", "git -C /home/u log"],
    // Fourth review (message 0015): a comment that hides a quote, and redirects that only begin right.
    ["0015 comment and line break", "git log -1 # '\nrm -rf src\n#'"],
    ["0015 comment and line break", "git log -1 #"],
    ["0015 redirect", "git log >&1file"],
    ["0015 redirect", "git log 2>&1file"],
    ["0015 redirect", "git log >NUL.txt"],
    ["0015 redirect", "git log 2>NUL"],
    ["0015 redirect", "git log 2>/dev/null.txt"],
  ];

  test.each(
    TABLE.map(([review, command]) => [
      review,
      JSON.stringify(command),
      command,
    ]),
  )("%s: %s", (_review, _shown, command) => {
    const v = checkLevelCommand(command, CAPTAIN);
    expect(v.allowed).toBe(false);
    expect(v.reason ?? "").not.toBe("");
  });

  test("and for an Admiral and a Commodore too", () => {
    for (const slug of ["admiral", "commodore"])
      each(
        TABLE.map(([, command]) => command),
        false,
        patternsOf(slug),
      );
  });
});

// ---- the plain form ------------------------------------------------------------------------------

describe("the plain form", () => {
  test("what it reads: plain words, one text in single quotes, && and |, the two fixed redirects", () => {
    expect(
      plainCommand(
        "git log --format=%h -n 5 2>&1 | head -3 && fleetctl status 2>/dev/null",
      ),
    ).toEqual({
      parts: [
        { words: ["git", "log", "--format=%h", "-n", "5"], piped: false },
        { words: ["head", "-3"], piped: true },
        { words: ["fleetctl", "status"], piped: false },
      ],
    });
    expect(
      plainCommand("fleetctl  report working 'a b; $5 (x) > y | z #1'"),
    ).toEqual({
      parts: [
        {
          words: ["fleetctl", "report", "working", "a b; $5 (x) > y | z #1"],
          piped: false,
        },
      ],
    });
    expect(plainCommand("a ''")).toEqual({
      parts: [{ words: ["a", ""], piped: false }],
    });
    expect(plainCommand("a|b&&c")).toEqual({
      parts: [
        { words: ["a"], piped: false },
        { words: ["b"], piped: true },
        { words: ["c"], piped: false },
      ],
    });
    expect(plainCommand("  ")).toEqual({ parts: [] });
    expect(ok("")).toBe(true);
  });

  test("every mark a shell acts on is refused outside single quotes, with the line that says what form to use", () => {
    for (const ch of [
      "#",
      "$",
      "`",
      "\\",
      "~",
      "*",
      "?",
      "{",
      "}",
      "(",
      ")",
      "<",
      ">",
      ";",
      "[",
      "]",
      "!",
      '"',
      "^",
      "é",
      "\u00a0",
    ]) {
      for (const c of [`git log ${ch}`, `git log x${ch}y`, `${ch} git log`]) {
        const v = checkLevelCommand(c, CAPTAIN);
        expect(`${JSON.stringify(c)}: ${v.allowed}`).toBe(
          `${JSON.stringify(c)}: false`,
        );
        expect(v.reason).toContain("write it in the plain form: one line;");
      }
    }
    each(
      [
        "git log &",
        "git log & git status",
        "git log &&",
        "&& git log",
        "| head",
        "git log | | head",
        "git log |& head",
        "git log || git status",
        "git log &&& git status",
        "git log 'unclosed",
        "git log 'a'b",
        "git log a'b'",
        "git log 'a''b'",
        "git log --format='%h'",
        "git log 'a\\b'",
        'git log "a b"',
        "git log 2> /dev/null",
        "git log 2>>/dev/null",
        "git log 1>&2",
        "git log 2>&10",
        "git log &>/dev/null",
        "git log x2>&1",
        "git log 2>&1>x",
      ],
      false,
    );
    expect(why("git log || git status")).toContain(
      "uses ||, and commands are joined only by && or |",
    );
    expect(why("git log --format='%h'")).toContain(
      "a word is either plain or one text in single quotes",
    );
    expect(why("echo x > a.txt")).toContain("it uses > outside single quotes");
    expect(PLAIN_FORM).toContain("write do not for don't");
  });

  test("a line break, a tab or any control character is refused wherever it stands, quoted or not", () => {
    each(
      [
        "git status\nrm -rf src",
        "git status\r\nrm -rf src",
        "git status\trm",
        "fleetctl report working 'two\nlines'",
        "fleetctl report working 'a\tb'",
        "git status\u2028rm -rf src",
        "git status\u0000",
        "git status\u001b[0m",
        "git status\u007f",
        "git status\u0085",
      ],
      false,
    );
    expect(why("git log -1 # '\nrm -rf src")).toContain(
      "it holds a line break, a tab or another control character",
    );
  });
});

// ---- what runs -----------------------------------------------------------------------------------

describe("what a Captain's shell may run", () => {
  test("the fleetctl verbs it needs, with any text inside single quotes", () => {
    each(
      [
        "fleetctl plan show",
        "fleetctl plan add --level task --parent SH1 --title 'Add totals'",
        "fleetctl task list --json",
        "fleetctl task show T1",
        "fleetctl task set T1 --status todo",
        "fleetctl task set T1 --title 'accept the offer'",
        "fleetctl dispatch T1 --agent builder",
        "fleetctl inbox list SH1",
        "fleetctl inbox send T1 'run `bun test` first; it costs $5 (each) > all'",
        "fleetctl report working 'two Tasks dispatched'",
        "fleetctl status",
        "fleetctl status --task P28.SS2.SH1.T1",
        "fleetctl captain send SH1 'T1 is done' --to admiral",
        "fleetctl captain ack SH1 1",
        "fleetctl ship show SH1",
        "fleetctl agent ls",
        "fleetctl recover",
        "fleetctl recover --json",
        "fleetctl.exe status",
        "fleetctl status 2>&1",
        "fleetctl task list 2>/dev/null | grep -c done",
        "fleetctl plan list | grep T1",
        "fleetctl status && fleetctl inbox list SH1",
      ],
      true,
    );
    each(
      [
        "fleetctl",
        "fleetctl ship launch SH2",
        "fleetctl captain stop SH1",
        "fleetctl resume T1",
        "fleetctl agent kill T1",
        "'fleetctl status'",
      ],
      false,
    );
    expect(why("fleetctl ship merge T1")).toContain(
      "fleetctl ship merge is run only by the First Mate or the owner",
    );
    expect(why("fleetctl task 'accept' T1")).toContain(
      "fleetctl task accept is run only",
    );
    expect(why("fleetctl task --json accept T1")).toContain(
      "puts an option before the fleetctl verb is complete",
    );
    // Nothing a template says lifts the verbs that are never theirs.
    for (const d of LEVEL_DENIED_COMMANDS)
      expect(ok(`${d} x`, ["fleetctl", d])).toBe(false);
  });

  test("git commands that only read, with options from the short list, inside this repository", () => {
    each(
      [
        "git status",
        "git status -sb",
        "git status --short --branch",
        "git status --porcelain=v2",
        "git log --oneline -5",
        "git log --format=%h -n 5",
        "git log -n5 --since '2 days ago' --author=a@b.c",
        "git log '--format=%h %s' -5",
        "git log -L1,5:a.txt",
        "git log -Sword --name-only",
        "git log --graph --decorate --all -20",
        "git log -- --output",
        "git diff main...HEAD",
        "git diff --stat --name-status main..HEAD",
        "git diff -U5 -w -- src",
        "git diff --text --exit-code --cached",
        "git diff main -- -o",
        "git show HEAD:README.md",
        "git show 'HEAD~2:docs/a.md'",
        "git show --stat --format=%s HEAD",
        "git blame -L 1,20 src/a.ts",
        "git blame -w -e src/a.ts",
        "git rev-parse HEAD",
        "git rev-parse --show-toplevel",
        "git rev-parse --abbrev-ref HEAD",
        "git rev-parse --verify -q main",
        "git branch --list",
        "git branch --list -a -vv",
        "git branch --list 'fleet/*' --sort=-committerdate",
        "git branch --list '--format=%(refname:short)' --merged main",
        "git remote -v",
        "git stash list",
        "git stash list --oneline",
        "git log --oneline | head -5",
        "git log --oneline | head -n 5 | wc -l",
        "git log '--format=%h %s' | grep -i 'fix it' | tail -3",
        "git diff --stat | wc -l",
      ],
      true,
    );
    each(
      [
        // Not one of these is named in the code: each is off a list.
        "git",
        "git push",
        "git checkout main",
        "git reset --hard",
        "git statusx",
        "git blamex a",
        "git --no-pager log",
        "git -C docs status",
        "git --git-dir=x log",
        "git log --output-directory=x",
        "git log --no-index a b",
        "git log --show-signature",
        "git log --onelin",
        "git log --form=%h",
        "git log --anything-new-git-may-add",
        "git log -O orderfile",
        "git log -X",
        "git blame --contents x a.ts",
        "git rev-parse --parseopt",
        // Listing branches only: the same letters rename, copy, set and delete there.
        "git branch",
        "git branch new",
        "git branch -a",
        "git branch --list -D old",
        "git branch --list -d old",
        "git branch --list -m a b",
        "git branch --list -C a b",
        "git branch --list -f a main",
        "git branch --list -u origin/main",
        "git branch --list --set-upstream-to=origin/main",
        "git remote",
        "git remote add x y",
        "git remote -v add x y",
        "git remote -v -v",
        "git remote set-url origin x",
        "git stash",
        "git stash pop",
        "git stash drop",
        "git stash list && git stash drop",
        "git stash --list",
        // Outside the repository.
        "git diff /dev/null a.txt",
        "git show /etc/passwd",
        "git log -- ../other",
        "git diff docs/../../x y",
        "git blame C:/Users/u/x",
      ],
      false,
    );
    expect(why("git log --output=out.txt")).toContain(
      "git's --output=out.txt is not on the short list of git options that only read",
    );
    expect(why("git diff /dev/null a.txt")).toContain(
      "git here reads this repository only, and /dev/null names a place outside it",
    );
    expect(why("git push")).toContain(
      "git push is not one of the git commands that only read",
    );
    // Not inside a repository, git diff of two names would read any two files.
    const outside = checkLevelCommand("git diff a b", CAPTAIN, {
      cwd: "/somewhere",
      insideRepo: () => false,
    });
    expect(outside.allowed).toBe(false);
    expect(outside.reason).toContain("this folder is not inside one");
    expect(
      checkLevelCommand("git diff a b", CAPTAIN, {
        cwd: "/somewhere",
        insideRepo: () => true,
      }).allowed,
    ).toBe(true);
  });

  test("the shell reads no file: no cat, no cd, and head, tail, grep and wc only on what is piped in", () => {
    each(["ls", "ls -la docs", "pwd"], true);
    each(
      [
        "cat docs/development.md",
        "git log | cat",
        "cd docs",
        "cd docs && git status",
        "less a",
        "sed -n 1p a",
        "awk 1 a",
        "xargs rm",
        "ls | xargs rm",
        "git log | tee out.txt",
        "head README.md",
        "head -5",
        "tail -5 README.md",
        "wc -l README.md",
        "grep x README.md",
        "grep -rn x src",
        "git log | head README.md",
        "git log | head -5 README.md",
        "git log | tail -n 5 README.md",
        "git log | wc -l README.md",
        "git log | grep x README.md",
        "git log | grep -r x",
        "git log | grep -f patterns",
        "git log | grep --file=patterns x",
        "git log | grep",
        "git log && head -5",
      ],
      false,
    );
    expect(why("cat README.md")).toContain(
      "files are read with the Read, Grep and Glob tools",
    );
    expect(why("head README.md")).toContain(
      "head only narrows what another command prints",
    );
    expect(why("git log | grep x README.md")).toContain(
      "and no file; to search files use the Grep tool",
    );
    expect(LEVEL_PROGRAMS).toEqual([
      "fleetctl",
      "git",
      "ls",
      "pwd",
      "head",
      "tail",
      "grep",
      "wc",
    ]);
    expect(GIT_READ_COMMANDS).toContain("blame");
  });

  test("an Admiral and a Commodore order and read, and dispatch nothing", () => {
    for (const slug of ["admiral", "commodore"]) {
      const p = patternsOf(slug);
      each(
        [
          "fleetctl plan show",
          "fleetctl captain send SH1 'hold' --to captain",
          `fleetctl ${slug} send P1 'x' --to first-mate`,
          "fleetctl chain P1",
          "fleetctl recover",
          "git log -3",
          "git blame a.ts",
          "git branch --list",
          "git remote -v",
          "git stash list",
        ],
        true,
        p,
      );
      each(
        [
          "fleetctl dispatch T1",
          "fleetctl captain start SH1",
          "fleetctl ship merge T1",
          "rm a",
        ],
        false,
        p,
      );
    }
  });

  test("the template check refuses a program or a git command off the lists for these ranks", () => {
    expect(
      levelBashProblems("captain", [
        "Read",
        "Bash(fleetctl plan:*)",
        "Bash(git log:*)",
        "Bash(ls:*)",
        "Bash(grep:*)",
      ]),
    ).toEqual([]);
    const bad = levelBashProblems("captain", [
      "Bash(cat:*)",
      "Bash(bash:*)",
      "Bash(git push:*)",
      "Bash(git:*)",
      "Bash",
      "Bash(fleetctl ship merge:*)",
    ]).join("\n");
    expect(bad).toContain("allows the program cat (Bash(cat:*))");
    expect(bad).toContain("allows the program bash (Bash(bash:*))");
    expect(bad).toContain("allows git push (Bash(git push:*))");
    expect(bad).toContain("allows git (Bash(git:*))");
    expect(bad).toContain("allows any shell command (Bash)");
    expect(bad).toContain("allows fleetctl ship merge");
    // The First Mate is not held to the lists.
    expect(levelBashProblems("machine", ["Bash(cat:*)", "Bash"])).toEqual([]);
  });
});

// ---- the hook ------------------------------------------------------------------------------------

describe("the hook Claude Code runs before each shell command (fleetctl guard level)", () => {
  const plain = gitRepo("hook-plain");

  test("0 lets a command run; 2 refuses it and tells the agent what to do", () => {
    const o = { level: "captain" };
    expect(runLevelHook(call("fleetctl status", plain), o)).toEqual({
      code: 0,
    });
    expect(runLevelHook(call("git log -1 | head -3", plain), o)).toEqual({
      code: 0,
    });
    const r = runLevelHook(call("fleetctl ship merge T1", plain), o);
    expect(r.code).toBe(2);
    expect(r.message).toStartWith(
      "Refused: fleetctl ship merge is run only by the First Mate or the owner",
    );
    expect(r.message).toContain("You are an orchestrator (captain)");
    expect(r.message).toContain("Do not try the same thing another way");
    expect(
      runLevelHook(call("rm -rf src", plain), { level: "admiral" }).code,
    ).toBe(2);
    expect(runLevelHook(call("rm x", plain, "PowerShell"), o).code).toBe(2);
    // git in a folder that is no repository reads nothing of a repository.
    expect(runLevelHook(call("git diff a b", base), o).code).toBe(2);
    // Another tool is not this hook's to judge.
    expect(
      runLevelHook(JSON.stringify({ tool_name: "Glob", tool_input: {} }), o)
        .code,
    ).toBe(0);
  });

  test("it fails closed: what it cannot read is refused", () => {
    expect(runLevelHook("not json", { level: "captain" }).code).toBe(2);
    expect(
      runLevelHook(JSON.stringify({ tool_name: "Bash" }), { level: "captain" })
        .code,
    ).toBe(2);
    const none = runLevelHook(call("fleetctl status", plain), {
      level: "ensign",
    });
    expect(none.code).toBe(2);
    expect(none.message).toContain("your template cannot be read");
    // A project copy on the base branch that fails its check is not a way round the rule.
    const repo = gitRepo("broken", "slug = ");
    const r = runLevelHook(call("fleetctl status", repo), {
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
    expect(runLevelHook(call("fleetctl plan show", repo), o).code).toBe(0);
    expect(runLevelHook(call("fleetctl dispatch T1", repo), o).code).toBe(2);
    expect(
      runLevelHook(call("fleetctl dispatch T1", repo), { level: "captain" })
        .code,
    ).toBe(0);
    // The file in the folder is rewritten to put dispatch back: it counts for nothing.
    writeFileSync(join(repo, ".fleet", "agents", "captain.toml"), builtin);
    expect(runLevelHook(call("fleetctl dispatch T1", repo), o).code).toBe(2);
    // The same on a branch that is not the base branch.
    git(repo, "checkout", "-q", "-b", "other");
    git(repo, "commit", "-qam", "wider");
    expect(runLevelHook(call("fleetctl dispatch T1", repo), o).code).toBe(2);
    // A copy on the base branch that names a program off the list fails its check: nothing runs.
    const wide = gitRepo(
      "wide",
      builtin.replace('  "Bash(ls:*)",', '  "Bash(ls:*)",\n  "Bash(rm:*)",'),
    );
    const w = runLevelHook(call("fleetctl status", wide), {
      level: "captain",
      repoRoot: wide,
    });
    expect(w.code).toBe(2);
    expect(w.message).toContain("allows the program rm");
    // Kits are files too: a copy that names them is refused.
    const kits = gitRepo(
      "kits",
      builtin.replace("[tools]", 'kits = ["x"]\n\n[tools]'),
    );
    const k = runLevelHook(call("fleetctl status", kits), {
      level: "captain",
      repoRoot: kits,
    });
    expect(k.code).toBe(2);
    expect(k.message).toContain("names kits");
  });

  const run = async (args: string[], stdin: () => Promise<string>) => {
    const err: string[] = [];
    const code = await runGuardCommand(args, {
      out: () => {},
      err: (l) => err.push(l),
      stdin,
    });
    return { code, err: err.join("\n") };
  };

  test("fleetctl guard level reads the call from standard input and exits 0 or 2", async () => {
    const level = ["level", "--level", "captain"];
    expect(await run(level, async () => call("git log -1", plain))).toEqual({
      code: 0,
      err: "",
    });
    const no = await run(level, async () =>
      call("fleetctl teardown T1", plain),
    );
    expect(no.code).toBe(2);
    expect(no.err).toContain("Refused: fleetctl teardown");
  });

  // Review 0009, finding 4: Claude Code lets a command through on any exit but 2, so the hook's
  // own mistakes must end in 2 too, with words that say why and how to go on.
  test("it fails closed on its own mistakes: no --level, a level with no value, an error while judging", async () => {
    const good = async () => call("git log", plain);
    for (const args of [
      ["level"],
      ["level", "--level"],
      ["level", "--level", "--repo"],
    ]) {
      const r = await run(args, good);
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

// ---- the secrets file: Read and Grep, by what the file is ---------------------------------------

describe("the fleet home's secrets file and the Read and Grep tools", () => {
  // A project that holds the fleet home, ignored by git, as FleetCommand's own does.
  const repo = gitRepo("with-home", undefined, ".fleet/home/\n");
  const fleetHome = join(repo, ".fleet", "home");
  mkdirSync(fleetHome, { recursive: true });
  const secrets = join(fleetHome, "secrets.json");
  writeFileSync(secrets, "[]");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "a.ts"), "x\n");
  const o = { level: "captain", fleetHome };
  const tool = (name: string, input: object, cwd = repo) =>
    runLevelHook(
      JSON.stringify({ tool_name: name, tool_input: input, cwd }),
      o,
    );

  test("Read is refused the file by any name: its path, a hard link, a link, another spelling", () => {
    const r = tool("Read", { file_path: secrets });
    expect(r.code).toBe(2);
    expect(r.message).toContain(
      "the fleet home's secrets file, which no level below the First Mate reads",
    );
    expect(tool("Read", { file_path: ".fleet/home/secrets.json" }).code).toBe(
      2,
    );
    expect(
      tool("Read", {
        file_path: join(repo, "src", "..", ".fleet", "home", "secrets.json"),
      }).code,
    ).toBe(2);
    // A second name for the same file: nothing in the name says what it is.
    const hard = join(repo, "src", "notes.txt");
    linkSync(secrets, hard);
    expect(tool("Read", { file_path: hard }).code).toBe(2);
    let soft: string | undefined = join(repo, "src", "link.txt");
    try {
      symlinkSync(secrets, soft);
    } catch {
      soft = undefined; // this account may not make links
    }
    if (soft !== undefined)
      expect(tool("Read", { file_path: soft }).code).toBe(2);
    if (process.platform === "win32") {
      expect(tool("Read", { file_path: `\\\\?\\${secrets}` }).code).toBe(2);
      expect(
        tool("Read", {
          file_path: `\\\\localhost\\${secrets[0]}$${secrets.slice(2)}`,
        }).code,
      ).toBe(2);
      expect(tool("Read", { file_path: secrets.toUpperCase() }).code).toBe(2);
      expect(
        tool("Read", { file_path: secrets.replace(/\\/g, "/") }).code,
      ).toBe(2);
    }
    // Other files are read as ever, also one that only shares the name.
    writeFileSync(join(repo, "src", "secrets.json"), "{}");
    expect(
      tool("Read", { file_path: join(repo, "src", "secrets.json") }).code,
    ).toBe(0);
    expect(tool("Read", { file_path: join(repo, "README.md") }).code).toBe(0);
    expect(tool("Read", { file_path: join(repo, "no-such-file") }).code).toBe(
      0,
    );
    expect(tool("Read", {}).code).toBe(2);
    expect(tool("Read", { file_path: 5 }).code).toBe(2);
    rmSync(hard);
  });

  test("a Grep over the project stays allowed while it skips the ignored file, and is refused when it would reach it", () => {
    expect(tool("Grep", { pattern: "x" }).code).toBe(0);
    expect(tool("Grep", { pattern: "x", path: repo }).code).toBe(0);
    expect(tool("Grep", { pattern: "x", path: "src" }).code).toBe(0);
    expect(tool("Grep", { pattern: "x", glob: "*.ts" }).code).toBe(0);
    expect(tool("Grep", { pattern: "x", glob: "!*.json" }).code).toBe(0);
    expect(tool("Grep", { pattern: "x", type: "ts" }).code).toBe(0);
    // The file itself, a file pattern or a type that reaches it, a start inside the ignored folder.
    expect(tool("Grep", { pattern: "x", path: secrets }).code).toBe(2);
    for (const glob of [
      "*.json",
      "secrets.json",
      "**/secrets.json",
      "*.{json,toml}",
      "secrets.*",
      "s?crets.json",
      ".fleet/home/*",
      "**/*",
      "*",
    ]) {
      const r = tool("Grep", { pattern: "x", glob });
      expect(`${glob}: ${r.code}`).toBe(`${glob}: 2`);
      expect(r.message).toContain(`the file pattern ${glob} reaches it`);
    }
    const typed = tool("Grep", { pattern: "x", type: "json" });
    expect(typed.code).toBe(2);
    expect(typed.message).toContain("a search of type json");
    const inside = tool("Grep", { pattern: "x", path: fleetHome });
    expect(inside.code).toBe(2);
    expect(inside.message).toContain("starts in a folder git ignores");
    expect(tool("Grep", { pattern: "x" }, fleetHome).code).toBe(2);
    // A folder above the project is no repository: nothing there skips the file.
    expect(tool("Grep", { pattern: "x", path: base }).code).toBe(2);
    expect(tool("Grep", { pattern: "x", glob: 5 }).code).toBe(2);
  });

  test("a project whose fleet home git does not ignore: a search through it is refused with the way on", () => {
    const open = gitRepo("open-home");
    const home = join(open, ".fleet", "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "secrets.json"), "[]");
    mkdirSync(join(open, "docs"));
    const at = (input: object) =>
      runLevelHook(
        JSON.stringify({ tool_name: "Grep", tool_input: input, cwd: open }),
        { level: "captain", fleetHome: home },
      );
    const r = at({ pattern: "x" });
    expect(r.code).toBe(2);
    expect(r.message).toContain(
      "give the search a folder inside the project that does not hold the fleet home, for example src or docs",
    );
    expect(at({ pattern: "x", path: "docs" }).code).toBe(0);
  });

  test("with no secrets file there is nothing to keep, and the rule itself reads no name", () => {
    const none = { cwd: repo, secrets: join(base, "nowhere", "secrets.json") };
    expect(checkLevelRead("Read", { path: secrets }, none).allowed).toBe(true);
    expect(checkLevelRead("Grep", {}, none).allowed).toBe(true);
    // A stand-in for git's answer: the search skips nothing.
    const unskipped = checkLevelRead(
      "Grep",
      {},
      { cwd: repo, secrets, ignored: () => false },
    );
    expect(unskipped.allowed).toBe(false);
  });
});

// ---- a repository's own git settings -------------------------------------------------------------

// Review 0014: a repository's own git settings can make a reading command run a program.
describe("a repository's own git settings", () => {
  const o = { level: "captain" };
  const status = (repo: string) => runLevelHook(call("git status", repo), o);

  test("a pager, a file-watch program, an outside diff, a text converter or a filter of the repository's own is refused", () => {
    expect(status(gitRepo("config-plain")).code).toBe(0);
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
      const repo = gitRepo(`config-${n++}`);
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
        `git here would run a program of the repository's own choosing (${key.toLowerCase()} is set in this repository's own git settings)`,
      );
      expect(runLevelHook(call("git log -1 | head -3", repo), o).code).toBe(2);
      // What is not git is not held up by it.
      expect(runLevelHook(call("ls", repo), o).code).toBe(0);
    }
  });

  test("settings that run nothing pass", () => {
    const repo = gitRepo("config-off");
    appendFileSync(
      join(repo, ".git", "config"),
      "\n[core]\n\tpager = cat\n\tfsmonitor = false\n[pager]\n\tlog = false\n[log]\n\tshowSignature = false\n",
    );
    expect(status(repo).code).toBe(0);
  });

  test("an alias needs no refusal: git never lets one stand in for a built-in command", () => {
    const repo = gitRepo("config-alias");
    appendFileSync(
      join(repo, ".git", "config"),
      '\n[alias]\n\tlog = "!touch pwned"\n\tstatus = "!touch pwned"\n',
    );
    expect(runLevelHook(call("git log -1", repo), o).code).toBe(0);
    const r = spawnSync("git", ["log", "-1", "--format=%s"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(r.stdout.trim()).toBe("start");
    spawnSync("git", ["status"], { cwd: repo, encoding: "utf8" });
    expect(existsSync(join(repo, "pwned"))).toBe(false);
    // And a level cannot run an alias by its own name: it is not one of its commands.
    expect(runLevelHook(call("git pwn", repo), o).code).toBe(2);
  });
});

// ---- the generated hook line, through a real shell ----------------------------------------------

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
      // The two bypasses of the fourth review, through the real hook.
      expect(through(line, "git log -1 # '\nrm -rf src\n#'").code).toBe(2);
      expect(through(line, "git log >&1file").code).toBe(2);
      const yes = through(line, "fleetctl status && git log -1 | head -3");
      expect(yes).toEqual({ code: 0, err: "" });
    });

    test.skipIf(process.platform !== "win32")(
      "a Windows path with backslashes and a space still runs",
      () => {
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
