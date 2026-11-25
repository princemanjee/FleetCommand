import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";

setDefaultTimeout(60000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-review-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  return dir;
}

async function run(
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function state(repo: string, berth: string): string {
  return [
    git(repo, "status", "--porcelain"),
    git(repo, "for-each-ref"),
    git(berth, "status", "--porcelain"),
    git(berth, "rev-parse", "HEAD"),
    readdirSync(berth).join(","),
  ].join("\n--\n");
}

describe("berth diff as the review command", () => {
  test("shows the commits and the changes of the branch, and changes nothing", async () => {
    const repo = sampleRepo();
    expect((await run(["berth", "get", "T1", "--repo", repo])).code).toBe(0);
    const berth = (
      JSON.parse(
        (await run(["berth", "ls", "--repo", repo, "--json"])).out,
      ) as Array<{
        task: string;
        path: string;
      }>
    ).find((b) => b.task === "T1")?.path as string;
    writeFileSync(join(berth, "b.txt"), "hello\nworld\n");
    git(berth, "add", "b.txt");
    git(berth, "commit", "-q", "-m", "add the b file");
    writeFileSync(join(berth, "b.txt"), "hello\nworld\nmore\n");
    writeFileSync(join(berth, "loose.txt"), "x\n");

    const before = state(repo, berth);
    const r = await run(["berth", "diff", "T1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Commits (1)");
    expect(r.out).toContain("add the b file");
    expect(r.out).toContain("b.txt");
    expect(r.out).toContain("+hello");
    expect(r.out).toContain("+more");
    expect(r.out).toContain("loose.txt");
    expect(state(repo, berth)).toBe(before);
  });

  test("a task with no work yet says there is nothing to review", async () => {
    const repo = sampleRepo();
    await run(["berth", "get", "T2", "--repo", repo]);
    const r = await run(["berth", "diff", "T2", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nothing to review");
  });

  test("a task with no branch says so in plain words", async () => {
    const repo = sampleRepo();
    const r = await run(["berth", "diff", "T3", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("There is no branch for T3");
    expect(r.err).toContain("nothing to review");
  });

  test("the help points to it", async () => {
    const lines: string[] = [];
    main(["--help"], (l) => lines.push(l));
    expect(lines.join("\n")).toMatch(/berth diff <task>\s+Review/);
    expect(lines.length).toBeLessThanOrEqual(25);
  });
});
