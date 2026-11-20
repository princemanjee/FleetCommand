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

let currentExecHandler: ExecHandler = async () => ({
  code: 0,
  stdout: "",
  stderr: "",
});

const sharedStore = new Map<string, unknown>();

export function setExecHandler(fn: ExecHandler): void {
  currentExecHandler = fn;
}

export function resetSharedStore(): void {
  sharedStore.clear();
}

const chain = (): unknown =>
  new Proxy(() => chain(), {
    get: () => chain,
    apply: () => chain(),
  });

mock.module("gpui-kit", () => ({
  View: class {},
  div: () => chain(),
  svg: () => chain(),
  image: () => chain(),
}));

mock.module("gpui-base", () => ({
  h_flex: () => chain(),
  v_flex: () => chain(),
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
  pickFolder: async () => null,
  nextCommand: async () => null,
  readTextFile: async (path: string) =>
    readFile(path, "utf8").catch(() => null),
  writeTextFile: async () => {},
  shared: (k: string) => sharedStore.get(k),
  setShared: (k: string, v: unknown) => {
    sharedStore.set(k, v);
  },
  agents: () => [],
  spaces: () => [],
  panes: () => [],
  run: () => {},
  notify: () => {},
  watchFolder: async () => [],
  hc: async () => ({ code: 0, stdout: "", stderr: "" }),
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
  settings: () => ({}),
  keys: () => [],
  window: () => ({
    buttons: false,
    active: true,
    platform: process.platform,
  }),
}));
