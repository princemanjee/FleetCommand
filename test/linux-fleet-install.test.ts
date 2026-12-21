// containers/linux/fleet-install.sh: the keeper in each Linux container that installs FleetCommand
// with the Mac's main's own scripts/install.sh and installs again when main moves. Run here with a
// throwaway "Mac repository" whose install.sh is a stand-in that clones, writes a fleetctl and
// counts its runs. POSIX shell and git only, so it runs on the Mac and Linux, not on Windows.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const keeper = resolve(
  import.meta.dir,
  "..",
  "containers",
  "linux",
  "fleet-install.sh",
);
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

// The stand-in installer: what scripts/install.sh does for fleetctl on Linux (clone or pull the
// clone, put fleetctl in ~/.local/bin), plus a run counter. FAIL_INSTALL=1 makes it fail.
const FAKE_INSTALLER = `#!/bin/sh
set -eu
dir="$HOME/Documents/GitHub/FleetCommand"
echo "run $*" >>"$HOME/runs"
if [ -n "\${FAIL_INSTALL:-}" ]; then echo "STOPPED at step 2: no network" >&2; exit 1; fi
if [ -d "$dir/.git" ]; then git -C "$dir" pull -q --ff-only; else mkdir -p "$(dirname "$dir")"; git clone -q "$FLEET_INSTALL_REPO_URL" "$dir"; fi
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho "0.7.3 (%s)"\\n' "$(git -C "$dir" rev-parse --short HEAD)" >"$HOME/.local/bin/fleetctl"
chmod +x "$HOME/.local/bin/fleetctl"
`;

function git(cwd: string, ...args: string[]) {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function setup() {
  const base = mkdtempSync(join(tmpdir(), "fleet-install-"));
  made.push(base);
  const src = join(base, "mac");
  const home = join(base, "home");
  mkdirSync(join(src, "scripts"), { recursive: true });
  mkdirSync(home);
  git(src, "init", "-q", "-b", "main");
  writeFileSync(join(src, "scripts", "install.sh"), FAKE_INSTALLER);
  git(src, "add", ".");
  git(src, "commit", "-q", "-m", "one");
  // What the Mac's watcher keeps at origin's main: the only thing the keeper reads (T216).
  git(src, "update-ref", "refs/fleet/main", "HEAD");
  const run = (env: Record<string, string> = {}) => {
    const r = spawnSync("sh", [keeper], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        FLEET_SOURCE_REPO: src,
        ...env,
      },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const runs = () =>
    existsSync(join(home, "runs"))
      ? readFileSync(join(home, "runs"), "utf8").trim().split("\n").length
      : 0;
  const state = join(home, ".local", "state", "fleetcommand");
  return { src, home, run, runs, state };
}

describe.skipIf(process.platform === "win32")("fleet-install", () => {
  test("installs the Mac's main with its own install.sh, then does nothing while main stays", () => {
    const t = setup();
    const head = git(t.src, "rev-parse", "HEAD");
    const first = t.run();
    expect(first.code).toBe(0);
    expect(first.out).toContain(`installing ${head.slice(0, 7)}`);
    expect(first.out).toContain(`installed ${head.slice(0, 7)}: 0.7.3`);
    expect(t.runs()).toBe(1);
    // Always the clone: a published Linux release would otherwise be downloaded (T98).
    expect(readFileSync(join(t.home, "runs"), "utf8")).toBe("run --clone\n");
    expect(readFileSync(join(t.state, "installed-commit"), "utf8").trim()).toBe(
      head,
    );
    // The clone's old place is a link to the installer's clone.
    expect(existsSync(join(t.home, "FleetCommand", ".git"))).toBe(true);

    const again = t.run();
    expect(again.code).toBe(0);
    expect(again.out).toContain(`up to date at ${head.slice(0, 7)}`);
    expect(t.runs()).toBe(1);
  });

  test("installs again when the Mac's main moves (FleetCommand landed)", () => {
    const t = setup();
    expect(t.run().code).toBe(0);
    writeFileSync(join(t.src, "landed.txt"), "new work\n");
    git(t.src, "add", ".");
    git(t.src, "commit", "-q", "-m", "landed");
    const head = git(t.src, "rev-parse", "HEAD");
    git(t.src, "update-ref", "refs/fleet/main", head);
    const r = t.run();
    expect(r.code).toBe(0);
    expect(r.out).toContain(`installed ${head.slice(0, 7)}`);
    expect(t.runs()).toBe(2);
    const fleetctl = spawnSync(join(t.home, ".local", "bin", "fleetctl"), {
      encoding: "utf8",
    });
    expect(fleetctl.stdout).toContain(head.slice(0, 7));
  });

  test("a clone that is not part of the Mac's main (main rewritten, a commit made in the clone) is kept on a branch and set to main (T107)", () => {
    const t = setup();
    expect(t.run().code).toBe(0);
    const clone = join(t.home, "Documents", "GitHub", "FleetCommand");
    // Something committed in the clone, and a change left uncommitted there.
    writeFileSync(join(clone, "plan.json"), "{}\n");
    git(clone, "add", ".");
    git(clone, "commit", "-q", "-m", "Plan: written in the container");
    writeFileSync(join(clone, "plan.json"), '{"x":1}\n');
    git(clone, "add", ".");
    // The Mac's main rewritten: a new root commit with the installer.
    git(t.src, "checkout", "-q", "--orphan", "rewritten");
    git(t.src, "commit", "-q", "-m", "rewritten");
    git(t.src, "branch", "-q", "-M", "main");
    const head = git(t.src, "rev-parse", "HEAD");
    git(t.src, "update-ref", "refs/fleet/main", head);
    const r = t.run();
    expect(r.code).toBe(0);
    expect(r.out).toContain("kept it on fleet-install/kept-");
    expect(r.out).toContain(`installed ${head.slice(0, 7)}`);
    expect(git(clone, "rev-parse", "HEAD")).toBe(head);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    const kept = git(clone, "branch", "--list", "fleet-install/kept-*");
    expect(kept).toContain("fleet-install/kept-");
    const name = kept.replace(/^[*\s]+/, "");
    expect(git(clone, "show", `${name}:plan.json`)).toBe('{"x":1}');
    expect(git(clone, "log", "--format=%s", name)).toContain(
      "Plan: written in the container",
    );
    // Next time it is up to date.
    expect(t.run().out).toContain(`up to date at ${head.slice(0, 7)}`);
  });

  test("a failed install says so, keeps the installer's output and is tried again next time", () => {
    const t = setup();
    const r = t.run({ FAIL_INSTALL: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("FAILED (exit 1)");
    expect(r.out).toContain("no network");
    expect(readFileSync(join(t.state, "last-install.log"), "utf8")).toContain(
      "no network",
    );
    expect(existsSync(join(t.state, "installed-commit"))).toBe(false);
    expect(t.run().code).toBe(0);
    expect(t.runs()).toBe(2);
    expect(readFileSync(join(t.state, "history"), "utf8")).toMatch(
      /failed 1\n.*installed\n$/,
    );
  });

  test("a lock left by an install that is gone is taken over", () => {
    const t = setup();
    mkdirSync(join(t.state, "install.lock"), { recursive: true });
    writeFileSync(join(t.state, "install.lock", "pid"), "999999\n");
    const r = t.run();
    expect(r.code).toBe(0);
    expect(t.runs()).toBe(1);
    expect(existsSync(join(t.state, "install.lock"))).toBe(false);
  });

  test("says what is wrong when the Mac's repository is not there", () => {
    const t = setup();
    const r = t.run({ FLEET_SOURCE_REPO: join(t.home, "nothing") });
    expect(r.code).toBe(1);
    expect(r.out).toContain("PROBLEM: no refs/fleet/main in");
  });

  test("installs refs/fleet/main, not the local main and not the branch checked out in the Mac's repository (T216)", () => {
    const t = setup();
    // The owner's checkout: local main stale, a feature branch checked out with its own commit.
    git(t.src, "checkout", "-q", "-b", "feat/kali-desktop");
    writeFileSync(join(t.src, "feature.txt"), "owner's work\n");
    git(t.src, "add", ".");
    git(t.src, "commit", "-q", "-m", "feature");
    const feature = git(t.src, "rev-parse", "HEAD");
    // Origin's main moved on from the stale local main; the watcher put it in refs/fleet/main.
    git(t.src, "checkout", "-q", "-b", "origin-main", "main");
    writeFileSync(join(t.src, "landed.txt"), "landed\n");
    git(t.src, "add", ".");
    git(t.src, "commit", "-q", "-m", "landed");
    const want = git(t.src, "rev-parse", "HEAD");
    git(t.src, "update-ref", "refs/fleet/main", want);
    git(t.src, "checkout", "-q", "feat/kali-desktop");
    const staleMain = git(t.src, "rev-parse", "main");
    expect(staleMain).not.toBe(want);

    const r = t.run();
    expect(r.code).toBe(0);
    expect(r.out).toContain(`installed ${want.slice(0, 7)}`);
    const clone = join(t.home, "Documents", "GitHub", "FleetCommand");
    expect(git(clone, "rev-parse", "HEAD")).toBe(want);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "rev-parse", "HEAD")).not.toBe(feature);
    // The keeper never wrote to the Mac's repository.
    expect(git(t.src, "rev-parse", "main")).toBe(staleMain);
    expect(git(t.src, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      "feat/kali-desktop",
    );

    // A later move of the ref (and only of the ref) is picked up, still on main, with the owner's branch untouched.
    writeFileSync(join(t.src, "more.txt"), "more\n");
    git(t.src, "add", ".");
    git(t.src, "commit", "-q", "-m", "owner keeps working");
    git(t.src, "update-ref", "refs/fleet/main", want);
    expect(t.run().out).toContain(`up to date at ${want.slice(0, 7)}`);
    git(t.src, "checkout", "-q", "origin-main");
    writeFileSync(join(t.src, "next.txt"), "next\n");
    git(t.src, "add", ".");
    git(t.src, "commit", "-q", "-m", "next");
    const next = git(t.src, "rev-parse", "HEAD");
    git(t.src, "update-ref", "refs/fleet/main", next);
    git(t.src, "checkout", "-q", "feat/kali-desktop");
    const again = t.run();
    expect(again.out).toContain(`installed ${next.slice(0, 7)}`);
    expect(git(clone, "rev-parse", "HEAD")).toBe(next);
  });

  test("a clone left on another branch (fc-kali on feat/kali-desktop) is put back on main at refs/fleet/main (T216)", () => {
    const t = setup();
    expect(t.run().code).toBe(0);
    const clone = join(t.home, "Documents", "GitHub", "FleetCommand");
    git(clone, "checkout", "-q", "-b", "feat/kali-desktop");
    writeFileSync(join(clone, "desk.txt"), "d\n");
    git(clone, "add", ".");
    git(clone, "commit", "-q", "-m", "desktop");
    writeFileSync(join(t.src, "landed.txt"), "x\n");
    git(t.src, "add", ".");
    git(t.src, "commit", "-q", "-m", "landed");
    const head = git(t.src, "rev-parse", "HEAD");
    git(t.src, "update-ref", "refs/fleet/main", head);
    const r = t.run();
    expect(r.code).toBe(0);
    expect(r.out).toContain(`installed ${head.slice(0, 7)}`);
    expect(git(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(clone, "rev-parse", "HEAD")).toBe(head);
    expect(git(clone, "branch", "--list", "feat/kali-desktop")).toContain(
      "feat/kali-desktop",
    );
  });
});
