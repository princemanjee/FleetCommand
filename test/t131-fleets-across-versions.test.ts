// Task P10.SS1.SH1.T131: fleets talk across versions; one machine's upgrade upgrades all; a failed one is degraded,
// not offline. Owner, 18 Dec 11:08, after the PC moved to 0.10.3 and every other machine and container (0.10.2)
// dropped out of the PC's pages: "let them communicate across versions, but also, make upgrades automatic once one
// node updates make all nodes update automatically, but if a node fails it should still be part of the fleet just
// marked as degraded but not offline."
//
// Every test here fails on the code before T131: there a 0.10.2 fleet was `compatible: false` and refused
// ("refusing to command it"), nothing spread an upgrade, and nothing was ever degraded.
// The same command on macOS and Windows: bun test test/t131-fleets-across-versions.test.ts

import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import {
  compareRelease,
  protocolBreak,
  sameBuild,
} from "../src/fleet-protocol.ts";
import {
  FOLLOW_ENV,
  followArgv,
  posixFollowScript,
  spreadTargets,
  spreadUpgrade,
  startSpread,
  windowsFollowScript,
} from "../src/fleet-upgrade.ts";
import { runFleetCommand, runInFleet } from "../src/fleets.ts";
import type { HcClient, HcTransport } from "../src/herdr/client.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { FLEETCTL_FILE } from "../src/install.ts";
import type { Platform } from "../src/paths.ts";
import { hcRemote } from "../src/screen-fleet.ts";
import { runUpgradeCommand } from "../src/upgrade.ts";
import {
  readUpgradeRecord,
  writeUpgradeRecord,
} from "../src/upgrade-record.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const base = mkdtempSync(join(tmpdir(), "fleetctl-t131-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const tempDir = (prefix: string): string => {
  const d = join(base, `${prefix}${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

const NEW = "0.10.3 (68c1eb7 2026-12-18)";
const OLD = "0.10.2 (8b7793f 2026-12-17)";
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s: unknown): string =>
  Buffer.from(String(s ?? ""), "base64").toString("utf8");

interface FakeMachine {
  name: string;
  target?: string;
  state?: string;
  /** What its fleetctl prints for --version now; null: it does not answer. */
  version: string | null;
  os?: string;
  /** Its FleetCommand spacedock path. */
  dock?: string;
  /** What the follower step does: the version it leaves, its exit code and output. */
  follow?: { becomes: string | null; code: number; output: string };
  /** Reply of its fleetctl to any other command. */
  stdout?: string;
}

type Exec = { on: string; argv: string[]; input?: string };

function fakeCore(machines: FakeMachine[]) {
  const execs: Exec[] = [];
  const reply = (stdout: string, code = 0, stderr = "") => ({
    code,
    signal: null,
    ms: 1,
    stdout: b64(stdout),
    stderr: b64(stderr),
    timed_out: false,
    truncated: false,
  });
  const transport: HcTransport = {
    request: async (method, params) => {
      const p = params as Record<string, unknown>;
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: machines.map((m) => ({
            host: m.name,
            id: m.name,
            name: m.name,
            state: m.state ?? "connected",
            target: m.target ?? m.name,
          })),
        };
      if (method === "machine.exec") {
        const argv = p.argv as string[];
        const m = machines.find((x) => x.name === p.on) as FakeMachine;
        execs.push({
          on: m.name,
          argv,
          ...(p.input ? { input: unb64(p.input) } : {}),
        });
        // The follower step is a shell (zsh, sh or powershell), not fleetctl.
        if (["zsh", "sh", "bash", "powershell"].includes(argv[0] as string)) {
          const f = m.follow ?? { becomes: m.version, code: 1, output: "" };
          m.version = f.becomes;
          return reply(f.output, f.code);
        }
        if (argv[1] === "--version")
          return m.version === null
            ? reply("", 127, "fleetctl: command not found")
            : reply(`${m.version}\n`);
        if (argv[1] === "sector" && argv[2] === "here")
          return reply(
            `${JSON.stringify({ name: m.name, os: m.os ?? "macOS" })}\n`,
          );
        if (argv[1] === "spacedock")
          return reply(
            JSON.stringify(
              m.dock ? [{ name: "FleetCommand", path: m.dock }] : [],
            ),
          );
        return reply(m.stdout ?? "{}");
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (meth, prm) => transport.request(meth, prm ?? {}),
    close: () => {},
  };
  const client: HcClient = createHcClient(session);
  return { execs, connect: async () => session, client };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const stdout: string[] = [];
  return {
    out,
    err,
    stdout,
    opts: {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      writeOut: (b: Uint8Array) => stdout.push(Buffer.from(b).toString()),
      writeErr: () => {},
    },
  };
}

describe("the protocol: only a different major release is a break", () => {
  it("lets 0.10.2 and 0.10.3 command each other, and names the break for another major", () => {
    expect(protocolBreak(OLD, NEW)).toBeNull();
    expect(protocolBreak(NEW, OLD)).toBeNull();
    expect(protocolBreak("0.7.3 (f00725f 2026-12-08)", NEW)).toBeNull();
    expect(protocolBreak("1.0.0 (abc1234 2027-01-01)", NEW)).toContain(
      "protocol break",
    );
    expect(protocolBreak("garbage", NEW)).toContain("not a release");
    expect(compareRelease(OLD, NEW)).toBe(-1);
    expect(compareRelease("0.10.10", "0.10.9")).toBe(1);
    // One build named with more letters on one machine (`68c1eb7` and `68c1eb7b`).
    expect(sameBuild(NEW, "0.10.3 (68c1eb7b 2026-12-18)")).toBe(true);
    expect(sameBuild(NEW, "0.10.3 (1234567 2026-12-18)")).toBe(false);
  });
});

describe("fleets of different releases read and command each other", () => {
  it("lists a 0.10.2 machine as commanded and degraded for being behind, not dropped", async () => {
    const c = fakeCore([{ name: "mac", version: OLD }]);
    const cap = capture();
    const code = await runFleetCommand(["ls", "--json"], {
      ...cap.opts,
      connect: c.connect,
      version: NEW,
      fleetHome: tempDir("home-"),
    });
    expect(code).toBe(0);
    const listing = JSON.parse(cap.out[0] as string);
    const mac = listing.fleets.find((f: { name: string }) => f.name === "mac");
    expect(mac).toMatchObject({
      version: OLD,
      compatible: true,
      differs: true,
    });
    expect(mac.degraded).toBe(
      "runs fleetctl 0.10.2, behind the fleet's 0.10.3: its upgrade has not finished",
    );
    expect(listing.unreachable).toEqual([]);
  });

  it("runs a command on a 0.10.2 fleet from 0.10.3 (`--fleet`)", async () => {
    const c = fakeCore([{ name: "mac", version: OLD, stdout: "ok\n" }]);
    const cap = capture();
    const code = await runInFleet("mac", ["status"], {
      ...cap.opts,
      connect: c.connect,
      version: NEW,
    });
    expect(cap.err).toEqual([]);
    expect(code).toBe(0);
    expect(c.execs.some((e) => e.argv[1] === "status")).toBe(true);
    expect(cap.stdout.join("")).toBe("ok\n");
  });

  it("the pages' reads answer from a 0.10.2 fleet (hcRemote)", async () => {
    const c = fakeCore([{ name: "fc-arch", version: OLD, stdout: "[]" }]);
    const remote = hcRemote({ connect: c.connect, version: NEW });
    try {
      const r = await remote.run("fc-arch", ["spacedock", "ls", "--json"]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(r.stdout).toBe("[]");
    } finally {
      remote.close();
    }
  });

  it("a connected machine whose fleetctl does not answer is degraded, not offline; a disconnected one is offline", async () => {
    const c = fakeCore([
      { name: "rog", version: null },
      { name: "asleep", version: NEW, state: "unreachable" },
    ]);
    const cap = capture();
    await runFleetCommand(["ls", "--json"], {
      ...cap.opts,
      connect: c.connect,
      version: NEW,
      fleetHome: tempDir("home-"),
    });
    const listing = JSON.parse(cap.out[0] as string);
    const rog = listing.unreachable.find(
      (u: { name: string }) => u.name === "rog",
    );
    const asleep = listing.unreachable.find(
      (u: { name: string }) => u.name === "asleep",
    );
    expect(rog.degraded).toContain(
      "its machine is connected but its fleetctl did not answer",
    );
    expect(asleep.degraded).toBeUndefined();
  });

  it("says why from the last fleet-wide upgrade: its upgrade failed, with the reason", async () => {
    const home = tempDir("home-");
    writeUpgradeRecord(home, {
      members: {
        mac: {
          state: "failed",
          build: NEW,
          by: "pc",
          reason:
            "the upgrade step exited 5; it still runs 0.10.2: bun install failed",
          at: "2026-12-18T12:00:00.000Z",
        },
      },
    });
    const c = fakeCore([{ name: "mac", version: OLD }]);
    const cap = capture();
    await runFleetCommand(["ls"], {
      ...cap.opts,
      connect: c.connect,
      version: NEW,
      fleetHome: home,
    });
    expect(cap.out.join("\n")).toContain(
      "DEGRADED: runs fleetctl 0.10.2, behind the fleet's 0.10.3: its upgrade failed (the upgrade step exited 5; it still runs 0.10.2: bun install failed)",
    );
  });
});

describe("one machine's upgrade upgrades every other machine", () => {
  it("a follower spreads only to the machines it hosts (the containers on its loopback)", () => {
    const machines = [
      { name: "pc", target: "prince@pc", state: "connected" },
      {
        name: "fc-arch",
        target: "ssh://fleet@127.0.0.1:2221",
        state: "connected",
      },
      { name: "sandbox", target: "x@y", state: "connected", temporary: true },
    ];
    expect(spreadTargets(machines, false).map((t) => t.name)).toEqual([
      "pc",
      "fc-arch",
    ]);
    expect(spreadTargets(machines, true).map((t) => t.name)).toEqual([
      "fc-arch",
    ]);
  });

  it("upgrades each machine at once, records upgraded, already, failed and skipped, and sends the record on", async () => {
    const home = tempDir("home-");
    const c = fakeCore([
      {
        name: "mac",
        version: OLD,
        os: "macOS",
        dock: "/srv/owner/Code/GitHub/FleetCommand",
        follow: { becomes: NEW, code: 0, output: "fleetctl: upgraded" },
      },
      { name: "rog", version: "0.10.3 (68c1eb7b 2026-12-18)", os: "Windows" },
      {
        name: "fc-arch",
        target: "ssh://fleet@127.0.0.1:2221",
        version: OLD,
        os: "Linux",
        follow: {
          becomes: OLD,
          code: 1,
          output: "fleet-install: FAILED (exit 1)\nbun install failed",
        },
      },
      { name: "asleep", version: OLD, state: "unreachable" },
    ]);
    const record = await spreadUpgrade({
      client: c.client,
      build: NEW,
      here: "pc",
      hostedOnly: false,
      fleetHome: home,
      now: () => new Date("2026-12-18T12:00:00.000Z"),
    });
    expect(record.members.mac).toMatchObject({
      state: "upgraded",
      version: NEW,
    });
    expect(record.members.rog?.state).toBe("already");
    expect(record.members["fc-arch"]?.state).toBe("failed");
    expect(record.members["fc-arch"]?.reason).toContain(
      "the upgrade step exited 1; it still runs 0.10.2",
    );
    expect(record.members["fc-arch"]?.reason).toContain("bun install failed");
    expect(record.members.asleep).toMatchObject({
      state: "skipped",
      reason: "its machine is unreachable",
    });
    // The record is on disk for this machine's pages ...
    expect(readUpgradeRecord(home).members["fc-arch"]?.state).toBe("failed");
    // ... the Mac built the commit in its clean copy, never in its checkout ...
    const macFollow = c.execs.find(
      (e) => e.on === "mac" && e.argv[0] === "zsh",
    );
    expect(macFollow?.argv[2]).toContain(
      "git worktree add --quiet --detach '/srv/owner/Code/GitHub/FleetCommand/.fleet/upgrade' '68c1eb7'",
    );
    // ... the machine already on the build was not touched, and the upgraded one got the record.
    expect(
      c.execs.some((e) => e.on === "rog" && e.argv[0] === "powershell"),
    ).toBe(false);
    const sent = c.execs.find(
      (e) =>
        e.on === "mac" &&
        e.argv[1] === "fleet" &&
        e.argv[2] === "upgrade-record",
    );
    expect(JSON.parse(sent?.input ?? "{}").members["fc-arch"].state).toBe(
      "failed",
    );
  });

  it("starts the spread after an upgrade, as a follower only to the machines it hosts, and never for a throwaway install", () => {
    const started: string[][] = [];
    const spawnIt = (argv: string[]) => {
      started.push(argv);
    };
    const fleetHome = tempDir("home-");
    expect(
      startSpread({
        program: "/bin/fleetctl",
        env: {},
        throwaway: () => undefined,
        fleetHome,
        spawnIt,
        isContainer: () => false,
      }),
    ).toContain("upgrading every other machine");
    startSpread({
      program: "/bin/fleetctl",
      env: { [FOLLOW_ENV]: "1" },
      throwaway: () => undefined,
      fleetHome,
      spawnIt,
      isContainer: () => false,
    });
    expect(started).toEqual([
      ["/bin/fleetctl", "fleet", "upgrade-all"],
      ["/bin/fleetctl", "fleet", "upgrade-all", "--hosted"],
    ]);
    expect(
      startSpread({
        program: "x",
        env: {},
        throwaway: () => "a test fleet home",
        fleetHome,
        spawnIt,
        isContainer: () => false,
      }),
    ).toContain("not upgraded (a test fleet home)");
    expect(
      startSpread({
        program: "x",
        env: { FLEETCTL_NO_SPREAD: "1" },
        throwaway: () => undefined,
        fleetHome,
        spawnIt,
        isContainer: () => false,
      }),
    ).toContain("FLEETCTL_NO_SPREAD=1");
    // A container follows its host's main on its own and never spreads.
    expect(
      startSpread({
        program: "x",
        env: {},
        throwaway: () => undefined,
        fleetHome,
        spawnIt,
        isContainer: () => true,
      }),
    ).toContain("container kept by fleet-install");
    expect(started.length).toBe(2);
  });

  it("`fleetctl upgrade` starts the spread once the new build is in place", () => {
    const platform = process.platform as Platform;
    const dist = tempDir("dist-");
    for (const cat of ["layouts", "mods", "themes"])
      cpSync(join(root, cat), join(dist, cat), { recursive: true });
    const exe = join(dist, `fleetctl-new${platform === "win32" ? ".exe" : ""}`);
    writeFileSync(exe, "new build");
    const bin = tempDir("bin-");
    const old = join(bin, platform === "win32" ? "fleetctl.exe" : "fleetctl");
    writeFileSync(old, "old build");
    if (platform !== "win32") {
      chmodSync(exe, 0o755);
      chmodSync(old, 0o755);
    }
    const home = tempDir("herdr-home-");
    const mod = join(home, "mods", "fleet-view");
    cpSync(join(root, "mods", "fleet-view"), mod, { recursive: true });
    writeFileSync(
      join(mod, FLEETCTL_FILE),
      JSON.stringify({ command: old, args: [] }),
    );
    const fleetHome = tempDir("fleet-home-");
    const spread: string[] = [];
    const out: string[] = [];
    const code = runUpgradeCommand(["--home", home], {
      fleetHome,
      windowsPath: {
        read: () => ({ user: bin, machine: "" }),
        addToUser: () => {},
      },
      out: (l) => out.push(l),
      err: () => {},
      execPath: exe,
      srcDir: "/$bunfs/root",
      env: { FLEET_HOME: fleetHome, PATH: bin, PATHEXT: ".EXE;.CMD" },
      throwaway: () => undefined,
      herdrApp: () => "herdr-app",
      check: () => ({ code: 0, lines: ["check passed"] }),
      ask: () => false,
      version: () => NEW,
      spread: (program) => {
        spread.push(program);
        return "spread started";
      },
    });
    expect(code).toBe(0);
    expect(readFileSync(old, "utf8")).toBe("new build");
    expect(spread).toEqual([old]);
    expect(out.at(-1)).toBe("spread started");
  });
});

describe("the follower step never touches a checkout with the owner's work", () => {
  const sh = spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" });
  const hasSh = sh.status === 0 && sh.stdout.trim() === "ok";
  const git = (cwd: string, ...a: string[]) => {
    const r = spawnSync("git", a, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const slash = (p: string) => p.replace(/\\/g, "/");

  /** An origin with main at A then B; the owner's checkout on his branch with uncommitted work, main still at A. */
  function setup() {
    const dir = tempDir("git-");
    const origin = join(dir, "origin.git");
    const seed = join(dir, "seed");
    mkdirSync(seed);
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(seed, "init", "-q", "-b", "main");
    git(seed, "config", "user.email", "t@example.com");
    git(seed, "config", "user.name", "t");
    writeFileSync(join(seed, "a.txt"), "A\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "A");
    git(seed, "remote", "add", "origin", origin);
    git(seed, "push", "-q", "origin", "main");
    const checkout = join(dir, "FleetCommand");
    git(dir, "clone", "-q", origin, checkout);
    const a = git(checkout, "rev-parse", "HEAD");
    git(checkout, "checkout", "-q", "-b", "feat/kali-desktop");
    writeFileSync(join(checkout, "a.txt"), "the owner's uncommitted work\n");
    writeFileSync(join(checkout, "untracked.txt"), "his new file\n");
    writeFileSync(join(seed, "b.txt"), "B\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "B");
    git(seed, "push", "-q", "origin", "main");
    const b = git(seed, "rev-parse", "--short", "HEAD");
    // A commit only on a branch: a test build, never spread.
    git(seed, "checkout", "-q", "-b", "test-build");
    writeFileSync(join(seed, "c.txt"), "C\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "C");
    git(seed, "push", "-q", "origin", "test-build");
    const c = git(seed, "rev-parse", "--short", "HEAD");
    // `bun` here records where it ran and whether it ran as a follower.
    const home = join(dir, "home");
    mkdirSync(join(home, ".bun", "bin"), { recursive: true });
    const log = join(dir, "bun.log");
    const bun = join(home, ".bun", "bin", "bun");
    writeFileSync(
      bun,
      `#!/bin/sh\nprintf '%s|%s|%s\\n' "$PWD" "\${${FOLLOW_ENV}:-}" "$*" >> '${slash(log)}'\n`,
    );
    chmodSync(bun, 0o755);
    return { checkout, a, b, c, home, log };
  }
  const runStep = (home: string, checkout: string, commit: string) =>
    spawnSync("sh", ["-c", posixFollowScript(slash(checkout), commit)], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: process.env.PATH ?? "" },
    });

  it.skipIf(!hasSh)(
    "builds the commit in .fleet/upgrade, sets refs/fleet/main to it, and leaves the owner's branch, main and files as they were",
    () => {
      const s = setup();
      const r = runStep(s.home, s.checkout, s.b);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      // His checkout: same branch, same uncommitted change, same untracked file.
      expect(git(s.checkout, "symbolic-ref", "--short", "HEAD")).toBe(
        "feat/kali-desktop",
      );
      expect(readFileSync(join(s.checkout, "a.txt"), "utf8")).toBe(
        "the owner's uncommitted work\n",
      );
      expect(existsSync(join(s.checkout, "untracked.txt"))).toBe(true);
      expect(git(s.checkout, "status", "--porcelain")).toContain("a.txt");
      // The clean copy is at the build, and refs/fleet/main (what the containers install) is set to it; no local
      // branch moved (T216).
      const wt = join(s.checkout, ".fleet", "upgrade");
      expect(git(wt, "rev-parse", "--short", "HEAD")).toBe(s.b);
      expect(git(s.checkout, "rev-parse", "--short", "refs/fleet/main")).toBe(
        s.b,
      );
      expect(git(s.checkout, "rev-parse", "main")).toBe(s.a);
      // bun ran in the clean copy, as a follower.
      const lines = readFileSync(s.log, "utf8").trim().split("\n");
      expect(lines.length).toBe(2);
      for (const l of lines) expect(slash(l)).toContain(".fleet/upgrade|");
      expect(lines[0]).toEndWith("|install --silent");
      expect(lines[1]).toEndWith("|1|run upgrade");
      expect(existsSync(join(s.checkout, ".fleet", "upgrade.lock"))).toBe(
        false,
      );
    },
  );

  it.skipIf(!hasSh)(
    "refuses a test build that is not on origin's main, and builds nothing",
    () => {
      const s = setup();
      const r = runStep(s.home, s.checkout, s.c);
      expect(r.status).toBe(3);
      expect(r.stderr).toContain(
        "is not on origin's main, so it is not spread",
      );
      expect(existsSync(s.log)).toBe(false);
      expect(git(s.checkout, "rev-parse", "main")).toBe(s.a);
    },
  );

  it("the Windows step builds in the clean copy too, with the follower set", () => {
    const ps = windowsFollowScript("W:\\Code\\Github\\FleetCommand", "68c1eb7");
    expect(ps).toContain("git worktree add --quiet --detach $wt '68c1eb7'");
    expect(ps).toContain("$wt = Join-Path $d '.fleet\\upgrade'");
    expect(ps).toContain(`$env:${FOLLOW_ENV} = '1'`);
    expect(ps.indexOf("Set-Location -LiteralPath $wt")).toBeLessThan(
      ps.indexOf("bun run upgrade"),
    );
    expect(followArgv("Windows", "W:\\x", "68c1eb7")[0]).toBe("powershell");
    expect(followArgv("macOS", "/x", "68c1eb7")[0]).toBe("zsh");
  });
});

describe("FleetView shows a degraded member on Machines, Map, Dashboard and Topology, never offline", () => {
  const dir = join(root, "mods", "fleet-view");
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  const load = (f: string): Promise<any> =>
    import(pathToFileURL(join(dir, f)).href);
  const WHY =
    "runs fleetctl 0.10.2, behind the fleet's 0.10.3: its upgrade failed (bun install failed)";
  const answer = {
    fleets: {
      fleets: [
        {
          name: "local",
          local: true,
          version: NEW,
          reachable: true,
          compatible: true,
        },
        {
          name: "macstudios-mac-studio",
          version: OLD,
          reachable: true,
          compatible: true,
          differs: true,
          degraded: WHY,
        },
        {
          name: "fc-arch",
          version: OLD,
          reachable: true,
          compatible: true,
          via: "macstudios-mac-studio",
          hosted: true,
          degraded: WHY,
        },
      ],
      unreachable: [
        {
          name: "rog",
          reason: "fleetctl exited 127",
          degraded:
            "its machine is connected but its fleetctl did not answer: fleetctl exited 127",
        },
        {
          name: "fc-gone",
          reason: "sector is unreachable",
          via: "macstudios-mac-studio",
          hosted: true,
        },
      ],
    },
  };

  it("lists the degraded members as fleets, and only the truly unreachable as unreachable", async () => {
    const lib = await load("lib.js");
    const { fleets, unreachable } = lib.parseFleetListing(
      answer.fleets,
      "prince-desktop",
    );
    expect(fleets.map((f: { name: string }) => f.name)).toContain(
      "macstudios-mac-studio",
    );
    expect(fleets.map((f: { name: string }) => f.name)).toContain("fc-arch");
    expect(
      fleets.find((f: { name: string }) => f.name === "fc-arch").degraded,
    ).toBe(WHY);
    expect(unreachable.map((u: { name: string }) => u.name)).toEqual([
      "fc-gone",
    ]);
  });

  it("Machines and Dashboard: Degraded with the reason, counted online, never Offline", async () => {
    const lib = await load("lib.js");
    expect(lib.fleetDegraded("macstudios-mac-studio", answer)).toBe(WHY);
    expect(lib.fleetDegraded("rog", answer)).toContain("did not answer");
    expect(lib.fleetDegraded("fc-gone", answer)).toBeNull();
    // A degraded machine whose stats probe failed is Degraded, not Offline.
    const rows = lib.relayedMachines(answer.fleets, []);
    const arch = rows.find((r: { name: string }) => r.name === "fc-arch");
    expect(arch.state).toBe("connected");
    expect(arch.desc).toContain(`Degraded: ${WHY}`);
    const gone = rows.find((r: { name: string }) => r.name === "fc-gone");
    expect(gone.state).toBe("unreachable");
    expect(
      lib.degradedFleets(answer).map((d: { name: string }) => d.name),
    ).toEqual(["macstudios-mac-studio", "rog", "fc-arch"]);
  });

  it("Topology: the member's row says Degraded with why, in amber, not 'not reachable'", async () => {
    const topo = await load("topologyview.js");
    const rows = topo.topologyRows([
      {
        name: "rog",
        reachable: false,
        reason: "fleetctl exited 127",
        degraded: "its machine is connected but its fleetctl did not answer",
        spacedocks: [],
        counts: {},
      },
      {
        name: "fc-gone",
        reachable: false,
        reason: "sector is unreachable",
        spacedocks: [],
        counts: {},
      },
    ]);
    const rog = rows.find((r: { key: string }) => r.key === "f:rog");
    expect(rog.note).toBe(
      "Degraded: its machine is connected but its fleetctl did not answer",
    );
    expect(rog.ok).toBe(true);
    const gone = rows.find((r: { key: string }) => r.key === "f:fc-gone");
    expect(gone.note).toBe("not reachable: sector is unreachable");
  });
});
