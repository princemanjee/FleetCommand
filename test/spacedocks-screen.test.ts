// Plan task 78: Spacedocks screen.
// Verifies spacedocks are read from each reachable fleet's `fleetctl spacedock ls --json`,
// grouped by fleet (this fleet first, then each other fleet), and writable through the
// fleet that owns them (creating tasks and agents that show in that fleet's
// `fleetctl task list --json` and `fleetctl agent list --json`), from both macOS and Windows
// perspectives. Uses throwaway git repositories and temporary fleet homes only.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { extractFleetFlag } from "../src/fleets.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

interface SpacedockItem {
  name: string;
  slug: string;
  path: string;
  fleet: string;
  fleetLabel: string;
  local: boolean;
  writable: boolean;
  agents: Array<{ name: string; role: string; class: string; risk: string }>;
  tasks?: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    desc: string;
  }>;
  sprints?: Array<{ id: string; title: string }>;
}

interface FleetGroup {
  fleet: string;
  label: string;
  local: boolean;
  ok: boolean;
  spacedocks: SpacedockItem[];
}

interface LibModule {
  clearSpacedockCache: () => void;
  listFleets: () => Promise<
    Array<{ name: string; label: string; local: boolean; compatible: boolean }>
  >;
  listSpacedockGroups: () => Promise<FleetGroup[]>;
  listProjects: () => Promise<SpacedockItem[]>;
  loadProject: (slug: string) => Promise<SpacedockItem | null>;
  groupSpacedocksByFleet: (list: SpacedockItem[]) => FleetGroup[];
}

interface SidebarModule {
  buildSpacedockGroups: (
    projects: SpacedockItem[],
    q?: string,
  ) => Array<{
    fleet: string;
    label: string;
    local: boolean;
    items: Array<{ p: SpacedockItem }>;
  }>;
  Sidebar: new () => {
    projects: SpacedockItem[];
    machines: unknown[];
    detail: Record<string, unknown>;
    expanded: Set<string>;
    q: string;
    isOpen: (k: string) => boolean;
    build: (
      t: Record<string, string>,
      v: Record<string, unknown>,
      sec: string,
    ) => {
      sec: string;
      title: string;
      count: number;
      rows: Array<{
        key: string;
        level: number;
        label: string;
        group?: boolean;
        fleet?: string;
        local?: boolean;
        path?: string;
        writable?: boolean;
      }>;
    };
  };
}

interface FormModule {
  createTaskInSpacedock: (
    sd: SpacedockItem,
    values: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ) => Promise<{
    ok: boolean;
    id?: string;
    fleet?: string;
    spacedock?: string;
    err?: string;
  }>;
  createAgentInSpacedock: (
    sd: SpacedockItem,
    values: Record<string, unknown>,
    teamRows?: unknown,
  ) => Promise<{
    ok: boolean;
    joined?: Array<{ name: string; role: string; risk: string }>;
    fleet?: string;
    err?: string;
  }>;
  Form: new () => {
    p: Record<string, unknown>;
    values: Record<string, unknown>;
    data: Record<string, unknown>;
    teamAgents: unknown[];
    save: () => Promise<string | null>;
    resolveSpacedock: () => Promise<SpacedockItem | null>;
  };
}

const p = { platform: process.platform as Platform };
const repoRootDir = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, repoRootDir, "src", "cli.ts");
const modDir = joinPath(p, repoRootDir, "mods", "fleet-view");

function makeGitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    if (r.status !== 0)
      throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  };
  git("init", "-q");
  writeFileSync(joinPath(p, dir, "README.md"), "demo\n");
  git("add", "README.md");
  git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  );
  return dir;
}

function runRealFleetctl(args: string[], fleetHome: string): ExecResult {
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: fleetHome },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    code: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

// Bug B29: each test drives FleetView against the real fleetctl CLI, one spawned process per
// call (about 45 ms each on the Mac). The macOS-perspective test alone makes about 100 such calls,
// so it ran past Bun's 5 s default and timed out on the Mac. In the emulated x86_64 Linux
// containers each spawn takes about ten times as long: the macOS-perspective test took 80 s alone
// and more with the whole suite running (P2.SS1.SH1.T53). Every test here gets four minutes.
const REAL_CLI_TEST_TIMEOUT_MS = 240_000;

describe("spacedocks screen (plan task 78)", () => {
  let base: string;
  let macFleetHome: string;
  let winFleetHome: string;
  let macRepo: string;
  let winRepo: string;
  let macSharedRepo: string;
  let winSharedRepo: string;

  let lib: LibModule;
  let sidebar: SidebarModule;
  let form: FormModule;

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fleetctl-t78-")));
    macFleetHome = joinPath(p, base, "fleet-macos");
    winFleetHome = joinPath(p, base, "fleet-windows");

    macRepo = makeGitRepo(joinPath(p, base, "mac-app"));
    winRepo = makeGitRepo(joinPath(p, base, "win-app"));
    macSharedRepo = makeGitRepo(joinPath(p, base, "mac-side", "shared-repo"));
    winSharedRepo = makeGitRepo(joinPath(p, base, "win-side", "shared-repo"));

    commission(macRepo, { fleetHome: macFleetHome });
    commission(macSharedRepo, { fleetHome: macFleetHome });
    commission(winRepo, { fleetHome: winFleetHome });
    commission(winSharedRepo, { fleetHome: winFleetHome });

    lib = (await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    )) as LibModule;
    sidebar = (await import(
      pathToFileURL(joinPath(p, modDir, "sidebar.js")).href
    )) as SidebarModule;
    form = (await import(
      pathToFileURL(joinPath(p, modDir, "form.js")).href
    )) as FormModule;
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /**
   * Wire the mocked `herdr.exec` to a two-fleet topology (one local fleet home and
   * one reachable remote fleet home) backed by the real `fleetctl` CLI.
   */
  function wirePerspective(cfg: {
    localHome: string;
    remoteName: string;
    remoteHome: string;
    extraFleets?: Array<{
      name: string;
      local: boolean;
      version: string;
      reachable: boolean;
      compatible: boolean;
    }>;
    coreDown?: boolean;
  }) {
    const calls: string[][] = [];
    const V = getVersion();
    lib.clearSpacedockCache();
    resetSharedStore();

    setExecHandler(async (command, args = []) => {
      expect(command).toBe("fleetctl");
      calls.push([...args]);

      // Intercept `fleet ls --json` so we never touch the host's live herdr-core.
      if (args[0] === "fleet" && args[1] === "ls") {
        if (cfg.coreDown) {
          return {
            code: 1,
            stdout: "",
            stderr: JSON.stringify({
              error: {
                kind: "core_not_running",
                message: "herdr-core is not running",
              },
            }),
          };
        }
        return {
          code: 0,
          stdout: JSON.stringify({
            fleets: [
              {
                name: "local",
                local: true,
                version: V,
                reachable: true,
                compatible: true,
              },
              {
                name: cfg.remoteName,
                local: false,
                version: V,
                reachable: true,
                compatible: true,
              },
              ...(cfg.extraFleets ?? []),
            ],
            unreachable: [
              { name: "offline-box", reason: "sector is disconnected" },
            ],
          }),
          stderr: "",
        };
      }

      // Route `--fleet <remoteName>` to the remote fleet's real FLEET_HOME,
      // and all other commands to the local fleet's real FLEET_HOME.
      const extracted = extractFleetFlag(args);
      if (extracted.error) {
        return { code: 1, stdout: "", stderr: extracted.error };
      }
      if (extracted.fleet !== undefined) {
        if (extracted.fleet !== cfg.remoteName) {
          return {
            code: 1,
            stdout: "",
            stderr: `fleet ${extracted.fleet} is not reachable`,
          };
        }
        return runRealFleetctl(extracted.rest, cfg.remoteHome);
      }
      return runRealFleetctl(extracted.rest, cfg.localHome);
    });

    return { calls };
  }

  it(
    "viewed from macOS: lists macOS fleet first then Windows fleet, and writes tasks & agents to the owning fleet",
    async () => {
      const { calls } = wirePerspective({
        localHome: macFleetHome,
        remoteName: "windows",
        remoteHome: winFleetHome,
        extraFleets: [
          {
            name: "stale-fleet",
            local: false,
            version: "0.0.1",
            reachable: true,
            compatible: false,
          },
        ],
      });

      const groups = await lib.listSpacedockGroups();
      // This fleet first, then each other reachable compatible fleet; incompatible & unreachable skipped.
      expect(groups.map((g) => g.fleet)).toEqual(["local", "windows"]);
      expect(groups[0]?.local).toBe(true);
      expect(groups[1]?.local).toBe(false);
      expect(groups[0]?.spacedocks.map((s) => s.name)).toEqual([
        "mac-app",
        "shared-repo",
      ]);
      expect(groups[1]?.spacedocks.map((s) => s.name)).toEqual([
        "shared-repo",
        "win-app",
      ]);
      // Incompatible fleet was never asked for spacedocks.
      expect(calls.some((a) => a.includes("stale-fleet"))).toBe(false);
      expect(calls.some((a) => a.includes("offline-box"))).toBe(false);

      // Sidebar renders fleet group headers in the exact same order (this fleet first, then windows).
      const sb = new sidebar.Sidebar();
      sb.projects = await lib.listProjects();
      sb.machines = [];
      sb.detail = {};
      sb.expanded = new Set();
      sb.q = "";
      const built = sb.build(
        {
          muted: "#aaa",
          dim: "#777",
          foreground: "#fff",
          border: "#333",
          chrome: "#181818",
        },
        { kind: "dashboard" },
        "projects",
      );
      expect(built.title).toBe("Spacedocks");
      expect(built.rows.map((r) => [r.level, r.label, r.fleet])).toEqual([
        [
          1,
          "sector offline-box unreachable: sector is disconnected",
          "offline-box",
        ],
        [1, "This fleet", "local"],
        [2, "mac-app", "local"],
        [2, "shared-repo", "local"],
        [1, "windows", "windows"],
        [2, "shared-repo", "windows"],
        [2, "win-app", "windows"],
      ]);

      // Create a task in the Windows spacedock via the Form class.
      const fWin = new form.Form();
      fWin.p = { kind: "task-add", project: "windows:win-app" };
      fWin.data = {
        projects: sb.projects,
        project: null,
        machines: [],
        secrets: [],
      };
      fWin.values = {
        spacedock: "windows:win-app",
        kind: "task",
        title: "Build Windows installer",
        desc: "Created from macOS Spacedocks screen",
        priority: "high",
        status: "todo",
        after: "",
      };
      const winErr = await fWin.save();
      expect(winErr).toBeNull();

      // Verify the task shows up in the Windows fleet's real `fleetctl task list --json`.
      const winTasksRes = runRealFleetctl(
        ["task", "list", "--json", "--root", winRepo],
        winFleetHome,
      );
      expect(winTasksRes.code).toBe(0);
      const winTasks = JSON.parse(winTasksRes.stdout) as Array<{
        id: string;
        title: string;
        priority: string;
        status: string;
        desc: string;
      }>;
      expect(winTasks).toHaveLength(1);
      expect(winTasks[0]).toMatchObject({
        title: "Build Windows installer",
        priority: "high",
        status: "todo",
        desc: "Created from macOS Spacedocks screen",
      });

      // Verify the macOS spacedock was NOT written to when targeting Windows.
      const macBefore = runRealFleetctl(
        ["task", "list", "--json", "--root", macRepo],
        macFleetHome,
      );
      expect(macBefore.code).toBe(1); // still has no plan yet

      // Now create a task in the local macOS spacedock via the Form class.
      const fMac = new form.Form();
      fMac.p = { kind: "task-add", project: "local:mac-app" };
      fMac.data = {
        projects: sb.projects,
        project: null,
        machines: [],
        secrets: [],
      };
      fMac.values = {
        spacedock: "local:mac-app",
        kind: "task",
        title: "Verify macOS build",
        desc: "Created locally on macOS",
        priority: "normal",
        status: "backlog",
        after: "",
      };
      expect(await fMac.save()).toBeNull();

      const macTasksRes = runRealFleetctl(
        ["task", "list", "--json", "--root", macRepo],
        macFleetHome,
      );
      expect(macTasksRes.code).toBe(0);
      const macTasks = JSON.parse(macTasksRes.stdout) as Array<{
        title: string;
        priority: string;
        status: string;
      }>;
      expect(macTasks).toHaveLength(1);
      expect(macTasks[0]).toMatchObject({
        title: "Verify macOS build",
        priority: "normal",
        status: "backlog",
      });

      // Same-named spacedocks across fleets stay isolated: write only to windows:shared-repo.
      const winShared = sb.projects.find(
        (s) => s.slug === "windows:shared-repo",
      );
      expect(winShared).toBeDefined();
      const sharedRes = await form.createTaskInSpacedock(
        winShared as SpacedockItem,
        {
          title: "Windows-only shared task",
          status: "todo",
          priority: "normal",
        },
      );
      expect(sharedRes.ok).toBe(true);
      const winSharedTasks = JSON.parse(
        runRealFleetctl(
          ["task", "list", "--json", "--root", winSharedRepo],
          winFleetHome,
        ).stdout,
      ) as Array<{ title: string }>;
      expect(winSharedTasks.map((t) => t.title)).toEqual([
        "Windows-only shared task",
      ]);
      expect(
        runRealFleetctl(
          ["task", "list", "--json", "--root", macSharedRepo],
          macFleetHome,
        ).code,
      ).toBe(1);

      // Create an agent in the Windows spacedock through the owning fleet.
      const fWinAg = new form.Form();
      fWinAg.p = { kind: "agent-new", project: "windows:win-app" };
      fWinAg.data = {
        projects: sb.projects,
        project: null,
        machines: [],
        secrets: [],
      };
      fWinAg.teamAgents = [];
      fWinAg.values = {
        spacedock: "windows:win-app",
        mode: "single",
        name: "win-builder",
        role: "Windows builds",
        app: "codex",
        risk: "careful",
        goal: "",
      };
      expect(await fWinAg.save()).toBeNull();

      const winAgents = JSON.parse(
        runRealFleetctl(["agent", "list", "--json"], winFleetHome).stdout,
      ) as Array<{ name: string; role: string; class: string; risk: string }>;
      expect(winAgents).toHaveLength(1);
      expect(winAgents[0]).toMatchObject({
        name: "win-builder",
        role: "Windows builds",
        class: "codex",
        risk: "low",
      });

      // Confirm loadProject reads back the remote spacedock's task and agent.
      const loadedWin = await lib.loadProject("windows:win-app");
      expect(
        loadedWin?.tasks?.some((t) => t.title === "Build Windows installer"),
      ).toBe(true);
      expect(loadedWin?.agents?.some((a) => a.name === "win-builder")).toBe(
        true,
      );
    },
    REAL_CLI_TEST_TIMEOUT_MS,
  );

  it(
    "viewed from Windows: lists the fleets in one order by name (task P10.SS1.SH1.T93), and writes tasks & agents to the owning fleet",
    async () => {
      wirePerspective({
        localHome: winFleetHome,
        remoteName: "macos",
        remoteHome: macFleetHome,
      });

      const groups = await lib.listSpacedockGroups();
      // Task P10.SS1.SH1.T93: one order on every machine, by name (no machine name is given here: "This fleet").
      expect(groups.map((g) => g.fleet)).toEqual(["macos", "local"]);
      expect(groups[1]?.spacedocks.map((s) => s.name)).toEqual([
        "shared-repo",
        "win-app",
      ]);
      expect(groups[0]?.spacedocks.map((s) => s.name)).toEqual([
        "mac-app",
        "shared-repo",
      ]);

      const sb = new sidebar.Sidebar();
      sb.projects = await lib.listProjects();
      sb.machines = [];
      sb.detail = {};
      sb.expanded = new Set();
      sb.q = "";
      const built = sb.build(
        {
          muted: "#aaa",
          dim: "#777",
          foreground: "#fff",
          border: "#333",
          chrome: "#181818",
        },
        { kind: "dashboard" },
        "projects",
      );
      expect(built.rows.map((r) => [r.level, r.label, r.fleet])).toEqual([
        [
          1,
          "sector offline-box unreachable: sector is disconnected",
          "offline-box",
        ],
        [1, "macos", "macos"],
        [2, "mac-app", "macos"],
        [2, "shared-repo", "macos"],
        [1, "This fleet", "local"],
        [2, "shared-repo", "local"],
        [2, "win-app", "local"],
      ]);

      // Create a task in the macOS spacedock from Windows via the Form.
      const fMac = new form.Form();
      fMac.p = { kind: "task-add", project: "macos:mac-app" };
      fMac.data = {
        projects: sb.projects,
        project: null,
        machines: [],
        secrets: [],
      };
      fMac.values = {
        spacedock: "macos:mac-app",
        kind: "task",
        title: "Run Swift checks",
        desc: "Created from Windows Spacedocks screen",
        priority: "urgent",
        status: "todo",
        after: "",
      };
      expect(await fMac.save()).toBeNull();

      // Verify it shows in the macOS fleet's real `fleetctl task list --json`.
      const macTasksRes = runRealFleetctl(
        ["task", "list", "--json", "--root", macRepo],
        macFleetHome,
      );
      expect(macTasksRes.code).toBe(0);
      const macTasks = JSON.parse(macTasksRes.stdout) as Array<{
        title: string;
        priority: string;
        status: string;
        desc: string;
      }>;
      expect(macTasks.map((t) => t.title)).toContain("Run Swift checks");
      expect(
        macTasks.find((t) => t.title === "Run Swift checks"),
      ).toMatchObject({
        priority: "urgent",
        status: "todo",
        desc: "Created from Windows Spacedocks screen",
      });

      // Create a task in the local Windows spacedock from Windows via the Form.
      const fWin = new form.Form();
      fWin.p = { kind: "task-add", project: "local:win-app" };
      fWin.data = {
        projects: sb.projects,
        project: null,
        machines: [],
        secrets: [],
      };
      fWin.values = {
        spacedock: "local:win-app",
        kind: "task",
        title: "Sign Windows binary",
        desc: "Created locally on Windows",
        priority: "normal",
        status: "todo",
        after: "",
      };
      expect(await fWin.save()).toBeNull();

      const winTasks = JSON.parse(
        runRealFleetctl(
          ["task", "list", "--json", "--root", winRepo],
          winFleetHome,
        ).stdout,
      ) as Array<{ title: string }>;
      expect(winTasks.map((t) => t.title)).toContain("Sign Windows binary");

      // Create an agent in the macOS spacedock from Windows via the Form.
      const fMacAg = new form.Form();
      fMacAg.p = { kind: "agent-new", project: "macos:mac-app" };
      fMacAg.data = {
        projects: sb.projects,
        project: null,
        machines: [],
        secrets: [],
      };
      fMacAg.teamAgents = [];
      fMacAg.values = {
        spacedock: "macos:mac-app",
        mode: "single",
        name: "mac-scout",
        role: "macOS verifier",
        app: "claude",
        risk: "balanced",
        goal: "",
      };
      expect(await fMacAg.save()).toBeNull();

      const macAgents = JSON.parse(
        runRealFleetctl(["agent", "list", "--json"], macFleetHome).stdout,
      ) as Array<{ name: string; role: string; class: string; risk: string }>;
      expect(macAgents).toHaveLength(1);
      expect(macAgents[0]).toMatchObject({
        name: "mac-scout",
        role: "macOS verifier",
        class: "claude-code",
        risk: "medium",
      });
    },
    REAL_CLI_TEST_TIMEOUT_MS,
  );

  it(
    "falls back to this fleet's spacedocks when herdr-core is not running",
    async () => {
      wirePerspective({
        localHome: macFleetHome,
        remoteName: "windows",
        remoteHome: winFleetHome,
        coreDown: true,
      });

      const groups = await lib.listSpacedockGroups();
      expect(groups.map((g) => g.fleet)).toEqual(["local"]);
      expect(groups[0]?.spacedocks.map((s) => s.name)).toEqual([
        "mac-app",
        "shared-repo",
      ]);
    },
    REAL_CLI_TEST_TIMEOUT_MS,
  );

  it(
    "fleetctl plan init initializes an empty valid plan idempotently",
    () => {
      const freshRepo = makeGitRepo(joinPath(p, base, "fresh-repo"));
      const freshHome = joinPath(p, base, "fleet-fresh");
      // Uncommissioned repo is refused.
      const uncomm = runRealFleetctl(
        ["plan", "init", "--root", freshRepo],
        freshHome,
      );
      expect(uncomm.code).toBe(1);

      commission(freshRepo, { fleetHome: freshHome });
      const first = runRealFleetctl(
        ["plan", "init", "--root", freshRepo],
        freshHome,
      );
      expect(first.code).toBe(0);
      expect(first.stdout.trim()).toBe("initialized plan");

      const second = runRealFleetctl(
        ["plan", "init", "--root", freshRepo],
        freshHome,
      );
      expect(second.code).toBe(0);
      expect(second.stdout.trim()).toBe("already initialized");

      const list = runRealFleetctl(
        ["task", "list", "--json", "--root", freshRepo],
        freshHome,
      );
      expect(list.code).toBe(0);
      expect(JSON.parse(list.stdout)).toEqual([]);
    },
    REAL_CLI_TEST_TIMEOUT_MS,
  );
});
