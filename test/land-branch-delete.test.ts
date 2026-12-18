// Task P10.SS1.SH1.T125: a landed task's branch leaves origin; an unmerged one stays. A real bare origin in a
// temporary folder; nothing outside it is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanMergedBranches,
  deleteLandedBranch,
} from "../src/land-branch-delete.ts";
import { runSectorAdd } from "../src/sector-add.ts";

const tmp = mkdtempSync(join(tmpdir(), "t125-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const run = async (cmd: string, args: string[], o: { cwd: string }) => {
  const r = spawnSync(cmd, args, { cwd: o.cwd, encoding: "utf8" });
  return { code: r.status ?? 1, output: (r.stdout ?? "") + (r.stderr ?? "") };
};

function setup(name: string) {
  const dir = join(tmp, name);
  const origin = join(dir, "origin.git");
  const work = join(dir, "work");
  spawnSync("git", ["init", "--bare", "-b", "main", origin]);
  spawnSync("git", ["init", "-b", "main", work]);
  git(work, "remote", "add", "origin", origin);
  writeFileSync(join(work, "a"), "1");
  git(work, "add", "-A");
  git(work, "commit", "-m", "first");
  git(work, "push", "origin", "main");
  const task = (id: string, merge: boolean) => {
    git(work, "checkout", "-b", `fleet/cmd/${id}`, "main");
    writeFileSync(join(work, id), id);
    git(work, "add", "-A");
    git(work, "commit", "-m", id);
    git(work, "push", "origin", `fleet/cmd/${id}`);
    git(work, "checkout", "main");
    if (merge)
      git(
        work,
        "merge",
        "--no-ff",
        `fleet/cmd/${id}`,
        "-m",
        `Merge branch 'fleet/cmd/${id}'`,
      );
  };
  const remote = () =>
    git(work, "ls-remote", "--heads", "origin")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("refs/heads/")[1]);
  return {
    work,
    task,
    remote,
    push: () => git(work, "push", "origin", "main"),
  };
}

describe("deleteLandedBranch", () => {
  test("deletes a merged branch and keeps an unmerged one", async () => {
    const s = setup("one");
    s.task("T1", true);
    s.task("T2", false);
    s.push();
    expect(
      await deleteLandedBranch(s.work, "fleet/cmd/T1", "main", run),
    ).toContain("deleted origin branch");
    expect(
      await deleteLandedBranch(s.work, "fleet/cmd/T2", "main", run),
    ).toContain("not merged");
    expect(s.remote()).toEqual(["fleet/cmd/T2", "main"]);
  });
});

describe("cleanMergedBranches", () => {
  test("dry run changes nothing; a real run deletes only merged named branches", async () => {
    const s = setup("two");
    s.task("T1", true);
    s.task("T2", false);
    s.task("T3", true);
    s.push();
    const dry = await cleanMergedBranches(s.work, "main", run, {
      dryRun: true,
    });
    expect(dry.deleted.sort()).toEqual(["fleet/cmd/T1", "fleet/cmd/T3"]);
    expect(s.remote().length).toBe(4);
    const r = await cleanMergedBranches(s.work, "main", run);
    expect(r.problems).toEqual([]);
    expect(r.kept).toBe(1);
    expect(s.remote()).toEqual(["fleet/cmd/T2", "main"]);
  });
});

describe("sector add from a throwaway home", () => {
  test("refuses before any ssh when the real runner would be used", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSectorAdd(["me@host"], {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      env: { ...process.env, FLEET_HOME: join(tmp, "throwaway-home") },
    } as never);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("throwaway_home");
    expect(out.join("\n")).not.toContain("Reaching");
  });
});
