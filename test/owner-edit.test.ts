// Plan task P22.SS1.SH1.T3: the owner edits a file and commits it on the Task branch from FleetView (D5).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installCommitHook } from "../src/berth-commit-hook.ts";
import { commission } from "../src/commission.ts";
import { readLedger, ledgerPath } from "../src/ledger.ts";
import {
  type OwnerContext,
  notOwnerSession,
  runOwnerEditCommand,
} from "../src/owner-edit.ts";

setDefaultTimeout(60000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-owner-edit-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const home = join(base, "home");
mkdirSync(home);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
function setup(): { repo: string; berth: string; task: string } {
  const repo = join(base, `repo${n}`);
  const task = `OE${process.pid % 10000}X${n++}`;
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  // Git for Windows defaults to autocrlf=true, which checks a.txt out into the berth with CRLF line ends;
  // the tests compare its bytes, so line ends stay as written on every platform.
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  spawnSync(
    process.execPath,
    ["src/cli.ts", "berth", "get", task, "--repo", repo],
    {
      cwd: join(import.meta.dir, ".."),
    },
  );
  const r = spawnSync(
    process.execPath,
    ["src/cli.ts", "berth", "ls", "--repo", repo, "--json"],
    { cwd: join(import.meta.dir, ".."), encoding: "utf8" },
  );
  const berth = (
    JSON.parse(r.stdout) as Array<{ task: string; path: string }>
  ).find((b) => b.task === task)?.path as string;
  installCommitHook({ berth, noTrailers: true });
  return { repo, berth, task };
}

const owner: OwnerContext = {
  env: {},
  cwd: base,
  visibility: () => "private",
};

async function run(
  verb: "fs-write" | "git-commit",
  args: string[],
  ctx: OwnerContext = owner,
  stdin = "",
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runOwnerEditCommand(
    verb,
    args,
    { out: (l) => out.push(l), err: (l) => err.push(l), home },
    { ...ctx, stdin: async () => stdin },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Make a file link; false when this machine refuses it (Windows without the right: EPERM). */
function fileLinkMade(target: string, at: string): boolean {
  try {
    symlinkSync(target, at, "file");
    return true;
  } catch (e) {
    if (
      process.platform === "win32" &&
      (e as NodeJS.ErrnoException).code === "EPERM"
    )
      return false;
    throw e;
  }
}

describe("owner edit and commit", () => {
  test("the owner edits a line and commits it on the Task branch, with no co-author line", async () => {
    const { repo, berth, task } = setup();
    const w = await run(
      "fs-write",
      ["--task", task, "--repo", repo, "--path", "a.txt", "--owner", "--json"],
      owner,
      "one\nTWO fixed\nthree\n",
    );
    expect(w.err).toBe("");
    expect(w.code).toBe(0);
    expect(readFileSync(join(berth, "a.txt"), "utf8")).toBe(
      "one\nTWO fixed\nthree\n",
    );
    const c = await run("git-commit", [
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "a.txt",
      "--owner",
      "--json",
      "-m",
      "Fix line two\n\nCo-authored-by: Someone <s@example.invalid>",
    ]);
    expect(c.err).toBe("");
    expect(c.code).toBe(0);
    const body = JSON.parse(c.out) as {
      sha: string;
      branch: string;
      files: string[];
    };
    expect(body.branch).toBe(`fleet/cmd/${task}`);
    expect(body.files).toEqual(["a.txt"]);
    expect(git(berth, "rev-parse", "HEAD")).toBe(body.sha);
    const msg = git(berth, "log", "-1", "--format=%B");
    expect(msg).toContain("Fix line two");
    expect(msg.toLowerCase()).not.toContain("co-authored-by");
    expect(git(repo, "rev-parse", "main")).not.toBe(body.sha);
    // The ledger records it.
    const rec = readLedger(ledgerPath(repo, { home })).records.find(
      (r) => r.kind === "git.owner_commit",
    );
    expect(rec?.data).toMatchObject({ task, sha: body.sha, files: ["a.txt"] });
  });

  test("the same commands from an agent's Berth are refused", async () => {
    const { repo, berth, task } = setup();
    const args = ["--task", task, "--repo", repo, "--path", "a.txt", "--owner"];
    for (const ctx of [
      { ...owner, env: { FLEET_COMMANDER_TASK: "P1.T1" } },
      { ...owner, env: { FLEET_AGENT: "bob" } },
      { ...owner, cwd: join(base, "spacedock", "cmd-P1.T1") },
    ]) {
      const w = await run("fs-write", args, ctx, "x\n");
      expect(w.code).toBe(1);
      expect(w.err).toContain("refused");
      const c = await run(
        "git-commit",
        ["--task", task, "--repo", repo, "--file", "a.txt", "--owner"],
        ctx,
      );
      expect(c.code).toBe(1);
      expect(c.err).toContain("refused");
    }
    // Without --owner nothing runs either.
    const bare = await run(
      "fs-write",
      ["--task", task, "--repo", repo, "--path", "a.txt"],
      owner,
      "x\n",
    );
    expect(bare.code).toBe(1);
    expect(bare.err).toContain("only the owner's FleetView session");
    expect(readFileSync(join(berth, "a.txt"), "utf8")).toBe(
      "one\ntwo\nthree\n",
    );
    expect(notOwnerSession(true, owner)).toBeNull();
  });

  test("a Berth is recognised from a Windows-style working folder, on any platform", () => {
    for (const cwd of [
      "C:\\Code\\GitHub\\FleetCommand\\.fleet\\spacedock\\cmd-P22.SS1.SH1.T3",
      "C:\\Code\\GitHub\\FleetCommand\\.fleet\\spacedock\\cmd-P22.SS1.SH1.T3\\src",
      "W:/Code/GitHub/FleetCommand/.fleet/spacedock/cmd-P1.T1/test",
    ])
      expect(notOwnerSession(true, { env: {}, cwd })).toContain("refused");
    expect(
      notOwnerSession(true, {
        env: {},
        cwd: "C:\\Users\\princ\\AppData\\Local\\Temp\\fleetctl-owner-edit-x",
      }),
    ).toBeNull();
  });

  test("a berth on main is refused", async () => {
    const { repo, berth, task } = setup();
    // Point the berth's HEAD at main without a checkout (main is already checked out in the repository).
    git(berth, "symbolic-ref", "HEAD", "refs/heads/main");
    const w = await run(
      "fs-write",
      ["--task", task, "--repo", repo, "--path", "a.txt", "--owner"],
      owner,
      "x\n",
    );
    expect(w.code).toBe(1);
    expect(w.err).toContain("never main");
    const c = await run("git-commit", [
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "a.txt",
      "--owner",
    ]);
    expect(c.code).toBe(1);
    expect(c.err).toContain("never main");
    expect(readFileSync(join(berth, "a.txt"), "utf8")).toBe(
      "one\ntwo\nthree\n",
    );
  });

  test("a public repository is refused", async () => {
    const { repo, task } = setup();
    const w = await run(
      "fs-write",
      ["--task", task, "--repo", repo, "--path", "a.txt", "--owner"],
      { ...owner, visibility: () => "public" },
      "x\n",
    );
    expect(w.code).toBe(1);
    expect(w.err).toContain("public");
  });

  test("paths stay inside the berth: .git, outside paths, links and missing files are refused", async () => {
    const { repo, berth, task } = setup();
    writeFileSync(join(base, "outside.txt"), "o\n");
    // A folder junction needs no rights on Windows, so the leave-through-a-link check is always
    // measured. A file link needs Developer Mode or an administrator there (the ROG has neither:
    // EPERM), so it is added only where this machine may make one.
    symlinkSync(base, join(berth, "linkdir"), "junction");
    const paths = ["../outside.txt", "linkdir/outside.txt", "nope.txt", ".git"];
    if (fileLinkMade(join(base, "outside.txt"), join(berth, "link.txt")))
      paths.push("link.txt");
    for (const path of paths) {
      const w = await run(
        "fs-write",
        ["--task", task, "--repo", repo, "--path", path, "--owner"],
        owner,
        "x\n",
      );
      expect(w.code).toBe(1);
    }
    expect(readFileSync(join(base, "outside.txt"), "utf8")).toBe("o\n");
  });

  test("committing an unchanged file says so and leaves the index alone", async () => {
    const { repo, berth, task } = setup();
    const c = await run("git-commit", [
      "--task",
      task,
      "--repo",
      repo,
      "--file",
      "a.txt",
      "--owner",
    ]);
    expect(c.code).toBe(1);
    expect(c.err).toContain("nothing to commit");
    expect(git(berth, "status", "--porcelain")).toBe("");
  });
});
