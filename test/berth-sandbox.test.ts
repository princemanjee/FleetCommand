// Task P9.SS2.SH3.T1: the Berth sandbox as a fleet setting, off by default.
// Task P9.SS2.SH3.T10: on Windows, the Commander account (`fleetctl sandbox setup`, and
// dispatch starting the harness as that account). Never creates the account, changes a
// permission or runs anything as administrator: the administrator check, the script run and
// the account's readiness are all stand-ins.
// Everything goes through the fleetctl command entry (`fleetctl sandbox`, `fleetctl dispatch`)
// with a stand-in core: no harness and no real sandbox is ever started here. The macOS case is
// checked on any system by naming darwin as the sandbox's platform; what reaches the core is
// the argument list `sandbox-exec` would be started with.
//   bun test test/berth-sandbox.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BerthBoundary,
  berthBoundary,
  macProfile,
  runSandboxCommand,
  SANDBOX_EXEC,
  SANDBOX_LABEL,
} from "../src/berth-sandbox.ts";
import {
  AUTHORIZED_KEYS,
  COMMANDER_ACCOUNT,
  programFolders,
  WINDOWS_SSH,
  winQuoteArg,
} from "../src/berth-sandbox-windows.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { FLEET_HOME_ENV, readFleetSettings } from "../src/fleet-home.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import type { Platform } from "../src/paths.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-sandbox-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";

let n = 0;
const fresh = (what: string) => {
  const d = join(base, `${what}${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

async function sampleRepo(): Promise<string> {
  const dir = fresh("repo");
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

/** A stand-in core: records every call; a terminal is idle at once. */
function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let live: Terminal | undefined;
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    switch (method) {
      case "hello":
        return { generation: 1, core: {}, features: [], methods: [] };
      case "terminal.list":
        return { terminals: [], hidden_finished: 0, machines: [] };
      case "terminal.run":
        live = {
          address: "t1",
          argv: params.argv as string[],
          cols: 200,
          rows: 120,
          created_ms: 0,
          cwd: String(params.cwd),
          labels: params.labels as Record<string, string>,
          screen: "exact",
          state: "live",
          status: { state: "idle" } as Terminal["status"],
        };
        return live;
      case "terminal.get":
        return live;
      case "terminal.read":
        return { text: "" };
      case "terminal.send":
        return { started: true, turn: 0 };
      default:
        return {};
    }
  };
  const session = {
    request: (m: string, p?: object) =>
      call(m, (p ?? {}) as Record<string, unknown>),
    close: () => {},
  } as unknown as HcSession;
  return {
    session,
    runs: () => calls.filter((c) => c.method === "terminal.run"),
  };
}

/** A fleet home with the setting as given (absent = never set). */
function fleetHomeWith(value?: "on" | "off"): string {
  const home = fresh("fleethome");
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: "t",
      starfleet_command: null,
      memory_alpha_sector: "windows",
      ...(value === undefined ? {} : { berth_sandbox: value }),
    }),
  );
  return home;
}

const STAND_IN: BerthBoundary = {
  folders: ["/stand-in/berth", "/stand-in/repo/.git"],
  files: ["/stand-in/home/.claude.json"],
};

const NOT_READY = () => "the FleetCommander account is not set up (stand-in)";
const READY = () => null;
const NO_LANDLOCK = () => "Landlock is not available (stand-in)";

async function dispatch(
  args: string[],
  sandbox: {
    fleetHome: string;
    platform: Platform;
    windowsReady?: () => string | null;
    linuxReady?: () => string | null;
    boundary?: BerthBoundary;
  },
) {
  const core = fakeCore();
  const out: string[] = [];
  const err: string[] = [];
  const seen: { berth: string; className: string }[] = [];
  const written: { path: string; text: string }[] = [];
  const code = await runDispatchCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: base,
    connect: async () => core.session,
    window: null,
    sandbox: {
      fleetHome: sandbox.fleetHome,
      platform: sandbox.platform,
      windowsReady: sandbox.windowsReady ?? NOT_READY,
      linuxReady: sandbox.linuxReady ?? NO_LANDLOCK,
      launch: {
        writeFile: (path, text) => written.push({ path, text }),
        which: (p) => `C:\\Programs\\${p}.exe`,
        id: () => "launch-1",
      },
      boundary: (i) => {
        seen.push({ berth: i.berth, className: i.className });
        return sandbox.boundary ?? STAND_IN;
      },
    },
  });
  return { code, out, err, runs: core.runs(), seen, written };
}

describe("fleetctl sandbox", () => {
  function run(
    args: string[],
    fleetHome: string,
    platform: Platform,
    windowsReady: () => string | null = NOT_READY,
    linuxReady: () => string | null = NO_LANDLOCK,
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = runSandboxCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome,
      platform,
      windowsReady,
      linuxReady,
    });
    return { code, out, err };
  }

  test("is off by default", () => {
    const home = fleetHomeWith();
    const r = run(["--json"], home, "darwin");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toEqual({
      sandbox: "off",
      available: true,
    });
  });

  test("turns on and off on macOS and saves it in the fleet home", () => {
    const home = fleetHomeWith();
    expect(run(["on"], home, "darwin").code).toBe(0);
    expect(readFleetSettings(home)?.berth_sandbox).toBe("on");
    expect(run([], home, "darwin").out[0]).toContain("Berth sandbox: on");
    expect(run(["off"], home, "darwin").code).toBe(0);
    expect(readFleetSettings(home)?.berth_sandbox).toBe("off");
  });

  test("refuses to turn on on Windows until the Commander account is set up, and leaves it off", () => {
    const home = fleetHomeWith();
    const r = run(["on"], home, "win32");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("Windows has no Berth sandbox yet");
    expect(r.err.join("\n")).toContain("not set up");
    expect(readFleetSettings(home)?.berth_sandbox).toBeUndefined();
    const off = run(["off", "--json"], home, "win32");
    expect(off.code).toBe(0);
    expect(JSON.parse(off.out[0] as string)).toMatchObject({
      sandbox: "off",
      available: false,
    });
  });

  test("turns on on Windows once the Commander account is set up", () => {
    const home = fleetHomeWith();
    const r = run(["on", "--json"], home, "win32", READY);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toEqual({
      sandbox: "on",
      available: true,
    });
    expect(readFleetSettings(home)?.berth_sandbox).toBe("on");
    expect(run(["off"], home, "win32", READY).code).toBe(0);
    expect(readFleetSettings(home)?.berth_sandbox).toBe("off");
  });

  test("on Linux turns on only where the kernel has Landlock, and otherwise stays off", () => {
    const home = fleetHomeWith();
    const r = run(["on"], home, "linux");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "Linux has no Berth sandbox here: Landlock is not available",
    );
    expect(r.err.join("\n")).toContain("the setting stays off");
    expect(readFleetSettings(home)?.berth_sandbox).toBeUndefined();
    const on = run(["on", "--json"], home, "linux", NOT_READY, READY);
    expect(on.code).toBe(0);
    expect(JSON.parse(on.out[0] as string)).toEqual({
      sandbox: "on",
      available: true,
    });
    expect(readFleetSettings(home)?.berth_sandbox).toBe("on");
  });

  test("setup names Linux as needing none", () => {
    const r = run(["setup", "--repo", "/r"], fleetHomeWith(), "linux");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("on macOS and Linux");
  });

  test("bad usage exits 1 with the usage line", () => {
    const home = fleetHomeWith();
    for (const a of [["maybe"], ["on", "off"]]) {
      const r = run(a, home, "darwin");
      expect(r.code).toBe(1);
      expect(r.err[0]).toContain("Usage: fleetctl sandbox");
    }
  });

  test("is reached through the fleetctl command entry", async () => {
    const home = fleetHomeWith();
    const saved = process.env[FLEET_HOME_ENV];
    process.env[FLEET_HOME_ENV] = home;
    try {
      const out: string[] = [];
      const code = await main(
        ["sandbox", "--json"],
        (l) => out.push(l),
        () => {},
      );
      expect(code).toBe(0);
      expect(JSON.parse(out[0] as string).sandbox).toBe("off");
    } finally {
      if (saved === undefined) delete process.env[FLEET_HOME_ENV];
      else process.env[FLEET_HOME_ENV] = saved;
    }
  });
});

describe("fleetctl dispatch with the Berth sandbox", () => {
  test("off (never set): the harness starts exactly as before", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith(),
      platform: "darwin",
    });
    expect(r.err.join(" ")).not.toContain("failed");
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    expect(argv[0]).not.toBe(SANDBOX_EXEC);
    expect(argv).not.toContain("-p");
    expect(
      (r.runs[0]?.params.labels as Record<string, string>)[SANDBOX_LABEL],
    ).toBeUndefined();
    expect(r.seen).toEqual([]);
  });

  test("on, macOS: the harness starts inside sandbox-exec with the Berth's boundary", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith("on"),
      platform: "darwin",
    });
    expect(r.err.join(" ")).not.toContain("failed");
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    expect(argv.slice(0, 2)).toEqual([SANDBOX_EXEC, "-p"]);
    expect(argv[2]).toBe(macProfile(STAND_IN));
    expect(argv[3]).toBe("claude");
    expect(
      (r.runs[0]?.params.labels as Record<string, string>)[SANDBOX_LABEL],
    ).toBe("on");
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0]?.className).toBe("claude-code");
    expect(r.seen[0]?.berth.replace(/\\/g, "/")).toContain(`.fleet/spacedock/`);
  });

  test("on, macOS: Codex's own sandbox gives way to the Berth's", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo, "--class", "codex"], {
      fleetHome: fleetHomeWith("on"),
      platform: "darwin",
    });
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    expect(argv[0]).toBe(SANDBOX_EXEC);
    expect(argv.slice(3, 6)).toEqual([
      "codex",
      "--sandbox",
      "danger-full-access",
    ]);
  });

  test("on, Windows, account not set up: refused before anything starts, never run unbounded", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith("on"),
      platform: "win32",
      windowsReady: NOT_READY,
    });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("Windows has no Berth sandbox yet");
    expect(r.err.join("\n")).toContain("fleetctl sandbox off");
    expect(r.runs).toEqual([]);
  });
});

describe("fleetctl dispatch with the Berth sandbox on Linux (Landlock)", () => {
  const LINUX_BOUNDARY: BerthBoundary = {
    folders: ["/stand-in/berth", "/stand-in/repo/.git"],
    files: ["/stand-in/home/.claude.json"],
  };

  test("on: the harness starts through fleetctl's own Landlock launcher with the Berth's boundary", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith("on"),
      platform: "linux",
      linuxReady: READY,
      boundary: LINUX_BOUNDARY,
    });
    expect(r.err.join(" ")).not.toContain("failed");
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    const at = argv.indexOf("sandbox");
    expect(argv.slice(at, at + 2)).toEqual(["sandbox", "exec"]);
    expect(argv.slice(at + 2, argv.indexOf("--"))).toEqual([
      "--write",
      "/stand-in/berth",
      "--write",
      "/stand-in/repo/.git",
      "--file",
      "/stand-in/home/.claude.json",
    ]);
    expect(argv[argv.indexOf("--") + 1]).toBe("claude");
    expect(argv).not.toContain(SANDBOX_EXEC);
    expect(
      (r.runs[0]?.params.labels as Record<string, string>)[SANDBOX_LABEL],
    ).toBe("on");
  });

  test("on: Codex's own sandbox (bubblewrap) gives way to the Berth's", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo, "--class", "codex"], {
      fleetHome: fleetHomeWith("on"),
      platform: "linux",
      linuxReady: READY,
      boundary: LINUX_BOUNDARY,
    });
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    const program = argv.indexOf("--") + 1;
    expect(argv.slice(program, program + 3)).toEqual([
      "codex",
      "--sandbox",
      "danger-full-access",
    ]);
  });

  test("on, no Landlock: refused before anything starts, never run unbounded", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith("on"),
      platform: "linux",
      linuxReady: NO_LANDLOCK,
    });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("Linux has no Berth sandbox here");
    expect(r.err.join("\n")).toContain("fleetctl sandbox off");
    expect(r.runs).toEqual([]);
    expect(r.seen).toEqual([]);
  });
});

describe("the boundary", () => {
  test("covers the Berth, git, the ledger, temp and the class's own folders, not the repo", () => {
    const b = berthBoundary({
      berth: "/r/.fleet/spacedock/cmd-T1",
      repo: "/r",
      className: "claude-code",
      home: "/home-of/owner",
      gitCommonDir: () => "/r/.git",
      realpath: (p) => p,
      platform: "darwin",
    });
    for (const f of [
      "/r/.fleet/spacedock/cmd-T1",
      "/r/.git",
      "/r/.fleet/ledger",
      "/private/tmp",
      "/private/var/folders",
      "/home-of/owner/.claude",
    ])
      expect(b.folders).toContain(f);
    expect(b.files).toEqual(["/home-of/owner/.claude.json"]);
    expect(b.folders).not.toContain("/r");
    expect(b.folders).not.toContain("/r/.fleet");
    expect(b.folders).not.toContain("/r/.fleet/spacedock");
  });

  test("on Linux uses Linux's temp folders in place of macOS's", () => {
    const saved = process.env.XDG_RUNTIME_DIR;
    process.env.XDG_RUNTIME_DIR = "/run/user/1000";
    try {
      const b = berthBoundary({
        berth: "/r/.fleet/spacedock/cmd-T1",
        repo: "/r",
        className: "claude-code",
        home: "/home/owner",
        gitCommonDir: () => "/r/.git",
        realpath: (p) => p,
        platform: "linux",
      });
      for (const f of [
        "/r/.fleet/spacedock/cmd-T1",
        "/r/.git",
        "/r/.fleet/ledger",
        "/tmp",
        "/var/tmp",
        "/dev/shm",
        "/run/user/1000",
        "/home/owner/.claude",
      ])
        expect(b.folders).toContain(f);
      expect(b.folders).not.toContain("/private/var/folders");
      expect(b.files).toEqual(["/home/owner/.claude.json"]);
      expect(b.windows).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.XDG_RUNTIME_DIR;
      else process.env.XDG_RUNTIME_DIR = saved;
    }
  });

  test("the profile denies writes except inside the boundary", () => {
    const p = macProfile({
      folders: ['/a "quoted"/b'],
      files: ["/h/.claude.json"],
    });
    expect(p).toContain("(allow default)");
    expect(p).toContain("(deny file-write*)");
    expect(p).toContain('(subpath "/a \\"quoted\\"/b")');
    expect(p).toContain('(regex "^/h/\\\\.claude\\\\.json")');
  });
});

const WIN_BOUNDARY: BerthBoundary = {
  folders: [],
  files: [],
  windows: {
    account: COMMANDER_ACCOUNT,
    key: "C:\\Users\\owner\\.ssh\\fleet-commander_ed25519",
    launchDir: "C:/r/.git/fleet-sandbox",
    path: ["C:\\Users\\owner\\bin"],
  },
};

/** The PowerShell an encoded command carries. */
const decoded = (argv: string[]) =>
  Buffer.from(
    (argv.at(-1) as string).split(" ").at(-1) as string,
    "base64",
  ).toString("utf16le");

describe("fleetctl dispatch with the Berth sandbox on Windows (the Commander account)", () => {
  test("off (never set): the harness starts as the owner, exactly as before", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith(),
      platform: "win32",
      windowsReady: READY,
      boundary: WIN_BOUNDARY,
    });
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    expect(argv[0]).not.toBe(WINDOWS_SSH);
    expect(r.written).toEqual([]);
    expect(r.seen).toEqual([]);
  });

  test("on: the harness starts as FleetCommander over loopback ssh, in its Berth", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith("on"),
      platform: "win32",
      windowsReady: READY,
      boundary: WIN_BOUNDARY,
    });
    expect(r.err.join(" ")).not.toContain("failed");
    expect(r.code).toBe(0);
    const argv = r.runs[0]?.params.argv as string[];
    expect(argv[0]).toBe(WINDOWS_SSH);
    expect(argv).toContain("-tt");
    expect(argv).toContain("BatchMode=yes");
    expect(argv[argv.indexOf("-i") + 1]).toBe(
      WIN_BOUNDARY.windows?.key as string,
    );
    expect(argv).toContain(`${COMMANDER_ACCOUNT}@localhost`);
    expect(
      (r.runs[0]?.params.labels as Record<string, string>)[SANDBOX_LABEL],
    ).toBe("on");
    // The program, the Berth and the brief are in the launch file, in the git folder.
    expect(r.written).toHaveLength(1);
    const file = r.written[0] as { path: string; text: string };
    expect(file.path).toBe("C:\\r\\.git\\fleet-sandbox\\launch-1.ps1");
    expect(file.text).toContain("Remove-Item -LiteralPath $PSCommandPath");
    expect(file.text).toContain("-FilePath 'C:\\Programs\\claude.exe'");
    expect(file.text).toContain("\\.fleet\\spacedock\\");
    expect(file.text).toContain(TASK);
    expect(file.text).not.toContain("$env:");
    // The environment rides the command line only, with git told to trust the owner's folders.
    const ps = decoded(argv);
    expect(ps).toContain("$env:GIT_CONFIG_KEY_0 = 'safe.directory'");
    expect(ps).toContain("$env:PATH = 'C:\\Users\\owner\\bin;' + $env:PATH");
    expect(ps).toContain("& 'C:\\r\\.git\\fleet-sandbox\\launch-1.ps1'");
  });

  test("the launch file quotes arguments the way Windows programs split them", () => {
    expect(winQuoteArg("plain")).toBe("plain");
    expect(winQuoteArg("")).toBe('""');
    expect(winQuoteArg("two words")).toBe('"two words"');
    expect(winQuoteArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(winQuoteArg("C:\\dir with space\\")).toBe(
      '"C:\\dir with space\\\\"',
    );
  });
});

describe("programFolders", () => {
  test("splits Windows paths on any host (macOS too)", () => {
    const which = (p: string) =>
      p === "claude"
        ? "C:\\Users\\owner\\.local\\bin\\claude.exe"
        : p === "bun"
          ? "C:\\Users\\owner\\.local\\bin\\bun.exe"
          : null;
    expect(programFolders(which)).toEqual(["C:\\Users\\owner\\.local\\bin"]);
  });
});

describe("fleetctl sandbox setup (the one-time Windows account setup)", () => {
  function setup(
    args: string[],
    stand: { platform?: Platform; admin?: boolean; exit?: number } = {},
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const ran: string[] = [];
    const code = runSandboxCommand(["setup", ...args], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome: fleetHomeWith(),
      platform: stand.platform ?? "win32",
      setup: {
        isAdmin: () => stand.admin ?? false,
        runScript: (s) => {
          ran.push(s);
          return stand.exit ?? 0;
        },
        owner: "owner",
        home: "C:\\Users\\owner",
        which: (p) =>
          p === "claude"
            ? "C:\\Users\\owner\\.local\\bin\\claude.exe"
            : p === "git"
              ? "C:\\Program Files\\Git\\cmd\\git.exe"
              : null,
      },
    });
    return { code, out: out.join("\n"), err: err.join("\n"), ran };
  }

  test("prints the script and changes nothing without --apply", () => {
    const r = setup(["--repo", "W:\\Code\\Proj"]);
    expect(r.code).toBe(0);
    expect(r.ran).toEqual([]);
    expect(r.out).toContain("Dry run: nothing on this PC has changed");
    expect(r.out).toContain("New-LocalUser -Name $Account");
    expect(r.out).toContain("$Account = 'FleetCommander'");
    expect(r.out).toContain("$Repos = @(\n  'W:\\Code\\Proj'\n)");
    expect(r.out).toContain("':(OI)(CI)(W,D,DC)'");
    expect(r.out).toContain(
      "foreach ($d in @('.git', '.fleet\\spacedock', '.fleet\\ledger'))",
    );
    expect(r.out).toContain("':(OI)(CI)M'");
    expect(r.out).toContain(AUTHORIZED_KEYS);
    expect(r.out).toContain('from="127.0.0.1,::1"');
    expect(r.out).toContain("PasswordAuthentication no");
    // The owner's own program folders are made readable; Program Files is left alone.
    expect(r.out).toContain("'C:\\Users\\owner\\.local\\bin'");
    expect(r.out).not.toContain("Program Files\\Git");
    // No password is ever printed: it is made inside the script and kept by nobody.
    expect(r.out).toContain("RandomNumberGenerator");
  });

  test("--apply without an administrator is refused and runs nothing", () => {
    const r = setup(["--apply", "--repo", "W:\\Code\\Proj"], {
      admin: false,
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("needs an administrator");
    expect(r.ran).toEqual([]);
  });

  test("--apply as administrator runs the same script once (stand-in run)", () => {
    const dry = setup(["--repo", "W:\\Code\\Proj"]);
    const r = setup(["--apply", "--repo", "W:\\Code\\Proj"], {
      admin: true,
    });
    expect(r.code).toBe(0);
    expect(r.ran).toHaveLength(1);
    for (const line of (r.ran[0] as string).split("\r\n"))
      expect(dry.out).toContain(line);
    expect(r.out).toContain("Sign each harness in again as that account");
  });

  test("a failed script run is reported and exits 1", () => {
    const r = setup(["--apply", "--repo", "W:\\Code\\Proj"], {
      admin: true,
      exit: 5,
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("exit 5");
  });

  test("is refused on macOS, which needs no account", () => {
    const r = setup(["--repo", "/r"], { platform: "darwin", admin: true });
    expect(r.code).toBe(1);
    expect(r.err).toContain("for Windows");
    expect(r.ran).toEqual([]);
  });

  test("bad arguments print the usage line", () => {
    const r = setup(["--now"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("fleetctl sandbox setup [--apply]");
  });

  test("is reached through the fleetctl command entry, as a dry run", async () => {
    const saved = process.env[FLEET_HOME_ENV];
    process.env[FLEET_HOME_ENV] = fleetHomeWith();
    try {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main(
        ["sandbox", "setup", "--repo", "W:\\Code\\Proj"],
        (l) => out.push(l),
        (l) => err.push(l),
      );
      if (process.platform === "win32") {
        expect(code).toBe(0);
        expect(out.join("\n")).toContain("Dry run");
      } else {
        expect(code).toBe(1);
        expect(err.join("\n")).toContain("for Windows");
      }
    } finally {
      if (saved === undefined) delete process.env[FLEET_HOME_ENV];
      else process.env[FLEET_HOME_ENV] = saved;
    }
  });
});
