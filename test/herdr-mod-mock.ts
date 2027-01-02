// Shared mock bindings for `gpui-kit`, `gpui-base` and `herdr` so multiple test files
// importing `mods/fleet-view/*.js` in the same `bun test` process share one complete
// module registry and never collide on partial mocks.
import { mock } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { shownText } from "../src/screen-check-host.ts";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type ExecHandler = (
  command: string,
  args?: string[],
  options?: { timeout?: number; cwd?: string; stdin?: string },
) => Promise<ExecResult>;

export type ReadTextFileHandler = (path: string) => Promise<string | null>;
export type HcHandler = (args: string[]) => Promise<ExecResult>;

const defaultReadTextFile: ReadTextFileHandler = async (path: string) =>
  readFile(path, "utf8").catch(() => null);

// Task P10.SS1.SH1.T234: the owner-input backup and the drafts are written and read back by the window; here they are
// held in memory (never the real app home), so a send in a test is kept and goes on as in the window.
export const memoryFiles = new Map<string, string>();
// Task P10.SS1.SH1.T237: the answers every window shares (`<fleet home>/screen-reads.json`) too, so a test never reads
// the real fleet home's copy; resetSharedStore forgets them.
const SHARED_READS_FILE = /\/screen-reads\.json$/;
const inMemory = (path: string) =>
  /\/mods\/fleet-view\/\.gen\/(owner-inputs\/|owner-inputs\.log$|drafts\.json$)/.test(
    String(path).replace(/\\/g, "/"),
  ) || SHARED_READS_FILE.test(String(path).replace(/\\/g, "/"));

const defaultHcHandler: HcHandler = async () => ({
  code: 0,
  stdout: "",
  stderr: "",
});

let currentExecHandler: ExecHandler = async () => ({
  code: 0,
  stdout: "",
  stderr: "",
});
let currentReadTextFileHandler: ReadTextFileHandler = defaultReadTextFile;
let currentHcHandler: HcHandler = defaultHcHandler;
let currentAgentsList: Array<Record<string, unknown>> = [];
let currentTerminalsList: Array<Record<string, unknown>> = [];
let currentSpacesList: Array<Record<string, unknown>> = [];
let currentPanesList: Array<Record<string, unknown>> = [];
let currentLayoutTree: unknown = {};
let currentZoom = 1;
let currentProps: Record<string, unknown> = {};
export function setProps(next: Record<string, unknown>): void {
  currentProps = next;
}
let currentHome: string | null = null;
let currentNextCommand: () => Promise<string | null> = async () => null;
let currentAppHome: string | null = null;
let currentWindowState: {
  buttons: boolean;
  active: boolean;
  platform: string;
  maximized?: boolean;
} = {
  buttons: false,
  active: true,
  platform: process.platform,
};

export const sharedStore = new Map<string, unknown>();
/** How many times the mod read each of Herdr's lists (reset by the test that counts them). */
export const herdrReads = {
  agents: 0,
  terminals: 0,
  spaces: 0,
  panes: 0,
  keys: 0,
};
export const notifyCalls: Array<Record<string, unknown>> = [];
export const runCalls: Array<{ name: string; args: unknown }> = [];
export const openOverlayCalls: Array<Record<string, unknown>> = [];
/** The overlays the mod closed, by the id `openOverlay` gave. */
export const closeOverlayCalls: unknown[] = [];
export const writeTextFileCalls: Array<{
  path: string;
  text: string;
  snapshot: string | null;
}> = [];

// FleetView asks fleetctl for `screen fleet` and `screen snapshot`, each made of single commands
// (plan task 157). A fake that answers the single commands is asked for each part here, the way
// the real fleetctl assembles them; `raw: true` passes those two commands to the fake itself.
const parseOut = (r: ExecResult | undefined): unknown => {
  if (!r || r.code !== 0) return null;
  try {
    return JSON.parse(String(r.stdout ?? "").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
function emulating(fn: ExecHandler): ExecHandler {
  return async (command, args = [], options) => {
    const a = args.map(String);
    // fleetctl.json may name leading arguments ("run", "cli.ts"): the command starts after them.
    const at = a.findIndex(
      (w, i) =>
        (w === "screen" && (a[i + 1] === "fleet" || a[i + 1] === "snapshot")) ||
        w === "--fleet",
    );
    if (at < 0) return fn(command, args, options);
    const lead = a.slice(0, at);
    let rest = a.slice(at);
    let prefix: string[] = [];
    if (rest[0] === "--fleet") {
      prefix = rest.slice(0, 2);
      rest = rest.slice(2);
    }
    if (rest[0] !== "screen" || (rest[1] !== "fleet" && rest[1] !== "snapshot"))
      return fn(command, args, options);
    const opt = (k: string) => {
      const i = rest.indexOf(k);
      return i >= 0 ? rest[i + 1] : undefined;
    };
    const ask = async (pre: string[], words: string[]) => {
      try {
        return parseOut(
          await fn(command, [...lead, ...pre, ...words], options),
        );
      } catch {
        return null;
      }
    };
    const snapshot = async (pre: string[], root: string, name?: string) => {
      // A fake that runs the real fleetctl answers the snapshot itself.
      const direct = await ask(pre, [
        "screen",
        "snapshot",
        "--json",
        "--root",
        root,
        ...(name ? ["--name", name] : []),
        ...(pre.length ? ["--events"] : []),
      ]);
      if (
        direct &&
        typeof direct === "object" &&
        !Array.isArray(direct) &&
        "plan" in direct
      )
        return direct as Record<string, unknown>;
      const out: Record<string, unknown> = {
        plan: await ask(pre, ["plan", "list", "--json", "--root", root]),
        ...(name
          ? { show: await ask(pre, ["spacedock", "show", name, "--json"]) }
          : {}),
        agents: await ask(pre, ["agent", "list", "--json"]),
        ships: await ask(pre, ["ship", "ls", "--json", "--repo", root]),
        berths: await ask(pre, ["berth", "ls", "--json", "--repo", root]),
        holds: await ask(pre, ["hold", "list", "--json", "--root", root]),
        health: await ask(pre, ["plan", "health", "--json", "--root", root]),
        reservations: await ask(pre, [
          "fighter",
          "reservations",
          "--json",
          "--repo",
          root,
        ]),
      };
      if (!Array.isArray(out.plan))
        out.plan = await ask(pre, ["task", "list", "--json", "--root", root]);
      if (pre.length)
        out.events = await ask(pre, [
          "screen",
          "events",
          "--json",
          "--root",
          root,
        ]);
      return out;
    };
    if (rest[1] === "snapshot") {
      const root = opt("--root") ?? ".";
      const out = await snapshot(prefix, root, opt("--name"));
      return { code: 0, stdout: JSON.stringify(out), stderr: "" };
    }
    const listed = (await ask([], ["fleet", "ls", "--json"])) as {
      fleets?: Array<{ name: string; local?: boolean; compatible?: boolean }>;
      unreachable?: unknown[];
    } | null;
    const fleets =
      listed && Array.isArray(listed.fleets)
        ? listed
        : {
            fleets: [{ name: "local", local: true, compatible: true }],
            unreachable: [],
          };
    const groups: Array<Record<string, unknown>> = [];
    for (const f of fleets.fleets ?? []) {
      if (!f.local && f.compatible === false) continue;
      const pre = f.local ? [] : ["--fleet", f.name];
      const sdR = await fn(
        command,
        [...lead, ...pre, "spacedock", "ls", "--json"],
        options,
      ).catch((e: unknown) => ({ code: 1, stdout: "", stderr: String(e) }));
      groups.push({
        fleet: f.local ? "local" : f.name,
        ok: sdR.code === 0,
        err:
          sdR.code === 0 ? "" : String(sdR.stderr || "fleetctl failed").trim(),
        spacedocks: parseOut(sdR),
        agents: await ask(pre, ["agent", "list", "--json"]),
        bearings: await ask(pre, ["bearings", "--json"]),
      });
    }
    const statsPath = opt("--stats-path");
    const out: Record<string, unknown> = {
      fleets,
      groups,
      sectors: await ask([], ["sector", "ls", "--json"]),
      here: await ask([], ["sector", "here", "--json"]),
      home: await ask([], ["fleet", "home", "--json"]),
      supervisor: await ask([], ["watch", "supervisor", "--json"]),
      secrets: await ask([], ["secret", "list", "--json"]),
      stats: statsPath
        ? await ask([], ["stats", "--json", "--path", statsPath])
        : null,
    };
    if (rest.includes("--snapshots")) {
      const all: Record<string, Record<string, unknown>> = {};
      for (const g of groups) {
        const mine: Record<string, unknown> = {};
        all[String(g.fleet)] = mine;
        const pre = g.fleet === "local" ? [] : ["--fleet", String(g.fleet)];
        for (const s of Array.isArray(g.spacedocks) ? g.spacedocks : [])
          if (s && typeof s.name === "string" && typeof s.path === "string")
            mine[s.name] = await snapshot(pre, s.path, s.name);
      }
      out.snapshots = all;
    }
    return { code: 0, stdout: JSON.stringify(out), stderr: "" };
  };
}

export function setExecHandler(
  fn: ExecHandler,
  o: { raw?: boolean } = {},
): void {
  currentExecHandler = o.raw ? fn : emulating(fn);
  // A new fake program means new answers: drop what the mod kept from the old one (plan tasks 152, 157).
  const g = globalThis as {
    __fvReads?: { cache: Map<string, unknown> };
    __fvStoreReset?: () => void;
    __fvSlots2?: {
      same?: Map<string, unknown>;
      held?: Map<unknown, number>;
      queue?: unknown[];
      model?: { held: Map<unknown, number>; queue: unknown[] };
    };
  };
  g.__fvReads?.cache.clear();
  forgetSharedReads(); // and what every window shares (task P10.SS1.SH1.T237)
  g.__fvSlots2?.same?.clear();
  // The old program's calls never finish; their slots would stay held (a file on a 2031 clock holds
  // them until 2031) and every later call would wait for ever (B25 round: fleet-view-t159 on the PC).
  g.__fvSlots2?.held?.clear();
  if (g.__fvSlots2?.queue) g.__fvSlots2.queue.length = 0;
  g.__fvSlots2?.model?.held.clear();
  if (g.__fvSlots2?.model) g.__fvSlots2.model.queue.length = 0;
  g.__fvStoreReset?.();
}

export function setReadTextFileHandler(fn: ReadTextFileHandler): void {
  currentReadTextFileHandler = fn;
}

export function resetReadTextFileHandler(): void {
  currentReadTextFileHandler = defaultReadTextFile;
}

export function setHcHandler(fn: HcHandler): void {
  currentHcHandler = fn;
}

export function resetHcHandler(): void {
  currentHcHandler = defaultHcHandler;
}

export function setAgentsList(list: Array<Record<string, unknown>>): void {
  currentAgentsList = list;
}

export function setTerminalsList(list: Array<Record<string, unknown>>): void {
  currentTerminalsList = list;
}

export function setSpacesList(list: Array<Record<string, unknown>>): void {
  currentSpacesList = list;
}

export function setPanesList(list: Array<Record<string, unknown>>): void {
  currentPanesList = list;
}

let currentMachinesList: Array<Record<string, unknown>> = [];
/** What machines() answers: `{ name, layout: "loading" | "ready" | "unavailable" }`; none by default. */
export function setMachinesList(list: Array<Record<string, unknown>>): void {
  currentMachinesList = list;
}

/** What layout() answers (the shown layout's file); {} by default. */
export function setLayoutTree(tree: unknown): void {
  currentLayoutTree = tree;
}

/** What nextCommand() answers; a running app's waits until a command comes. */
export function setNextCommand(fn: () => Promise<string | null>): void {
  currentNextCommand = fn;
}

/** Points home() and appHome() at other folders (null: the real home folder). */
export function setHomes(o: {
  home?: string | null;
  appHome?: string | null;
}): void {
  if (o.home !== undefined) currentHome = o.home;
  if (o.appHome !== undefined) currentAppHome = o.appHome;
}

export function setZoom(zoom: number): void {
  currentZoom = zoom;
}

export function setWindowState(state: {
  buttons: boolean;
  active: boolean;
  platform: string;
  maximized?: boolean;
}): void {
  currentWindowState = state;
}

export function resetWindowState(): void {
  currentWindowState = {
    buttons: false,
    active: true,
    platform: process.platform,
  };
}

function forgetSharedReads(): void {
  for (const k of [...memoryFiles.keys()])
    if (SHARED_READS_FILE.test(k.replace(/\\/g, "/"))) memoryFiles.delete(k);
  // An earlier test file's copy of the mod may have made the reader; it reads that file's memory for good (T122).
  const shared = (globalThis as { __fvSharedReads?: { reads: unknown } })
    .__fvSharedReads;
  if (shared) shared.reads = null;
}

export function resetSharedStore(): void {
  sharedStore.clear();
  forgetSharedReads();
  // A new app session too: the fleet choice made in this session (bug B27, lib.js sessionFleet) is forgotten.
  const fs = (globalThis as { __fvFleetSession?: { chosen: string | null } })
    .__fvFleetSession;
  if (fs) fs.chosen = null;
}

/**
 * Task P30.SS1.SH1.T42: remembers all the mod and this mock keep for the whole process, and returns the function that puts
 * it back. Every test file of one Bun process shares it, so a file that runs the app on a simulated clock calls this
 * before and the returned function after; else the next file finds a lent timer that never fires, a fake fleetctl that
 * never answers and times years ahead. The mod's modules hold their `globalThis.__fv...` objects, so each is put back in
 * place (plain objects, arrays, Maps and Sets, however deep); a global first made in between is removed.
 */
export function keepModState(): () => void {
  // A module loaded after the snapshot has its global removed at the end, while Bun 1.4.2 (Windows) keeps the module for the
  // next file: every part that makes a global is loaded first.
  const dir = `${import.meta.dir}/../mods/fleet-view`;
  for (const f of readdirSync(dir))
    if (
      f.endsWith(".js") &&
      /^const \w+ = \(?globalThis\.__fv\w+ \?\?=/m.test(
        readFileSync(`${dir}/${f}`, "utf8"),
      )
    )
      require(`${dir}/${f}`);
  const g = globalThis as unknown as Record<string, unknown>;
  const names = () => Object.keys(g).filter((k) => k.startsWith("__fv"));
  const undo: Array<() => void> = [];
  const seen = new Set<unknown>();
  const keep = (v: unknown): void => {
    if (!v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      const was = [...v];
      undo.push(() => {
        v.length = 0;
        for (const x of was) v.push(x);
      });
      was.forEach(keep);
    } else if (v instanceof Map) {
      const was = [...v];
      undo.push(() => {
        v.clear();
        for (const [k, x] of was) v.set(k, x);
      });
      for (const [, x] of was) keep(x);
    } else if (v instanceof Set) {
      const was = [...v];
      undo.push(() => {
        v.clear();
        for (const x of was) v.add(x);
      });
      was.forEach(keep);
    } else if (
      Object.getPrototypeOf(v) === Object.prototype &&
      !Object.isFrozen(v)
    ) {
      const o = v as Record<string, unknown>;
      const was = { ...o };
      undo.push(() => {
        for (const k of Object.keys(o)) if (!(k in was)) delete o[k];
        // What has only a getter (the live values' own view) cannot be written, and never needs to be.
        for (const [k, x] of Object.entries(was)) {
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (!d || d.writable || d.set) o[k] = x;
        }
      });
      Object.values(was).forEach(keep);
    }
  };
  const globals = new Map(names().map((k) => [k, g[k]]));
  for (const v of globals.values()) keep(v);
  for (const v of [
    sharedStore,
    memoryFiles,
    herdrReads,
    notifyCalls,
    runCalls,
    openOverlayCalls,
    closeOverlayCalls,
    writeTextFileCalls,
    hcThrough,
  ])
    keep(v);
  const exec = currentExecHandler;
  const readText = currentReadTextFileHandler;
  const hc = currentHcHandler;
  const next = currentNextCommand;
  const homes = { home: currentHome, appHome: currentAppHome };
  const windowState = currentWindowState;
  return () => {
    currentExecHandler = exec;
    currentReadTextFileHandler = readText;
    currentHcHandler = hc;
    currentNextCommand = next;
    setHomes(homes);
    currentWindowState = windowState;
    for (const k of names()) if (!globals.has(k)) delete g[k];
    for (const [k, v] of globals) g[k] = v;
    for (const f of undo) f();
  };
}

// Opt-in element recording (P9.SS2.SH3.T3): while on, every element the mod builds keeps the
// calls made on it, in order, as `[name, args]` under `__ops`, `when(cond, fn)` applies `fn` when
// `cond` holds, and `child(x)` keeps `x`, so a test can read the tree a render produced.
// Off (the default), elements are the plain do-nothing stand-ins every other test uses.
let recording = false;
export function setRecordElements(on: boolean): void {
  recording = on;
}
export type RecordedOp = [string, unknown[]];
export interface RecordedElement {
  __ops: RecordedOp[];
}
/** How many rows of a lazy `list` the stand-in draws. */
export const LIST_ON_SCREEN = 40;

const recordedChain = (): object => {
  const ops: RecordedOp[] = [];
  const self: object = new Proxy(function recordedStub() {}, {
    get: (_t, prop) => {
      if (prop === "__ops") return ops;
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "then") return undefined;
      const name = String(prop);
      return (...args: unknown[]) => {
        ops.push([name, args]);
        if (name === "when" && args[0] && typeof args[1] === "function")
          return (args[1] as (e: object) => object)(self) ?? self;
        return self;
      };
    },
    apply: () => self,
    construct: () => self,
  });
  return self;
};

const chain = (): object =>
  recording
    ? recordedChain()
    : new Proxy(function chainStub() {}, {
        get: (_t, prop) => {
          if (prop === Symbol.toPrimitive) return () => "";
          if (prop === "then") return undefined;
          return () => chain();
        },
        apply: () => chain(),
        construct: () => chain(),
      });

mock.module("gpui-kit", () => ({
  View: class {},
  PathBuilder: chain(),
  div: () => chain(),
  svg: () => chain(),
  image: () => chain(),
  canvas: () => chain(),
  // The app's lazy list builds only the rows on screen; the stand-in has LIST_ON_SCREEN of them, and keeps the renderer
  // (the `list` op: count, key, render) for a test that scrolls further.
  list: (
    id: string,
    count: number,
    key: (i: number) => string,
    render: (i: number) => object,
  ) => {
    const el = chain() as Record<string, (...a: unknown[]) => unknown>;
    el.id?.(id);
    el.list?.(count, key, render);
    if (recording)
      el.children?.(
        Array.from({ length: Math.min(count, LIST_ON_SCREEN) }, (_, i) =>
          render(i),
        ),
      );
    return el;
  },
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
  Popup: { new: () => chain() },
  // The words a TextView shows are kept as its child, so a recorded tree reads as the page does.
  TextView: {
    markdown: (_id: string, markdown: string) => {
      const el = chain() as { child: (c: string) => unknown };
      if (recording) el.child(shownText(markdown));
      return el;
    },
  },
  ScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
  VirtualListScrollHandle: { new: () => ({}) },
}));

// P1.SS2.SH1.T10: on a Mac the mod runs this computer's programs and reads files in ~/Documents through herdr-core
// (`hc exec`, `hc file read`). Those reach the test's exec and readTextFile fakes, as a direct call would, so a
// test reads the same on every system. `hcThrough` lists what went that way.
export const hcThrough: string[][] = [];
// The limits of the calls that started the `hc` program itself (task P30.SS2.SH5.T14): those are not stopped at the
// app's own 30 s, as a call of its hc() is.
export const hcByExec: number[] = [];
// The same calls with their arguments: a test that runs behind other files picks out its own.
export const hcByExecCalls: { args: string[]; timeout: number }[] = [];
function throughCoreFakes(args: string[]): Promise<ExecResult> | null {
  if (args[0] === "exec") {
    hcThrough.push(args);
    const cut = args.indexOf("--");
    const secs = Number(args[args.indexOf("--timeout") + 1]) || 60;
    const at = args.indexOf("--cwd");
    const [command = "", ...rest] = args.slice(cut + 1);
    return currentExecHandler(command, rest, {
      timeout: secs * 1000,
      ...(at > 0 && at < cut ? { cwd: args[at + 1] } : {}),
    });
  }
  if (args[0] === "file" && args[1] === "read") {
    hcThrough.push(args);
    const path = args[2] ?? "";
    return currentReadTextFileHandler(path).then((t) =>
      t === null
        ? {
            code: 3,
            stdout: JSON.stringify({
              error: { kind: "not_found", message: `no file ${path}` },
            }),
            stderr: "",
          }
        : { code: 0, stdout: t, stderr: "" },
    );
  }
  return null;
}

// Herdr's capability-gated `websocket` module (task P22.SS2.SH1.T3): a test sets what connect does; by
// default it refuses, so a view that would open a socket falls back as it would with no bridge.
export interface FakeWebSocket {
  read(): Promise<string | Uint8Array>;
  write(data: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}
type WsConnect = (url: string) => Promise<FakeWebSocket>;
const refuseWs: WsConnect = async (url) => {
  throw new Error(`no WebSocket in tests (${url})`);
};
let currentWsConnect: WsConnect = refuseWs;
export const wsUrls: string[] = [];
export const webSocketUrls = wsUrls; // P22.SS2.SH1.T2's name for the same list
export function setWebSocketConnect(fn: WsConnect): void {
  currentWsConnect = fn;
}
// P22.SS2.SH1.T2: a connect that hands out the queued messages, then waits forever; every message the mod
// writes is kept in webSocketWrites.
export const webSocketWrites: Array<string | Uint8Array> = [];
export function setWebSocketMessages(
  messages: Array<string | Uint8Array>,
): void {
  const queue = [...messages];
  currentWsConnect = async () => ({
    read: () =>
      queue.length > 0
        ? Promise.resolve(queue.shift() as string | Uint8Array)
        : new Promise(() => {}),
    write: async (data: string | Uint8Array) => {
      webSocketWrites.push(data);
    },
    close: async () => {},
  });
}
export function resetWebSocketConnect(): void {
  currentWsConnect = refuseWs;
  wsUrls.length = 0;
  webSocketWrites.length = 0;
}
export const resetWebSocket = resetWebSocketConnect;
mock.module("websocket", () => ({
  WebSocket: {
    connect: (url: string) => {
      wsUrls.push(url);
      return currentWsConnect(url);
    },
  },
}));

mock.module("herdr", () => ({
  exec: (command: string, args?: string[], options?: { timeout?: number }) => {
    if (command !== "hc") return currentExecHandler(command, args, options);
    hcByExec.push(options?.timeout ?? 30000);
    hcByExecCalls.push({
      args: args ?? [],
      timeout: options?.timeout ?? 30000,
    });
    return throughCoreFakes(args ?? []) ?? currentHcHandler(args ?? []);
  },
  home: () => currentHome ?? homedir(),
  appHome: () => currentAppHome ?? homedir(),
  checking: () => false,
  pickFolder: async () => null,
  nextCommand: () => currentNextCommand(),
  readTextFile: (path: string) =>
    inMemory(path)
      ? Promise.resolve(memoryFiles.get(path) ?? null)
      : currentReadTextFileHandler(path),
  writeTextFile: async (
    path: string,
    text: string,
    snapshot: string | null = null,
  ) => {
    if (inMemory(path)) {
      if ((memoryFiles.get(path) ?? null) !== snapshot)
        throw new Error(`${path} changed since it was read`);
      memoryFiles.set(path, text);
      return;
    }
    writeTextFileCalls.push({ path, text, snapshot });
  },
  shared: (k: string) => sharedStore.get(k),
  setShared: (k: string, v: unknown) => {
    sharedStore.set(k, v);
  },
  agents: () => {
    herdrReads.agents++;
    return currentAgentsList;
  },
  setAgentOrder: () => null,
  terminals: () => {
    herdrReads.terminals++;
    return currentTerminalsList;
  },
  machines: () => currentMachinesList,
  spaces: () => {
    herdrReads.spaces++;
    return currentSpacesList;
  },
  panes: () => {
    herdrReads.panes++;
    return currentPanesList;
  },
  run: (name: string, args?: unknown) => {
    runCalls.push({ name, args });
  },
  notify: (payload: Record<string, unknown>) => {
    notifyCalls.push(payload);
  },
  // A real folder watch waits for a change; one that answers at once would spin the mod's watch loop.
  watchFolder: () => new Promise<string[]>(() => {}),
  hc: (args: string[]) => throughCoreFakes(args) ?? currentHcHandler(args),
  layout: () => currentLayoutTree,
  theme: () => ({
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
  }),
  props: () => currentProps,
  setWindowTitle: () => null,
  openOverlay: (spec: Record<string, unknown>) => {
    openOverlayCalls.push(spec);
    return `overlay-${openOverlayCalls.length}`;
  },
  closeOverlay: (id: unknown) => {
    closeOverlayCalls.push(id);
  },
  settings: () => ({ zoom: currentZoom }),
  keys: () => {
    herdrReads.keys++;
    return [];
  },
  window: () => currentWindowState,
}));
