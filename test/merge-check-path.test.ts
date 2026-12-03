// Bug B35 (task P2.SS1.SH1.T60, mirror of P10.SS1.SH1.T45): `fleetctl ship merge` run over a
// non-interactive ssh command on the Mac had only `/usr/bin:/bin:/usr/sbin:/sbin` on PATH, so the
// repository's check could not find bun or node, and a failing check showed only its last line.
// The check's PATH now gains the folders an interactive shell adds, and a refusal names the
// error lines. Throwaway repositories and folders in a temporary folder; the real home is never
// used: the stand-in home is passed in, because Bun reads HOME once at start-up.
// The same command on macOS and Windows: bun test test/merge-check-path.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkEnv,
  errorLines,
  failureOutput,
  runRepoCheck,
} from "../src/merge-guard.ts";
import { installFolders } from "../src/program-path.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-check-path-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Run `fn` with PATH set as a non-interactive ssh session leaves it. */
async function withPath<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.PATH;
  process.env.PATH = path;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
}

describe("checkEnv (B35)", () => {
  test("appends the interactive shell's install folders to a minimal PATH on a Mac", () => {
    const env = checkEnv(
      { PATH: SYSTEM_PATH, KEEP: "1" },
      "darwin",
      "/var/tester",
    );
    const dirs = (env.PATH ?? "").split(":");
    expect(dirs.slice(0, 4)).toEqual(SYSTEM_PATH.split(":"));
    expect(dirs).toContain("/var/tester/.bun/bin");
    expect(dirs).toContain("/opt/homebrew/bin");
    expect(dirs).toContain("/usr/local/bin");
    expect(new Set(dirs).size).toBe(dirs.length);
    expect(env.KEEP).toBe("1");
  });

  test("keeps the PATH's own folders first and does not duplicate them", () => {
    const env = checkEnv(
      { PATH: "/usr/local/bin:/custom/bin" },
      "darwin",
      "/var/tester",
    );
    const dirs = (env.PATH ?? "").split(":");
    expect(dirs[0]).toBe("/usr/local/bin");
    expect(dirs[1]).toBe("/custom/bin");
    expect(dirs.filter((d) => d === "/usr/local/bin")).toHaveLength(1);
  });

  test("leaves Windows' PATH alone", () => {
    const env = checkEnv({ PATH: "C:\\Tools" }, "win32", "C:\\Users\\o");
    expect(env.PATH).toBe("C:\\Tools");
  });

  test("installFolders lists the folders the interactive shell uses", () => {
    expect(installFolders("/h")).toEqual(
      expect.arrayContaining([
        "/h/.bun/bin",
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ]),
    );
  });
});

// checkEnv leaves Windows' PATH alone (the fallback folders are POSIX paths), and these cases
// start a POSIX shell PATH, so they run on macOS and Linux only. checkEnv's own cases above
// inject the platform and run everywhere.
describe.skipIf(process.platform === "win32")(
  "runRepoCheck finds bun and the check's programs under a minimal PATH (B35)",
  () => {
    test("a check that runs bun and a program from ~/.bun/bin passes with only the system PATH", async () => {
      const home = join(base, "home-pass");
      mkdirSync(join(home, ".bun", "bin"), { recursive: true });
      // bun is found through the stand-in home's ~/.bun/bin, as on a Mac where it is installed there.
      symlinkSync(process.execPath, join(home, ".bun", "bin", "bun"));
      const probe = join(home, ".bun", "bin", "probe-b35");
      writeFileSync(probe, "#!/bin/sh\necho probed\n");
      chmodSync(probe, 0o755);

      const repo = join(base, "repo-pass");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      git(repo, "config", "user.email", "t@example.invalid");
      git(repo, "config", "user.name", "t");
      writeFileSync(
        join(repo, "package.json"),
        JSON.stringify({
          name: "b35",
          scripts: { check: "bun ok.js && probe-b35 > probed.txt" },
        }),
      );
      writeFileSync(join(repo, "ok.js"), "process.exit(0);\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "init");
      const head = git(repo, "rev-parse", "HEAD");

      const r = await withPath(SYSTEM_PATH, () =>
        runRepoCheck(repo, head, "b35-pass", undefined, { home }),
      );
      expect(r).toEqual({
        ran: true,
        ok: true,
        steps: ["bun ok.js", "probe-b35 > probed.txt"],
      });
    });

    test("a failing check names its error lines, not only the last line", async () => {
      const home = join(base, "home-fail");
      mkdirSync(join(home, ".bun", "bin"), { recursive: true });
      symlinkSync(process.execPath, join(home, ".bun", "bin", "bun"));

      const repo = join(base, "repo-fail");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      git(repo, "config", "user.email", "t@example.invalid");
      git(repo, "config", "user.name", "t");
      writeFileSync(
        join(repo, "package.json"),
        JSON.stringify({ name: "b35f", scripts: { check: "bun broken.js" } }),
      );
      writeFileSync(
        join(repo, "broken.js"),
        [
          "console.error(\"error: Cannot find module './gone.ts' from broken.js\");",
          ...Array.from(
            { length: 40 },
            (_, i) => `console.error("filler ${i}");`,
          ),
          "process.exit(3);",
          "",
        ].join("\n"),
      );
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "init");
      const head = git(repo, "rev-parse", "HEAD");

      const r = await withPath(SYSTEM_PATH, () =>
        runRepoCheck(repo, head, "b35-fail", undefined, { home }),
      );
      if (!r.ran || r.ok) throw new Error("the check should have failed");
      expect(r.code).toBe(3);
      expect(r.output).toContain("error lines:");
      expect(r.output).toContain("error: Cannot find module './gone.ts'");
    });
  },
);

describe("failureOutput names error lines (B35)", () => {
  test("an error above the last lines is named first", () => {
    const lines = [
      "Error: Cannot find package 'left-pad'",
      ...Array.from({ length: 40 }, (_, i) => `filler ${i}`),
      "Node.js v26.13.1",
    ];
    const out = failureOutput(lines.join("\n"));
    expect(
      out.startsWith("error lines:\nError: Cannot find package 'left-pad'"),
    ).toBe(true);
    expect(out).toContain("Node.js v26.13.1");
  });

  test("an error already in the last lines is not repeated", () => {
    const out = failureOutput("ok\nerror: boom");
    expect(out).toBe("ok\nerror: boom");
  });

  test("errorLines finds error, could not and not found lines and nothing else", () => {
    expect(
      errorLines(
        "fine\nCould not start thing\nmodule not found\nall good\nerror: x\nerror: x",
      ),
    ).toEqual(["Could not start thing", "module not found", "error: x"]);
  });
});
