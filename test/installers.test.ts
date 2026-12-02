import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import {
  archiveName,
  CHECKSUMS,
  PUBLISHED_TARGETS,
} from "../scripts/publish-release.ts";

// The installers are never run for real: that would change this machine. The Mac installer is
// run only as a dry run, in a throwaway home, with stand-in tools in place of every program.

const root = join(import.meta.dir, "..");
const installSh = join(root, "scripts", "install.sh");
const mac = readFileSync(installSh, "utf8");
const macWrapper = readFileSync(
  join(root, "scripts", "new-machine.sh"),
  "utf8",
);
const win = readFileSync(join(root, "scripts", "new-machine.ps1"), "utf8");
const checksums = CHECKSUMS.split("/").pop() as string;

function published(prefix: string): string {
  const t = PUBLISHED_TARGETS.find((x) => x.target.startsWith(prefix));
  if (t === undefined) throw new Error(`no published target ${prefix}`);
  return archiveName(t.file);
}

test("the Mac installer downloads the published macOS archive and its checksums", () => {
  expect(mac).toContain(published("bun-darwin"));
  expect(mac).toContain(checksums);
  expect(mac).toContain("gh release download");
  expect(mac).toContain("shasum -a 256 -c");
});

test("the Mac installer makes the unpacked binary executable before it runs it", () => {
  const binary = '"$rel/fleetctl-macos-arm64"';
  const chmod = mac.indexOf(`chmod +x ${binary}`);
  expect(chmod).toBeGreaterThan(-1);
  expect(chmod).toBeLessThan(mac.indexOf(`run ${binary} upgrade`));
});

test("the Windows installer downloads the published Windows archive and its checksums", () => {
  expect(win).toContain(published("bun-windows"));
  expect(win).toContain(checksums);
  expect(win).toContain("gh release download");
  expect(win).toContain("Get-FileHash");
});

test("both installers offer the download and keep the clone for contributors", () => {
  expect(mac).toContain("--download");
  expect(mac).toContain("--clone");
  expect(mac).toContain("git clone");
  expect(mac).toContain("bun run upgrade");
  expect(win).toMatch(/\[switch\]\$Download/);
  expect(win).toMatch(/\[switch\]\$Clone/);
  expect(win).toContain("git clone");
  expect(win).toContain("bun run upgrade");
});

test("the Mac new-machine script hands the install to install.sh and keeps no copy of it", () => {
  expect(macWrapper).toContain("install.sh");
  expect(macWrapper).not.toContain("git clone");
  expect(macWrapper).not.toContain("gh release download");
  expect(macWrapper).not.toContain("herdr.dev");
});

test("the Windows installer parses as PowerShell", () => {
  const pwsh = spawnSync(
    "pwsh",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:INSTALLER,[ref]$null,[ref]$e); $e | ForEach-Object { $_.Message }; exit $e.Count",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        INSTALLER: join(root, "scripts", "new-machine.ps1"),
      },
    },
  );
  if (pwsh.error !== undefined) return; // no PowerShell on this machine
  expect(pwsh.stdout.trim()).toBe("");
  expect(pwsh.status).toBe(0);
});

test("no installer holds a control character other than tab, newline or carriage return", () => {
  // A "\f" typed into a path once became a form-feed byte and broke the Windows path.
  for (const [name, text] of [
    ["install.sh", mac],
    ["new-machine.sh", macWrapper],
    ["new-machine.ps1", win],
  ] as const) {
    const bad = [...text].filter((c) => {
      const code = c.charCodeAt(0);
      return (
        (code < 32 && c !== "\t" && c !== "\n" && c !== "\r") || code === 127
      );
    });
    expect({ name, bad }).toEqual({ name, bad: [] });
  }
});

// --- The Mac installer's dry run, with stand-in tools ---------------------------------------

// A POSIX sh and the folder of its basic tools (sed, cut, hostname). On Windows that is Git for
// Windows' usr\bin, which holds no git, gh, bun or agent program, so only stand-ins are found.
function findShell(): { sh: string; basics: string } | undefined {
  if (process.platform !== "win32")
    return { sh: "/bin/sh", basics: "/usr/bin:/bin" };
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (exec.status !== 0) return undefined;
  const usrBin = resolve(exec.stdout.trim(), "..", "..", "..", "usr", "bin");
  const sh = join(usrBin, "sh.exe");
  return existsSync(sh) ? { sh, basics: usrBin } : undefined;
}
const shell = findShell();
const scratch: string[] = [];
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

interface Machine {
  /** Stand-in programs already "installed", beyond the ones every Mac has. */
  have?: string[];
  /** The newest published release's tag; empty for none. */
  tag?: string;
  /** What `uname -s` and `uname -m` print. */
  system?: string;
  arch?: string;
  /** Whether the Command Line Tools (and so git) are installed. */
  tools?: boolean;
  /** A clone already at ~/Documents/GitHub/FleetCommand. */
  clone?: boolean;
  /** A Herdr.app already in ~/Applications. */
  herdrApp?: boolean;
}

function tree(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).sort();
}

// Runs install.sh on a made-up Mac. Every stand-in writes its name and arguments to a log
// outside the home, so a test can see exactly which programs the installer started.
function install(args: string[], m: Machine = {}) {
  if (shell === undefined) throw new Error("no sh");
  const box = mkdtempSync(join(tmpdir(), "fc-install-"));
  scratch.push(box);
  const bin = join(box, "bin");
  const home = join(box, "home");
  const sysroot = join(box, "root");
  const log = join(box, "log").replaceAll("\\", "/");
  for (const d of [bin, home, sysroot]) mkdirSync(d);
  if (m.clone === true)
    mkdirSync(join(home, "Documents", "GitHub", "FleetCommand", ".git"), {
      recursive: true,
    });
  if (m.herdrApp === true)
    mkdirSync(join(home, "Applications", "Herdr.app"), { recursive: true });

  const standIn = (name: string, body: string) => {
    const file = join(bin, name);
    writeFileSync(
      file,
      `#!/bin/sh\necho "${name} $*" >> "$FAKE_LOG"\n${body}\n`,
    );
    chmodSync(file, 0o755);
  };
  standIn(
    "uname",
    'case "$1" in -s) echo "$FAKE_SYSTEM" ;; -m) echo "$FAKE_ARCH" ;; esac',
  );
  standIn("xcode-select", 'exit "$FAKE_TOOLS_EXIT"');
  standIn("scutil", "echo Test-Mac");
  // GitHub's answer has one field per line, as the real one does.
  standIn(
    "curl",
    'case "$*" in *api.github.com*) if [ -n "$FAKE_TAG" ]; then printf \'[\\n  {\\n    "tag_name": "%s",\\n    "draft": false\\n  }\\n]\\n\' "$FAKE_TAG"; else echo "[]"; fi ;; esac',
  );
  for (const name of m.have ?? []) {
    standIn(
      name,
      name === "gh"
        ? 'case "$1 $2" in "release list") echo "$FAKE_TAG" ;; esac'
        : "",
    );
  }

  const before = tree(home);
  const r = spawnSync(shell.sh, [installSh, ...args], {
    encoding: "utf8",
    env: {
      PATH: `${bin}${delimiter}${shell.basics}`,
      HOME: home.replaceAll("\\", "/"),
      USER: "tester",
      FLEET_INSTALL_ROOT: sysroot.replaceAll("\\", "/"),
      FAKE_LOG: log,
      FAKE_TAG: m.tag ?? "",
      FAKE_SYSTEM: m.system ?? "Darwin",
      FAKE_ARCH: m.arch ?? "arm64",
      FAKE_TOOLS_EXIT: m.tools === false ? "1" : "0",
    },
  });
  const started = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n")
    : [];
  return {
    code: r.status,
    out: r.stdout,
    err: r.stderr,
    lines: r.stdout.split("\n"),
    started,
    homeUnchanged:
      JSON.stringify(tree(home)) === JSON.stringify(before) &&
      tree(sysroot).length === 0,
  };
}

/** The positions of the given texts in the output, which must each appear, in this order. */
function inOrder(out: string, texts: string[]): void {
  let from = 0;
  for (const text of texts) {
    const at = out.indexOf(text, from);
    expect({ text, found: at >= 0 }).toEqual({ text, found: true });
    from = at + text.length;
  }
}

// Programs a dry run may start: they only read. Anything else would be a change.
const READ_ONLY =
  /^(uname -[sm]|xcode-select -p|scutil --get LocalHostName|curl -fsSL https:\/\/api\.github\.com\/\S+|gh auth status|gh release list .*)$/;

describe.skipIf(shell === undefined)("the Mac installer's dry run", () => {
  test("on a bare Mac with a release published, it prints every step in order and changes nothing", () => {
    const r = install(["--dry-run"], { tag: "v0.1.0", tools: false });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "DRY RUN: every step is printed and nothing is changed.",
      "== 1. Herdr app",
      "would run: curl -fsSL https://releases.herdr.dev/app/install.sh | sh",
      "== 2. Herdr core",
      "would run: curl -fsSL https://releases.herdr.dev/core/install.sh | sh",
      "== 3. Git",
      "would run: xcode-select --install",
      "== 4. fleetctl and FleetView",
      "Release v0.1.0 is published, so it is downloaded",
      "would run: curl -fsSL https://github.com/princemanjee/FleetCommand/releases/download/v0.1.0/fleetctl-macos-arm64.tar.gz",
      "would run: shasum -a 256 -c",
      "would run: tar -xzf fleetctl-macos-arm64.tar.gz",
      "fleetctl-macos-arm64 upgrade --to",
      "== 5. Agent programs",
      "would run: curl -fsSL https://claude.ai/install.sh | bash",
      "would run: curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
      "would run: curl -fsSL https://opencode.ai/v2/install | bash",
      "would run: curl -fsSL https://antigravity.google/cli/install.sh | bash",
      "== 6. Left for you: sign in",
      "DRY RUN finished: nothing was changed.",
    ]);
    // No Bun for a download.
    expect(r.out).not.toContain("bun");
    expect(r.homeUnchanged).toBe(true);
    for (const line of r.started) expect(line).toMatch(READ_ONLY);
  });

  test("with no release published it clones and builds, installing Bun when missing", () => {
    const r = install(["--dry-run"], { have: ["git"] });
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "git: already installed",
      "== 4. fleetctl and FleetView",
      "No release is published yet, so the repository is cloned and built.",
      "would run: curl -fsSL https://bun.sh/install | bash",
      "would run: git clone https://github.com/princemanjee/FleetCommand.git",
      "bun install && bun run upgrade)",
      "== 5. Agent programs",
    ]);
    expect(r.out).not.toContain("xcode-select --install");
    expect(r.out).not.toContain("releases/download");
    expect(r.homeUnchanged).toBe(true);
    for (const line of r.started) expect(line).toMatch(READ_ONLY);
  });

  test("run again on a Mac that has everything, it skips each part and installs nothing", () => {
    const r = install(["--dry-run"], {
      have: [
        "herdr-app",
        "hc",
        "git",
        "gh",
        "bun",
        "claude",
        "codex",
        "opencode",
        "agy",
      ],
      tag: "v0.1.0",
    });
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "Herdr app: already installed",
      "Herdr core: already installed",
      "git: already installed",
      "Claude Code (claude): already installed",
      "Codex (codex): already installed",
      "OpenCode (opencode): already installed",
      "Antigravity (agy): already installed",
    ]);
    // Only fleetctl and FleetView are brought up to date; no other installer is fetched.
    const would = r.lines.filter((l) => l.includes("would run:"));
    expect(would.filter((l) => l.includes("curl"))).toEqual([]);
    // A signed-in GitHub CLI does the download (the repository is private for now).
    expect(r.out).toContain(
      "would run: gh release download v0.1.0 --repo princemanjee/FleetCommand --pattern fleetctl-macos-arm64.tar.gz --pattern SHA256SUMS",
    );
    expect(r.homeUnchanged).toBe(true);
    for (const line of r.started) expect(line).toMatch(READ_ONLY);
  });

  test("a Herdr app in Applications and a clone already on the Mac are kept", () => {
    const r = install(["--dry-run"], {
      have: ["git", "bun", "herdr-core"],
      herdrApp: true,
      clone: true,
      tag: "v0.1.0",
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Herdr app: already installed");
    expect(r.out).toContain("Herdr core: already installed");
    expect(r.out).toContain("bun: already installed");
    expect(r.out).toMatch(/would run: git -C \S+FleetCommand pull --ff-only/);
    expect(r.out).not.toContain("git clone");
    expect(r.out).not.toContain("releases/download");
    expect(r.homeUnchanged).toBe(true);
  });

  test("an Intel Mac clones and builds, and --download there stops with what to do", () => {
    const auto = install(["--dry-run"], { arch: "x86_64", tag: "v0.1.0" });
    expect(auto.code).toBe(0);
    expect(auto.out).toContain("for Apple silicon only");
    expect(auto.out).toContain("would run: git clone");

    const forced = install(["--dry-run", "--download"], {
      arch: "x86_64",
      tag: "v0.1.0",
    });
    expect(forced.code).toBe(1);
    expect(forced.err).toContain("STOPPED at step 4 (fleetctl and FleetView)");
    expect(forced.err).toContain(
      "What to do: Run this again with --clone to build it from source.",
    );
  });

  test("--download with no release stops, and --clone builds even when a release is published", () => {
    const none = install(["--dry-run", "--download"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("No FleetCommand release could be found.");
    expect(none.err).toContain("What to do: Run this again with --clone.");

    const clone = install(["--dry-run", "--clone"], { tag: "v0.1.0" });
    expect(clone.code).toBe(0);
    expect(clone.out).toContain("would run: git clone");
    expect(clone.out).not.toContain("releases/download");
  });

  test("the closing checklist names every sign-in, and the installer starts none", () => {
    const r = install(["--dry-run"], { have: ["gh", "git"], tag: "v0.1.0" });
    const list = r.out.slice(r.out.indexOf("== 6."));
    for (const text of [
      "this installer never signs in and never stores a key",
      "Herdr: open it once",
      "Claude Code: run 'claude' and sign in.",
      "Codex: run 'codex' and sign in.",
      "Antigravity: run 'agy' and sign in.",
      "OpenCode: no sign-in for oMLX",
      "gh auth login",
      "hc machine add tester@Test-Mac.local --install",
    ])
      expect(list).toContain(text);
    // The GitHub CLI is only asked whether it is signed in and what is published.
    const gh = r.started.filter((l) => l.startsWith("gh "));
    expect(gh.length).toBeGreaterThan(0);
    for (const line of gh)
      expect(line).toMatch(/^gh (auth status|release list )/);
    // Nothing in the script signs in or handles a key.
    const code = mac
      .split("\n")
      .filter((l) => !/^\s*(#|say |fail |"|\[ )/.test(l))
      .join("\n");
    expect(code).not.toMatch(
      /auth login|auth token|setup-git|security |API_KEY|password/i,
    );
  });

  test("it refuses a machine that is not a Mac, and an option it does not know", () => {
    const linux = install(["--dry-run"], { system: "Linux" });
    expect(linux.code).toBe(1);
    expect(linux.err).toContain("This installer is for a Mac.");
    expect(linux.err).toContain("Linux is not ready yet.");
    expect(linux.out).not.toContain("== 1.");

    const bad = install(["--nope"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain(
      "Usage: sh install.sh [--dry-run] [--download | --clone]",
    );
    expect(bad.started).toEqual([]);
  });
});
