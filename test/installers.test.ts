import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import {
  archiveName,
  CHECKSUMS,
  PUBLISHED_TARGETS,
} from "../scripts/publish-release.ts";

// The installers are never run for real: that would change this machine. The Mac installer is
// run only as a dry run, in a throwaway home, with stand-in tools in place of every program.

const root = join(import.meta.dir, "..");

// Each of these tests starts powershell.exe (and install.cmd tests start it twice). A cold start
// plus antivirus scanning takes 1.5-2s a run on the PC, and more under a full check, so the 5s
// default is too tight. A real hang still fails, at 60s.
const POWERSHELL_TEST_TIMEOUT_MS = 60_000;
const installSh = join(root, "scripts", "install.sh");
const mac = readFileSync(installSh, "utf8");
const macWrapper = readFileSync(
  join(root, "scripts", "new-machine.sh"),
  "utf8",
);
const winLegacy = readFileSync(
  join(root, "scripts", "new-machine.ps1"),
  "utf8",
);
const winInstall = readFileSync(join(root, "scripts", "install.ps1"), "utf8");
const winCmd = readFileSync(join(root, "scripts", "install.cmd"), "utf8");
const checksums = CHECKSUMS.split("/").pop() as string;

function published(prefix: string): string {
  const t = PUBLISHED_TARGETS.find((x) => x.target.startsWith(prefix));
  if (t === undefined) throw new Error(`no published target ${prefix}`);
  return archiveName(t.file);
}

/** Snapshot every file and directory under `dir` to prove dry-run changes nothing. */
function snapshotTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      const rel = relative(dir, full).replaceAll("\\", "/");
      const st = statSync(full);
      if (st.isDirectory()) {
        out.push(`d:${rel}`);
        walk(full);
      } else {
        out.push(`f:${rel}:${st.size}`);
      }
    }
  };
  walk(dir);
  return out;
}

/** Build an isolated Windows environment with stand-in tools on PATH and no real profile/app paths. */
function makeIsolatedWindowsEnv(opts: {
  tools?: Record<string, string>;
  files?: string[];
  dirs?: string[];
  extraEnv?: Record<string, string>;
}) {
  const base = mkdtempSync(join(tmpdir(), "fc-win-installer-"));
  const home = join(base, "home");
  const local = join(base, "local");
  const bin = join(base, "bin");
  const temp = join(base, "temp");
  mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
  mkdirSync(local, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(temp, { recursive: true });

  for (const [name, body] of Object.entries(opts.tools ?? {})) {
    writeFileSync(join(bin, `${name}.cmd`), `@echo off\r\n${body}\r\n`);
  }
  for (const rel of opts.dirs ?? []) {
    mkdirSync(join(base, rel), { recursive: true });
  }
  for (const rel of opts.files ?? []) {
    const p = join(base, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "");
  }

  const sysRoot = process.env.SystemRoot ?? "C:\\Windows";
  const pathEnv = [
    bin,
    join(sysRoot, "System32"),
    join(sysRoot, "System32", "WindowsPowerShell", "v1.0"),
  ].join(";");

  const env: Record<string, string> = {
    SystemRoot: sysRoot,
    ComSpec: process.env.ComSpec ?? join(sysRoot, "System32", "cmd.exe"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    PATH: pathEnv,
    Path: pathEnv,
    USERPROFILE: home,
    HOME: home,
    LOCALAPPDATA: local,
    APPDATA: join(base, "roaming"),
    TEMP: temp,
    TMP: temp,
    ...(opts.extraEnv ?? {}),
  };

  return {
    base,
    home,
    local,
    bin,
    temp,
    env,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

/** Assert that `markers` each appear in `text` strictly in order. */
function expectInOrder(text: string, markers: string[]) {
  let cursor = -1;
  for (const marker of markers) {
    const idx = text.indexOf(marker, cursor + 1);
    expect({ marker, foundAfter: cursor, idx }).toEqual({
      marker,
      foundAfter: cursor,
      idx: expect.any(Number),
    });
    expect(idx).toBeGreaterThan(cursor);
    cursor = idx;
  }
}

test("the Mac installer downloads the published macOS archive and its checksums", () => {
  expect(mac).toContain(published("bun-darwin"));
  expect(mac).toContain(checksums);
  expect(mac).toContain("gh release download");
  expect(mac).toContain("shasum -a 256 -c");
});

test("install.sh names both macOS and both Linux archives", () => {
  expect(mac).toContain(published("bun-darwin-arm64"));
  expect(mac).toContain(published("bun-darwin-x64"));
  expect(mac).toContain(published("bun-linux-x64"));
  expect(mac).toContain(published("bun-linux-arm64"));
  expect(mac).toContain("sha256sum -c");
});

test("the Mac installer makes the unpacked binary executable before it runs it", () => {
  const binary = '"$rel/$binary"';
  const chmod = mac.indexOf(`chmod +x ${binary}`);
  expect(chmod).toBeGreaterThan(-1);
  expect(chmod).toBeLessThan(mac.indexOf(`run ${binary} upgrade`));
});

test("the Windows installer downloads the published Windows archive for the processor, and its checksums", () => {
  for (const target of ["bun-windows-x64", "bun-windows-arm64"]) {
    const build = published(target).replace(/\.zip$/, "");
    expect(winInstall).toContain(`return '${build}'`);
  }
  expect(winInstall).toContain('$archive = "$build.zip"');
  expect(winInstall).toContain('Join-Path $rel "$build.exe"');
  expect(winInstall).toContain(checksums);
  expect(winInstall).toContain("gh release download");
  expect(winInstall).toContain("Get-FileHash");
});

test("both installers offer the download and keep the clone for contributors", () => {
  expect(mac).toContain("--download");
  expect(mac).toContain("--clone");
  expect(mac).toContain("git clone");
  expect(mac).toContain("bun run upgrade");
  expect(winInstall).toMatch(/\[switch\]\$Download/);
  expect(winInstall).toMatch(/\[switch\]\$Clone/);
  expect(winInstall).toMatch(/\[switch\]\$DryRun/);
  expect(winInstall).toContain("git clone");
  expect(winInstall).toContain("bun run upgrade");
  expect(winLegacy).toMatch(/\[switch\]\$Download/);
  expect(winLegacy).toMatch(/\[switch\]\$Clone/);
  expect(winLegacy).toContain("install.ps1");
});

test("the Mac new-machine script hands the install to install.sh and keeps no copy of it", () => {
  expect(macWrapper).toContain("install.sh");
  expect(macWrapper).not.toContain("git clone");
  expect(macWrapper).not.toContain("gh release download");
  expect(macWrapper).not.toContain("herdr.dev");
});

test("the Windows installer installs Herdr app and core via official installers and never signs in", () => {
  expect(winInstall).toContain("https://releases.herdr.dev/app/install.ps1");
  expect(winInstall).toContain("https://releases.herdr.dev/core/install.ps1");
  expect(winInstall).toContain("https://claude.ai/install.ps1");
  expect(winInstall).toContain("@openai/codex");
  expect(winInstall).toContain("opencode-ai");
  expect(winInstall).toContain("https://antigravity.google/cli/install.ps1");
  // Never invokes gh auth login as an executable command (only printed in checklist/help strings).
  const nonPrintLines = winInstall
    .split("\n")
    .filter(
      (line) =>
        !/^\s*#/.test(line) &&
        !line.includes("Write-Host") &&
        !line.includes("-NextStep") &&
        !/^\s*Fail\b/.test(line),
    );
  expect(nonPrintLines.some((l) => /\bgh\s+auth\s+login\b/.test(l))).toBe(
    false,
  );
  const cmdCode = winCmd
    .split("\n")
    .filter((line) => !/^\s*REM\b/i.test(line))
    .join("\n");
  expect(cmdCode).toContain("curl.exe");
  expect(cmdCode).toContain("powershell.exe");
  expect(cmdCode).not.toMatch(/\birm\b|\biex\b|Invoke-Expression/i);
});

test("the Windows PowerShell scripts parse cleanly", () => {
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  for (const script of ["install.ps1", "new-machine.ps1"]) {
    const r = spawnSync(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:INSTALLER,[ref]$null,[ref]$e); $e | ForEach-Object { $_.Message }; exit $e.Count",
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          INSTALLER: join(root, "scripts", script),
        },
      },
    );
    if (r.error !== undefined) return; // no PowerShell on this machine
    expect({ script, stdout: r.stdout.trim(), status: r.status }).toEqual({
      script,
      stdout: "",
      status: 0,
    });
  }
});

test("no installer holds a control character other than tab, newline or carriage return", () => {
  // A "\f" typed into a path once became a form-feed byte and broke the Windows path.
  for (const [name, text] of [
    ["install.sh", mac],
    ["new-machine.sh", macWrapper],
    ["new-machine.ps1", winLegacy],
    ["install.ps1", winInstall],
    ["install.cmd", winCmd],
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

// The programs the installer looks for. A test machine has none of them unless it says so.
const MODELLED = new Set([
  "bun",
  "gh",
  "hc",
  "herdr-core",
  "herdr-app",
  "brew",
  "claude",
  "codex",
  "opencode",
  "agy",
]);

// A POSIX sh and the folder of its basic tools (sed, cut, hostname). On Windows that is Git for
// Windows' usr\bin, which holds no git, gh, bun or agent program, so only stand-ins are found.
// Elsewhere it is a private folder linking every program in /usr/bin and /bin except those the
// installer looks for: a Linux machine may keep bun or hc there (the Arch container links both
// into /usr/bin, P2.SS1.SH1.T53), and then a "bare Mac" would find them installed.
function findShell(): { sh: string; basics: string } | undefined {
  if (process.platform !== "win32") {
    const basics = mkdtempSync(join(tmpdir(), "fc-install-basics-"));
    for (const dir of ["/usr/bin", "/bin"]) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (MODELLED.has(name) || existsSync(join(basics, name))) continue;
        symlinkSync(join(dir, name), join(basics, name));
      }
    }
    return { sh: "/bin/sh", basics };
  }
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (exec.status !== 0) return undefined;
  const usrBin = resolve(exec.stdout.trim(), "..", "..", "..", "usr", "bin");
  const sh = join(usrBin, "sh.exe");
  return existsSync(sh) ? { sh, basics: usrBin } : undefined;
}
const shell = findShell();
const scratch: string[] = [];
if (shell !== undefined && process.platform !== "win32")
  scratch.push(shell.basics);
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
  /** Linux only: the package manager there (default apt-get), or none. */
  pm?: "apt-get" | "dnf" | "pacman" | "none";
  /** Linux only: whether the Herdr app's desktop libraries are installed. */
  libraries?: boolean;
  /** Linux only: the user id (`0` is root) and whether sudo is there. */
  uid?: string;
  sudo?: boolean;
  /** The files the release carries, as GitHub lists them (default: every Mac, Windows and Linux archive). */
  assets?: string[];
  /** More of the system's tools to lend the made-up machine, for a run that is not a dry run. */
  tools2?: string[];
  /** What a stand-in program does, by its name (default: nothing, and exit 0). */
  bodies?: Record<string, string>;
  /** More environment for the installer (FLEET_INSTALL_RELEASE_URL, for one). */
  env?: Record<string, string>;
}

// Under Docker/Rosetta emulation (x86_64 Linux containers on Apple silicon), the emulator keeps a
// cache in the home of every program it runs (`~/.cache/rosetta`); that is the emulator's, not the
// installer's change, so it is left out (P2.SS1.SH1.T53). Anything else under .cache still counts.
const EMULATOR_CACHE = /^\.cache\/rosetta(\/.*)?$/;

function tree(dir: string): string[] {
  const all = (readdirSync(dir, { recursive: true }) as string[])
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => !EMULATOR_CACHE.test(p));
  const cache = all.some((p) => p.startsWith(".cache/"));
  return all.filter((p) => cache || p !== ".cache").sort();
}

const ALL_ARCHIVES = [
  "fleetctl-macos-arm64.tar.gz",
  "fleetctl-macos-x64.tar.gz",
  "fleetctl-windows-x64.zip",
  "fleetctl-windows-arm64.zip",
  "fleetctl-linux-x64.tar.gz",
  "fleetctl-linux-arm64.tar.gz",
  "SHA256SUMS",
];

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
    'case "$1" in -s) echo "$FAKE_SYSTEM" ;; -m) echo "$FAKE_ARCH" ;; -n) echo test-box ;; esac',
  );
  standIn("xcode-select", 'exit "$FAKE_TOOLS_EXIT"');
  standIn("scutil", "echo Test-Mac");
  // GitHub's answer has one field per line, as the real one does. A release's own page lists
  // its files. With -o, a file:// URL is copied (a release folder in a test) and any other URL
  // gets an installer that installs nothing, as a real one might that finished without placing
  // its program.
  standIn(
    "curl",
    [
      'case "$*" in',
      '  *api.github.com*/releases/tags/*) for a in $FAKE_ASSETS; do printf \'      "name": "%s",\\n\' "$a"; done ;;',
      '  *api.github.com*) if [ -n "$FAKE_TAG" ]; then printf \'[\\n  {\\n    "tag_name": "%s",\\n    "draft": false\\n  }\\n]\\n\' "$FAKE_TAG"; else echo "[]"; fi ;;',
      "esac",
      'out=; url=; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; -*) ;; *) url=$1 ;; esac; shift; done',
      'if [ -n "$out" ]; then case "$url" in file://*) cat "${url#file://}" > "$out" || exit 22 ;; *) echo "exit 0" > "$out" ;; esac; fi',
    ].join("\n"),
  );
  for (const name of m.have ?? []) {
    standIn(
      name,
      name === "gh"
        ? 'case "$1 $2" in "release list") echo "$FAKE_TAG" ;; "release view") for a in $FAKE_ASSETS; do echo "$a"; done ;; esac'
        : "",
    );
  }

  for (const [name, body] of Object.entries(m.bodies ?? {}))
    standIn(name, body);

  // Only the stand-ins and a few plain tools are on PATH, so a machine running the suite never
  // lends its own git, hc, apt-get or sudo to the made-up one (a Linux machine has them in
  // /usr/bin). Git for Windows' usr/bin holds none of them, so Windows keeps it whole.
  let path = `${bin}${delimiter}${shell.basics}`;
  if (process.platform !== "win32" || m.system === "Linux") {
    const basics = join(box, "basics");
    mkdirSync(basics);
    for (const tool of [
      "dirname",
      "sed",
      "cut",
      "grep",
      "cat",
      "hostname",
      ...(m.tools2 ?? []),
    ]) {
      const real = Bun.which(tool, { PATH: shell.basics });
      if (real === null) continue;
      const file = join(basics, tool);
      writeFileSync(
        file,
        `#!/bin/sh\nexec "${real.replaceAll("\\", "/")}" "$@"\n`,
      );
      chmodSync(file, 0o755);
    }
    path = `${bin}${delimiter}${basics}`;
  }
  if (m.system === "Linux") {
    standIn("id", 'echo "$FAKE_UID"');
    if (m.sudo !== false) standIn("sudo", "");
    const pm = m.pm ?? "apt-get";
    const query = { "apt-get": "dpkg", dnf: "rpm", pacman: "pacman" } as const;
    if (pm !== "none") {
      if (pm !== "pacman") standIn(pm, "");
      standIn(query[pm], 'exit "$FAKE_LIBS_EXIT"');
    }
  }

  const before = tree(home);
  const r = spawnSync(shell.sh, [installSh, ...args], {
    encoding: "utf8",
    env: {
      PATH: path,
      HOME: home.replaceAll("\\", "/"),
      USER: "tester",
      FLEET_INSTALL_ROOT: sysroot.replaceAll("\\", "/"),
      FAKE_LOG: log,
      FAKE_TAG: m.tag ?? "",
      FAKE_SYSTEM: m.system ?? "Darwin",
      FAKE_ARCH: m.arch ?? "arm64",
      FAKE_TOOLS_EXIT: m.tools === false ? "1" : "0",
      FAKE_LIBS_EXIT: m.libraries === true ? "0" : "1",
      FAKE_UID: m.uid ?? "1000",
      FAKE_ASSETS: (m.assets ?? ALL_ARCHIVES).join(" "),
      ...(m.env ?? {}),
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
    home: tree(home),
    homeUnchanged:
      JSON.stringify(tree(home)) === JSON.stringify(before) &&
      tree(sysroot).length === 0,
  };
}

/** The output without the throwaway folder's own path: its random name can hold any three letters. */
const withoutBox = (out: string) => out.replaceAll(/\S*fc-install-\w+/g, "");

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
    expect(withoutBox(r.out)).not.toContain("bun");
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
      // No fleetctl yet, so the upgrade is told where to put it.
      "bun install && bun run upgrade -- --to ",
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

  test("an Intel Mac downloads the x64 archive when the release carries it", () => {
    for (const have of [[], ["gh"]]) {
      const r = install(["--dry-run"], {
        arch: "x86_64",
        tag: "v0.10.3",
        have,
      });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      inOrder(r.out, [
        "Release v0.10.3 is published, so it is downloaded",
        "fleetctl-macos-x64.tar.gz",
        "would run: tar -xzf fleetctl-macos-x64.tar.gz",
        "fleetctl-macos-x64 upgrade --to",
      ]);
      expect(r.out).not.toContain("macos-arm64");
      expect(r.out).not.toContain("git clone");
      expect(r.homeUnchanged).toBe(true);
    }
  });

  test("an Intel Mac clones and builds from a release with no x64 archive, and --download there stops with what to do", () => {
    const older = {
      arch: "x86_64",
      tag: "v0.10.2",
      assets: ["fleetctl-macos-arm64.tar.gz", "SHA256SUMS"],
    };
    const auto = install(["--dry-run"], older);
    expect(auto.code).toBe(0);
    expect(auto.out).toContain(
      "Release v0.10.2 has no fleetctl-macos-x64.tar.gz, so the repository is cloned and built.",
    );
    expect(auto.out).toContain("would run: git clone");

    const forced = install(["--dry-run", "--download"], older);
    expect(forced.err).toContain(
      "Release v0.10.2 has no fleetctl-macos-x64.tar.gz",
    );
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

  test("it refuses a machine that is neither a Mac nor Linux, and an option it does not know", () => {
    const bsd = install(["--dry-run"], { system: "FreeBSD" });
    expect(bsd.code).toBe(1);
    expect(bsd.err).toContain(
      "This installer is for a Mac or a Linux machine.",
    );
    expect(bsd.err).toContain("install.ps1");
    expect(bsd.out).not.toContain("== 1.");

    const bad = install(["--nope"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain(
      "Usage: sh install.sh [--dry-run] [--download | --clone]",
    );
    expect(bad.started).toEqual([]);
  });
});

// Programs a Linux dry run may start: they only read.
const LINUX_READ_ONLY =
  /^(uname -[smn]|id -u|dpkg -s .*|rpm -q .*|pacman -Q .*|gh auth status|gh release (list|view) .*|curl -fsSL https:\/\/api\.github\.com\/\S+)$/;

describe.skipIf(shell === undefined)("the Linux installer", () => {
  const linux = (args: string[], m: Machine = {}) =>
    install(args, { system: "Linux", arch: "aarch64", ...m });
  const apt =
    "sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends";

  test("on a bare Ubuntu machine it prints every step in order and changes nothing", () => {
    const r = linux(["--dry-run"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "DRY RUN: every step is printed and nothing is changed.",
      "== 1. Git and base tools",
      "git: missing",
      "tar: missing",
      "unzip: missing",
      "bash: missing",
      "would run: sudo apt-get update",
      `would run: ${apt} git tar unzip bash`,
      "== 2. Herdr app",
      "desktop libraries: missing; installing them with apt",
      `would run: ${apt} libxcb1 libfontconfig1 libxkbcommon0 libxkbcommon-x11-0 libegl1 libvulkan1 mesa-vulkan-drivers libwayland-client0 libwayland-egl1 fonts-dejavu-core`,
      "would run: curl -fsSL https://releases.herdr.dev/app/install.sh | sh",
      "== 3. Herdr core",
      "would run: curl -fsSL https://releases.herdr.dev/core/install.sh | sh",
      "== 4. fleetctl and FleetView",
      "No release is published yet, so the repository is cloned and built.",
      "would run: curl -fsSL https://bun.sh/install | bash",
      "would run: git clone https://github.com/princemanjee/FleetCommand.git",
      "bun install && bun run upgrade -- --to ",
      "== 5. Agent programs",
      "would run: curl -fsSL https://claude.ai/install.sh | bash",
      "would run: curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
      "would run: curl -fsSL https://opencode.ai/v2/install | bash",
      "would run: curl -fsSL https://antigravity.google/cli/install.sh | bash",
      "== 6. Left for you: sign in",
      "Herdr: open it once from your apps (it needs a desktop: X11 or Xwayland).",
      "Claude Code: run 'claude' and sign in.",
      "Codex: run 'codex' and sign in.",
      "Antigravity: run 'agy' and sign in.",
      "gh auth login",
      "hc machine add tester@test-box --install",
      "sudo loginctl enable-linger tester",
      "DRY RUN finished: nothing was changed.",
    ]);
    // The package lists are read once; with no release published, nothing is downloaded.
    expect(r.out.split("apt-get update").length).toBe(2);
    expect(r.out).not.toContain("xcode-select");
    expect(r.out).not.toContain("releases/download");
    expect(r.out).not.toContain("== 7.");
    expect(r.homeUnchanged).toBe(true);
    for (const line of r.started) expect(line).toMatch(LINUX_READ_ONLY);
  });

  test("on Fedora or Rocky as root it uses dnf, without sudo", () => {
    const r = linux(["--dry-run"], {
      pm: "dnf",
      uid: "0",
      sudo: false,
      have: ["git", "tar", "unzip", "bash"],
    });
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "git: already installed",
      "bash: already installed",
      "== 2. Herdr app",
      "would run: dnf install -y libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa-libEGL vulkan-loader mesa-vulkan-drivers libwayland-client libwayland-egl dejavu-sans-fonts",
    ]);
    expect(r.out).not.toContain("sudo dnf");
    expect(r.out).not.toContain("apt-get");
    expect(r.homeUnchanged).toBe(true);
  });

  test("on Arch it uses pacman and installs only what is missing", () => {
    const r = linux(["--dry-run"], {
      pm: "pacman",
      have: ["git", "tar", "bash"],
    });
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "unzip: missing",
      "would run: sudo pacman -S --needed --noconfirm unzip",
      "== 2. Herdr app",
      "would run: sudo pacman -S --needed --noconfirm libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa vulkan-icd-loader vulkan-swrast wayland ttf-dejavu",
    ]);
    expect(r.homeUnchanged).toBe(true);
    for (const line of r.started) expect(line).toMatch(LINUX_READ_ONLY);
  });

  test("run again on a machine that has everything, it skips each part and installs nothing", () => {
    const r = linux(["--dry-run"], {
      have: [
        "git",
        "tar",
        "unzip",
        "bash",
        "herdr-app",
        "hc",
        "bun",
        "fleetctl",
        "claude",
        "codex",
        "opencode",
        "agy",
      ],
      libraries: true,
      clone: true,
      tag: "v0.1.0",
    });
    expect(r.code).toBe(0);
    inOrder(r.out, [
      "git: already installed",
      "desktop libraries: already installed",
      "Herdr app: already installed",
      "Herdr core: already installed",
      "A clone is already at",
      "bun: already installed",
      "bun install && bun run upgrade)",
      "Claude Code (claude): already installed",
      "Antigravity (agy): already installed",
    ]);
    const would = r.lines.filter((l) => l.includes("would run:"));
    expect(would.filter((l) => /curl|apt-get|git clone/.test(l))).toEqual([]);
    expect(r.out).toMatch(/would run: git -C \S+FleetCommand pull --ff-only/);
    expect(r.homeUnchanged).toBe(true);
    for (const line of r.started) expect(line).toMatch(LINUX_READ_ONLY);
  });

  test("with a release published it downloads the archive for this machine's arch, with no Bun (T98)", () => {
    for (const [arch, archive] of [
      ["aarch64", "fleetctl-linux-arm64.tar.gz"],
      ["arm64", "fleetctl-linux-arm64.tar.gz"],
      ["x86_64", "fleetctl-linux-x64.tar.gz"],
      ["amd64", "fleetctl-linux-x64.tar.gz"],
    ] as const) {
      const r = linux(["--dry-run"], {
        arch,
        tag: "v0.10.2",
        have: ["git", "tar", "unzip", "bash"],
        libraries: true,
      });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      inOrder(r.out, [
        "== 4. fleetctl and FleetView",
        "Release v0.10.2 is published, so it is downloaded (no Bun needed).",
        `would run: curl -fsSL https://github.com/princemanjee/FleetCommand/releases/download/v0.10.2/${archive}`,
        "would run: sha256sum -c (the download against SHA256SUMS)",
        `would run: tar -xzf ${archive}`,
        `${archive.replace(".tar.gz", "")} upgrade --to `,
        "== 5. Agent programs",
      ]);
      expect(withoutBox(r.out)).not.toContain("bun");
      expect(r.out).not.toContain("git clone");
      expect(r.homeUnchanged).toBe(true);
      for (const line of r.started) expect(line).toMatch(LINUX_READ_ONLY);
      // The release's own file list was asked for this archive.
      expect(r.started).toContain(
        "curl -fsSL https://api.github.com/repos/princemanjee/FleetCommand/releases/tags/v0.10.2",
      );
    }
  });

  test("a signed-in GitHub CLI finds and downloads the Linux archive (T98)", () => {
    const r = linux(["--dry-run", "--download"], {
      arch: "x86_64",
      tag: "v0.10.2",
      have: ["git", "tar", "unzip", "bash", "gh"],
      libraries: true,
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "would run: gh release download v0.10.2 --repo princemanjee/FleetCommand --pattern fleetctl-linux-x64.tar.gz --pattern SHA256SUMS",
    );
    expect(r.started).toContain(
      "gh release view v0.10.2 --repo princemanjee/FleetCommand --json assets --jq .assets[].name",
    );
  });

  test("a release without a Linux archive is cloned and built, and --download then stops (T98)", () => {
    const old = {
      tag: "v0.7.3",
      assets: ["fleetctl-macos-arm64.tar.gz", "SHA256SUMS"],
    };
    const auto = linux(["--dry-run"], old);
    expect(auto.code).toBe(0);
    expect(auto.out).toContain(
      "Release v0.7.3 has no fleetctl-linux-arm64.tar.gz, so the repository is cloned and built.",
    );
    expect(auto.out).toContain("would run: git clone");
    expect(auto.out).not.toContain("releases/download");

    const forced = linux(["--dry-run", "--download"], old);
    expect(forced.code).toBe(1);
    expect(forced.err).toContain("STOPPED at step 4 (fleetctl and FleetView)");
    expect(forced.err).toContain(
      "Release v0.7.3 has no fleetctl-linux-arm64.tar.gz",
    );
    expect(forced.err).toContain("What to do: Run this again with --clone");

    const none = linux(["--dry-run", "--download"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("No FleetCommand release could be found.");
  });

  test("a machine no Linux release is built for clones and builds, and --download stops (T98)", () => {
    const auto = linux(["--dry-run"], { arch: "riscv64", tag: "v0.10.2" });
    expect(auto.code).toBe(0);
    expect(auto.out).toContain(
      "No release is built for this machine (riscv64), so the repository is cloned and built.",
    );
    expect(auto.out).toContain("would run: git clone");

    const forced = linux(["--dry-run", "--download"], {
      arch: "riscv64",
      tag: "v0.10.2",
    });
    expect(forced.code).toBe(1);
    expect(forced.err).toContain(
      "No FleetCommand download is built for this machine (riscv64); Linux releases are for x86_64 and arm64.",
    );
    expect(forced.err).toContain("What to do: Run this again with --clone");
  });

  test("--clone still builds from source when a Linux release is published", () => {
    const r = linux(["--dry-run", "--clone"], { tag: "v0.10.2" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("would run: git clone");
    expect(r.out).not.toContain("releases/download");
  });

  // Real runs, not dry runs: only stand-ins and a few system tools are on PATH, and everything is
  // written inside the throwaway home.
  const realTools = [
    "mkdir",
    "rm",
    "mktemp",
    "chmod",
    "tar",
    "gzip",
    "shasum",
    "sha256sum",
    "env",
    "perl",
    "sh",
  ];
  const ready = [
    "git",
    "unzip",
    "bash",
    "herdr-app",
    "hc",
    "claude",
    "codex",
    "opencode",
    "agy",
  ];
  /** A release folder holding a stand-in Linux arm64 archive and its SHA256SUMS. */
  function releaseFolder(sums?: string): string {
    const dir = mkdtempSync(join(tmpdir(), "fc-release-"));
    scratch.push(dir);
    const name = "fleetctl-linux-arm64";
    const pack = join(dir, "pack");
    mkdirSync(pack);
    // It records how it was run; `upgrade --to <path>` places a fleetctl that answers its version.
    writeFileSync(
      join(pack, name),
      [
        "#!/bin/sh",
        `echo "${name} $*" >> "$FAKE_LOG"`,
        'case "$1" in',
        '  upgrade) mkdir -p "${3%/*}"; printf \'#!/bin/sh\\necho "0.10.2 (test)"\\n\' > "$3"; chmod +x "$3" ;;',
        '  --version) echo "0.10.2 (test)" ;;',
        "esac",
      ].join("\n"),
    );
    chmodSync(join(pack, name), 0o755);
    const archive = `${name}.tar.gz`;
    const r = spawnSync("tar", ["-czf", join(dir, archive), "-C", pack, name]);
    expect(r.status).toBe(0);
    const sum = new Bun.CryptoHasher("sha256")
      .update(readFileSync(join(dir, archive)))
      .digest("hex");
    writeFileSync(join(dir, "SHA256SUMS"), sums ?? `${sum}  ${archive}\n`);
    return dir;
  }

  test.skipIf(process.platform === "win32")(
    "it installs a Linux release from a folder: checked against SHA256SUMS, unpacked, and its upgrade run (T98)",
    () => {
      const dir = releaseFolder();
      const r = linux(["--download"], {
        have: ready,
        libraries: true,
        tools2: realTools,
        env: {
          FLEET_INSTALL_RELEASE_URL: `file://${dir}`,
          FLEET_INSTALL_RELEASE_TAG: "v0.10.2",
        },
      });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      inOrder(r.out, [
        "== 4. fleetctl and FleetView",
        "Release v0.10.2 is published, so it is downloaded (no Bun needed).",
        "fleetctl 0.10.2 (test)",
        "== 5. Agent programs",
        "FleetCommand is installed.",
      ]);
      expect(r.started).toContainEqual(
        expect.stringMatching(
          /^fleetctl-linux-arm64 upgrade --to \S+\/\.local\/bin\/fleetctl$/,
        ),
      );
      // GitHub was never asked: the folder stood in for the release.
      expect(r.started.filter((l) => l.includes("api.github.com"))).toEqual([]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a download that does not match SHA256SUMS installs nothing (T98)",
    () => {
      const dir = releaseFolder(
        `${"0".repeat(64)}  fleetctl-linux-arm64.tar.gz\n`,
      );
      const r = linux(["--download"], {
        have: ready,
        libraries: true,
        tools2: realTools,
        env: {
          FLEET_INSTALL_RELEASE_URL: `file://${dir}`,
          FLEET_INSTALL_RELEASE_TAG: "v0.10.2",
        },
      });
      expect(r.code).toBe(1);
      expect(r.err).toContain(
        "does not match its checksum; nothing was installed.",
      );
      expect(r.started.some((l) => l.startsWith("fleetctl-linux-arm64"))).toBe(
        false,
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "when the Herdr app is still missing before FleetView, it stops and says what to install (T98)",
    () => {
      // Herdr's app installer "finishes" (the stand-in) without placing herdr-app.
      const r = linux([], {
        have: ready.filter((t) => t !== "herdr-app"),
        libraries: true,
        clone: true,
        tools2: realTools,
      });
      expect(r.code).toBe(1);
      expect(r.out).toContain(
        "Herdr app: installing with Herdr's own installer",
      );
      expect(r.err).toContain(
        "STOPPED at step 4 (fleetctl and FleetView): The Herdr app (herdr-app) is not on this machine, so FleetView cannot be installed.",
      );
      expect(r.err).toContain(
        "What to do: Install it with: curl -fsSL https://releases.herdr.dev/app/install.sh | sh",
      );
      // Nothing of fleetctl was built or placed.
      expect(r.started.some((l) => /^(bun|git) /.test(l))).toBe(false);
    },
  );

  // P30.SS1.SH1.T56: a failed install left its clone behind, and that copy was then kept and built.
  const cloneDir = "Documents/GitHub/FleetCommand";
  const cloneTools = [...realTools, "mkdir", "rm", "ls", "touch"];
  const gitClones =
    'if [ "$1" = clone ]; then mkdir -p "$3/.git"; touch "$3/package.json"; fi';
  const placesThenFails =
    'if [ "$1 $2" = "run upgrade" ]; then mkdir -p "$HOME/.local/bin"; touch "$HOME/.local/bin/fleetctl"; echo "no" >&2; exit 1; fi';

  test.skipIf(process.platform === "win32")(
    "a build that fails takes away the clone and the fleetctl this run made (T56)",
    () => {
      const r = linux(["--clone"], {
        have: [...ready, "bun"],
        libraries: true,
        tools2: cloneTools,
        bodies: { git: gitClones, bun: placesThenFails },
      });
      expect(r.code).toBe(1);
      expect(r.started.some((l) => l.startsWith("git clone"))).toBe(true);
      expect(r.err).toContain("Building FleetCommand from the clone failed.");
      expect(r.err).toContain("Removed the half-made copy: ");
      expect(r.home.filter((p) => p.startsWith(cloneDir))).toEqual([]);
      expect(r.home).not.toContain(".local/bin/fleetctl");
    },
  );

  test.skipIf(process.platform === "win32")(
    "an install stopped by a signal takes away its clone too (T56)",
    () => {
      const r = linux(["--clone"], {
        have: [...ready, "bun"],
        libraries: true,
        tools2: cloneTools,
        // What the end of an ssh session sends, while git is still at work.
        bodies: { git: `${gitClones}\nkill -HUP $PPID` },
      });
      expect(r.code).toBe(129);
      expect(r.started.some((l) => l.startsWith("bun"))).toBe(false);
      expect(r.home.filter((p) => p.startsWith(cloneDir))).toEqual([]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a build that fails leaves a clone and a fleetctl that were there before (T56)",
    () => {
      const r = linux(["--clone"], {
        have: [...ready, "bun", "fleetctl"],
        libraries: true,
        clone: true,
        tools2: cloneTools,
        bodies: { git: gitClones, bun: "exit 1" },
      });
      expect(r.code).toBe(1);
      expect(r.err).not.toContain("Removed the half-made copy");
      expect(r.home).toContain(`${cloneDir}/.git`);
    },
  );

  test.skipIf(process.platform === "win32")(
    "an agent program that fails after FleetCommand is in leaves FleetCommand there (T56)",
    () => {
      const r = linux(["--clone"], {
        have: [...ready.filter((t) => t !== "claude"), "bun", "fleetctl"],
        libraries: true,
        tools2: cloneTools,
        bodies: { git: gitClones, curl: "exit 22" },
      });
      expect(r.code).toBe(1);
      expect(r.err).toContain("Claude Code did not install.");
      expect(r.home).toContain(`${cloneDir}/package.json`);
    },
  );

  test("with no package manager, or no root and no sudo, it stops and says what to do", () => {
    const none = linux(["--dry-run"], { pm: "none" });
    expect(none.code).toBe(1);
    expect(none.err).toContain(
      "No apt-get, dnf or pacman was found on this Linux machine.",
    );
    expect(none.out).not.toContain("== 1.");

    const noSudo = linux(["--dry-run"], { sudo: false });
    expect(noSudo.code).toBe(1);
    expect(noSudo.err).toContain("STOPPED at step 1 (Git and base tools)");
    expect(noSudo.err).toContain("sudo is not on this machine");
    expect(noSudo.err).toContain(
      "What to do: Run this again as root, or install sudo first.",
    );
  });
});

describe("PC one-line installer dry-run behavior (Windows)", () => {
  const isWin = process.platform === "win32";

  test(
    "bare machine dry run prints every step in order and changes nothing",
    () => {
      if (!isWin) return;
      const iso = makeIsolatedWindowsEnv({});
      try {
        const before = snapshotTree(iso.base);
        const r = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(root, "scripts", "install.ps1"),
            "--dry-run",
          ],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(r.status).toBe(0);
        expectInOrder(r.stdout, [
          "== Herdr (app and core)",
          "https://releases.herdr.dev/app/install.ps1",
          "https://releases.herdr.dev/core/install.ps1",
          "== Core tools (Git, GitHub CLI, Node.js)",
          "Git.Git",
          "GitHub.cli",
          "OpenJS.NodeJS",
          "== Bun (needed to build from source)",
          "Oven-sh.Bun",
          "== FleetCommand (clone and build: fleetctl and FleetView)",
          "git clone https://github.com/princemanjee/FleetCommand.git",
          "bun install",
          "bun run upgrade",
          "fleetctl --version",
          "== Agent programs (Claude Code, Codex, OpenCode, Antigravity)",
          "https://claude.ai/install.ps1",
          "npm install -g @openai/codex",
          "npm install -g opencode-ai",
          "https://antigravity.google/cli/install.ps1",
          "== SSH server (OpenSSH Server)",
          "== Summary",
          "Every step finished.",
          "== Sign-in checklist",
          "No accounts were signed in and no keys or credentials were stored.",
          "claude",
          "codex",
          "opencode",
          "agy",
        ]);
        expect(snapshotTree(iso.base)).toEqual(before);
      } finally {
        iso.cleanup();
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  test(
    "when a release exists, dry run chooses release download and skips Bun",
    () => {
      if (!isWin) return;
      const iso = makeIsolatedWindowsEnv({
        tools: {
          gh: "echo v0.1.0",
        },
      });
      try {
        const before = snapshotTree(iso.base);
        const r = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(root, "scripts", "install.ps1"),
            "--dry-run",
          ],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(r.status).toBe(0);
        expectInOrder(r.stdout, [
          "== Herdr (app and core)",
          "== Core tools (Git, GitHub CLI, Node.js)",
          "gh: already installed (skipped)",
          "== FleetCommand (download release: fleetctl and FleetView)",
          "gh release download v0.1.0",
          "fleetctl-windows-x64.zip",
          "SHA256SUMS",
          "SHA-256 checksum",
          "fleetctl-release",
          "fleetctl-windows-x64.exe upgrade --to",
          "== Agent programs (Claude Code, Codex, OpenCode, Antigravity)",
          "== Sign-in checklist",
        ]);
        expect(r.stdout).not.toContain("Oven-sh.Bun");
        expect(snapshotTree(iso.base)).toEqual(before);
      } finally {
        iso.cleanup();
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  test(
    "re-running skips Herdr, tools and agents already present and updates an existing clone",
    () => {
      if (!isWin) return;
      const iso = makeIsolatedWindowsEnv({
        tools: {
          git: "exit /b 0",
          gh: "exit /b 0",
          node: "exit /b 0",
          bun: "exit /b 0",
          claude: "exit /b 0",
          codex: "exit /b 0",
          opencode: "exit /b 0",
          agy: "exit /b 0",
          fleetctl: "exit /b 0",
        },
        files: [
          "local/Programs/herdr-app/herdr-app.exe",
          "local/Programs/herdr-core/hc.exe",
        ],
        dirs: ["home/Code/FleetCommand/.git"],
      });
      try {
        const before = snapshotTree(iso.base);
        const r = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(root, "scripts", "install.ps1"),
            "-DryRun",
          ],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(r.status).toBe(0);
        for (const line of [
          "herdr-app: already installed (skipped)",
          "herdr-core (hc): already installed (skipped)",
          "git: already installed (skipped)",
          "gh: already installed (skipped)",
          "node: already installed (skipped)",
          "bun: already installed (skipped)",
          "claude: already installed (skipped)",
          "codex: already installed (skipped)",
          "opencode: already installed (skipped)",
          "agy: already installed (skipped)",
          "pull --ff-only",
        ]) {
          expect(r.stdout).toContain(line);
        }
        expect(r.stdout).not.toContain("git clone");
        expect(r.stdout).not.toContain("releases.herdr.dev");
        expect(snapshotTree(iso.base)).toEqual(before);
      } finally {
        iso.cleanup();
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  test(
    "install.cmd runs the same dry-run install locally and via HTTP download without irm|iex",
    async () => {
      if (!isWin) return;
      const iso = makeIsolatedWindowsEnv({});
      let requests = 0;
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch() {
          requests += 1;
          return new Response(winInstall, {
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        },
      });
      try {
        // 1. Local side-by-side run
        const localProc = Bun.spawn(
          ["cmd.exe", "/c", join(root, "scripts", "install.cmd"), "--dry-run"],
          {
            stdout: "pipe",
            stderr: "pipe",
            env: iso.env,
          },
        );
        const [localOut, localCode] = await Promise.all([
          new Response(localProc.stdout).text(),
          localProc.exited,
        ]);
        expect(localCode).toBe(0);
        expect(localOut).toContain("== Herdr (app and core)");
        expect(localOut).toContain("== Sign-in checklist");

        // 2. Standalone install.cmd downloading install.ps1 via curl.exe
        const standaloneDir = join(iso.base, "standalone");
        mkdirSync(standaloneDir, { recursive: true });
        const standaloneCmd = join(standaloneDir, "install.cmd");
        copyFileSync(join(root, "scripts", "install.cmd"), standaloneCmd);

        const remoteProc = Bun.spawn(
          ["cmd.exe", "/c", standaloneCmd, "--dry-run"],
          {
            stdout: "pipe",
            stderr: "pipe",
            env: {
              ...iso.env,
              FLEET_INSTALLER_URL: `http://127.0.0.1:${server.port}/install.ps1`,
            },
          },
        );
        const [remoteOut, remoteCode] = await Promise.all([
          new Response(remoteProc.stdout).text(),
          remoteProc.exited,
        ]);
        expect(remoteCode).toBe(0);
        expect(requests).toBe(1);
        expect(remoteOut).toContain(
          "https://releases.herdr.dev/app/install.ps1",
        );
        expect(remoteOut).toContain("== Sign-in checklist");
        // Temp downloaded ps1 must be cleaned up.
        expect(readdirSync(iso.temp)).toEqual([]);
      } finally {
        server.stop(true);
        iso.cleanup();
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  test(
    "irm | iex simulation works in its own scope without leaking helper functions",
    () => {
      if (!isWin) return;
      const iso = makeIsolatedWindowsEnv({
        extraEnv: {
          FLEET_DRY_RUN: "1",
          INSTALLER_PATH: join(root, "scripts", "install.ps1"),
        },
      });
      try {
        const r = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "(Get-Content -Raw $env:INSTALLER_PATH) | Invoke-Expression; if (Get-Command Invoke-RemoteInstaller -ErrorAction SilentlyContinue) { Write-Output 'LEAKED'; exit 9 }",
          ],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(r.status).toBe(0);
        expect(r.stdout).toContain("== Herdr (app and core)");
        expect(r.stdout).toContain("== Sign-in checklist");
        expect(r.stdout).not.toContain("LEAKED");
      } finally {
        iso.cleanup();
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  test(
    "new-machine.ps1 wrapper delegates to install.ps1 and bad options fail with exit 2",
    () => {
      if (!isWin) return;
      const iso = makeIsolatedWindowsEnv({});
      try {
        const wrapped = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(root, "scripts", "new-machine.ps1"),
            "-Download",
            "-DryRun",
          ],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(wrapped.status).toBe(0);
        expect(wrapped.stdout).toContain(
          "== FleetCommand (download release: fleetctl and FleetView)",
        );

        const conflict = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(root, "scripts", "install.ps1"),
            "-Download",
            "-Clone",
          ],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(conflict.status).toBe(2);
        expect(conflict.stdout).toContain("ERROR:");

        const badCmd = spawnSync(
          "cmd.exe",
          ["/c", join(root, "scripts", "install.cmd"), "--unknown-flag"],
          { encoding: "utf8", windowsHide: true, env: iso.env },
        );
        expect(badCmd.status).toBe(2);
        expect(badCmd.stdout).toContain("Unknown option");
      } finally {
        iso.cleanup();
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );
});

// Task P10.SS1.SH1.T114. The dry runs use a copy of install.ps1 with the processor and the
// runtime check pinned, so the ARM path is checked on an x64 PC and the x64 path on an ARM one.
describe("PC installer on Windows on ARM and the winget source", () => {
  function dryRun(arch: "ARM64" | "AMD64", hasRuntime: boolean): string {
    const iso = makeIsolatedWindowsEnv({});
    try {
      const script = join(iso.base, "install.ps1");
      writeFileSync(
        script,
        winInstall
          .replace(
            "function Get-NativeArch {",
            `function Get-NativeArch {\n    return '${arch}'`,
          )
          .replace(
            "function Test-X64VcRuntime {",
            `function Test-X64VcRuntime {\n    return $${hasRuntime}`,
          ),
      );
      const before = snapshotTree(iso.base);
      const r = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          script,
          "--dry-run",
        ],
        { encoding: "utf8", windowsHide: true, env: iso.env },
      );
      expect(r.status).toBe(0);
      expect(snapshotTree(iso.base)).toEqual(before);
      return r.stdout;
    } finally {
      iso.cleanup();
    }
  }
  const onWindows = test.skipIf(process.platform !== "win32");

  onWindows(
    "on ARM it installs the x64 runtime, then runs both Herdr installers as AMD64",
    () => {
      const out = dryRun("ARM64", false);
      expectInOrder(out, [
        "== Herdr (app and core)",
        "winget install --id Microsoft.VCRedist.2015+.x64 -e --source winget",
        "https://releases.herdr.dev/app/install.ps1 (with PROCESSOR_ARCHITECTURE=AMD64)",
        "https://releases.herdr.dev/core/install.ps1 (with PROCESSOR_ARCHITECTURE=AMD64)",
        "== Core tools (Git, GitHub CLI, Node.js)",
      ]);
      // Only Herdr's installers are told AMD64.
      expect(out.match(/PROCESSOR_ARCHITECTURE=AMD64/g)).toHaveLength(2);
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  onWindows(
    "on ARM with the x64 runtime present it is skipped",
    () => {
      const out = dryRun("ARM64", true);
      expect(out).toContain(
        "Visual C++ runtime (x64): already installed (skipped)",
      );
      expect(out).not.toContain("Microsoft.VCRedist");
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  onWindows(
    "on x64 none of the ARM steps run",
    () => {
      const out = dryRun("AMD64", false);
      expect(out).not.toContain("Windows on ARM");
      expect(out).not.toContain("Visual C++");
      expect(out).not.toContain("PROCESSOR_ARCHITECTURE");
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  // P30.SS1.SH1.T56. Only the installer's own clean-up functions are run, on a folder made here.
  test.skipIf(process.platform !== "win32")(
    "a Windows install that stops takes away what it made, and nothing it did not make",
    () => {
      const from = winInstall.indexOf("  $halfMade = New-Object");
      const to = winInstall.indexOf("  if ($Rest) {");
      expect(from).toBeGreaterThan(0);
      expect(to).toBeGreaterThan(from);
      for (const stop of ["Fail 'build failed'", "throw 'not caught'"]) {
        const base = mkdtempSync(join(tmpdir(), "fc-t56-"));
        try {
          mkdirSync(join(base, "kept"));
          writeFileSync(join(base, "kept", "mine.txt"), "x");
          const script = join(base, "run.ps1");
          writeFileSync(
            script,
            [
              "& {",
              "$ErrorActionPreference = 'Stop'",
              winInstall.slice(from, to),
              "$kept = Join-Path $PSScriptRoot 'kept'",
              "$dir = Join-Path $PSScriptRoot 'made copy'",
              "foreach ($d in $kept, $dir) { if (Test-Absent $d) { $halfMade.Add($d) } }",
              "New-Item -ItemType Directory -Force $dir | Out-Null",
              "Set-Content (Join-Path $dir 'ro.txt') 'x'",
              "(Get-Item (Join-Path $dir 'ro.txt')).IsReadOnly = $true",
              // bun's node_modules holds links: what they point to must stay.
              "New-Item -ItemType Junction -Path (Join-Path $dir 'link') -Target $kept | Out-Null",
              "Push-Location $dir",
              `try { ${stop} } finally { Pop-Location }`,
              "}",
            ].join("\n"),
          );
          const r = spawnSync(
            "powershell.exe",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script],
            { encoding: "utf8", windowsHide: true },
          );
          expect(r.status).toBe(1);
          expect(r.stdout).toContain("Removed the half-made copy: ");
          expect(existsSync(join(base, "made copy"))).toBe(false);
          expect(existsSync(join(base, "kept", "mine.txt"))).toBe(true);
        } finally {
          rmSync(base, { recursive: true, force: true });
        }
      }
    },
    POWERSHELL_TEST_TIMEOUT_MS,
  );

  test("only Herdr's two installers are run as AMD64, set inside their own process", () => {
    expect(winInstall.match(/-AsArch \$herdrArch/g)).toHaveLength(2);
    // Windows on ARM resets the variable for a new process, so it is part of the command.
    expect(winInstall).toContain(
      "-Command ('$env:PROCESSOR_ARCHITECTURE = ''' + $AsArch",
    );
    // And never set in the installer's own session.
    expect(winInstall).not.toMatch(/^\s*\$env:PROCESSOR_ARCHITECTURE\s*=/m);
  });

  test("every winget install call names the winget source", () => {
    const read = (...p: string[]) => readFileSync(join(root, ...p), "utf8");
    const ps = winInstall
      .split("\n")
      .filter((l) => /@\('install', '--id'|winget install --id \S+ -e/.test(l));
    expect(ps.length).toBeGreaterThanOrEqual(4);
    for (const l of ps) expect(l).toMatch(/--source(', '| )'?winget/);

    const sandbox = read("src", "berth-sandbox-windows.ts")
      .split("\n")
      .filter((l) => l.includes("& winget "));
    expect(sandbox).toHaveLength(1);
    expect(sandbox[0]).toContain("--source winget");

    const rea = read("src", "rea-programs.ts");
    const calls = rea.match(/manager: "winget",\s*args: \[[^\]]*\]/g) ?? [];
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c).toMatch(/"--source",\s*"winget"/);

    const editor = read("mods", "fleet-view", "editor.js")
      .split("\n")
      .filter((l) => l.includes("winget install"));
    expect(editor.length).toBeGreaterThanOrEqual(2);
    for (const l of editor) expect(l).toContain("--source winget");
  });
});
