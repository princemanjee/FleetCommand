// Task P30.SS1.SH1.T125: `fleetctl bearings` asks git fewer times and asks each project's first questions side by
// side. An answer is kept for one read only, and only while the repository's refs, config and index stay as they
// were, so the output is the same and a change shows at once. Throwaway repositories and a scratch fleet home.
import {
  afterAll,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import * as gitRun from "../src/git-run.ts";
import { runBearingsCommand } from "../src/hold.ts";
import { type Plan, planPath } from "../src/plan-store.ts";

const {
  askGitAhead,
  gitStartCount,
  keepGitReadsIn,
  runGitHidden,
  withGitReads,
} = gitRun;

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t125-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(title: string): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  return {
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
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title,
        status: "todo",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
      },
    ],
  };
}

const writePlan = (root: string, title: string) =>
  writeFileSync(planPath(root), `${JSON.stringify(plan(title), null, 1)}\n`);

let n = 0;
function repo(): string {
  const root = join(base, `r${n++}`);
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "README.md"), "x\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  return root;
}

/** How many git processes `work` starts. */
async function starts(work: () => unknown): Promise<number> {
  const before = gitStartCount();
  await work();
  return gitStartCount() - before;
}

const REFS = ["for-each-ref", "--format=%(refname)", "refs/heads/"];

describe("a repeated git question", () => {
  test("is asked once while the repository is as it was, and again once it is not", async () => {
    const root = repo();
    await withGitReads(async () => {
      const ask = () => runGitHidden(root, REFS).out;
      expect(await starts(() => [ask(), ask(), ask()])).toBe(1);
      git(root, "branch", "fleet/cmd/new");
      expect(ask()).toContain("refs/heads/fleet/cmd/new");
      git(root, "branch", "-d", "fleet/cmd/new");
      expect(ask()).toBe("refs/heads/main");
      const name = () => runGitHidden(root, ["config", "--get", "user.name"]);
      expect(name().out).toBe("Test");
      git(root, "config", "user.name", "Other");
      expect(name().out).toBe("Other");
    });
  });

  test("is answered to the next read too, until a commit or a remote changes it", async () => {
    const root = repo();
    const tip = ["log", "-1", "--format=%s", "main"];
    const remote = ["remote", "get-url", "origin"];
    const file = join(base, "reads-next.json");
    const read = () =>
      withGitReads(async () => {
        keepGitReadsIn(file, [root]);
        return [runGitHidden(root, tip).out, runGitHidden(root, remote).code];
      });
    expect(await read()).toEqual(["start", 2]);
    expect(await starts(read)).toBe(0);
    git(root, "commit", "-q", "--allow-empty", "-m", "next");
    git(root, "remote", "add", "origin", base);
    expect(await read()).toEqual(["next", 0]);
  });

  /** One read that asks `args` of `root`, leaving its answers in `file`. */
  const readOnce = (
    file: string,
    root: string,
    args: string[],
    listed = [root],
  ) =>
    withGitReads(async () => {
      keepGitReadsIn(file, listed);
      return runGitHidden(root, args).out;
    });
  const URL_READ = ["remote", "get-url", "origin"];

  test("is never kept for a repository whose config includes another file", async () => {
    const root = repo();
    const extra = join(base, "extra.config");
    writeFileSync(extra, "[user]\n\tname = First\n");
    git(root, "config", "--unset", "user.name");
    git(root, "config", "include.path", extra);
    const file = join(base, "reads-include.json");
    const name = ["config", "--includes", "--get", "user.name"];
    expect(await readOnce(file, root, name)).toBe("First");
    writeFileSync(extra, "[user]\n\tname = Second\n");
    expect(await readOnce(file, root, name)).toBe("Second");
    expect(readFileSync(file, "utf8")).toBe("{}");
  });

  test("never leaves an address with a login in the file", async () => {
    const root = repo();
    git(
      root,
      "remote",
      "add",
      "origin",
      "https://me:hunter2@example.invalid/r",
    );
    const file = join(base, "reads-login.json");
    await readOnce(file, root, REFS);
    expect(await readOnce(file, root, URL_READ)).toContain("hunter2");
    expect(existsSync(file) ? readFileSync(file, "utf8") : "").not.toContain(
      "hunter2",
    );
  });

  test("drops a project no longer listed, and keeps a listed one this read did not ask", async () => {
    const [a, b] = [repo(), repo()];
    const file = join(base, "reads-listed.json");
    const projects = () => Object.keys(JSON.parse(readFileSync(file, "utf8")));
    await readOnce(file, a, REFS, [a, b]);
    await readOnce(file, b, REFS, [a, b]);
    expect(projects()).toEqual([a, b]);
    await readOnce(file, b, REFS, [b]);
    expect(projects()).toEqual([b]);
  });

  test("is simply not kept where the file cannot be written", async () => {
    const root = repo();
    const missing = join(base, "no-home", "git-reads.json");
    const folder = join(base, "reads-folder.json");
    mkdirSync(folder);
    for (const file of [missing, folder]) {
      expect(await readOnce(file, root, REFS)).toBe("refs/heads/main");
      expect(await starts(() => readOnce(file, root, REFS))).toBe(1);
    }
    expect(existsSync(join(base, "no-home"))).toBe(false);
    expect(
      readdirSync(base).filter((f) => f.startsWith("reads-folder")),
    ).toEqual(["reads-folder.json"]);
  });

  test("is not kept outside one read, nor for a question that writes or reads the working files", async () => {
    const root = repo();
    const twice = (args: string[]) =>
      starts(() => [runGitHidden(root, args), runGitHidden(root, args)]);
    expect(await twice(REFS)).toBe(2);
    await withGitReads(async () => {
      expect(await twice(["status", "--porcelain"])).toBe(2);
      expect(await twice(["symbolic-ref", "HEAD", "refs/heads/main"])).toBe(2);
    });
  });

  test("asked ahead is answered without another start", async () => {
    const roots = [repo(), repo()];
    await withGitReads(async () => {
      const asks = roots.map((cwd) => ({ cwd, args: REFS }));
      expect(await starts(() => askGitAhead(asks))).toBe(2);
      expect(await starts(() => roots.map((r) => runGitHidden(r, REFS)))).toBe(
        0,
      );
    });
  });
});

describe("fleetctl bearings", () => {
  const roots = [repo(), repo(), repo()];
  for (const [i, root] of roots.entries()) {
    commission(root, { fleetHome });
    writePlan(root, `Task of project ${i}`);
  }
  const read = async () => {
    const out: string[] = [];
    const code = await runBearingsCommand(["--json"], {
      out: (l) => out.push(l),
      err: () => {},
      home: base,
      fleetHome,
    });
    expect(code).toBe(0);
    return JSON.parse(out.join("\n"));
  };

  test("says the same as when nothing is kept, with fewer git starts", async () => {
    await read(); // the first read writes each project's shared plan and merge driver
    let kept: unknown;
    const withMemo = await starts(async () => {
      kept = await read();
    });
    const off = spyOn(gitRun, "withGitReads").mockImplementation((r) => r());
    try {
      let plain: unknown;
      const without = await starts(async () => {
        plain = await read();
      });
      expect(kept).toEqual(plain);
      expect(withMemo).toBeLessThan(without);
    } finally {
      off.mockRestore();
    }
  });

  test("keeps git's answers in the fleet home, and writes none into a project", async () => {
    await read();
    const file = join(fleetHome, "git-reads.json");
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toHaveLength(3);
    for (const root of roots)
      expect(
        readdirSync(join(root, ".git")).filter((f) => f.includes("git-reads")),
      ).toEqual([]);
  });

  test("two at once leave a whole file", async () => {
    const file = join(fleetHome, "git-reads.json");
    rmSync(file, { force: true });
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const one = () =>
      Bun.spawn([process.execPath, cli, "bearings", "--json"], {
        env: { ...process.env, FLEET_HOME: fleetHome },
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      }).exited;
    expect(await Promise.all([one(), one()])).toEqual([0, 0]);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toHaveLength(3);
    expect(
      readdirSync(fleetHome).filter((f) => f.startsWith("git-reads")),
    ).toEqual(["git-reads.json"]);
  });

  test("shows a changed plan on the next read", async () => {
    await read();
    writePlan(roots[1] as string, "Renamed just now");
    const doc = await read();
    expect(JSON.stringify(doc.work)).toContain("Renamed just now");
  });
});
