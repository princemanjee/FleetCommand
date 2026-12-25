// One docs publish at a time in a build folder (task P30.SS1.SH1.T29). On 24 Dec two publishes of one
// commit built in the same .fleet/pages on the Mac and both failed with missing files. Real processes
// here, with a stand-in build: nothing is built with Docker and nothing is pushed.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pagesDirs } from "../scripts/pages-publish.ts";
import { withPublishLock } from "../src/publish-lock.ts";
import { scratchDir } from "../src/scratch.ts";

const repo = resolve(import.meta.dir, "..");
const base = scratchDir("publish-lock-");
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A process that publishes `key` in `work`: it empties the shared folder, fills it slowly, then reads it back. */
const worker = join(base, "worker.ts");
writeFileSync(
  worker,
  `import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withPublishLock } from ${JSON.stringify(join(repo, "src", "publish-lock.ts"))};
const [work, key, ms, code] = process.argv.slice(2) as [string, string, string, string];
const site = join(work, "site");
const r = withPublishLock(work, { key: key === "-" ? undefined : key, what: key, pollMs: 20, log: (l) => console.log(l) }, () => {
  appendFileSync(join(work, "builds.txt"), key + "\\n");
  rmSync(site, { recursive: true, force: true });
  mkdirSync(site, { recursive: true });
  for (let i = 0; i < 10; i++) {
    writeFileSync(join(site, i + ".html"), key);
    Bun.sleepSync(Number(ms) / 10);
  }
  for (let i = 0; i < 10; i++)
    if (readFileSync(join(site, i + ".html"), "utf8") !== key) throw new Error("mixed build");
  if (code === "throw") throw new Error("the build broke");
  return { code: Number(code), line: "built by " + process.pid };
});
console.log(r.line);
process.exit(r.code);
`,
);

function start(work: string, key: string, ms = 1_000, code = "0") {
  const p = Bun.spawn([process.execPath, worker, work, key, `${ms}`, code], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    p,
    end: async () => {
      const [out, err] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
      ]);
      return { code: await p.exited, out, err };
    },
  };
}
const folder = (name: string) => {
  const d = join(base, name);
  mkdirSync(d, { recursive: true });
  return d;
};
const builds = (work: string) =>
  existsSync(join(work, "builds.txt"))
    ? readFileSync(join(work, "builds.txt"), "utf8").trim().split("\n")
    : [];
async function until(ok: () => boolean) {
  const end = Date.now() + 10_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error("waited too long");
    await Bun.sleep(10);
  }
}

describe("one publish at a time", () => {
  test("two of the same commit started together: one builds, the other says so and ends the same", async () => {
    const work = folder("same");
    const runs = await Promise.all([
      start(work, "a").end(),
      start(work, "a").end(),
    ]);
    expect(runs.map((r) => [r.code, r.err])).toEqual([
      [0, ""],
      [0, ""],
    ]);
    expect(builds(work)).toEqual(["a"]);
    const waited = runs.filter((r) => r.out.includes("is already running"));
    expect(waited).toHaveLength(1);
    // Both end on the one build's own line.
    const last = runs.map((r) => r.out.trim().split("\n").at(-1));
    expect(last[0]).toStartWith("built by ");
    expect(last[1]).toBe(last[0] as string);
  });

  test("the follower of a build that failed, or could not push, ends with that same code", async () => {
    for (const code of ["3", "throw"]) {
      const work = folder(`code-${code}`);
      const runs = await Promise.all([
        start(work, "a", 1_000, code).end(),
        start(work, "a", 1_000, code).end(),
      ]);
      expect(builds(work)).toEqual(["a"]);
      expect(runs.map((r) => r.code)).toEqual(code === "3" ? [3, 3] : [1, 1]);
      if (code === "throw")
        expect(runs.every((r) => /the build broke/.test(r.out + r.err))).toBe(
          true,
        );
    }
  });

  test("another commit, or a publish with no key, waits its turn and then builds itself", async () => {
    const work = folder("other");
    const runs = await Promise.all(
      ["a", "b", "-", "-"].map((k) => start(work, k, 200).end()),
    );
    for (const r of runs) expect([r.code, r.err]).toEqual([0, ""]);
    expect(builds(work).sort()).toEqual(["-", "-", "a", "b"]);
  });

  test("a later publish of the same commit builds again: only one that was waited for is followed", async () => {
    const work = folder("later");
    await start(work, "a", 10).end();
    await start(work, "a", 10).end();
    expect(builds(work)).toEqual(["a", "a"]);
  });

  test("a killed build holds nothing: one waiting takes over, and the next starts at once", async () => {
    const work = folder("killed");
    const first = start(work, "a", 60_000);
    await until(() => builds(work).length === 1);
    const second = start(work, "a", 100);
    await Bun.sleep(1_000);
    expect(builds(work)).toEqual(["a"]);
    first.p.kill("SIGKILL");
    await first.p.exited;
    const r = await second.end();
    expect(r.code).toBe(0);
    expect(r.out).toContain("is already running");
    expect(builds(work)).toEqual(["a", "a"]);
    const third = await start(work, "a", 10).end();
    expect(third.code).toBe(0);
    expect(third.out).not.toContain("is already running");
  }, 20_000);

  test("the lock needs no folder made first", () => {
    const work = join(base, "new", "pages");
    expect(
      withPublishLock(work, { what: "x", log: () => {} }, () => ({
        code: 0,
        line: "ok",
      })),
    ).toEqual({ code: 0, line: "ok" });
  });
});

describe("pages:publish", () => {
  test("beside a running publish of the same commit it builds nothing and ends with its result", async () => {
    const dir = folder("repo");
    const g = (...a: string[]) => {
      const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    g("init", "--quiet");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
    g("add", "-A");
    g("commit", "--quiet", "-m", "a");
    const sha = g("rev-parse", "HEAD");
    const { work } = pagesDirs(dir);
    mkdirSync(work, { recursive: true });
    // Left by publishes that were killed: no such process, so the next publish clears them.
    mkdirSync(join(work, "tool-999999999"));
    mkdirSync(join(work, "remote-tool-999999999"));
    const holder = start(work, `${sha} dry-run`, 4_000);
    await until(() => builds(work).length === 1);
    const p = Bun.spawn(
      [
        process.execPath,
        join(repo, "scripts", "pages-publish.ts"),
        "--dry-run",
        "--here",
      ],
      {
        env: { ...process.env, FC_PAGES_REPO: dir },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    const held = await holder.end();
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("is already running");
    expect(out.trim().split("\n").at(-1)).toBe(held.out.trim());
    expect(builds(work)).toHaveLength(1);
    expect(readdirSync(work).filter((n) => n.includes("tool"))).toEqual([]);
  }, 20_000);
});
