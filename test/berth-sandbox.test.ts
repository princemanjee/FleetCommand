// Task P9.SS2.SH3.T1: the Berth sandbox as a fleet setting, off by default.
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

async function dispatch(
  args: string[],
  sandbox: { fleetHome: string; platform: Platform },
) {
  const core = fakeCore();
  const out: string[] = [];
  const err: string[] = [];
  const seen: { berth: string; className: string }[] = [];
  const code = await runDispatchCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: base,
    connect: async () => core.session,
    window: null,
    sandbox: {
      ...sandbox,
      boundary: (i) => {
        seen.push({ berth: i.berth, className: i.className });
        return STAND_IN;
      },
    },
  });
  return { code, out, err, runs: core.runs(), seen };
}

describe("fleetctl sandbox", () => {
  function run(args: string[], fleetHome: string, platform: Platform) {
    const out: string[] = [];
    const err: string[] = [];
    const code = runSandboxCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome,
      platform,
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

  test("refuses to turn on on Windows and leaves it off", () => {
    const home = fleetHomeWith();
    const r = run(["on"], home, "win32");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("Windows has no Berth sandbox yet");
    expect(readFleetSettings(home)?.berth_sandbox).toBeUndefined();
    const off = run(["off", "--json"], home, "win32");
    expect(off.code).toBe(0);
    expect(JSON.parse(off.out[0] as string)).toMatchObject({
      sandbox: "off",
      available: false,
    });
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

  test("on, Windows: refused before anything starts, never run unbounded", async () => {
    const repo = await sampleRepo();
    const r = await dispatch([TASK, "--repo", repo], {
      fleetHome: fleetHomeWith("on"),
      platform: "win32",
    });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("Windows has no Berth sandbox yet");
    expect(r.err.join("\n")).toContain("fleetctl sandbox off");
    expect(r.runs).toEqual([]);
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
