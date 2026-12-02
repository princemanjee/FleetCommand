import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  archiveName,
  CHECKSUMS,
  PUBLISHED_TARGETS,
} from "../scripts/publish-release.ts";

// Installers are only ever run with --dry-run and isolated stand-in tools, never for real.

const root = join(import.meta.dir, "..");
const mac = readFileSync(join(root, "scripts", "new-machine.sh"), "utf8");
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

test("the Mac installer makes the unpacked binary executable before it runs it", () => {
  const binary = '"$rel/fleetctl-macos-arm64"';
  const chmod = mac.indexOf(`chmod +x ${binary}`);
  expect(chmod).toBeGreaterThan(-1);
  expect(chmod).toBeLessThan(mac.indexOf(`${binary} upgrade`));
});

test("the Windows installer downloads the published Windows archive and its checksums", () => {
  expect(winInstall).toContain(published("bun-windows"));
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
    ["new-machine.sh", mac],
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

describe("PC one-line installer dry-run behavior (Windows)", () => {
  const isWin = process.platform === "win32";

  test("bare machine dry run prints every step in order and changes nothing", () => {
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
  });

  test("when a release exists, dry run chooses release download and skips Bun", () => {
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
  });

  test("re-running skips Herdr, tools and agents already present and updates an existing clone", () => {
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
  });

  test("install.cmd runs the same dry-run install locally and via HTTP download without irm|iex", async () => {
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
      expect(remoteOut).toContain("https://releases.herdr.dev/app/install.ps1");
      expect(remoteOut).toContain("== Sign-in checklist");
      // Temp downloaded ps1 must be cleaned up.
      expect(readdirSync(iso.temp)).toEqual([]);
    } finally {
      server.stop(true);
      iso.cleanup();
    }
  });

  test("irm | iex simulation works in its own scope without leaking helper functions", () => {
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
  });

  test("new-machine.ps1 wrapper delegates to install.ps1 and bad options fail with exit 2", () => {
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
  });
});
