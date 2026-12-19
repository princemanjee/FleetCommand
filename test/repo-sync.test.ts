// Task P22.SS3.SH1.T2 (ticket 27): listed repos follow their main through the land queue and the
// merge guard. Throwaway repositories and a bare origin in a temporary folder; no real repo, fleet
// home or machine is touched. The same command on macOS and Windows: bun test test/repo-sync.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { join } from "node:path";
import { loadCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { readLandQueue } from "../src/land.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  REPOSYNC_RUN_EVENT,
  repoSyncStatus,
  syncBranchOf,
  syncName,
  syncTask,
} from "../src/repo-sync.ts";
import { runRepoSyncCommand } from "../src/repo-sync-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-reposync-")));
process.env.FLEET_HOME = join(base, "home");
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
};
const saved = Object.fromEntries(
  Object.keys(GIT_IDENTITY).map((k) => [k, process.env[k]]),
);
Object.assign(process.env, GIT_IDENTITY);
process.env.FLEETCTL_NO_ICON = "1";
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned spacedock (holds the ops settings) and a listed test repo with a bare origin. */
function setup(withOrigin = false, files: Record<string, string> = {}) {
  const id = n++;
  const dock = join(base, `dock${id}`);
  mkdirSync(dock);
  git(dock, "init", "-q", "-b", "main");
  writeFileSync(join(dock, "a.txt"), "a\n");
  git(dock, "add", ".");
  git(dock, "commit", "-q", "-m", "init");
  commission(dock);
  writeFileSync(
    join(dock, ".fleet", "ops.toml"),
    "schema_version = 1\n\n[land]\nauto = true\npush = false\n",
  );
  const notes = join(base, `notes${id}`);
  mkdirSync(notes);
  git(notes, "init", "-q", "-b", "main");
  writeFileSync(join(notes, "wiki.md"), "one\n");
  for (const [f, c] of Object.entries(files)) writeFileSync(join(notes, f), c);
  git(notes, "add", ".");
  git(notes, "commit", "-q", "-m", "init");
  let origin: string | undefined;
  if (withOrigin) {
    origin = join(base, `notes${id}-origin.git`);
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(notes, "remote", "add", "origin", origin);
    git(notes, "push", "-q", "origin", "main");
  }
  return { dock, notes, origin };
}

async function cmd(args: string[], dock: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRepoSyncCommand([...args, "--root", dock], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: join(base, "uhome"),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function runs(dock: string) {
  return readLedger(ledgerPath(dock)).records.filter(
    (r) => r.kind === REPOSYNC_RUN_EVENT,
  );
}

describe("reposync add / ls / rm", () => {
  test("add lists the repo in the ops settings; ls shows it; rm takes it off", async () => {
    const { dock, notes } = setup();
    const add = await cmd(["add", notes], dock);
    expect(add.code).toBe(0);
    expect(loadCharter(dock).charter.repo_sync).toEqual([
      { repo: notes, branch: "main" },
    ]);
    const ls = await cmd(["ls"], dock);
    expect(ls.out).toContain(notes);
    expect(ls.out).toContain("never run");
    const again = await cmd(["add", notes], dock);
    expect(again.code).toBe(1);
    expect(again.err).toContain("already listed");
    const rm = await cmd(["rm", notes], dock);
    expect(rm.code).toBe(0);
    expect(loadCharter(dock).charter.repo_sync).toEqual([]);
    // the rest of the charter is kept
    expect(readFileSync(join(dock, ".fleet", "ops.toml"), "utf8")).toContain(
      "[land]",
    );
  });

  test("add refuses a folder that is not a repository", async () => {
    const { dock } = setup();
    const folder = join(base, "plain");
    mkdirSync(folder, { recursive: true });
    const r = await cmd(["add", folder], dock);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not a git repository");
  });
});

describe("reposync run", () => {
  test("a change in the listed repo lands on its main through the land queue", async () => {
    const { dock, notes, origin } = setup(true);
    await cmd(["add", notes], dock);
    writeFileSync(join(notes, "wiki.md"), "one\ntwo\n");
    writeFileSync(join(notes, "new.md"), "new\n");
    const r = await cmd(["run"], dock);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("landed on main (2 files)");
    // main has the commit, the checkout matches it and is clean
    expect(git(notes, "log", "-1", "--format=%s", "main")).toContain(
      `reposync: ${syncName(notes)}`,
    );
    expect(git(notes, "status", "--porcelain")).toBe("");
    expect(
      readFileSync(join(notes, "wiki.md"), "utf8").replace(/\r\n/g, "\n"),
    ).toBe("one\ntwo\n");
    expect(existsSync(join(notes, "new.md"))).toBe(true);
    // the commit carries no co-author trailer
    expect(git(notes, "log", "-1", "--format=%B", "main")).not.toMatch(
      /co-authored-by/i,
    );
    // pushed to origin, plainly
    expect(git(origin as string, "rev-parse", "main")).toBe(
      git(notes, "rev-parse", "main"),
    );
    // the queue holds the landing, with its steps
    const entry = readLandQueue(dock).find((e) => e.task === syncTask(notes));
    expect(entry?.state).toBe("landed");
    expect(entry?.steps).toEqual(["merge", "push", "done"]);
    // the ledger has the land steps and the run
    const kinds = readLedger(ledgerPath(dock)).records.map((x) => x.kind);
    expect(kinds).toContain("land.step");
    expect(kinds).toContain("land.landed");
    const rec = runs(dock);
    expect(rec).toHaveLength(1);
    expect(rec[0]?.data?.outcome).toBe("landed");
    expect(rec[0]?.data?.repo).toBe(notes);
    // ls shows the last run
    const ls = await cmd(["ls"], dock);
    expect(ls.out).toContain("landed");
    expect(repoSyncStatus(dock)[0]?.last?.outcome).toBe("landed");
  });

  test("nothing changed: nothing is committed or landed, and the run is still recorded", async () => {
    const { dock, notes } = setup();
    await cmd(["add", notes], dock);
    const before = git(notes, "rev-parse", "main");
    const r = await cmd(["run"], dock);
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to sync");
    expect(git(notes, "rev-parse", "main")).toBe(before);
    expect(runs(dock)[0]?.data?.outcome).toBe("nothing");
    expect(readLandQueue(dock)).toEqual([]);
  });

  test("a change the merge guard refuses is not landed and is reported", async () => {
    const { dock, notes } = setup(false, { "biome.json": "{}\n" });
    await cmd(["add", notes], dock);
    const before = git(notes, "rev-parse", "main");
    writeFileSync(join(notes, "biome.json"), '{"linter":{"enabled":false}}\n');
    const r = await cmd(["run"], dock);
    expect(r.code).toBe(1);
    expect(r.err).toContain("NOT landed");
    expect(r.err).toContain("refused by the merge guard");
    expect(r.err).toContain("biome.json");
    // main did not move and the owner's edit is still in the working copy
    expect(git(notes, "rev-parse", "main")).toBe(before);
    expect(readFileSync(join(notes, "biome.json"), "utf8")).toContain(
      "enabled",
    );
    // the change is kept on its sync branch
    expect(
      git(notes, "rev-parse", "--verify", `refs/heads/${syncBranchOf(notes)}`),
    ).not.toBe(before);
    // the queue entry is stuck with the reason, and the run is recorded as refused
    const entry = readLandQueue(dock).find((e) => e.task === syncTask(notes));
    expect(entry?.state).toBe("stuck");
    expect(entry?.reason).toContain("merge guard");
    expect(runs(dock)[0]?.data?.outcome).toBe("refused");
    const ls = await cmd(["ls"], dock);
    expect(ls.out).toContain("refused");
  });

  test("a change that fails the repo's own check is refused", async () => {
    const { dock, notes } = setup(false, {
      "package.json": JSON.stringify({
        scripts: { check: 'bun -e "process.exit(1)"' },
      }),
    });
    git(notes, "add", ".");
    // package.json was committed by setup's init; leave the check failing
    await cmd(["add", notes], dock);
    const before = git(notes, "rev-parse", "main");
    writeFileSync(join(notes, "wiki.md"), "changed\n");
    const r = await cmd(["run"], dock);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the check failed");
    expect(git(notes, "rev-parse", "main")).toBe(before);
    expect(runs(dock)[0]?.data?.outcome).toBe("refused");
  });

  test("a second run after the first landed lands the next change", async () => {
    const { dock, notes } = setup();
    await cmd(["add", notes], dock);
    writeFileSync(join(notes, "wiki.md"), "v2\n");
    expect((await cmd(["run"], dock)).code).toBe(0);
    writeFileSync(join(notes, "wiki.md"), "v3\n");
    const r = await cmd(["run"], dock);
    expect(r.code).toBe(0);
    expect(git(notes, "rev-list", "--count", "main")).toBe("3");
    expect(git(notes, "status", "--porcelain")).toBe("");
    expect(runs(dock)).toHaveLength(2);
  });

  test("run with no listed repo says so", async () => {
    const { dock } = setup();
    const r = await cmd(["run"], dock);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no repos listed");
  });
});
