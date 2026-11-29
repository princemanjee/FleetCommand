// P10.SS1.SH1.T8: the charter's `[spacedock] base_branch`. A fork whose hub runs from a branch other
// than the one `origin/HEAD` names (MemPalace: upstream develop, the hub on a fix branch) starts its
// berths from that branch and lands Ship merges on it; a Ship's own branch still takes its own base.
// Throwaway repositories in a temporary folder.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultBase, describeBase, getBerth } from "../src/berth.ts";
import { CharterError, parseCharter } from "../src/charter.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  baseLine,
  findDoctorFindings,
  runDoctor,
  runDoctorCommand,
} from "../src/doctor.ts";
import {
  charterBaseBranch,
  defaultBaseQuick,
  isBranchName,
} from "../src/git-refs.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import type { Runner } from "../src/rea.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-base-")));
process.env.FLEET_HOME = join(tmp, "home");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const FORK = "fix/extract-mode-honors-project-config";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

function commit(repo: string, file: string, text: string): string {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `commit ${file}`);
  return git(repo, "rev-parse", "HEAD");
}

/** Append a `[spacedock]` table (or any text) to the charter. */
function addToCharter(repo: string, text: string): void {
  const ops = join(repo, ".fleet", "ops.toml");
  writeFileSync(ops, `${readFileSync(ops, "utf8")}\n${text}\n`);
}

let n = 0;
/**
 * The MemPalace shape: `origin/HEAD` names `develop`, and the hub runs from a fork branch some
 * commits away from it, checked out in the main worktree. Commissioned, with `merge-commit`.
 */
async function forkRepo(o: { charterBase?: string } = {}) {
  const repo = join(tmp, `fork${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "develop");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  const root = commit(repo, "a.txt", "a\n");
  // origin/develop and origin/HEAD, as a clone of upstream has them.
  git(repo, "update-ref", "refs/remotes/origin/develop", root);
  git(
    repo,
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/develop",
  );
  git(repo, "checkout", "-q", "-b", FORK);
  const forkTip = commit(repo, "fork.txt", "the fork's own work\n");
  // upstream develop moves on too, away from the fork
  git(repo, "checkout", "-q", "develop");
  const developTip = commit(repo, "upstream.txt", "upstream\n");
  git(repo, "update-ref", "refs/remotes/origin/develop", developTip);
  git(repo, "checkout", "-q", FORK);
  commission(repo);
  addToCharter(repo, `[merge]\npolicy = "merge-commit"`);
  if (o.charterBase !== undefined)
    addToCharter(repo, `[spacedock]\nbase_branch = "${o.charterBase}"`);
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "S",
  });
  await addItem(repo, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  await addItem(repo, { level: "task", id: "t1", parent: "s1", title: "One" });
  await addItem(repo, { level: "task", id: "t2", parent: "s1", title: "Two" });
  return { repo, forkTip, developTip };
}

const quietRea: Runner = (cmd, args) =>
  cmd === "rea" && args[0] === "--version"
    ? null
    : cmd === "node"
      ? { status: 0, stdout: "v24.11.0", stderr: "" }
      : null;

describe("the charter key", () => {
  test("[spacedock] base_branch parses; a bad name or an unknown key is refused", () => {
    expect(parseCharter("schema_version = 1\n").spacedock).toEqual({});
    expect(
      parseCharter(`schema_version = 1\n[spacedock]\nbase_branch = "${FORK}"\n`)
        .spacedock.base_branch,
    ).toBe(FORK);
    for (const bad of [
      "has space",
      "refs/heads/x",
      "-x",
      "a..b",
      "x.lock",
      "x/",
    ])
      expect(() =>
        parseCharter(
          `schema_version = 1\n[spacedock]\nbase_branch = "${bad}"\n`,
        ),
      ).toThrow(CharterError);
    expect(() =>
      parseCharter(`schema_version = 1\n[spacedock]\nbase = "x"\n`),
    ).toThrow("spacedock.base: unknown key");
    expect(isBranchName(FORK)).toBe(true);
    expect(isBranchName("main")).toBe(true);
  });
});

describe("the base branch", () => {
  test("without the key, origin/HEAD's branch; with it, the charter's", async () => {
    const plain = await forkRepo();
    expect(defaultBase(plain.repo)).toBe("develop");
    expect(describeBase(plain.repo).from).toBe("default");
    expect(charterBaseBranch(plain.repo)).toBeUndefined();

    const { repo } = await forkRepo({ charterBase: FORK });
    expect(charterBaseBranch(repo)).toBe(FORK);
    expect(describeBase(repo)).toEqual({ branch: FORK, from: "charter" });
    expect(defaultBaseQuick(repo)).toBe(FORK);
  });

  test("a branch only origin has is used as origin/<name>", async () => {
    const { repo } = await forkRepo({ charterBase: "develop" });
    git(
      repo,
      "update-ref",
      "refs/remotes/origin/upstream-only",
      git(repo, "rev-parse", "develop"),
    );
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      readFileSync(ops, "utf8").replace(
        'base_branch = "develop"',
        'base_branch = "upstream-only"',
      ),
    );
    expect(defaultBase(repo)).toBe("origin/upstream-only");
  });

  test("dispatch starts a berth from the charter's base, read from a berth too", async () => {
    const { repo, forkTip, developTip } = await forkRepo({ charterBase: FORK });
    const r = getBerth(repo, "t1");
    expect(r.base).toBe(FORK);
    expect(git(r.berth.path, "rev-parse", "HEAD")).toBe(forkTip);
    expect(git(r.berth.path, "rev-parse", "HEAD")).not.toBe(developTip);
    // Asked from inside the berth, the main worktree's charter still answers.
    expect(defaultBase(r.berth.path)).toBe(FORK);
  });

  test("a named branch that does not exist is refused, naming it, and no berth is made", async () => {
    const { repo } = await forkRepo({ charterBase: "no-such-branch" });
    expect(() => getBerth(repo, "t1")).toThrow("no-such-branch does not exist");
    expect(git(repo, "branch", "--list", "fleet/cmd/t1")).toBe("");
  });

  test("ship merge lands on the charter's base, not develop", async () => {
    const { repo, developTip } = await forkRepo({ charterBase: FORK });
    await acceptItem(repo, "t1", "accepted for the test");
    const { berth } = getBerth(repo, "t1", { ship: "s1" });
    commit(berth.path, "one.txt", "1\n");
    // the hub's branch moves on while the Task works: merge-commit takes it
    commit(repo, "hub.txt", "hub\n");
    const r = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).toContain(`into ${FORK}`);
    const files = git(repo, "ls-tree", "-r", "--name-only", FORK).split(
      /\r?\n/,
    );
    expect(files).toContain("one.txt");
    expect(files).toContain("hub.txt");
    expect(git(repo, "rev-parse", "develop")).toBe(developTip);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("a launched Ship starts from the charter's base, and its Tasks from the Ship's branch", async () => {
    const { repo, forkTip } = await forkRepo({ charterBase: FORK });
    await launchShip(repo, "s1");
    const ship = "fleet/ship/sprint-s1";
    expect(git(repo, "merge-base", ship, FORK)).toBe(forkTip);
    const r = getBerth(repo, "t2", { ship: "s1" });
    expect(r.base).toBe(ship);
  });
});

describe("charter check and doctor", () => {
  test("charter check names an unknown branch and passes a known one", async () => {
    const bad = await forkRepo({ charterBase: "no-such-branch" });
    const r = await cli(["charter", "check", bad.repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain('unknown branch "no-such-branch"');

    const good = await forkRepo({ charterBase: FORK });
    const ok = await cli(["charter", "check", good.repo]);
    expect(ok.err).toEqual([]);
    expect(ok.code).toBe(0);
  });

  test("doctor shows the base and where it comes from, and flags an unknown one", async () => {
    const { repo } = await forkRepo({ charterBase: FORK });
    expect(runDoctor(repo).base).toEqual({ branch: FORK, from: "charter" });
    const out: string[] = [];
    runDoctorCommand([repo], {
      out: (l) => out.push(l),
      err: () => {},
      rea: quietRea,
    });
    expect(out).toContain(
      `base branch: ${FORK} (charter [spacedock] base_branch)`,
    );

    const plain = await forkRepo();
    expect(baseLine(runDoctor(plain.repo).base)).toBe(
      "base branch: develop (the repository's default branch)",
    );

    const bad = await forkRepo({ charterBase: "no-such-branch" });
    const f = findDoctorFindings(bad.repo).find(
      (x) => x.kind === "base-branch",
    );
    expect(f?.line).toContain("no-such-branch does not exist");
  });
});
