// Task P2.SS1.SH1.T42 (mirror of PC task P10.SS1.SH1.T37): "Publish the docs update" must publish. The
// publish runs where Docker answers (this machine, else a paired Sector from .verify-sectors.json, the Mac
// first) and its outcome goes back on the decision. Stand-in programs only: nothing is built or pushed.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PUSH_FAILED } from "../scripts/pages-publish.ts";
import {
  failureLine,
  PUSH_FAILED_MARK,
  type PublishPlace,
  publishPlaces,
  publishSteps,
  publishWhereDockerAnswers,
  pushStagedHere,
  type Run,
  sectorPlace,
  sshGitUrl,
} from "../src/docs-publish-run.ts";
import { findSh } from "./find-sh.ts";

/** Runs a program for real without echoing its output. */
const quiet: Run = async (cmd, args, opts) => {
  const r = spawnSync(cmd, args, { cwd: opts?.cwd, encoding: "utf8" });
  return {
    code: r.status ?? 127,
    output: `${r.stdout ?? ""}${r.stderr ?? ""}`,
  };
};

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-run-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const at = () => new Date("2026-12-03T00:20:00Z");
const SHA = "6b935d1b862be95d0faac4ac7a92d4add5ede942";

function place(
  where: string,
  docker: boolean,
  result = { code: 0, output: "" },
): PublishPlace & { built: string[] } {
  const built: string[] = [];
  return {
    where,
    built,
    docker: async () => ({ ok: docker, why: docker ? "29.0" : "no daemon" }),
    publish: async (c) => {
      built.push(c);
      return result;
    },
  };
}

describe("publishing where Docker answers", () => {
  test("builds on the first place whose Docker answers, and only there", async () => {
    const pc = place("this machine (pc)", false);
    const mac = place("Sector macos (mac)", true);
    const r = await publishWhereDockerAnswers([pc, mac], SHA, { now: at });
    expect(r.ok).toBe(true);
    expect(pc.built).toEqual([]);
    expect(mac.built).toEqual([SHA]);
    expect(r.status).toEqual({
      state: "published",
      line: "Published 6b935d1 to gh-pages from Sector macos (mac).",
      at: "2026-12-03T00:20:00.000Z",
      commit: SHA,
      where: "Sector macos (mac)",
      pushed: "Sector macos (mac)",
    });
  });

  test("a build or push that fails is reported with its reason", async () => {
    const mac = place("Sector macos (mac)", true, {
      code: 1,
      output:
        "building...\n[pages] git push --quiet origin gh-pages:gh-pages failed: Permission denied\n",
    });
    const r = await publishWhereDockerAnswers([mac], SHA, { now: at });
    expect(r.ok).toBe(false);
    expect(r.status.state).toBe("failed");
    expect(r.status.line).toContain("failed on Sector macos (mac) (exit 1)");
    expect(r.status.line).toContain("Permission denied");
  });

  test("no Docker anywhere: nothing is built and each machine's answer is named", async () => {
    const pc = place("this machine (pc)", false);
    const r = await publishWhereDockerAnswers([pc], SHA, {
      now: at,
      skipped: ["macos"],
    });
    expect(r.ok).toBe(false);
    expect(pc.built).toEqual([]);
    expect(r.status.line).toContain("this machine (pc): no daemon");
    expect(r.status.line).toContain("Sector macos not tried");
    expect(r.status.line).toContain("fleetctl hold publish-docs");
  });

  test("the failure line keeps what pages:publish said and stays short", () => {
    expect(failureLine("a\nb\nPROBLEM: x is broken\nc\n")).toBe(
      "PROBLEM: x is broken",
    );
    expect(failureLine("")).toBe("no output");
    expect(failureLine("z".repeat(500)).length).toBe(300);
  });
});

describe("where the publish may run", () => {
  test("this machine first, then the Mac from .verify-sectors.json through hc exec", async () => {
    const root = join(base, "repo");
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, ".verify-sectors.json"),
      JSON.stringify({
        sectors: { macos: { machine: "mac", remotePath: "~/FleetCommand" } },
      }),
    );
    const calls: string[][] = [];
    const run: Run = async (cmd, args, opts) => {
      calls.push([cmd, ...args, `cwd=${opts?.cwd ?? ""}`]);
      return { code: cmd === "docker" ? 1 : 0, output: "" };
    };
    const { places, skipped } = publishPlaces(root, {
      run,
      platform: "win32",
      settings: { paired_sectors: ["windows", "macos", "linux1"] } as never,
    });
    expect(skipped).toEqual(["linux1"]);
    expect(places.map((p) => p.where.split(" (")[0])).toEqual([
      "this machine",
      "Sector macos",
    ]);
    const r = await publishWhereDockerAnswers(places, SHA, { now: at });
    expect(r.ok).toBe(true);
    // Docker asked here, then on the Mac; the build ran on the Mac with the named commit.
    expect(calls[0]?.[0]).toBe("docker");
    const remote = calls.slice(1).map((c) => c.join(" "));
    expect(remote[0]).toContain("exec --on mac");
    expect(remote[0]).toContain("docker info");
    // The commit is sent to the Mac's copy over ssh first: the Mac cannot fetch it from GitHub.
    expect(remote[1]).toBe(
      `git push --quiet mac:FleetCommand +${SHA}:refs/fleet/pages-publish cwd=${root}`,
    );
    expect(remote[2]).toContain("exec --on mac");
    expect(remote[2]).toContain(`bun scripts/pages-publish.ts --commit ${SHA}`);
    expect(remote[2]).toContain("git fetch --quiet origin || echo");
    expect(places[1]?.staged).toBe("mac:FleetCommand/.fleet/pages/publish");
  });

  // T228: the PC's publish of 434c70c was refused here as non-fast-forward.
  test("sending a commit replaces a holding ref that is not its ancestor", async () => {
    const dir = join(base, "replace");
    const pc = join(dir, "pc");
    const mac = join(dir, "mac.git");
    mkdirSync(pc, { recursive: true });
    const g = (cwd: string, ...a: string[]) => {
      const r = spawnSync("git", a, { cwd, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    g(dir, "init", "--quiet", "--bare", mac);
    g(pc, "init", "--quiet");
    g(pc, "config", "user.name", "t");
    g(pc, "config", "user.email", "t@example.com");
    g(pc, "commit", "--quiet", "--allow-empty", "-m", "first");
    g(pc, "commit", "--quiet", "--allow-empty", "-m", "second");
    const newer = g(pc, "rev-parse", "HEAD");
    const older = g(pc, "rev-parse", "HEAD~1");
    // The Mac's copy is a folder here, standing in for the ssh URL.
    const run: Run = (cmd, args, opts) =>
      quiet(
        cmd,
        args.map((a) => (a === "mac:FleetCommand" ? mac : a)),
        opts,
      );
    const p = sectorPlace(
      "macos",
      { machine: "mac", remotePath: "~/FleetCommand" },
      run,
      { root: pc },
    );
    const held = () => g(mac, "rev-parse", "refs/fleet/pages-publish");
    expect((await p.send?.(newer))?.code).toBe(0);
    expect(held()).toBe(newer);
    expect((await p.send?.(older))?.code).toBe(0);
    expect(held()).toBe(older);
  });

  test("the remote build never hands itself on again (T228)", () => {
    // A posix shell sets the environment; a Windows shell takes the flag.
    expect(publishSteps(SHA)).toContain(
      'export FC_PAGES_REPO="$PWD" FC_PAGES_HERE=1',
    );
    expect(publishSteps(SHA, false)[1]).toBe(
      `bun run pages:publish -- --commit ${SHA} --here`,
    );
  });

  // T228: the Mac's checkout sat on feat/kali-desktop with uncommitted work, so its old publish script ran.
  test("on an old checkout the sent commit's own script publishes, and the checkout is left as it was", () => {
    const repo = join(base, "old-checkout");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    const g = (...a: string[]) => {
      const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const script = join(repo, "scripts", "pages-publish.ts");
    const put = (text: string) => writeFileSync(script, text);
    g("init", "--quiet", "-b", "main");
    g("config", "user.name", "t");
    g("config", "user.email", "t@example.com");
    writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
    writeFileSync(
      join(repo, "package.json"),
      `{"name":"t","scripts":{"pages:publish":"bun scripts/pages-publish.ts"}}\n`,
    );
    put(`console.log("OLD SCRIPT RAN"); process.exit(1);\n`);
    g("add", "-A");
    g("commit", "--quiet", "-m", "old");
    const old = g("rev-parse", "HEAD");
    put(
      `// FC_PAGES_REPO\nconsole.log("NEW repo=" + process.env.FC_PAGES_REPO + " here=" + process.env.FC_PAGES_HERE + " args=" + process.argv.slice(2).join(" "));\nprocess.exit(3);\n`,
    );
    g("commit", "--quiet", "-am", "sent");
    const sent = g("rev-parse", "HEAD");
    // The checkout sits on another branch, with uncommitted work.
    g("checkout", "--quiet", "-b", "feat/other", old);
    writeFileSync(join(repo, "package.json"), `{"name":"edited"}\n`);
    const before = g("status", "--porcelain");

    const run = (commit: string) =>
      spawnSync(
        findSh(),
        ["-c", publishSteps(commit, true, true).join(" && ")],
        {
          cwd: repo,
          encoding: "utf8",
        },
      );
    const r = run(sent);
    // sh prints the path with forward slashes on Windows; compare both sides in that form.
    expect(r.stdout.replaceAll("\\", "/")).toContain(
      `NEW repo=${repo.replaceAll("\\", "/")} here=1 args=--commit ${sent} --dry-run`,
    );
    expect(r.stdout).not.toContain("OLD SCRIPT RAN");
    // The script's own exit code comes back (3 is "built, could not push").
    expect(r.status).toBe(3);
    // A commit that cannot run from a copy is refused, not judged by the checkout's script.
    const refused = run(old);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("predates P10.SS1.SH1.T228");
    expect(refused.stdout).not.toContain("OLD SCRIPT RAN");
    expect(g("status", "--porcelain")).toBe(before);
    expect(g("rev-parse", "--abbrev-ref", "HEAD")).toBe("feat/other");
    expect(readdirSync(join(repo, ".fleet", "pages"))).toEqual([]);
  });

  test("with Docker here, the build runs in this repository with the named commit", async () => {
    const root = join(base, "here");
    mkdirSync(root, { recursive: true });
    const calls: string[][] = [];
    const run: Run = async (cmd, args, opts) => {
      calls.push([cmd, ...args, `cwd=${opts?.cwd ?? ""}`]);
      return { code: 0, output: "" };
    };
    const { places } = publishPlaces(root, {
      run,
      platform: "darwin",
      settings: { paired_sectors: ["windows", "macos"] } as never,
    });
    const r = await publishWhereDockerAnswers(places, SHA, { now: at });
    expect(r.ok).toBe(true);
    expect(calls[1]).toEqual([
      "bun",
      "run",
      "pages:publish",
      "--",
      "--commit",
      SHA,
      `cwd=${root}`,
    ]);
  });
});

// The supervisor's gap (P2.SS1.SH1.T42): the Mac builds but has no GitHub push credentials; the PC, which
// took the answer, has them. The staged gh-pages commit comes back to the PC and is pushed from there.
// Real git with stand-in machines: a bare repository is GitHub, folders are the PC and the Mac.
describe("a build machine that cannot push", () => {
  const sh = (cwd: string, ...a: string[]) => {
    const r = spawnSync("git", a, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const id = ["-c", "user.email=t@example.invalid", "-c", "user.name=t"];

  function machines() {
    const dir = join(base, `m${Math.random().toString(36).slice(2)}`);
    const github = join(dir, "github.git");
    const pc = join(dir, "pc");
    const staged = join(dir, "mac", ".fleet", "pages", "publish");
    mkdirSync(staged, { recursive: true });
    sh(dir, "init", "-q", "--bare", github);
    // GitHub already serves an older site on gh-pages.
    const seed = join(dir, "seed");
    mkdirSync(seed);
    sh(seed, "init", "-q", "-b", "gh-pages");
    writeFileSync(join(seed, "index.html"), "old site\n");
    sh(seed, "add", ".");
    sh(seed, ...id, "commit", "-q", "-m", "old publish");
    sh(seed, "push", "-q", github, "gh-pages");
    const oldTip = sh(seed, "rev-parse", "HEAD");
    sh(dir, "clone", "-q", github, pc);
    // The Mac could not read GitHub, so it staged its build on a new gh-pages branch.
    sh(staged, "init", "-q", "-b", "gh-pages");
    writeFileSync(join(staged, "index.html"), "new site\n");
    sh(staged, "add", ".");
    sh(
      staged,
      ...id,
      "commit",
      "-q",
      "-m",
      `Publish commit@${SHA.slice(0, 7)}`,
    );
    return { github, pc, staged, oldTip };
  }
  const mac = (staged: string): PublishPlace => ({
    where: "Sector macos (mac)",
    staged,
    docker: async () => ({ ok: true, why: "29.0" }),
    publish: async () => ({
      code: 3,
      output: `[pages] git push failed: could not read Username\n${PUSH_FAILED_MARK} the built gh-pages commit stays staged\n`,
    }),
  });

  test("pages:publish and the runner agree on the push-failed line", () => {
    expect(PUSH_FAILED_MARK).toBe(PUSH_FAILED);
  });

  test("the staged commit is brought back and pushed from the machine that took the answer, on top of GitHub's gh-pages", async () => {
    const m = machines();
    const r = await publishWhereDockerAnswers([mac(m.staged)], SHA, {
      now: at,
      here: "this machine (pc)",
      pushHere: pushStagedHere(m.pc, quiet),
    });
    expect(r.ok).toBe(true);
    expect(r.status).toMatchObject({
      state: "published",
      where: "Sector macos (mac)",
      pushed: "this machine (pc)",
    });
    expect(r.status.line).toBe(
      "Published 6b935d1 to gh-pages: built on Sector macos (mac), pushed from this machine (pc) (Sector macos (mac) cannot push).",
    );
    // GitHub's gh-pages moved forward by one commit holding the Mac's build.
    const tip = sh(m.github, "rev-parse", "gh-pages");
    expect(sh(m.github, "rev-parse", `${tip}^`)).toBe(m.oldTip);
    expect(sh(m.github, "show", `${tip}:index.html`)).toBe("new site");
    expect(sh(m.github, "log", "-1", "--format=%s", tip)).toBe(
      "Publish commit@6b935d1",
    );
    // It is made as the staged commit's author, so the pushing machine needs no git identity
    // (a fresh Linux machine has none: P2.SS1.SH1.T53).
    expect(sh(m.github, "log", "-1", "--format=%an <%ae>", tip)).toBe(
      "t <t@example.invalid>",
    );
    // The scratch copy on the PC is gone.
    expect(existsSync(join(m.pc, ".fleet", "pages", "bring-back"))).toBe(false);
  });

  // Task P30.SS1.SH1.T29: two publishes of one decision both bring the same staged commit back.
  test("two bring-backs at once push one commit and both succeed", async () => {
    const m = machines();
    // Gives way between git commands, as the real runner does, so the two overlap.
    const slow: Run = async (cmd, args, opts) => {
      await Bun.sleep(5);
      return quiet(cmd, args, opts);
    };
    const both = await Promise.all([
      pushStagedHere(m.pc, slow)(m.staged),
      pushStagedHere(m.pc, slow)(m.staged),
    ]);
    expect(both.map((r) => r.code)).toEqual([0, 0]);
    expect(sh(m.github, "rev-parse", "gh-pages^")).toBe(m.oldTip);
  });

  test("a staged commit that cannot be fetched is reported with both machines named", async () => {
    const m = machines();
    const r = await publishWhereDockerAnswers(
      [mac(join(m.staged, "missing"))],
      SHA,
      {
        now: at,
        here: "this machine (pc)",
        pushHere: pushStagedHere(m.pc, quiet),
      },
    );
    expect(r.ok).toBe(false);
    expect(r.status.line).toContain(
      "built on Sector macos (mac), which cannot push",
    );
    expect(r.status.line).toContain("the push from this machine (pc) failed");
    expect(sh(m.github, "rev-parse", "gh-pages")).toBe(m.oldTip);
  });

  test("ssh URLs for the build machine's copy", () => {
    expect(sshGitUrl("mac", "~/FleetCommand")).toBe("mac:FleetCommand");
    expect(sshGitUrl("me@mac", "/Users/me/FC")).toBe("me@mac:/Users/me/FC");
  });
});
