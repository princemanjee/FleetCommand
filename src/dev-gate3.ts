// `fleetctl dev gate 3` (plan task 81): the phase 3 gate as a command. It checks the
// fleet-view mod the way the window would: the mod passes the herdr-app check, the
// Spacedocks screens open a commissioned spacedock, a task created on the screens is
// visible from the command line, and no PowerShell process starts while the run is on.
//
// The run is hermetic: FLEET_HOME points at a temporary folder, the sample spacedock is a
// throwaway git repository, and every fleetctl the screens call runs with an unused
// herdr-core session name, so the gate never touches the fleet home, the default session
// or any real spacedock, and the screens' `fleet ls` falls back to this fleet alone.
// One PASS or FAIL line per step; a PASS line names no machine-specific path.
//
// The screens are the mod's own modules (`mods/fleet-view/lib.js` and `form.js`) run in
// an isolated child process of this same program (`fleetctl dev gate3-screen`) with the
// `herdr` module standing in for the app: the same data flow the window runs is what the
// gate checks, while keeping `mock.module` out of the parent process so calling the gate
// in-process (for example from the test suite) never alters another caller's module
// registry. `mock.module` from `bun:test` is the one Bun-only API here, kept behind this
// file, and it registers the stand-in before the mod files are imported. The `fleetctl`
// the mod runs through `herdr.exec` is this same program (the compiled binary, or
// `bun src/cli.ts`), so the output is the same in PowerShell 7, Git Bash and zsh.
//
// The PowerShell watch samples the process list with `tasklist` on Windows and `ps`
// elsewhere (both started directly, never through a shell), baselining what is already
// running so a terminal the gate is run from does not fail it, and failing when a
// `powershell` or `pwsh` process starts afterwards: nothing in the mod or the gate may
// launch PowerShell on either system.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { mock } from "bun:test";
import {
  fsIsFile,
  joinPath,
  type Platform,
  resolveProgram,
  toForwardSlashes,
} from "./paths.ts";
import { firstLine } from "./dev-gate.ts";
import { selfCommand } from "./self-command.ts";
import { scratchDir } from "./scratch.ts";

export const GATE3_USAGE = "Usage: fleetctl dev gate 3 [--mod <folder>]";

const PLATFORM = process.platform as Platform;
const PLAT = { platform: PLATFORM };

interface Run {
  code: number;
  out: string;
  err: string;
}

// ---------------------------------------------------------------------------
// Where the gate runs from

/** The fleet-view mod folder: `--mod`, else this repository's copy, else the current folder's. */
export function modFolder(explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit;
  const here = joinPath(PLAT, import.meta.dir, "..", "mods", "fleet-view");
  if (existsSync(joinPath(PLAT, here, "mod.json"))) return here;
  const cwd = joinPath(PLAT, process.cwd(), "mods", "fleet-view");
  if (existsSync(joinPath(PLAT, cwd, "mod.json"))) return cwd;
  return undefined;
}

/** The herdr-app program: `HERDR_APP_PATH`, then PATH, then the platform install location. */
export function findHerdrApp(): string | undefined {
  const probe = fsIsFile(PLATFORM);
  const fromEnv = process.env.HERDR_APP_PATH;
  if (fromEnv !== undefined && fromEnv !== "" && probe(fromEnv)) return fromEnv;
  const onPath = resolveProgram("herdr-app", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: probe,
  });
  if (onPath !== undefined) return onPath;
  if (PLATFORM === "win32") {
    const local =
      process.env.LOCALAPPDATA ?? joinPath(PLAT, homedir(), "AppData", "Local");
    const exe = joinPath(PLAT, local, "Programs", "herdr-app", "herdr-app.exe");
    if (probe(exe)) return exe;
    return undefined;
  }
  if (PLATFORM === "darwin") {
    const exe = "/Applications/herdr-app.app/Contents/MacOS/herdr-app";
    if (probe(exe)) return exe;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The screens: the mod's own modules with the app standing in

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

type ExecFn = (
  command: string,
  args?: readonly string[],
  options?: { timeout?: number; stdin?: string },
) => Promise<ExecResult>;

const screen: {
  shared: Map<string, unknown>;
  writes: Array<{ path: string; text: string }>;
  exec: ExecFn;
} = {
  shared: new Map(),
  writes: [],
  exec: async () => ({
    code: 127,
    stdout: "",
    stderr: "no fleetctl call wired",
  }),
};

/** A value every call on the mock returns the way gpui views do (methods chain, calls return a view). */
function chain(): unknown {
  return new Proxy(function chainStub() {}, {
    get: (_t, prop) => {
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "then") return undefined;
      return () => chain();
    },
    apply: () => chain(),
    construct: () => chain() as object,
  });
}

let mocksOn = false;

/** The stand-ins the mod files import as `herdr`, `gpui-kit` and `gpui-base`. */
function registerScreenMocks(): void {
  if (mocksOn) return;
  mocksOn = true;
  const home = homedir();
  const colors = {
    foreground: "#fff",
    muted: "#aaa",
    dim: "#777",
    accent: "#48f",
    accent_foreground: "#fff",
    border: "#333",
    surface: "#222",
    raised: "#282828",
    hover: "#333",
    selected: "#3a3a3a",
    background: "#111",
    popover: "#222",
    input: "#444",
    chrome: "#181818",
    canvas: "#141414",
  };
  mock.module("herdr", () => ({
    exec: (
      command: string,
      args?: readonly string[],
      options?: { timeout?: number; stdin?: string },
    ) => screen.exec(command, args, options),
    home: () => home,
    appHome: () => home,
    readTextFile: (path: string) => readFile(path, "utf8").catch(() => null),
    writeTextFile: async (path: string, text: string) => {
      screen.writes.push({ path, text });
    },
    shared: (k: string) => screen.shared.get(k),
    setShared: (k: string, v: unknown) => {
      screen.shared.set(k, v);
    },
    agents: () => [],
    terminals: () => [],
    machines: () => [],
    spaces: () => [],
    panes: () => [],
    run: () => {},
    notify: () => {},
    watchFolder: async () => [],
    // On a Mac the mod runs this computer's fleetctl and reads files in ~/Documents through
    // herdr-core (`hc exec`, `hc file read`; P1.SS2.SH1.T10): they run here as herdr-core would.
    hc: async (args: readonly string[]) => {
      if (args[0] === "exec") {
        const cut = args.indexOf("--");
        const secs = Number(args[args.indexOf("--timeout") + 1]) || 60;
        const at = args.indexOf("--cwd");
        const [command = "", ...rest] = args.slice(cut + 1);
        return screen.exec(command, rest, {
          timeout: secs * 1000,
          ...(at > 0 && at < cut ? { cwd: args[at + 1] } : {}),
        });
      }
      if (args[0] === "file" && args[1] === "read") {
        const path = args[2] ?? "";
        const text = await readFile(path, "utf8").catch(() => null);
        return text === null
          ? {
              code: 3,
              stdout: JSON.stringify({
                error: { kind: "not_found", message: `no file ${path}` },
              }),
              stderr: "",
            }
          : { code: 0, stdout: text, stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
    layout: () => ({}),
    theme: () => colors,
    props: () => ({}),
    openOverlay: () => {},
    closeOverlay: () => {},
    pickFolder: async () => null,
    settings: () => ({ zoom: 1 }),
  }));
  mock.module("gpui-kit", () => ({
    View: class {},
    PathBuilder: chain(),
    div: () => chain(),
    svg: () => chain(),
    image: () => chain(),
    canvas: () => chain(),
  }));
  mock.module("gpui-base", () => ({
    h_flex: () => chain(),
    v_flex: () => chain(),
    v_virtual_list: () => chain(),
    Scrollbar: { vertical: () => chain() },
    InputState: {
      new: () => ({
        value: () => "",
        set_value: () => {},
        on: () => {},
        focus: () => {},
        set_masked: () => {},
      }),
    },
    Input: { new: () => chain() },
    TextareaState: {
      new: () => ({
        value: () => "",
        set_value: () => {},
        on: () => {},
        focus: () => {},
      }),
    },
    Textarea: { new: () => chain() },
    Popover: { new: () => chain() },
    ScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
    VirtualListScrollHandle: { new: () => ({}) },
  }));
}

interface SpacedockRow {
  name: string;
  slug: string;
  path: string;
  fleet: string;
  local: boolean;
  missing: boolean;
}

interface SpacedockGroup {
  fleet: string;
  local: boolean;
  ok: boolean;
  err: string;
  spacedocks: SpacedockRow[];
}

interface SpacedockView extends SpacedockRow {
  tasks: unknown[];
  planItems: unknown[];
}

interface LibMod {
  clearSpacedockCache(): void;
  listSpacedockGroups(): Promise<SpacedockGroup[]>;
  loadProject(slug: string): Promise<SpacedockView | null>;
}

interface TaskResult {
  ok: boolean;
  id?: string;
  parent?: string;
  fleet?: string;
  err?: string;
}

interface FormMod {
  createTaskInSpacedock(
    sd: SpacedockView,
    values: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ): Promise<TaskResult>;
}

// ---------------------------------------------------------------------------
// The PowerShell watch

const PS_NAMES = new Set(["powershell", "powershell.exe", "pwsh", "pwsh.exe"]);

interface PsProcess {
  pid: number;
  name: string;
}

/** The PowerShell processes in the process list, sampled directly with no shell. */
export function samplePowershell(): PsProcess[] {
  const r =
    PLATFORM === "win32"
      ? spawnSync("tasklist", ["/fo", "csv", "/nh"], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 30_000,
        })
      : spawnSync("ps", ["-eo", "pid=,comm="], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 30_000,
        });
  if (r.status !== 0) return [];
  const out: PsProcess[] = [];
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const t = line.trim();
    if (t === "") continue;
    let pid = -1;
    let name = "";
    if (PLATFORM === "win32") {
      const m = /^"([^"]*)","(\d+)"/.exec(t);
      if (m) {
        name = m[1] ?? "";
        pid = Number(m[2]);
      }
    } else {
      const sp = t.indexOf(" ");
      pid = Number(sp < 0 ? t : t.slice(0, sp));
      const comm = sp < 0 ? "" : t.slice(sp + 1).trim();
      if (comm !== "") {
        const segs = comm.split(/[\\/]/);
        name = segs[segs.length - 1] ?? "";
      }
    }
    if (pid < 0 || name === "") continue;
    if (PS_NAMES.has(name.toLowerCase())) out.push({ pid, name });
  }
  return out;
}

/**
 * Parent of every process, read with no process started; `undefined` where the system
 * cannot tell (the watch then counts every new PowerShell, as before).
 */
export function sampleParents(): Map<number, number> | undefined {
  if (PLATFORM === "win32") return sampleParentsWindows();
  const r = spawnSync("ps", ["-eo", "pid=,ppid="], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  if (r.error !== undefined || r.status !== 0) return undefined;
  const parents = new Map<number, number>();
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const [a, b] = line.trim().split(/\s+/);
    if (a === undefined || b === undefined) continue;
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) continue;
    parents.set(Number(a), Number(b));
  }
  return parents.size > 0 ? parents : undefined;
}

/**
 * Windows: the process snapshot from kernel32 (`wmic` is gone from current Windows, and asking
 * PowerShell would start the very process the watch looks for).
 */
function sampleParentsWindows(): Map<number, number> | undefined {
  try {
    // biome-ignore lint/style/noCommonJs: bun:ffi is loaded only on Windows.
    const { dlopen, FFIType, ptr } =
      require("bun:ffi") as typeof import("bun:ffi");
    const k = dlopen("kernel32.dll", {
      CreateToolhelp32Snapshot: {
        args: [FFIType.u32, FFIType.u32],
        returns: FFIType.ptr,
      },
      Process32FirstW: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      Process32NextW: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    const snap = k.symbols.CreateToolhelp32Snapshot(0x2, 0); // TH32CS_SNAPPROCESS
    if (snap === null || Number(snap) === -1) return undefined;
    // PROCESSENTRY32W on 64-bit: 568 bytes; process id at 8, parent process id at 32.
    const buf = new Uint8Array(568);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 568, true);
    const parents = new Map<number, number>();
    let ok = k.symbols.Process32FirstW(snap, ptr(buf));
    while (ok) {
      parents.set(view.getUint32(8, true), view.getUint32(32, true));
      ok = k.symbols.Process32NextW(snap, ptr(buf));
    }
    k.symbols.CloseHandle(snap);
    return parents.size > 0 ? parents : undefined;
  } catch {
    return undefined;
  }
}

/** True when `pid` is `root` or one of its descendants in `parents`. */
export function isDescendant(
  parents: Map<number, number>,
  pid: number,
  root: number,
): boolean {
  const seen = new Set<number>();
  let at: number | undefined = pid;
  while (at !== undefined && !seen.has(at)) {
    if (at === root) return true;
    seen.add(at);
    at = parents.get(at);
  }
  return false;
}

interface PsWatch {
  /** PowerShell processes that started after the baseline. */
  started: PsProcess[];
  stop(): void;
}

/**
 * Watch for a PowerShell process that this run starts after the baseline. One may already be
 * running when the gate begins (the terminal it runs in) and is not the gate's; only a
 * process that appears afterwards fails the run.
 */
function startPsWatch(): PsWatch {
  const baseline = new Set(samplePowershell().map((p) => p.pid));
  const known = new Set(baseline);
  const started: PsProcess[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const tick = (): void => {
    for (const p of samplePowershell()) {
      if (known.has(p.pid)) continue;
      known.add(p.pid);
      if (baseline.has(p.pid)) continue;
      // Only a PowerShell this run started counts: another test suite or terminal on a
      // busy machine starts its own. Where the system cannot tell the parent, count all.
      const parents = sampleParents();
      if (parents !== undefined && !isDescendant(parents, p.pid, process.pid))
        continue;
      started.push(p);
    }
  };
  timer = setInterval(tick, 500);
  (timer as { unref?: () => void }).unref?.();
  return {
    started,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      tick(); // one last sample at the end of the run
    },
  };
}

// ---------------------------------------------------------------------------
// The gate

export interface Gate3Options {
  out: (line: string) => void;
  /** The fleet-view mod folder to check (default: this repository's `mods/fleet-view`). */
  mod?: string;
}

/** Run `fleetctl dev gate 3` and return the exit code: 0 only when every step passed. */
export async function runGate3(o: Gate3Options): Promise<number> {
  const root = realpathSync(scratchDir("fleetgate3-"));
  const fleetHome = joinPath(PLAT, root, "fleet-home");
  const repo = joinPath(PLAT, root, "dock");
  mkdirSync(fleetHome, { recursive: true });
  mkdirSync(repo, { recursive: true });
  // An unused session: the screens' `fleet ls` falls back to this fleet alone, and the
  // gate never reaches the core in use.
  const session = `fg3${process.pid.toString(36)}${Date.now().toString(36)}`;
  const env = (): Record<string, string | undefined> => {
    const e: Record<string, string | undefined> = { ...process.env };
    for (const n of [
      "HC_SOCKET",
      "HC_TERMINAL_SOCKET",
      "HC_TERMINAL_ID",
      "HC_SCOPE",
      "HC_SESSION",
    ])
      delete e[n];
    e.HC_SESSION = session;
    e.FLEET_HOME = fleetHome;
    return e;
  };

  const git = (cwd: string, ...args: string[]): Run => {
    const r = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
  const fleetctl = (args: string[], cwd = repo): Run => {
    const [program, ...lead] = selfCommand();
    const r = spawnSync(program as string, [...lead, ...args], {
      cwd,
      env: env(),
      encoding: "utf8",
      windowsHide: true,
      timeout: 180_000,
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
  const must = (r: Run, what: string): Run => {
    if (r.code !== 0)
      throw new Error(`${what} exited ${r.code}: ${firstLine(r.err || r.out)}`);
    return r;
  };
  const json = (r: Run, what = "command"): unknown => {
    try {
      return JSON.parse(r.out);
    } catch {
      throw new Error(
        `${what} did not print JSON: ${firstLine(r.out || r.err)}`,
      );
    }
  };
  const surface = (): string => {
    const r = git(repo, "status", "--porcelain");
    return r.code === 0 ? r.out : `git status failed: ${r.err}`;
  };

  let passed = 0;
  let total = 0;
  let broken: string | undefined; // the first step that failed: later ones cannot run
  const step = async (
    name: string,
    detail: string,
    fn: () => void | Promise<void>,
    opts: { surface?: boolean } = {},
  ): Promise<void> => {
    total++;
    let line: string;
    if (broken !== undefined) {
      line = `FAIL ${name}: not run, ${broken} failed`;
    } else {
      try {
        await fn();
        const dirty = opts.surface === false ? "" : surface();
        if (dirty !== "")
          throw new Error(
            `the Planetary Surface is no longer clean: ${firstLine(dirty)}${dirty.includes("\n") ? " ..." : ""}`,
          );
        passed++;
        line = `PASS ${name}: ${detail}`;
      } catch (e) {
        line = `FAIL ${name}: ${firstLine(
          e instanceof Error ? e.message : String(e),
        )}`;
        broken ??= name;
      }
    }
    o.out(line);
  };

  const ps = startPsWatch();
  const dir = modFolder(o.mod);
  let screenSlug: string | undefined;

  o.out("fleetctl dev gate 3");
  try {
    await step(
      "mod",
      "herdr-app check loads the fleet-view mod cleanly",
      () => {
        if (dir === undefined)
          throw new Error("no fleet-view mod folder: pass --mod <folder>");
        const app = findHerdrApp();
        if (app === undefined)
          throw new Error(
            "no herdr-app program: set HERDR_APP_PATH or install herdr-app",
          );
        const r = spawnSync(app, ["check", dir], {
          cwd: repo,
          env: env(),
          encoding: "utf8",
          windowsHide: true,
          timeout: 120_000,
        });
        if (r.status !== 0)
          throw new Error(
            `herdr-app check exited ${r.status}: ${firstLine(
              r.stderr || r.stdout,
            )}`,
          );
      },
      { surface: false },
    );

    await step(
      "commission",
      "a sample spacedock is commissioned in a temporary fleet home",
      () => {
        must(git(repo, "init", "-q"), "git init");
        git(repo, "config", "user.email", "gate@example.invalid");
        git(repo, "config", "user.name", "gate");
        writeFileSync(joinPath(PLAT, repo, "a.txt"), "a\n");
        writeFileSync(joinPath(PLAT, repo, ".gitignore"), "node_modules/\n");
        must(git(repo, "add", "a.txt", ".gitignore"), "git add");
        must(git(repo, "commit", "-q", "-m", "init"), "git commit");
        must(fleetctl(["commission", repo]), "fleetctl commission");
        const rows = json(
          must(
            fleetctl(["spacedock", "ls", "--json"]),
            "fleetctl spacedock ls",
          ),
        ) as Array<{ name: string; path: string }>;
        if (
          !rows.some((s) => toForwardSlashes(s.path) === toForwardSlashes(repo))
        )
          throw new Error(
            "the registry does not list the commissioned spacedock",
          );
      },
    );

    await step(
      "screens",
      "the Spacedocks screens open the commissioned spacedock",
      () => {
        if (dir === undefined) throw new Error("no fleet-view mod folder");
        const r = fleetctl(["dev", "gate3-screen", "open", dir, repo]);
        if (r.code !== 0)
          throw new Error(
            firstLine(r.err || r.out) || `screens helper exited ${r.code}`,
          );
        const opened = json(r, "screens") as { slug?: string };
        if (typeof opened.slug !== "string" || opened.slug === "")
          throw new Error("the screens step returned no spacedock slug");
        screenSlug = opened.slug;
      },
    );

    await step(
      "task",
      "a task created on the screens is visible from the command line",
      () => {
        if (dir === undefined) throw new Error("no fleet-view mod folder");
        if (screenSlug === undefined)
          throw new Error("the screens step found no spacedock");
        const title = "Gate 3 screen task";
        const desc = "Created on the gate's screens; do not change anything.";
        const r = fleetctl([
          "dev",
          "gate3-screen",
          "task",
          dir,
          repo,
          screenSlug,
          title,
          desc,
        ]);
        if (r.code !== 0)
          throw new Error(
            firstLine(r.err || r.out) || `task helper exited ${r.code}`,
          );
        const res = json(r, "task") as TaskResult;
        if (res.ok !== true || res.id === undefined)
          throw new Error(
            `the screens refused the task: ${res.err || "no answer"}`,
          );
        const rows = json(
          must(
            fleetctl(["task", "list", "--json", "--root", repo]),
            "fleetctl task list",
          ),
        ) as Array<Record<string, unknown>>;
        const row = rows.find((t) => t.id === res.id);
        if (row === undefined)
          throw new Error(
            "the command line does not list the task the screens created",
          );
        if (
          row.title !== title ||
          row.desc !== desc ||
          row.status !== "todo" ||
          row.priority !== "high"
        )
          throw new Error(
            "the command line shows different fields for the task",
          );
        const shown = must(
          fleetctl(["task", "show", res.id as string, "--root", repo]),
          "fleetctl task show",
        );
        if (!shown.out.includes(title))
          throw new Error("task show does not print the task");
        const plan = json(
          must(
            fleetctl(["plan", "list", "--json", "--root", repo]),
            "fleetctl plan list",
          ),
        ) as Array<{ id: string; level: string }>;
        if (!plan.some((i) => i.level === "sprint" && i.id === res.parent))
          throw new Error(
            "the Ship the screens put the task under is not in the plan",
          );
      },
    );

    await step(
      "powershell",
      "no PowerShell process started during the run",
      () => {
        ps.stop();
        if (ps.started.length > 0) {
          throw new Error(
            `a PowerShell process started during the run: ${ps.started
              .map((s) => `${s.name} (pid ${s.pid})`)
              .join(", ")}`,
          );
        }
      },
    );
  } finally {
    ps.stop();
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // the temporary folder is left for the system's cleanup
    }
  }
  o.out(
    passed === total
      ? `gate 3: PASS (${passed} of ${total} steps)`
      : `gate 3: FAIL (${passed} of ${total} steps passed)`,
  );
  return passed === total ? 0 : 1;
}

/** `fleetctl dev gate 3`. */
export async function runGate3Command(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  let mod: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--mod") {
      mod = args[++i];
      if (mod === undefined) {
        o.err(GATE3_USAGE);
        return 1;
      }
    } else if (a.startsWith("--mod=")) mod = a.slice(6);
    else {
      o.err(GATE3_USAGE);
      return 1;
    }
  }
  try {
    return await runGate3({ out: o.out, mod });
  } catch (e) {
    o.err(`fleetctl dev gate: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/**
 * Internal child-process helper (`fleetctl dev gate3-screen`) that runs the mod's screen
 * modules under mocked `herdr`/`gpui-kit`/`gpui-base` bindings so the parent process's
 * module registry is never altered.
 */
export async function runGate3ScreenCommand(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  const mode = args[0];
  const dir = args[1];
  const repo = args[2];
  if (
    (mode !== "open" && mode !== "task") ||
    dir === undefined ||
    repo === undefined
  ) {
    o.err("Usage: fleetctl dev gate3-screen open|task <mod> <repo> ...");
    return 1;
  }

  // The `fleetctl` the mod runs through `herdr.exec`: this same program, in the sample
  // repository, with the environment already scoped by the parent gate process.
  screen.exec = async (command, cmdArgs = [], options) => {
    let program: string;
    let lead: string[] = [];
    if (command === "fleetctl") {
      const sc = selfCommand();
      program = sc[0] as string;
      lead = sc.slice(1);
    } else {
      program = command;
    }
    const r = spawnSync(program, [...lead, ...cmdArgs], {
      cwd: repo,
      env: process.env,
      encoding: "utf8",
      windowsHide: true,
      timeout: options?.timeout ?? 60_000,
      ...(options?.stdin === undefined ? {} : { input: options.stdin }),
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };

  try {
    registerScreenMocks();
    const lib = (await import(
      pathToFileURL(joinPath(PLAT, dir, "lib.js")).href
    )) as unknown as LibMod;
    if (mode === "open") {
      lib.clearSpacedockCache();
      const groups = await lib.listSpacedockGroups();
      const local = groups.find((g) => g.local === true);
      if (local === undefined)
        throw new Error("the screens list no local fleet");
      if (local.ok !== true)
        throw new Error(
          `the spacedock listing failed: ${local.err || "no answer"}`,
        );
      const hit = local.spacedocks.find(
        (s) => toForwardSlashes(s.path) === toForwardSlashes(repo),
      );
      if (hit === undefined)
        throw new Error("the screens do not show the commissioned spacedock");
      if (hit.missing === true)
        throw new Error("the screens flag the spacedock as missing");
      const proj = await lib.loadProject(hit.slug);
      if (proj === null || proj === undefined)
        throw new Error("the screens cannot load the spacedock");
      if (toForwardSlashes(proj.path) !== toForwardSlashes(repo))
        throw new Error("the screens load a different repository");
      if (!Array.isArray(proj.tasks))
        throw new Error("the screens give the spacedock no task list");
      o.out(JSON.stringify({ slug: hit.slug }));
      return 0;
    }

    const slug = args[3];
    const title = args[4];
    const desc = args[5] ?? "";
    if (slug === undefined || title === undefined) {
      o.err(
        "Usage: fleetctl dev gate3-screen task <mod> <repo> <slug> <title> [desc]",
      );
      return 1;
    }
    lib.clearSpacedockCache();
    await lib.listSpacedockGroups();
    const proj = await lib.loadProject(slug);
    if (proj === null || proj === undefined)
      throw new Error("the screens cannot load the spacedock");
    const form = (await import(
      pathToFileURL(joinPath(PLAT, dir, "form.js")).href
    )) as unknown as FormMod;
    const res = await form.createTaskInSpacedock(proj, {
      title,
      desc,
      priority: "high",
      status: "todo",
    });
    o.out(JSON.stringify(res));
    return 0;
  } catch (e) {
    o.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
