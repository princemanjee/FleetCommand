// The after-landing screen check (task P10.SS1.SH1.T60) draws the owner's FleetView pages without a window.
// FleetView is plain JS that imports three modules the Herdr app gives it: "herdr" (programs, files, shared
// values), "gpui-kit" and "gpui-base" (elements). This file gives those three to the real FleetView code, so
// the pages are drawn by the same code the window runs, from live data (the real fleetctl answers every call):
//   - every element keeps the calls made on it, in order, so the drawn tree can be read back (ids, text);
//   - fleetctl and every other program the mod starts really run; nothing the owner sees is changed: files
//     are never written, notices are never shown, app commands (`run`) are never sent.
// Herdr's own lists (agents, terminals, panes) are empty here: they live in the running app, not on disk.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { herdrHomeDir } from "./install.ts";
import { joinPath, type Platform } from "./paths.ts";

export type Op = [string, unknown[]];
/** One drawn element: the calls made on it, in order. */
export interface Drawn {
  __ops: Op[];
}

/** A recording element: every method call is kept and returns the element itself. */
export function element(): Drawn {
  const ops: Op[] = [];
  const self: Drawn = new Proxy(function drawn() {}, {
    get: (_t, prop) => {
      if (prop === "__ops") return ops;
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "then") return undefined;
      const name = String(prop);
      return (...args: unknown[]) => {
        ops.push([name, args]);
        if (name === "when" && args[0] && typeof args[1] === "function")
          return (args[1] as (e: Drawn) => Drawn)(self) ?? self;
        if (
          name === "when_some" &&
          args[0] != null &&
          typeof args[1] === "function"
        )
          return (
            (args[1] as (e: Drawn, v: unknown) => Drawn)(self, args[0]) ?? self
          );
        return self;
      };
    },
    apply: () => self,
    construct: () => self,
  }) as unknown as Drawn;
  return self;
}

export const opsOf = (e: unknown): Op[] =>
  (e as Drawn | undefined)?.__ops ?? [];
/** The direct children of a drawn element (strings and elements). */
export function childrenOf(e: unknown): unknown[] {
  return opsOf(e).flatMap(([n, a]) =>
    n === "child"
      ? [a[0]]
      : n === "children"
        ? [...((a[0] as unknown[]) ?? [])]
        : [],
  );
}
/** Every element of a drawn tree, the root first. */
export function walk(
  e: unknown,
  out: unknown[] = [],
  seen = new Set<unknown>(),
): unknown[] {
  if (!e || typeof e !== "function" || seen.has(e)) return out;
  seen.add(e);
  out.push(e);
  for (const c of childrenOf(e)) walk(c, out, seen);
  return out;
}
export const idOf = (e: unknown): string => {
  const op = opsOf(e).find(([n]) => n === "id");
  return op ? String(op[1][0] ?? "") : "";
};
export const tooltipOf = (e: unknown): string => {
  const op = opsOf(e).find(([n]) => n === "tooltip");
  return op && typeof op[1][0] === "string" ? op[1][0] : "";
};
/** The text an element shows itself (its string children), joined. */
export const ownText = (e: unknown): string =>
  childrenOf(e)
    .filter((c) => typeof c === "string" || typeof c === "number")
    .map(String)
    .join("");
/** All text an element and everything inside it shows, in order. */
export function allText(e: unknown): string[] {
  const out: string[] = [];
  const go = (x: unknown, seen: Set<unknown>) => {
    if (typeof x === "string" || typeof x === "number") {
      if (String(x).trim()) out.push(String(x).trim());
      return;
    }
    if (!x || typeof x !== "function" || seen.has(x)) return;
    seen.add(x);
    for (const c of childrenOf(x)) go(c, seen);
  };
  go(e, new Set());
  return out;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one program for the mod, the way Herdr's `exec` does: never through a shell, with a time limit. */
export async function runProgram(
  command: string,
  args: string[] = [],
  options: { timeout?: number; cwd?: string; stdin?: string } = {},
): Promise<ExecResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([command, ...args.map(String)], {
      cwd: options.cwd,
      stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      windowsHide: true,
    });
  } catch (e) {
    throw new Error(
      `${command} could not be started: ${String((e as Error)?.message ?? e)}`,
    );
  }
  const limit = Number(options.timeout) || 60000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {}
  }, limit);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  if (timedOut)
    throw new Error(
      `${command} took longer than ${Math.round(limit / 1000)} s`,
    );
  return { code, stdout, stderr };
}

export interface HostOptions {
  platform?: Platform;
  /** Herdr's home (where the mod is installed); default: the one Herdr reads. */
  appHome?: string;
  /** Answers every program the mod starts (tests); default: the real program. */
  exec?: (
    command: string,
    args?: string[],
    options?: { timeout?: number; cwd?: string; stdin?: string },
  ) => Promise<ExecResult>;
  /**
   * The window's WebSocket stand-in (task P26.SS3.SH1.T2): opens a socket to the live store. Default: none, the
   * check opens no sockets.
   */
  liveSocket?: (url: string) => Promise<unknown>;
  /** Reads a text file for the mod (tests); default: the real file. */
  readTextFile?: (path: string) => Promise<string | null>;
  /** Herdr's machines list (tests); default none. */
  machines?: unknown[];
  /**
   * The herdr-core program that answers `hc ls` (what is running and which machines it reaches: the Map's
   * read-time strip, task P10.SS1.SH1.T107); default `hc` on PATH or in ~/.local/bin. null: none (drawing another
   * machine's data here, whose terminal core this one is not).
   */
  hcProgram?: string | null;
  /**
   * Answers a herdr-core call before anything else (tests: `hc machine ls`, `hc file read --on`); null or undefined
   * passes it on (task P10.SS1.SH1.T183).
   */
  hc?: (args: string[]) => Promise<ExecResult | null | undefined>;
  /**
   * Keep each read's answer for the rest of the check (default true; task P10.SS1.SH1.T109). false: every read
   * runs the program again, as the window does once its 4 s cache has passed.
   */
  keepReads?: boolean;
}

/** The shared values the mod set and read while drawing (Herdr's `shared` / `setShared`). */
export const hostShared = new Map<string, unknown>();
type HostState = {
  o: HostOptions;
  installed: boolean;
  reads?: Map<string, Promise<ExecResult>>;
};
const G0 = globalThis as { __fcScreenHost?: HostState };
if (!G0.__fcScreenHost) G0.__fcScreenHost = { o: {}, installed: false };
const H: HostState = G0.__fcScreenHost;

const THEME = {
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

const readFile = async (path: string): Promise<string | null> => {
  if (H.o.readTextFile) return H.o.readTextFile(path);
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
// The fleetctl calls the check lets the pages make: reads only (the mod's own list of read calls, lib.js
// READ_ONLY). Anything else a page starts (`hold suggest`, which asks a model and writes the suggestions file;
// an answer; any other program) is refused and counted, so a check never changes the fleet or spends tokens.
export const READ_CALLS: readonly string[][] = [
  ["screen", "snapshot"],
  ["screen", "fleet"],
  ["screen", "assimilations"],
  ["screen", "events"],
  ["assimilation", "list"],
  ["assimilation", "show"],
  ["bug", "list"],
  ["bug", "show"],
  ["shipslog"],
  ["spacedock", "ls"],
  ["spacedock", "list"],
  ["spacedock", "show"],
  ["fleet", "ls"],
  ["fleet", "home"],
  ["sector", "ls"],
  ["sector", "here"],
  ["agent", "ls"],
  ["agent", "list"],
  ["plan", "ls"],
  ["plan", "list"],
  ["plan", "health"],
  ["plan", "export"],
  ["task", "list"],
  ["ship", "ls"],
  ["berth", "ls"],
  ["git", "status"],
  ["git", "files"],
  ["git", "diff"],
  ["git", "show"],
  ["git", "log"],
  ["fs", "tree"],
  ["fs", "read"],
  ["fs", "stat"],
  ["hold", "list"],
  // `status --json` reads the plan, ledger and inbox (the Projects page, P4.SS1.SH1.T16); `--write` is refused below.
  ["status"],
  ["fighter", "reservations"],
  ["pr", "list"],
  ["board"],
  ["topology"],
  ["secret", "list"],
  ["usage"],
  ["stats"],
  ["spend"],
  ["waste"],
  ["limits"],
  ["watch", "supervisor"],
  ["bearings"],
  ["--version"],
];
const isFleetctlProgram = (command: string) =>
  /(^|[\\/])fleetctl(\.exe)?$/i.test(String(command));
/** Is this fleetctl argument list a read? Leading `--fleet <name>` pairs are skipped. */
export function isReadOnlyCall(args: string[]): boolean {
  const a = args.map(String);
  let i = 0;
  while (a[i] === "--fleet") i += 2;
  if (a[i] === "status" && a.includes("--write")) return false;
  if (a[i] === "waste" && a[i + 1] === "add") return false;
  return READ_CALLS.some((w) => w.every((x, k) => a[i + k] === x));
}
function recordedFleetctl(): { command: string; args: string[] } | null {
  try {
    const dir = installedModDir({
      platform: H.o.platform,
      appHome: H.o.appHome,
    });
    const j = JSON.parse(
      readFileSync(
        joinPath(
          { platform: (H.o.platform ?? process.platform) as Platform },
          dir,
          "fleetctl.json",
        ),
        "utf8",
      ).replace(/^﻿/, ""),
    );
    if (!j || typeof j.command !== "string") return null;
    return {
      command: j.command,
      args: Array.isArray(j.args) ? j.args.map(String) : [],
    };
  } catch {
    return null;
  }
}
/**
 * Task P10.SS1.SH1.T109: every read the pages make is run once per check and its answer kept, so the second fleet
 * choice, and every page after the first, draws from the answers the first draw read. The window keeps a read
 * only 4 s (lib.js READ_TTL) and each page reloads its data when it is shown; the check shows every page for every
 * fleet choice (110 draws for 10 fleets), so it ran `screen fleet` (15 s on the Mac, more on the ROG) and the
 * other whole-fleet reads again and again, and the ROG's pages took 14 minutes, past the 600 s `--fleet` limit.
 * A failed read is not kept (the next draw asks again). Cleared by installHost, so each check starts fresh.
 */
H.reads ??= new Map();
const keptReads: Map<string, Promise<ExecResult>> = H.reads;
/** The calls refused while drawing (program and its words), for the report. */
export const refusedCalls: string[] = [];
const exec = async (
  command: string,
  args?: string[],
  options?: { timeout?: number; cwd?: string; stdin?: string },
): Promise<ExecResult> => {
  const a = (args ?? []).map(String);
  // The fleetctl `fleetctl install ui` recorded for the window (fleetctl.json: a program and leading words).
  const rec = recordedFleetctl();
  const lead =
    rec && rec.command === command && rec.args.every((x, k) => a[k] === x)
      ? rec.args.length
      : 0;
  const isFc =
    isFleetctlProgram(command) || (rec !== null && rec.command === command);
  if (!isFc || !isReadOnlyCall(a.slice(lead))) {
    refusedCalls.push([command, ...a].join(" "));
    return {
      code: 1,
      stdout: "",
      stderr: "the screen check only reads: this call was not made",
    };
  }
  const run = () => (H.o.exec ?? runProgram)(command, a, options ?? {});
  if (H.o.keepReads === false) return run();
  // Task P10.SS1.SH1.T109: one answer per read for the whole check (see keptReads). Keyed by fleetctl's words, not
  // by how the program was named: the pages start it as `fleetctl` and as the recorded full path alike.
  const key = JSON.stringify([
    a.slice(lead),
    options?.cwd ?? "",
    options?.stdin ?? "",
  ]);
  const kept = keptReads.get(key);
  if (kept) return kept;
  const p = run().then(
    (r) => {
      if (r.code !== 0) keptReads.delete(key);
      return r;
    },
    (e) => {
      keptReads.delete(key);
      throw e;
    },
  );
  keptReads.set(key, p);
  return p;
};

/** The herdr-core program `hc ls` goes to: the option, else `hc` on PATH, else ~/.local/bin/hc. */
export function hcProgramFor(o: HostOptions): string | null {
  if (o.hcProgram !== undefined) return o.hcProgram;
  const win = (o.platform ?? process.platform) === "win32";
  const onPath = typeof Bun !== "undefined" ? Bun.which("hc") : null;
  if (onPath) return onPath;
  const local = joinPath(
    { platform: (o.platform ?? process.platform) as Platform },
    homedir(),
    ".local",
    "bin",
    win ? "hc.exe" : "hc",
  );
  return existsSync(local) ? local : null;
}

function herdrModule(): Record<string, unknown> {
  const appHome = () =>
    H.o.appHome ??
    herdrHomeDir({ platform: H.o.platform ?? (process.platform as Platform) });
  const never = () => new Promise<never>(() => {});
  const mod: Record<string, unknown> & {
    hc: (args: string[]) => Promise<ExecResult>;
  } = {
    // The `hc` program itself is answered as hc() is, never started.
    exec: (command: string, args?: string[], options?: object) =>
      command === "hc" ? mod.hc(args ?? []) : exec(command, args, options),
    home: () => homedir(),
    appHome,
    checking: () => false,
    pickFolder: async () => null,
    nextCommand: never,
    readTextFile: (p: string) => readFile(p),
    // Never written: the check only reads what the owner would see.
    writeTextFile: async () => {},
    shared: (k: string) => hostShared.get(k),
    setShared: (k: string, v: unknown) => {
      hostShared.set(k, v);
    },
    agents: () => [],
    setAgentOrder: () => null,
    terminals: () => [],
    machines: () => H.o.machines ?? [],
    spaces: () => [],
    panes: () => [],
    run: () => {},
    notify: () => {},
    watchFolder: never,
    // herdr-core: its program runner and file reader are the plain ones here; nothing else is answered.
    hc: async (args: string[]): Promise<ExecResult> => {
      const own = H.o.hc ? await H.o.hc(args.map(String)) : null;
      if (own) return own;
      if (args[0] === "exec") {
        const cut = args.indexOf("--");
        const secs = Number(args[args.indexOf("--timeout") + 1]) || 60;
        const at = args.indexOf("--cwd");
        const [command = "", ...rest] = args.slice(cut + 1);
        return exec(command, rest, {
          timeout: secs * 1000,
          ...(at > 0 && at < cut ? { cwd: args[at + 1] } : {}),
        });
      }
      if (args[0] === "file" && args[1] === "read") {
        // `hc file read [--on <machine>] <path>` (the Projects page reads plan files so, task P10.SS1.SH1.T183).
        // Another machine's file is only a read: the real core answers it, as `hc ls`; with no core, it is unreachable.
        const on = args.indexOf("--on");
        const path = String(args[args.length - 1] ?? "");
        if (on > 0) {
          const hcp = hcProgramFor(H.o);
          if (hcp)
            return (H.o.exec ?? runProgram)(hcp, args.map(String), {
              timeout: 15000,
            });
          return {
            code: 3,
            stdout: JSON.stringify({
              error: {
                kind: "unavailable",
                message: `${args[on + 1]} is unreachable: no herdr-core here`,
              },
            }),
            stderr: "",
          };
        }
        const t = await readFile(path);
        return t === null
          ? {
              code: 3,
              stdout: JSON.stringify({
                error: { kind: "not_found", message: `no file ${path}` },
              }),
              stderr: "",
            }
          : { code: 0, stdout: t, stderr: "" };
      }
      // `hc ls` only reads (what is running, which machines this core reaches): the real core answers it.
      const hcp = hcProgramFor(H.o);
      if (args[0] === "ls" && hcp)
        return (H.o.exec ?? runProgram)(hcp, args.map(String), {
          timeout: 15000,
        });
      return {
        code: 1,
        stdout: "",
        stderr: "not available without the Herdr app",
      };
    },
    layout: () => ({}),
    theme: () => THEME,
    props: () => ({}),
    setWindowTitle: () => null,
    openOverlay: () => "overlay-0",
    closeOverlay: () => {},
    settings: () => ({ zoom: 1 }),
    keys: () => [],
    window: () => ({
      buttons: false,
      active: true,
      platform: process.platform,
    }),
  };
  return mod;
}

const kitModule = () => ({
  View: class {},
  PathBuilder: element(),
  div: () => element(),
  svg: () => element(),
  image: () => element(),
  canvas: () => element(),
  img: () => element(),
  // The app's lazy list (the Board) draws its rows from a callback; the check draws them all.
  list: (
    _id: unknown,
    count: number,
    _key: unknown,
    render: (i: number) => unknown,
  ) => {
    const e = element();
    e.__ops.push([
      "children",
      [Array.from({ length: count }, (_, i) => render(i))],
    ]);
    return e;
  },
});
const inputState = () => ({
  value: () => "",
  set_value: () => {},
  on: () => {},
  focus: () => {},
  set_masked: () => {},
  is_focused: () => false,
});
// A TextView takes Markdown (the mod's selectable text, textrefs.js `toMarkdown`): read back as the words shown.
export const shownText = (markdown: unknown): string =>
  String(markdown ?? "")
    .replace(/\[((?:\\.|[^\]\\])*)\]\(fc:\d+\)/g, "$1")
    .replace(/&#32;/g, " ")
    .replace(/\\([\s\S])/g, "$1");
const textView = (_id: unknown, markdown: unknown): Drawn => {
  const e = element();
  e.__ops.push(["child", [shownText(markdown)]]);
  return e;
};

const baseModule = () => ({
  TextView: { markdown: textView },
  Popup: { new: () => element() },
  h_flex: () => element(),
  v_flex: () => element(),
  v_virtual_list: (...a: unknown[]) => {
    // A virtual list draws its rows from a callback; the check draws them all.
    const e = element();
    // v_virtual_list(id, count, rowHeight, keyOf, draw({ start, end })).
    const [, count, , , draw] = a as [
      unknown,
      unknown,
      unknown,
      unknown,
      unknown,
    ];
    if (typeof count === "number" && typeof draw === "function") {
      try {
        const rows = (draw as (r: { start: number; end: number }) => unknown[])(
          { start: 0, end: count },
        );
        if (Array.isArray(rows)) e.__ops.push(["children", [rows]]);
      } catch {}
    }
    return e;
  },
  Scrollbar: { vertical: () => element() },
  InputState: { new: inputState },
  Input: { new: () => element() },
  TextareaState: { new: inputState },
  Textarea: { new: () => element() },
  Popover: { new: () => element() },
  ScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
  VirtualListScrollHandle: { new: () => ({}) },
});

/** Gives the FleetView code its three app modules. Called once; `options` may be changed by a later call. */
export function installHost(options: HostOptions = {}): void {
  H.o = options;
  keptReads.clear();
  if (H.installed) return;
  H.installed = true;
  Bun.plugin({
    name: "fleetctl screen check host",
    setup(build) {
      build.module("herdr", () => ({
        exports: herdrModule(),
        loader: "object",
      }));
      build.module("gpui-kit", () => ({
        exports: kitModule(),
        loader: "object",
      }));
      build.module("gpui-base", () => ({
        exports: baseModule(),
        loader: "object",
      }));
      // The live terminal's bridge socket (task P22.SS2.SH1.T3): the check opens no sockets.
      build.module("websocket", () => ({
        exports: {
          WebSocket: {
            connect: async (url: string) => {
              if (H.o.liveSocket) return H.o.liveSocket(url);
              throw new Error("the screen check opens no sockets");
            },
          },
        },
        loader: "object",
      }));
    },
  });
}

/** The folder of the FleetView mod the window on this machine runs (the installed one). */
export function installedModDir(
  o: { platform?: Platform; appHome?: string } = {},
): string {
  const p = { platform: o.platform ?? (process.platform as Platform) };
  return joinPath(p, o.appHome ?? herdrHomeDir(p), "mods", "fleet-view");
}
export const modReady = (dir: string): boolean =>
  existsSync(
    joinPath({ platform: process.platform as Platform }, dir, "main.js"),
  );
