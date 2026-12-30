// Plan task 152: one refresh of FleetView starts at most one fleetctl program per spacedock, identical
// requests are shared and kept for a few seconds, and a hidden screen reads nothing. The real fleetctl
// answers in throwaway repositories; every program start is counted at the mod's exec.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  resetWindowState,
  setExecHandler,
  setWindowState,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const repoRootDir = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, repoRootDir, "src", "cli.ts");
const modDir = joinPath(p, repoRootDir, "mods", "fleet-view");

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("FleetView program starts per refresh (plan task 152)", () => {
  let base: string;
  let fleetHome: string;
  let lib: Mod;
  let calls: string[][] = [];
  const answers = new Map<string, ExecResult>();
  let inflight = 0;
  let peak = 0;
  const roots: string[] = [];

  const real = (args: string[], cwd?: string): ExecResult => {
    const res = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      cwd,
      env: { ...process.env, FLEET_HOME: fleetHome },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      code: res.status ?? 1,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
    };
  };
  const git = (cwd: string, args: string[]) =>
    spawnSync("git", args, { cwd, encoding: "utf8" });

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fleetctl-t152-")));
    fleetHome = joinPath(p, base, "fleet");
    mkdirSync(fleetHome, { recursive: true });
    for (const name of ["alpha", "beta", "gamma"]) {
      const root = joinPath(p, base, name);
      mkdirSync(root, { recursive: true });
      git(root, ["init", "-q"]);
      git(root, [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      ]);
      expect(real(["commission", root]).code).toBe(0);
      roots.push(root);
    }
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    resetSharedStore();
    setExecHandler(
      async (_command, args = []) => {
        calls.push([...args]);
        inflight++;
        peak = Math.max(peak, inflight);
        await new Promise((r) => setTimeout(r, 3)); // a program takes a moment: overlapping starts become visible
        // The scratch spacedocks do not change while the test runs, so an answer is asked of the real
        // fleetctl once; every start is still counted above.
        const key = JSON.stringify(args);
        const r = answers.get(key) ?? real(args);
        if (args[0] !== "task") answers.set(key, r);
        inflight--;
        return r;
      },
      { raw: true },
    ); // the real fleetctl answers `screen fleet` and `screen snapshot` itself
  });

  afterAll(() => {
    // Give the real clock back: the tests below set a date in 2030, and a clock left there stops
    // for every later test file in the run (a window, nudge or gate test then waits for ever).
    setSystemTime();
    rmSync(base, { recursive: true, force: true });
  });

  it("the snapshot answers everything one spacedock refresh needs", () => {
    const r = real([
      "screen",
      "snapshot",
      "--root",
      roots[0] as string,
      "--name",
      "alpha",
      "--json",
    ]);
    expect(r.code).toBe(0);
    const snap = JSON.parse(r.stdout);
    for (const k of [
      "plan",
      "show",
      "agents",
      "ships",
      "berths",
      "holds",
      "health",
      "reservations",
    ])
      expect(k in snap).toBe(true);
    expect(Array.isArray(snap.berths)).toBe(true);
  });

  it("a change drops the kept answers", async () => {
    await lib
      .hp(["task", "add"], { root: roots[0], title: "x" })
      .catch(() => {});
    const before = calls.length;
    await lib.fleetctl(["spacedock", "ls"], { json: true });
    expect(calls.length).toBeGreaterThan(before);
  });

  it("a hidden screen reads nothing", () => {
    let reloads = 0;
    const timers: ((cx: unknown) => void)[] = [];
    const cx = {
      spawn: () => ({}),
      timer: {
        every: (_ms: number, fn: (cx: unknown) => void) => (
          timers.push(fn), { cancel() {} }
        ),
      },
    };
    let shown = false;
    lib.watchData(
      cx,
      () => {
        reloads++;
      },
      4000,
      "t152",
      () => shown,
    );
    for (const t of timers) t(cx);
    expect(reloads).toBe(0);
    shown = true;
    for (const t of timers) t(cx);
    expect(reloads).toBe(1);
  });

  // ---------------------------------------------------------------- every screen
  // Each screen's own loaders, as its reload runs them (workspace.js, sidebar.js, toolbar.js, status.js,
  // mapview.js, dashboard.js, decisions.js, spendview.js, attention.js, notifier.js, supervisor.js, machines page).
  const slugs = async () =>
    (await lib.listAllProjects())
      .filter((x: { path?: string }) => roots.includes(x.path ?? ""))
      .map((x: { slug: string }) => x.slug);
  const SCREENS: Record<string, () => Promise<unknown>> = {
    workspace: async () => {
      await lib.loadMachines();
      await lib.listAllProjects();
      for (const s of await slugs()) {
        await lib.loadProject(s);
        await lib.loadEvents(s);
      }
      await lib.loadSecrets();
      await lib.loadSecretUses();
    },
    // The 5-minute usage timer of the workspace (loadUsage): its own program per spacedock, not part of a refresh.
    workspaceUsage: async () => {
      for (const s of await slugs())
        await lib.loadUsageByEngine({
          path: roots[(await slugs()).indexOf(s)],
          slug: s,
        });
    },
    sidebar: async () => {
      await lib.listAllProjects();
      await lib.loadMachines();
      const { loadMailbox } = await import(
        pathToFileURL(joinPath(p, modDir, "mailbox.js")).href
      );
      await loadMailbox();
      for (const s of await slugs()) await lib.loadProject(s);
      // The usage limits are not part of this refresh: they have a timer of their own (test/limits-pages.test.ts).
    },
    header: async () => {
      for (const s of await slugs()) await lib.loadProject(s);
      await lib.loadMachines();
      await lib.loadSecrets();
    },
    statusBar: async () => {
      await lib.loadMachines();
      await lib.listAllProjects();
      const { loadSupervisorState } = await import(
        pathToFileURL(joinPath(p, modDir, "supervisor.js")).href
      );
      await loadSupervisorState();
      await lib.loadLocalStats();
    },
    machines: async () => {
      await lib.loadMachines();
    },
    map: async () => {
      await lib.listAllProjects();
      for (const s of await slugs()) await lib.loadProject(s);
      await lib.loadMachines();
    },
    dashboard: async () => {
      await lib.listAllProjects();
      for (const s of await slugs()) await lib.loadProject(s);
      await lib.loadMachines();
      // P8.SS1.SH1.T39: the "Spend today" tile reads the Spend page's panel (spendview.ensureSpend).
      await lib.hp(["spend", "panel"], { json: true }, 60000);
      // P8.SS1.SH1.T47: the money strip's "Since <first record>" (spendview.ensureHistory).
      await lib.hp(["spend"], { period: "history", json: true }, 300000);
    },
    decisions: async () => {
      const { loadDecisions } = await import(
        pathToFileURL(joinPath(p, modDir, "decisions.js")).href
      );
      await loadDecisions(true);
    },
    spend: async () => {
      await lib.hp(["spend", "panel"], { json: true }, 60000);
      await lib.hp(["spend"], { period: "history", json: true }, 300000);
      await lib.fleetctl(["fleet", "ls"], { json: true });
    },
    attention: async () => {
      await lib.listAllProjects();
      const { loadMailbox } = await import(
        pathToFileURL(joinPath(p, modDir, "mailbox.js")).href
      );
      await loadMailbox();
    },
    activity: async () => {
      for (const s of await slugs()) await lib.loadEvents(s);
    },
  };

  // The per-screen start counts of plan task 152 are measured on the running app, with its real timers,
  // in fleet-view-t157.test.ts (plan task 157).

  // Sixty simulated seconds of every screen's timers, with nothing changing.
  const idle = async (windowActive: boolean) => {
    const notifier = windowActive; // a hidden window's notifier checks once a minute: tested on its own below
    setSystemTime(new Date(2030, 0, 2, 12, 0, 0));
    lib.resetReads();
    setWindowState({
      buttons: false,
      active: windowActive,
      platform: process.platform,
    });
    calls = [];
    const timers: {
      every: number;
      fn: (cx: unknown) => void;
      at: number;
      live: boolean;
    }[] = [];
    const tasks: Promise<unknown>[] = [];
    const cx = {
      spawn: (f: (cx: unknown) => Promise<unknown>) => {
        void f(cx); // the watch loop never ends: it is not awaited
        return { is_done: () => false };
      },
      sleep: () => new Promise(() => {}), // the event loop of watchData waits for a change that never comes
      notify: () => {},
      timer: {
        every: (ms: number, fn: (cx: unknown) => void) => {
          const t = { every: ms, fn, at: ms, live: true };
          timers.push(t);
          return {
            cancel: () => {
              t.live = false;
            },
          };
        },
        after: () => ({ cancel() {} }),
      },
    };
    const perScreen: Record<string, number> = {};
    const mine = (
      name: string,
      run: () => Promise<unknown>,
      every: number,
      shown = () => true,
    ) => {
      const reload = () => {
        const n = calls.length;
        const task = run().then(() => {
          perScreen[name] = (perScreen[name] ?? 0) + (calls.length - n);
        });
        tasks.push(task);
        return { is_done: () => task === undefined };
      };
      return { name, reload, every, shown };
    };
    const defs = [
      mine("workspace", SCREENS.workspace as () => Promise<unknown>, 4000),
      mine("sidebar", SCREENS.sidebar as () => Promise<unknown>, 4000),
      mine("header", SCREENS.header as () => Promise<unknown>, 4000),
      mine("statusBar", SCREENS.statusBar as () => Promise<unknown>, 10000),
      mine("map", SCREENS.map as () => Promise<unknown>, 4000),
    ];
    let seq = 0;
    for (const d of defs)
      lib.watchData(
        cx,
        d.reload,
        d.every,
        `t152-${seq++}-${Math.random()}`,
        d.shown,
      );
    // Attention (3 s) and notifier (10 s) timers share the same gate the mod uses.
    const gAtt = lib.idleGate(9000, 0); // as attention.js makes it
    const gNote = lib.idleGate(10000, 60000);
    const mailbox = SCREENS.attention as () => Promise<unknown>;
    lib.repeat(
      cx,
      3000,
      () => {
        if (gAtt()) tasks.push(mailbox());
      },
      () => true,
    );
    if (notifier)
      lib.repeat(
        cx,
        10000,
        () => {
          if (gNote()) tasks.push(mailbox());
        },
        () => true,
      );
    for (let sec = 1; sec <= 60; sec++) {
      setSystemTime(new Date(2030, 0, 2, 12, 0, sec));
      for (const t of timers)
        if (t.live && sec * 1000 >= t.at) {
          t.at += t.every;
          t.fn(cx);
        }
      await new Promise((r) => setTimeout(r, 30)); // let the program answers land
    }
    await Promise.all(tasks);
    return { starts: calls.length, perScreen };
  };

  it("sixty seconds of idling: the timers back off, and starts stay far below a refresh every tick", async () => {
    peak = 0;
    lib.resetAlivePeak();
    const { starts, perScreen } = await idle(true);
    console.log(
      `T152 idle 60 s: ${starts} program starts in all (${JSON.stringify(perScreen)})`,
    );
    // Reading every 4 s (15 ticks) with no cache would start 3 spacedocks x 5 screens x 15 = 225 programs
    // plus the fleet-wide ones. With answers kept and the timers backing off it is a small fixed number.
    expect(starts).toBeLessThanOrEqual(45);
    expect(peak).toBeLessThanOrEqual(2);
    expect(lib.fleetctlAlive().peak).toBeLessThanOrEqual(2);
  }, 120000);

  it("a hidden app window reads nothing in sixty seconds", async () => {
    const { starts } = await idle(false);
    expect(starts).toBe(0);
    resetWindowState();
  }, 120000);

  it("a hidden window's notifier gate reads at most once a minute and never earlier", () => {
    setWindowState({
      buttons: false,
      active: false,
      platform: process.platform,
    });
    let t = 0;
    const gate = lib.idleGate(10000, 60000, () => t);
    const ran: number[] = [];
    for (t = 10000; t <= 180000; t += 10000) if (gate()) ran.push(t);
    expect(ran).toEqual([60000, 120000, 180000]);
    resetWindowState();
  });

  it("no timer ticks faster than the backoff allows once nothing changes", () => {
    setSystemTime(new Date(2030, 0, 3, 12, 0, 0));
    lib.resetReads();
    resetWindowState();
    let t = 0;
    const gate = lib.idleGate(4000, 0, () => t);
    const ran: number[] = [];
    for (t = 4000; t <= 120000; t += 4000) if (gate()) ran.push(t);
    const gaps = ran.slice(1).map((x, i) => x - (ran[i] as number));
    expect(gaps.slice(0, 2)).toEqual([4000, 4000]); // busy at first
    expect(Math.max(...gaps)).toBeGreaterThanOrEqual(32000); // then every 8th tick
    expect(ran.length).toBeLessThan(12); // 31 ticks, fewer than 12 reads
    gate.woke(); // an event ends the quiet
    t += 4000;
    expect(gate()).toBe(true);
    t += 4000;
    expect(gate()).toBe(true);
  });

  it("every fleetctl call the mod makes is a classified read or a known change", () => {
    const WRITES = new Set([
      // Agents > Templates (task P27.SS3.SH1.T3): `set` is the change; `list` and `show` are read calls, named by three words in READ_ONLY.
      "agent template",
      // The New agent builder's kits (task P27.SS4.SH1.T3): `agent kit list|show` are reads, named by three words in READ_ONLY.
      "agent kit",
      "project rm",
      "project attach",
      "project detach",
      "project set",
      "project new",
      "project docs",
      "agent join",
      "agent set",
      "worktree merge",
      "worktree prune",
      "term open", // the Terminal tab's live shell: starts a kept shell in the Berth, only on the owner's click
      "term serve", // the bridge (bridgeclient.js), started in a kept Herdr terminal when a view opens
      "watch reset-restarts",
      "watch manual-stop",
      "vm sudo",
      "vm set",
      "vm rm",
      "vm password",
      "vm add",
      "hq",
      "task note",
      "task assign",
      "task add",
      // The Dashboard's ask box, and an agent started with no Task (task P29.SS1.SH1.T1).
      "ask",
      "inbox send",
      "dispatch",
      "spacedock set",
      "source set",
      "source add",
      "secret share",
      "secret unshare",
      "secret set",
      "mr",
      "project",
      "secret",
      "say",
      "report daily",
      "decommission",
      "colors",
      "approve",
      "reject",
      "maintain",
      "commission",
      "plan init",
      "plan add",
      // The Use button under a refused start gives the Task the template it offers (task P30.SS2.SH5.T4).
      "plan set",
      "mr approve",
      "assimilate",
      "hold suggest",
      "mr comment",
      // The Mailbox's done and snoozed marks on the plan home (task P10.SS1.SH1.T91).
      "mailbox mark",
      // Save on Machines > Services: a service's primary and backup (task P27.SS1.SH2.T1).
      "services set",
      // The file view's Commit button (task P22.SS1.SH1.T3): the owner's edit, then its commit on the Task branch.
      "fs write",
      "git commit",
      // The owner opens a headless agent: it gets its tab in this window (task P10.SS1.SH1.T171).
      "agent show",
      // A Merge press puts the accepted Task on the landing queue (task P30.SS2.SH5.T14).
      "land queue",
    ]);
    // Not run through the cached path on purpose: a program that waits, a write or a one-off the screens start by hand.
    const DIRECT = new Set([
      "screen sleep",
      "screen find-editor",
      // The editor picked per machine (task P8.SS1.SH1.T32): list, set, reset and open (open starts an app editor).
      "screen editor",
      "screen write-tree",
      "screen activity",
      "topology",
      // The isolated-copy sandbox setting in Settings (task P9.SS2.SH3.T1): read and set by hand.
      "sandbox",
    ]);
    const unknown: string[] = [];
    for (const f of readdirSync(modDir).filter((x) => x.endsWith(".js"))) {
      const text = readFileSync(joinPath(p, modDir, f), "utf8");
      for (const m of text.matchAll(
        /\b(?:hp|fleetctl|fleetctlFor|execFleetctl)\((?:[^,()"[]+, *)?\[\s*"([a-z-]+)"(?:, *"([a-z-]+)")?/g,
      )) {
        const words = [m[1], m[2]].filter(Boolean) as string[];
        const two = words.join(" ");
        const read = lib.isReadCall(words);
        if (
          read ||
          WRITES.has(two) ||
          WRITES.has(words[0] as string) ||
          DIRECT.has(two) ||
          DIRECT.has(words[0] as string)
        )
          continue;
        unknown.push(`${f}: ${two}`);
      }
    }
    expect(unknown).toEqual([]);
  });
});
