// Task P8.SS1.SH1.T59: `fleetctl wait` and `fleetctl sync`. The other Sector is a fake herdr-core
// (no ssh, no real core) whose exec answers for that Sector's fleetctl; for sync, its checkout is a
// throwaway git repository fetched by folder instead of over ssh. Every repository and fleet home
// lives in a temporary folder. The same command in PowerShell and zsh: bun test test/wait-sync.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  onBranchGuard,
  onThisMachine,
  remoteShell,
  runSyncCommand,
  SYNC_REF,
  sshFetchUrl,
} from "../src/fleet-sync.ts";
import {
  changeLine,
  diffSnapshots,
  runWaitCommand,
  type SectorSnapshot,
  snapshotDock,
  TIMEOUT_EXIT,
} from "../src/fleet-wait.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { appendEvent } from "../src/ledger.ts";
import { emptyPlan } from "../src/plan-command.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import { serializePlan } from "../src/plan-store.ts";
import { folderSide } from "../src/private-share.ts";
import { sectorSshHost } from "../src/sector.ts";
import { PATH_REFRESH } from "../src/windows-path.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wait-sync-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "fleet-home");

const gitEnv = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
let n = 0;
function commit(dir: string, msg: string): string {
  writeFileSync(join(dir, `f${n++}.txt`), msg);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", msg);
  return git(dir, "rev-parse", "HEAD");
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
  };
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const reply = (stdout: string, code = 0, stderr = "") => ({
  code,
  signal: null,
  ms: 1,
  stdout: b64(stdout),
  stderr: b64(stderr),
  timed_out: false,
  truncated: false,
});

/** A fake core: its Sectors and what each exec answers. */
function fakeCore(
  sectors: { name: string; target?: string; state?: string }[],
  exec: (on: string, argv: string[]) => ReturnType<typeof reply>,
) {
  const execs: { on: string; argv: string[] }[] = [];
  const transport: HcTransport = {
    request: async (method, params) => {
      const p = params as Record<string, unknown>;
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: sectors.map((s) => ({
            host: s.name,
            id: s.name,
            name: s.name,
            state: s.state ?? "connected",
            target: s.target ?? s.name,
          })),
        };
      if (method === "machine.exec") {
        const argv = p.argv as string[];
        execs.push({ on: p.on as string, argv });
        return exec(p.on as string, argv);
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, q) => transport.request(m, q ?? {}),
    close: () => {},
  };
  return { execs, connect: async () => session };
}

const snap = (
  sector: string,
  over: Partial<SectorSnapshot["docks"][number]> = {},
): SectorSnapshot => ({
  sector,
  docks: [
    {
      name: "FC",
      reports: {
        "P1.T1": {
          state: "working",
          line: "on it",
          at: "2026-11-28T10:00:00Z",
        },
      },
      states: { "P1.T1": "doing" },
      unmerged: 1,
      ...over,
    },
  ],
});

describe("wait: what counts as a change", () => {
  test("a new report, a state change and an unmerged-count change each show", () => {
    const before = snap("pc");
    const after = snap("pc", {
      reports: {
        "P1.T1": {
          state: "done",
          line: "shipped it",
          at: "2026-11-28T11:00:00Z",
        },
        "P1.T2": {
          state: "blocked",
          line: "stuck",
          at: "2026-11-28T11:01:00Z",
        },
      },
      states: { "P1.T1": "review", "P1.T3": "todo" },
      unmerged: 2,
    });
    const lines = diffSnapshots(before, after).map(changeLine);
    expect(lines).toEqual([
      "pc/FC P1.T1: reported done: shipped it",
      "pc/FC P1.T2: reported blocked: stuck",
      "pc/FC P1.T1: state doing -> review",
      "pc/FC P1.T3: state (new) -> todo",
      "pc/FC: unmerged branches 1 -> 2",
    ]);
  });

  test("the same snapshot twice is no change; an unknown unmerged count is not a change", () => {
    expect(diffSnapshots(snap("pc"), snap("pc"))).toEqual([]);
    expect(diffSnapshots(snap("pc"), snap("pc", { unmerged: null }))).toEqual(
      [],
    );
  });

  test("a spacedock that appears or goes is named", () => {
    const lines = diffSnapshots(snap("pc"), { sector: "pc", docks: [] }).map(
      changeLine,
    );
    expect(lines).toEqual(["pc/FC: spacedock gone"]);
    expect(
      diffSnapshots({ sector: "pc", docks: [] }, snap("pc")).map(changeLine),
    ).toEqual(["pc/FC: spacedock added"]);
  });
});

describe("wait: reading a spacedock", () => {
  test("Commander reports, plan states and unmerged berth branches come from the repo", async () => {
    const dir = join(base, "dock");
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, "first");
    commission(dir, { fleetHome });
    writeFileSync(
      join(dir, ".fleet", "ledger", "plan.json"),
      JSON.stringify({
        title: "t",
        project: "p",
        labels: {
          epic: "Planet",
          feature: "Space Station",
          sprint: "Ship",
          task: "Task",
          item: "Target",
        },
        items: [
          {
            id: "P1",
            level: "epic",
            parent: null,
            title: "P",
            status: "doing",
            desc: "",
          },
          {
            id: "P1.SS1",
            level: "feature",
            parent: "P1",
            title: "S",
            status: "doing",
            desc: "",
          },
          {
            id: "P1.SS1.SH1",
            level: "sprint",
            parent: "P1.SS1",
            title: "Sh",
            status: "doing",
            desc: "",
          },
          {
            id: "P1.SS1.SH1.T1",
            level: "task",
            parent: "P1.SS1.SH1",
            title: "t1",
            status: "doing",
            desc: "",
            ref: 1,
            after: [],
            priority: "normal",
          },
        ],
      }),
    );
    await appendEvent(
      dir,
      {
        kind: "ship.report",
        actor: "cmd-P1.SS1.SH1.T1",
        data: { state: "working", line: "go" },
      },
      { mirrorDir: null },
    );
    await appendEvent(
      dir,
      {
        kind: "ship.report",
        actor: "first-mate",
        data: { state: "done", line: "not a commander" },
      },
      { mirrorDir: null },
    );
    git(dir, "branch", "fleet/cmd/P1.SS1.SH1.T1");
    git(dir, "branch", "fleet/cmd/P1.SS1.SH1.T2");
    git(dir, "checkout", "-q", "fleet/cmd/P1.SS1.SH1.T1");
    commit(dir, "berth work");
    git(dir, "checkout", "-q", "main");

    const s = snapshotDock("dock", dir);
    expect(Object.keys(s.reports)).toEqual(["P1.SS1.SH1.T1"]);
    expect(s.reports["P1.SS1.SH1.T1"]?.line).toBe("go");
    expect(s.states).toEqual({ "P1.SS1.SH1.T1": "doing" });
    expect(s.unmerged).toBe(1);
  });
});

describe("fleetctl wait", () => {
  test("blocks until this machine changes, prints the change and exits 0", async () => {
    let looks = 0;
    const c = capture();
    const code = await runWaitCommand([], {
      ...c.o,
      intervalMs: 5,
      here: () => (++looks < 3 ? snap("pc") : snap("pc", { unmerged: 0 })),
    });
    expect(code).toBe(0);
    expect(looks).toBe(3);
    expect(c.out).toEqual(["pc/FC: unmerged branches 1 -> 0"]);
  });

  test("--timeout with nothing changed says so and exits 124", async () => {
    const c = capture();
    const code = await runWaitCommand(
      ["--timeout", "0.05", "--interval", "0.01"],
      {
        ...c.o,
        here: () => snap("pc"),
      },
    );
    expect(code).toBe(TIMEOUT_EXIT);
    expect(c.out).toEqual(["no change in 0.05 s"]);
  });

  test("--json prints the changes as one object", async () => {
    let looks = 0;
    const c = capture();
    const code = await runWaitCommand(["--json"], {
      ...c.o,
      intervalMs: 5,
      here: () =>
        ++looks < 2
          ? snap("pc")
          : snap("pc", { states: { "P1.T1": "review" } }),
    });
    expect(code).toBe(0);
    expect(JSON.parse(c.out[0] as string)).toEqual({
      timed_out: false,
      changes: [
        {
          sector: "pc",
          dock: "FC",
          kind: "state",
          task: "P1.T1",
          from: "doing",
          to: "review",
        },
      ],
    });
  });

  test("--snapshot prints this machine's look for another Sector to read", async () => {
    const c = capture();
    expect(
      await runWaitCommand(["--snapshot"], { ...c.o, here: () => snap("pc") }),
    ).toBe(0);
    expect(JSON.parse(c.out[0] as string)).toEqual(snap("pc"));
  });

  test("--sector all reads each other Sector through its own fleetctl and reports its change", async () => {
    let macLooks = 0;
    const core = fakeCore(
      [{ name: "mac" }, { name: "old-box" }],
      (on, argv) => {
        if (on === "old-box") return reply("", 1, "unknown command wait");
        expect(argv).toEqual(["fleetctl", "wait", "--snapshot"]);
        macLooks++;
        const s =
          macLooks < 3
            ? snap("whatever-it-calls-itself")
            : snap("whatever-it-calls-itself", {
                reports: {
                  "P1.T1": {
                    state: "done",
                    line: "merged-ready",
                    at: "2026-11-28T12:00:00Z",
                  },
                },
              });
        return reply(JSON.stringify(s));
      },
    );
    const c = capture();
    const code = await runWaitCommand(["--sector", "all"], {
      ...c.o,
      connect: core.connect,
      env: {},
      intervalMs: 5,
      here: () => snap("pc"),
    });
    expect(code).toBe(0);
    expect(c.out).toEqual(["mac/FC P1.T1: reported done: merged-ready"]);
    // An unreachable Sector is said once, not every look.
    expect(c.err.filter((l) => l.includes("old-box"))).toHaveLength(1);
  });

  test("--sector <name> refuses a Sector the core does not know", async () => {
    const core = fakeCore([{ name: "mac" }], () => reply("{}"));
    const c = capture();
    const code = await runWaitCommand(["--sector", "nope"], {
      ...c.o,
      connect: core.connect,
      here: () => snap("pc"),
    });
    expect(code).toBe(1);
    expect(c.err.join("\n")).toContain("no sector named nope");
  });

  test("a bad option prints the usage", async () => {
    const c = capture();
    expect(await runWaitCommand(["--timeout", "-1"], c.o)).toBe(1);
    expect(c.err.join("\n")).toContain("Usage: fleetctl wait");
  });
});

describe("sync: helpers", () => {
  test("the ssh host of a Sector is its ssh config Host when there is one, else its target", () => {
    const config = join(base, "ssh-config");
    writeFileSync(
      config,
      [
        "Host macstudios-mac-studio",
        "  HostName 10.0.0.214",
        "  User macstudio",
        "  HostKeyAlias MacStudios-Mac-Studio.local",
        "  BatchMode yes",
        "Host *",
        "  ServerAliveInterval 15",
        "",
      ].join("\n"),
    );
    const mac = {
      name: "macstudios-mac-studio",
      target: "macstudio@MacStudios-Mac-Studio.local",
    };
    expect(sectorSshHost(mac, config)).toBe("macstudios-mac-studio");
    expect(
      sectorSshHost({ ...mac, name: "MacStudios-Mac-Studio" }, config),
    ).toBe("MacStudios-Mac-Studio");
    expect(
      sectorSshHost({ name: "linux", target: "me@linux.lan" }, config),
    ).toBe("me@linux.lan");
    expect(sectorSshHost(mac, join(base, "no-such-config"))).toBe(mac.target);
  });

  test("the ssh address of a checkout", () => {
    expect(sshFetchUrl("mac", "/srv/code/FleetCommand")).toBe(
      "mac:/srv/code/FleetCommand",
    );
    expect(sshFetchUrl("mac", "~/FleetCommand")).toBe("mac:FleetCommand");
    expect(sshFetchUrl("pc", "W:\\Code\\FleetCommand")).toBe(
      "pc:W:/Code/FleetCommand",
    );
  });

  test("remote steps run in the Sector's own shell and stop at the first failure", () => {
    const mac = remoteShell("macOS", "~/FC", ["a", "b"]);
    expect(mac.slice(0, 2)).toEqual(["zsh", "-lc"]);
    expect(mac[2]).toContain(`cd "$HOME"/'FC' && a && b`);
    const win = remoteShell("Windows", "W:\\FC", ["a"]);
    // Bug B41: Windows PowerShell (every Windows has it), the registry PATH loaded first.
    expect(win[0]).toBe("powershell");
    expect(win.at(-1)).toContain(PATH_REFRESH);
    expect(win.at(-1)).toContain(
      "Set-Location -LiteralPath 'W:\\FC' -ErrorAction Stop; a; if (-not $?)",
    );
    expect(onBranchGuard("macOS", "main")).toContain("= 'main'");
  });
});

interface Machines {
  origin: string;
  here: string;
  other: string;
}

/** origin (bare), this machine's checkout and the other Sector's, all at one first commit. */
function machines(
  name: string,
  pkg: object | null = {
    name: "fleetctl",
    scripts: { upgrade: "bun scripts/upgrade.ts" },
  },
): Machines {
  const root = join(base, name);
  mkdirSync(root);
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(root, "seed");
  git(root, "clone", "-q", origin, seed);
  git(seed, "checkout", "-q", "-b", "main");
  if (pkg !== null)
    writeFileSync(join(seed, "package.json"), JSON.stringify(pkg));
  commit(seed, "first");
  git(seed, "push", "-q", "origin", "main");
  const here = join(root, "FleetCommand");
  const other = join(root, "other");
  git(root, "clone", "-q", origin, here);
  git(root, "clone", "-q", origin, other);
  return { origin, here, other };
}

/** A fake core whose one Sector, `mac`, has its checkout at `other`; records the remote steps. */
function macCore(
  m: Machines,
  o: {
    failUpgrade?: boolean;
    failPull?: boolean;
    more?: { name: string; target?: string; state?: string }[];
  } = {},
) {
  const sectors = [{ name: "mac", target: "mac-host" }, ...(o.more ?? [])];
  return fakeCore(sectors, (_on, argv) => {
    if (argv[1] === "sector")
      return reply(JSON.stringify({ name: "mac", host: "m", os: "macOS" }));
    if (argv[1] === "spacedock")
      return reply(JSON.stringify([{ name: "FleetCommand", path: m.other }]));
    const script = argv[2] ?? "";
    if (script.includes("git pull")) {
      if (o.failPull) return reply("", 3, "not on main");
      // Stand in for the Mac's own pull: bring the other checkout up to origin.
      git(m.other, "pull", "-q", "--ff-only", "origin", "main");
      return reply("");
    }
    if (script.includes("bun run upgrade"))
      return o.failUpgrade ? reply("", 1, "build failed") : reply("upgraded");
    return reply("", 1, `unexpected ${argv.join(" ")}`);
  });
}

function syncOpts(
  m: Machines,
  core: ReturnType<typeof fakeCore>,
  upgrades: string[],
) {
  const fetched: string[] = [];
  return {
    fetched,
    opts: {
      cwd: m.here,
      fleetHome,
      env: {},
      connect: core.connect,
      sshConfig: join(base, "no-such-config"),
      fetchUrl: (target: string, path: string) => {
        fetched.push(target);
        return path;
      },
      upgradeHere: (root: string) => {
        upgrades.push(root);
        return { code: 0, output: "ok" };
      },
    },
  };
}

const head = (dir: string, ref = "main") => git(dir, "rev-parse", ref);

describe("fleetctl sync", () => {
  test("takes the other Sector's merge: fast-forwards here, pushes origin, upgrades both", async () => {
    const m = machines("take");
    const theirs = commit(m.other, "merged on the mac");
    const core = macCore(m);
    const upgrades: string[] = [];
    const s = syncOpts(m, core, upgrades);
    const c = capture();
    const code = await runSyncCommand([], { ...c.o, ...s.opts });
    expect(c.err).toEqual([]);
    expect(code).toBe(0);
    expect(s.fetched).toEqual(["mac-host"]);
    expect(head(m.here)).toBe(theirs);
    expect(head(m.origin)).toBe(theirs);
    expect(upgrades).toHaveLength(1);
    const steps = core.execs.map((e) => e.argv.join(" "));
    expect(steps.some((x) => x.includes("bun run upgrade"))).toBe(true);
    // The other Sector was already at the goal, so its main is not pulled.
    expect(steps.some((x) => x.includes("git pull"))).toBe(false);
    expect(c.out.at(-1)).toBe(`in sync at ${theirs.slice(0, 7)}`);
    // The fetched copy of their main is not left behind.
    expect(
      spawnSync("git", ["rev-parse", "--verify", "--quiet", SYNC_REF], {
        cwd: m.here,
      }).status,
    ).not.toBe(0);
  });

  // Task P30.SS1.SH1.T78. sshFetchUrl refuses such an address, so the `--` before it is a second guard: with it git
  // takes the address for an address (and refuses it); without it git reads an option and fetches from the next word.
  test("an address that looks like an option is given to git as an address, after --", async () => {
    const m = machines("option-address");
    const s = syncOpts(m, macCore(m), []);
    const c = capture();
    const code = await runSyncCommand([], {
      ...c.o,
      ...s.opts,
      fetchUrl: () => "--upload-pack=made-up",
    });
    expect(code).toBe(1);
    const said = c.err.join("\n");
    expect(said).toContain("'--upload-pack=made-up'");
    expect(said).not.toContain("'+refs/heads/main");
  });

  test("this machine ahead: pushes origin and fast-forwards the other Sector from it", async () => {
    const m = machines("ahead");
    const mine = commit(m.here, "merged on the pc");
    const core = macCore(m);
    const upgrades: string[] = [];
    const s = syncOpts(m, core, upgrades);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(0);
    expect(head(m.origin)).toBe(mine);
    expect(head(m.other)).toBe(mine);
    expect(c.out).toContain(`mac main: fast-forwarded to ${mine.slice(0, 7)}`);
  });

  for (const [what, pkg] of [
    ["no package.json", null],
    ["a package.json with no upgrade script", { name: "gambit" }],
    [
      "an upgrade script of its own",
      { name: "gambit", scripts: { upgrade: "echo not fleetctl's" } },
    ],
  ] as const)
    test(`a project that is not fleetctl's source (${what}) is synced with no upgrade on either machine (P10.SS1.SH1.T90)`, async () => {
      const m = machines(`other-project-${what.replace(/[^a-z]+/g, "-")}`, pkg);
      const theirs = commit(m.other, "merged on the mac");
      const core = macCore(m);
      const upgrades: string[] = [];
      const s = syncOpts(m, core, upgrades);
      const c = capture();
      expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(0);
      expect(c.err).toEqual([]);
      expect(head(m.here)).toBe(theirs);
      expect(head(m.origin)).toBe(theirs);
      expect(upgrades).toEqual([]);
      expect(core.execs.some((e) => e.argv.join(" ").includes("upgrade"))).toBe(
        false,
      );
      expect(c.out.slice(1).join("\n")).not.toContain("upgrade");
      expect(c.out.at(-1)).toBe(`in sync at ${theirs.slice(0, 7)}`);
    });

  test("stops on a non-fast-forward and changes nothing", async () => {
    const m = machines("diverged");
    const before = head(m.here);
    commit(m.here, "pc work");
    const mine = head(m.here);
    commit(m.other, "mac work");
    const core = macCore(m);
    const upgrades: string[] = [];
    const s = syncOpts(m, core, upgrades);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(1);
    const said = c.err.join("\n");
    expect(said).toContain("not a fast-forward");
    expect(said).toContain("here");
    expect(said).toContain("mac");
    expect(said).toContain("nothing was changed");
    expect(head(m.here)).toBe(mine);
    expect(head(m.origin)).toBe(before);
    expect(upgrades).toEqual([]);
    expect(core.execs.some((e) => e.argv.join(" ").includes("upgrade"))).toBe(
      false,
    );
  });

  test("mains apart only over the shared plan and decisions are merged, then synced (P8.SS1.SH1.T90)", async () => {
    const m = machines("plan-apart");
    commit(m.here, "pc work");
    const mine = head(m.here);
    // The Mac's only new commit is a decision file (its plan and decisions commit on main by themselves).
    mkdirSync(join(m.other, ".fleet-decisions"));
    writeFileSync(join(m.other, ".fleet-decisions", "P1.T1.D1.json"), "{}\n");
    git(m.other, "add", ".");
    git(m.other, "commit", "-q", "-m", "Decisions: P1.T1.D1");
    const theirs = head(m.other);
    const core = macCore(m);
    const s = syncOpts(m, core, []);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(0);
    expect(c.out).toContain("this main: merged mac's plan and decisions");
    const goal = head(m.here);
    expect(git(m.here, "rev-parse", `${goal}^1`)).toBe(mine);
    expect(git(m.here, "rev-parse", `${goal}^2`)).toBe(theirs);
    expect(head(m.origin)).toBe(goal);
    expect(head(m.other)).toBe(goal);
  });

  test("a plan change waiting for its commit is committed, not refused (P8.SS1.SH1.T90)", async () => {
    const m = machines("plan-pending");
    const shared = sharedPlanPath(m.here);
    mkdirSync(dirname(shared), { recursive: true });
    writeFileSync(shared, serializePlan(emptyPlan("plan-pending")));
    const core = macCore(m);
    const s = syncOpts(m, core, []);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(0);
    expect(c.out[0]).toContain("committed on main: Plan:");
    expect(git(m.here, "status", "--porcelain")).toBe("");
    expect(head(m.other)).toBe(head(m.here));
  });

  test("a public repository: the plan and decisions go to the other Sector over ssh, never to origin (P8.SS1.SH1.T91)", async () => {
    const saved = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    try {
      const m = machines("t91-share");
      const mine = commit(m.here, "pc work");
      mkdirSync(join(m.here, ".fleet-decisions"));
      const d = {
        id: "P1.SS1.SH1.T1.D1",
        origin: "P1.SS1.SH1.T1",
        origin_title: "t",
        title: "d",
        prompt: "which?",
        options: [{ text: "a" }],
        reasons: [""],
        state: "open",
        held_on: "pc",
      };
      writeFileSync(
        join(m.here, ".fleet-decisions", `${d.id}.json`),
        `${JSON.stringify(d, null, 1)}\n`,
      );
      const core = macCore(m);
      const s = syncOpts(m, core, []);
      const c = capture();
      const code = await runSyncCommand([], {
        ...c.o,
        ...s.opts,
        otherSide: () => folderSide(m.other),
      });
      expect(c.err).toEqual([]);
      expect(code).toBe(0);
      expect(c.out.join("\n")).toContain("shared over ssh");
      expect(
        existsSync(join(m.other, ".fleet-decisions", `${d.id}.json`)),
      ).toBe(true);
      expect(head(m.origin)).toBe(mine);
      expect(
        git(m.origin, "ls-tree", "-r", "--name-only", "main"),
      ).not.toContain(".fleet-decisions");
    } finally {
      process.env.FLEETCTL_REPO_VISIBILITY = saved;
    }
  });

  test("a public repository: a main carrying plan or decision files is never pushed to origin (P8.SS1.SH1.T91)", async () => {
    const saved = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    try {
      const m = machines("t91-refuse");
      const before = head(m.origin);
      mkdirSync(join(m.other, ".fleet-plan"));
      writeFileSync(join(m.other, ".fleet-plan", "plan.json"), "{}\n");
      git(m.other, "add", ".");
      git(m.other, "commit", "-q", "-m", "Plan: shared");
      const core = macCore(m);
      const s = syncOpts(m, core, []);
      const c = capture();
      const code = await runSyncCommand([], {
        ...c.o,
        ...s.opts,
        otherSide: () => folderSide(join(base, "t91-nowhere")),
      });
      expect(code).toBe(1);
      expect(c.err.join("\n")).toContain("never go to a public repository");
      expect(head(m.origin)).toBe(before);
    } finally {
      process.env.FLEETCTL_REPO_VISIBILITY = saved;
    }
  });

  test("refuses a checkout that is not on main or has uncommitted changes", async () => {
    const m = machines("notmain");
    git(m.here, "checkout", "-q", "-b", "side");
    const core = macCore(m);
    const s = syncOpts(m, core, []);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(1);
    expect(c.err.join("\n")).toContain("side checked out, not main");
    git(m.here, "checkout", "-q", "main");
    writeFileSync(join(m.here, "f0.txt"), "changed");
    git(m.here, "add", ".");
    const c2 = capture();
    expect(await runSyncCommand([], { ...c2.o, ...s.opts })).toBe(1);
    expect(c2.err.join("\n")).toContain("uncommitted changes");
    expect(core.execs).toEqual([]);
  });

  test("a failed pull or upgrade on the other Sector stops with what was done", async () => {
    const m = machines("remotefail");
    commit(m.here, "pc work");
    const c = capture();
    const s = syncOpts(m, macCore(m, { failPull: true }), []);
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(1);
    expect(c.err.join("\n")).toContain("mac: could not fast-forward its main");

    const m2 = machines("upgradefail");
    commit(m2.other, "mac work");
    const c2 = capture();
    const upgrades: string[] = [];
    const s2 = syncOpts(m2, macCore(m2, { failUpgrade: true }), upgrades);
    expect(await runSyncCommand([], { ...c2.o, ...s2.opts })).toBe(1);
    expect(upgrades).toHaveLength(1);
    expect(c2.err.join("\n")).toContain("the upgrade on mac failed");
  });

  test("fetches through the Sector's ssh config Host, not herdr-core's recorded target", async () => {
    const m = machines("alias");
    const config = join(base, "alias-ssh-config");
    writeFileSync(config, "Host mac\n  HostName 10.0.0.214\n  BatchMode yes\n");
    const s = syncOpts(m, macCore(m), []);
    const c = capture();
    const code = await runSyncCommand(["--no-upgrade"], {
      ...c.o,
      ...s.opts,
      sshConfig: config,
    });
    expect(c.err).toEqual([]);
    expect(code).toBe(0);
    expect(s.fetched).toEqual(["mac"]);
  });

  test("a fetch that fails exits non-zero, names the step and changes nothing", async () => {
    const m = machines("nofetch");
    commit(m.other, "on the mac");
    const before = head(m.here);
    const s = syncOpts(m, macCore(m), []);
    const c = capture();
    const code = await runSyncCommand(["--no-upgrade"], {
      ...c.o,
      ...s.opts,
      fetchUrl: () => join(base, "no-such-repo"),
    });
    expect(code).toBe(1);
    expect(c.err.join("\n")).toContain("fleetctl sync: git");
    expect(c.err.join("\n")).toContain("fetch");
    expect(head(m.here)).toBe(before);
    expect(head(m.origin)).toBe(before);
  });

  test("the fleetctl process exits non-zero when sync fails", () => {
    const r = spawnSync(
      "bun",
      [join(import.meta.dir, "..", "src", "cli.ts"), "sync", "--bogus"],
      {
        encoding: "utf8",
        windowsHide: true,
      },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Usage: fleetctl sync");
  });

  test("Sectors on this machine's loopback (the Mac's Linux containers) leave the other machine the default", async () => {
    const m = machines("containers");
    const theirs = commit(m.other, "merged on the mac");
    const core = macCore(m, {
      more: [
        { name: "fc-ubuntu", target: "ssh://fleet@127.0.0.1:2221" },
        { name: "fc-arch", target: "fleet@localhost:2225" },
        { name: "fc-v6", target: "ssh://fleet@[::1]:2226" },
      ],
    });
    const s = syncOpts(m, core, []);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(0);
    expect(c.err).toEqual([]);
    expect(s.fetched).toEqual(["mac-host"]);
    expect(head(m.here)).toBe(theirs);
    expect(core.execs.every((e) => e.on === "mac")).toBe(true);
  });

  test("a loopback target is this machine; any other host is not", () => {
    for (const t of [
      "ssh://fleet@127.0.0.1:2221",
      "fleet@127.0.0.1:2224",
      "localhost",
      "fleet@[::1]:22",
    ])
      expect(onThisMachine(t)).toBe(true);
    for (const t of [
      "princ@PRINCE-Desktop.local",
      "ssh://fleet@10.0.0.214:2221",
      "mac-host",
      "fleet@127.0.0.1.example.com",
    ])
      expect(onThisMachine(t)).toBe(false);
  });

  test("more than one connected Sector needs --on", async () => {
    const m = machines("two");
    const core = fakeCore([{ name: "mac" }, { name: "linux" }], () =>
      reply("{}"),
    );
    const s = syncOpts(m, core, []);
    const c = capture();
    expect(await runSyncCommand([], { ...c.o, ...s.opts })).toBe(1);
    expect(c.err.join("\n")).toContain("name one with --on");
  });
});
