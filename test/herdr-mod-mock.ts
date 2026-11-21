// Shared mock bindings for `gpui-kit`, `gpui-base` and `herdr` so multiple test files
// importing `mods/fleet-view/*.js` in the same `bun test` process share one complete
// module registry and never collide on partial mocks.
import { mock } from "bun:test";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type ExecHandler = (
  command: string,
  args?: string[],
  options?: { timeout?: number },
) => Promise<ExecResult>;

export type ReadTextFileHandler = (path: string) => Promise<string | null>;
export type HcHandler = (args: string[]) => Promise<ExecResult>;

const defaultReadTextFile: ReadTextFileHandler = async (path: string) =>
  readFile(path, "utf8").catch(() => null);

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
let currentZoom = 1;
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
export const notifyCalls: Array<Record<string, unknown>> = [];
export const runCalls: Array<{ name: string; args: unknown }> = [];
export const writeTextFileCalls: Array<{
  path: string;
  text: string;
  snapshot: string | null;
}> = [];

export function setExecHandler(fn: ExecHandler): void {
  currentExecHandler = fn;
  // A new fake program means new answers: drop what the mod kept from the old one (plan task 152).
  const reads = (globalThis as { __fvReads?: { cache: Map<string, unknown> } })
    .__fvReads;
  reads?.cache.clear();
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

export function resetSharedStore(): void {
  sharedStore.clear();
}

const chain = (): object =>
  new Proxy(function chainStub() {}, {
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

mock.module("herdr", () => ({
  exec: (command: string, args?: string[], options?: { timeout?: number }) =>
    currentExecHandler(command, args, options),
  home: () => homedir(),
  appHome: () => homedir(),
  checking: () => false,
  pickFolder: async () => null,
  nextCommand: async () => null,
  readTextFile: (path: string) => currentReadTextFileHandler(path),
  writeTextFile: async (
    path: string,
    text: string,
    snapshot: string | null = null,
  ) => {
    writeTextFileCalls.push({ path, text, snapshot });
  },
  shared: (k: string) => sharedStore.get(k),
  setShared: (k: string, v: unknown) => {
    sharedStore.set(k, v);
  },
  agents: () => currentAgentsList,
  setAgentOrder: () => null,
  terminals: () => currentTerminalsList,
  machines: () => [],
  spaces: () => [],
  panes: () => [],
  run: (name: string, args?: unknown) => {
    runCalls.push({ name, args });
  },
  notify: (payload: Record<string, unknown>) => {
    notifyCalls.push(payload);
  },
  // A real folder watch waits for a change; one that answers at once would spin the mod's watch loop.
  watchFolder: () => new Promise<string[]>(() => {}),
  hc: (args: string[]) => currentHcHandler(args),
  layout: () => ({}),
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
  props: () => ({}),
  openOverlay: () => {},
  closeOverlay: () => {},
  settings: () => ({ zoom: currentZoom }),
  keys: () => [],
  window: () => currentWindowState,
}));
