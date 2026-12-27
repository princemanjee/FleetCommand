// Task P30.SS1.SH1.T116: a landing the watcher started had Git's cmd folder on its search path but
// not Git's usr\bin, so the tests that start `sh` failed in every run, whatever the branch held.
// The check now adds that folder at the end of the path, and where there is none its refusal
// blames the machine. The Git folder is a stand-in: a file probe that knows only made-up files.
// The same command on macOS and Windows: bun test test/merge-guard.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkEnv,
  NO_SH,
  runRepoCheck,
  shMissing,
} from "../src/merge-guard.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-check-sh-")));
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 10 }));

/** A probe that knows only these files, as Windows compares names. */
const only =
  (...files: string[]) =>
  (p: string) =>
    files.some((f) => f.toLowerCase() === p.toLowerCase());

const SH = "Q:\\Git\\usr\\bin\\sh.exe";
const win = (env: NodeJS.ProcessEnv, ...files: string[]) =>
  checkEnv(env, "win32", "Q:\\home", only(...files));

describe("checkEnv finds Git's sh on Windows (P30.SS1.SH1.T116)", () => {
  for (const dir of ["cmd", "bin", "mingw64\\bin"])
    test(`adds usr\\bin at the end when git.exe is in Git's ${dir}`, () => {
      const path = `Q:\\Tools;Q:\\Git\\${dir};Q:\\Last`;
      const env = win({ PATH: path }, `Q:\\Git\\${dir}\\git.exe`, SH);
      expect(env.PATH).toBe(`${path};Q:\\Git\\usr\\bin`);
      expect(shMissing(env, "win32", only(SH))).toBe(false);
    });

  test("a path that already has sh stays as it is", () => {
    const path = "Q:\\Git\\cmd;Q:\\Other";
    const files = ["Q:\\Git\\cmd\\git.exe", SH, "Q:\\Other\\sh.exe"];
    expect(win({ PATH: path }, ...files).PATH).toBe(path);
  });

  test("a git.exe with no sh of its own is passed over for the next one", () => {
    const path = "Q:\\shims;Q:\\Git\\cmd";
    const files = ["Q:\\shims\\git.exe", "Q:\\Git\\cmd\\git.exe", SH];
    expect(win({ PATH: path }, ...files).PATH).toBe(
      `${path};Q:\\Git\\usr\\bin`,
    );
  });

  test("a variable spelled Path keeps its one name", () => {
    const env = win({ Path: "Q:\\Git\\cmd" }, "Q:\\Git\\cmd\\git.exe", SH);
    expect(env).toEqual({ Path: "Q:\\Git\\cmd;Q:\\Git\\usr\\bin" });
  });

  test("with no such Git the path stays and sh counts as missing, on Windows only", () => {
    const env = win({ PATH: "Q:\\Tools" }, SH);
    expect(env.PATH).toBe("Q:\\Tools");
    expect(shMissing(env, "win32", only(SH))).toBe(true);
    expect(shMissing({ PATH: "/none" }, "darwin", only())).toBe(false);
  });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A repository whose check is `bun check.js`. */
function repo(name: string, check: string): { dir: string; head: string } {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, scripts: { check: "bun check.js" } }),
  );
  writeFileSync(join(dir, "check.js"), check);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return { dir, head: git(dir, "rev-parse", "HEAD") };
}

const FAILS = 'console.error("error: its own words"); process.exit(3);\n';

describe.skipIf(process.platform !== "win32")(
  "runRepoCheck on Windows without sh on the path (P30.SS1.SH1.T116)",
  () => {
    test("the check's steps get the usr\\bin of the Git on the path", async () => {
      const { dir, head } = repo(
        "found",
        'process.exit(process.env.PATH.endsWith(";Q:\\\\Git\\\\usr\\\\bin") ? 0 : 4);\n',
      );
      const saved = process.env.PATH;
      process.env.PATH = `${saved};Q:\\Git\\cmd`;
      try {
        const r = await runRepoCheck(dir, head, "t1", undefined, {
          isFile: only("Q:\\Git\\cmd\\git.exe", SH),
        });
        expect(r).toEqual({ ran: true, ok: true, steps: ["bun check.js"] });
      } finally {
        process.env.PATH = saved;
      }
    });

    test("with no Git's sh a failed check is the machine's fault, with what the step said", async () => {
      const { dir, head } = repo("missing", FAILS);
      const r = await runRepoCheck(dir, head, "t1", undefined, {
        isFile: only(),
      });
      expect(r).toMatchObject({ ok: false, code: 3, machine: true });
      if (!r.ran || r.ok) throw new Error("the check should have failed");
      expect(r.output.startsWith(NO_SH)).toBe(true);
      expect(r.output).toContain("its own words");
    });

    test("with no Git's sh a check that does not need it still passes", async () => {
      const { dir, head } = repo("unneeded", "process.exit(0);\n");
      const r = await runRepoCheck(dir, head, "t1", undefined, {
        isFile: only(),
      });
      expect(r).toEqual({ ran: true, ok: true, steps: ["bun check.js"] });
    });

    test("with sh on the path a failed check stays the branch's", async () => {
      const { dir, head } = repo("branch", FAILS);
      const r = await runRepoCheck(dir, head, "t1", undefined, {
        isFile: (p) => /\\sh\.exe$/i.test(p),
      });
      if (!r.ran || r.ok) throw new Error("the check should have failed");
      expect(r.machine).toBeUndefined();
      expect(r.output).not.toContain(NO_SH);
    });
  },
);
