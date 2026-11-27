// Which editor a machine's Editor tab opens (task P8.SS1.SH1.T32).
// The owner picks one per machine in Settings, from the editors found installed, or gives a command of
// their own. A terminal editor (nano, vim, Helix…) runs on the machine in a terminal pane; an app editor
// (VS Code, Cursor, Trae, Antigravity, Notepad++…) runs on this computer as its own window, and reaches
// another machine over SSH when it can (the VS Code family's Remote-SSH, Zed's ssh:// address).
// Neovim is the IDE the Editor tab already ships (it runs here and edits the machine over SSH); it stays
// the default wherever it is installed. The choice lives in the fleet home's settings.json as `editors`.
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  type EditorHost,
  findEditor,
  localHost,
  noEditorMessage,
  splitCommand,
  sshHost,
} from "./editor-find.ts";
import {
  ensureFleetHome,
  type FleetHomeOptions,
  type FleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { type Platform, programInvocation } from "./paths.ts";

export type EditorKind = "terminal" | "gui";

/** One editor the app knows how to find and start. */
export interface KnownEditor {
  id: string;
  name: string;
  kind: EditorKind;
  /** Program names looked up on the PATH, in order. */
  programs: string[];
  /** Arguments that always go first (e.g. emacs in a terminal). */
  args?: string[];
  /** Install places off the PATH; `%VAR%` is read from the machine's environment. */
  windows?: string[];
  mac?: string[];
  /** Only on this system. */
  only?: "windows" | "posix";
  /** How an app editor opens another machine: none, the VS Code family's Remote-SSH, or Zed's ssh:// address. */
  remote?: "ssh-remote" | "zed";
  /** A PATH hit that is really another editor's shim (Cursor puts its own `code` on the PATH). */
  notFrom?: RegExp;
}

const LAD = "%LOCALAPPDATA%\\Programs";
const PF = "%ProgramFiles%";
const PF86 = "%ProgramFiles(x86)%";
const APP = (bundle: string, bin: string) =>
  `/Applications/${bundle}.app/Contents/Resources/app/bin/${bin}`;

/** Every editor the Settings list can offer, in the order it is shown. Neovim first: it is the default. */
export const KNOWN_EDITORS: readonly KnownEditor[] = [
  {
    id: "neovim",
    name: "Neovim",
    kind: "terminal",
    programs: ["nvim"],
    windows: [`${PF}\\Neovim\\bin\\nvim.exe`],
    mac: ["/opt/homebrew/bin/nvim", "/usr/local/bin/nvim"],
  },
  {
    id: "vscode",
    name: "VS Code",
    kind: "gui",
    programs: ["code"],
    notFrom: /cursor|windsurf|trae|antigravity|codeBin/i,
    windows: [
      `${LAD}\\Microsoft VS Code\\bin\\code.cmd`,
      `${PF}\\Microsoft VS Code\\bin\\code.cmd`,
    ],
    mac: [APP("Visual Studio Code", "code")],
    remote: "ssh-remote",
  },
  {
    id: "cursor",
    name: "Cursor",
    kind: "gui",
    programs: ["cursor"],
    windows: [`${LAD}\\cursor\\resources\\app\\bin\\cursor.cmd`],
    mac: [APP("Cursor", "cursor")],
    remote: "ssh-remote",
  },
  {
    id: "trae",
    name: "Trae",
    kind: "gui",
    programs: ["trae"],
    windows: [`${LAD}\\Trae\\bin\\trae.cmd`],
    mac: [APP("Trae", "trae")],
    remote: "ssh-remote",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    kind: "gui",
    programs: ["antigravity", "antigravity-ide"],
    windows: [
      `${LAD}\\Antigravity IDE\\bin\\antigravity-ide.cmd`,
      `${LAD}\\Antigravity\\bin\\antigravity.cmd`,
    ],
    mac: [
      APP("Antigravity", "antigravity"),
      APP("Antigravity IDE", "antigravity-ide"),
    ],
    remote: "ssh-remote",
  },
  {
    id: "windsurf",
    name: "Windsurf",
    kind: "gui",
    programs: ["windsurf"],
    windows: [`${LAD}\\Windsurf\\bin\\windsurf.cmd`],
    mac: [APP("Windsurf", "windsurf")],
    remote: "ssh-remote",
  },
  {
    id: "zed",
    name: "Zed",
    kind: "gui",
    programs: ["zed"],
    windows: [`${LAD}\\Zed\\bin\\zed.exe`],
    mac: ["/Applications/Zed.app/Contents/MacOS/cli"],
    remote: "zed",
  },
  {
    id: "sublime",
    name: "Sublime Text",
    kind: "gui",
    programs: ["subl"],
    windows: [`${PF}\\Sublime Text\\subl.exe`],
    mac: ["/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl"],
  },
  {
    id: "notepadpp",
    name: "Notepad++",
    kind: "gui",
    programs: ["notepad++"],
    windows: [
      `${PF}\\Notepad++\\notepad++.exe`,
      `${PF86}\\Notepad++\\notepad++.exe`,
    ],
    only: "windows",
  },
  {
    id: "notepad",
    name: "Notepad",
    kind: "gui",
    programs: ["notepad"],
    only: "windows",
  },
  { id: "vim", name: "Vim", kind: "terminal", programs: ["vim"] },
  { id: "nano", name: "nano", kind: "terminal", programs: ["nano"] },
  { id: "micro", name: "micro", kind: "terminal", programs: ["micro"] },
  { id: "helix", name: "Helix", kind: "terminal", programs: ["hx", "helix"] },
  {
    id: "emacs",
    name: "Emacs",
    kind: "terminal",
    programs: ["emacs"],
    args: ["-nw"],
  },
  { id: "vi", name: "vi", kind: "terminal", programs: ["vi"] },
];

export const knownEditor = (id: string): KnownEditor | undefined =>
  KNOWN_EDITORS.find((e) => e.id === id);

/** What the owner saved for a machine: a known editor, or a command of their own. */
export type EditorSetting =
  | { id: string }
  | { command: string; kind: EditorKind };

/** An editor found where it would run. */
export interface FoundEditor {
  id: string;
  name: string;
  kind: EditorKind;
  path: string;
  args: string[];
  /** Runs on this computer (every app editor, and Neovim, the IDE that edits over SSH). */
  here: boolean;
}

/** The editors a machine can use: terminal editors on the machine, app editors (and Neovim) on this computer. */
export interface EditorList {
  machine: string;
  where: string;
  /** True when the machine is not this computer (reached over SSH). */
  remote: boolean;
  editors: FoundEditor[];
  choice: EditorSetting | null;
  /** "neovim" when nothing chosen opens Neovim; null = the plain search (editor setting, $VISUAL, $EDITOR, vim, nano…). */
  default: string | null;
  error?: string;
}

const expand = async (host: EditorHost, p: string): Promise<string | null> => {
  let bad = false;
  const parts = await Promise.all(
    p.split(/(%[^%]+%)/).map(async (s) => {
      if (!/^%[^%]+%$/.test(s)) return s;
      const v = await host.env(s.slice(1, -1));
      if (!v) bad = true;
      return v ?? "";
    }),
  );
  return bad ? null : parts.join("");
};

/** Every known editor of `kinds` that `host` has, in catalog order. */
export async function detectEditors(
  host: EditorHost,
  filter: (e: KnownEditor) => boolean = () => true,
): Promise<{ id: string; path: string }[]> {
  const win = host.platform === "windows";
  const list = KNOWN_EDITORS.filter(
    (e) => filter(e) && (!e.only || e.only === (win ? "windows" : "posix")),
  );
  const probes = new Map<string, string[]>();
  for (const e of list) {
    const extra = win ? (e.windows ?? []) : (e.mac ?? []);
    // Install places first: a name on the PATH may be another editor's shim.
    const places: string[] = [];
    for (const x of extra) {
      const full = await expand(host, x);
      if (full) places.push(full);
    }
    places.push(...e.programs);
    probes.set(e.id, places);
  }
  const all = [...new Set([...probes.values()].flat())];
  const hits = all.length ? await host.which(all) : {};
  const out: { id: string; path: string }[] = [];
  for (const e of list) {
    const hit = (probes.get(e.id) ?? [])
      .map((n) => hits[n])
      .find(
        (h) =>
          h &&
          !(
            e.notFrom &&
            e.programs.some((n) => hits[n] === h) &&
            e.notFrom.test(h)
          ),
      );
    if (hit) out.push({ id: e.id, path: hit });
  }
  return out;
}

/** The saved choice for a machine (null = the default). */
export function editorSettingFor(
  settings: FleetSettings | null,
  machine: string,
): EditorSetting | null {
  const v = settings?.editors?.[machine];
  return v ?? null;
}

/** Checks a value before it is saved; returns the problem, or null. */
export function checkEditorSetting(v: EditorSetting): string | null {
  if ("id" in v)
    return knownEditor(v.id)
      ? null
      : `unknown editor: ${v.id} (known: ${KNOWN_EDITORS.map((e) => e.id).join(", ")})`;
  if (!splitCommand(v.command).program) return "the command is empty";
  return v.kind === "terminal" || v.kind === "gui"
    ? null
    : "kind must be terminal or gui";
}

export function setEditorSetting(
  machine: string,
  value: EditorSetting | null,
  opts: FleetHomeOptions = {},
): void {
  if (!machine.trim()) throw new Error("name the machine");
  if (value) {
    const bad = checkEditorSetting(value);
    if (bad) throw new Error(bad);
  }
  const { homeDir, settings } = ensureFleetHome(opts);
  const editors = { ...(settings.editors ?? {}) };
  if (value) editors[machine] = value;
  else delete editors[machine];
  const next: FleetSettings = { ...settings, editors };
  if (!Object.keys(editors).length) delete next.editors;
  writeFleetSettings(homeDir, next);
}

/** Lists what a machine can use. `target` is the machine (null = this computer), `here` this computer. */
export async function listEditors(
  machine: string,
  here: EditorHost,
  target: EditorHost | null,
  choice: EditorSetting | null,
): Promise<EditorList> {
  const remote = target !== null;
  const found: FoundEditor[] = [];
  const mk = (id: string, path: string, isHere: boolean): FoundEditor => {
    const k = knownEditor(id) as KnownEditor;
    return {
      id,
      name: k.name,
      kind: k.kind,
      path,
      args: k.args ?? [],
      here: isHere,
    };
  };
  // Here: Neovim (the IDE) and the app editors; on another machine only the app editors that reach it.
  const local = await detectEditors(
    here,
    (e) =>
      e.id === "neovim" ||
      (e.kind === "gui" && (!remote || Boolean(e.remote))) ||
      (!remote && e.kind === "terminal"),
  );
  for (const h of local) found.push(mk(h.id, h.path, true));
  let error: string | undefined;
  if (remote) {
    const there = await detectEditors(
      target,
      (e) => e.kind === "terminal" && e.id !== "neovim",
    );
    for (const h of there) found.push(mk(h.id, h.path, false));
    const f = target.failure?.();
    if (f) error = `Could not check ${target.where}: ${f}`;
  }
  const order = (id: string) => KNOWN_EDITORS.findIndex((e) => e.id === id);
  found.sort((a, b) => order(a.id) - order(b.id));
  return {
    machine,
    where: (target ?? here).where,
    remote,
    editors: found,
    choice,
    default: found.some((e) => e.id === "neovim") ? "neovim" : null,
    ...(error ? { error } : {}),
  };
}

/** What opening the Editor tab does. */
export type EditorPlan =
  | { action: "neovim"; name: "Neovim"; chosen: boolean }
  | { action: "terminal"; name: string; argv: string[]; chosen: boolean }
  | { action: "gui"; name: string; argv: string[]; chosen: boolean }
  | { action: "none"; message: string; chosen: boolean };

/** How an app editor opens the machine: here as is, elsewhere through its SSH address. */
export function guiArgv(
  e: { id: string; path: string; args: string[] },
  ssh: string | null,
  remoteHome: string | null,
): string[] | null {
  const base = [e.path, ...e.args];
  if (!ssh) return base;
  const k = knownEditor(e.id);
  const dir = remoteHome?.trim() || "/";
  if (k?.remote === "ssh-remote")
    return [...base, "--remote", `ssh-remote+${ssh}`, dir];
  if (k?.remote === "zed")
    return [...base, `ssh://${ssh}${dir.startsWith("/") ? "" : "/"}${dir}`];
  return null;
}

/**
 * Decides what the Editor tab opens for a machine. `fallback` is the plain editor search on the
 * machine (the editor setting, $VISUAL, $EDITOR, vim, nano…), used when nothing is chosen and Neovim
 * is not installed here.
 */
export async function planEditor(
  list: EditorList,
  opts: {
    ssh: string | null;
    remoteHome: string | null;
    fallback: () => Promise<
      { name: string; path: string; args: string[] } | string
    >;
  },
): Promise<EditorPlan> {
  const c = list.choice;
  const chosen = c !== null;
  if (c && "command" in c) {
    const { program, args } = splitCommand(c.command);
    return c.kind === "gui"
      ? { action: "gui", name: program, argv: [program, ...args], chosen }
      : { action: "terminal", name: program, argv: [program, ...args], chosen };
  }
  const id = c && "id" in c ? c.id : null;
  if (id) {
    const k = knownEditor(id);
    const hit = list.editors.find((e) => e.id === id);
    if (id === "neovim") return { action: "neovim", name: "Neovim", chosen };
    if (!k || !hit)
      return {
        action: "none",
        chosen,
        message: `${k?.name ?? id} is chosen for ${list.machine} but was not found ${k?.kind === "gui" || !list.remote ? "on this computer" : `on ${list.where}`}. Pick another editor in Settings, or install it.`,
      };
    if (hit.kind === "terminal")
      return {
        action: "terminal",
        name: hit.name,
        argv: [hit.path, ...hit.args],
        chosen,
      };
    const argv = guiArgv(hit, list.remote ? opts.ssh : null, opts.remoteHome);
    if (!argv)
      return {
        action: "none",
        chosen,
        message: `${hit.name} cannot open files on another machine. Pick another editor for ${list.machine} in Settings.`,
      };
    return { action: "gui", name: hit.name, argv, chosen };
  }
  if (list.editors.some((e) => e.id === "neovim"))
    return { action: "neovim", name: "Neovim", chosen };
  const f = await opts.fallback();
  if (typeof f === "string") return { action: "none", chosen, message: f };
  return {
    action: "terminal",
    name: f.name,
    argv: [f.path, ...f.args],
    chosen,
  };
}

/** Starts an app editor as its own window; it outlives fleetctl. */
export function launchDetached(
  argv: string[],
  platform: Platform = process.platform as Platform,
): Promise<string | null> {
  const [cmd, ...args] = argv;
  if (!cmd) return Promise.resolve("no program");
  return new Promise((done) => {
    try {
      const inv = programInvocation(cmd, args, platform);
      const child = spawn(inv.command, inv.args, {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        ...(inv.windowsVerbatimArguments
          ? { windowsVerbatimArguments: true }
          : {}),
      });
      child.once("error", (e) => done(e.message));
      child.once("spawn", () => {
        child.unref();
        done(null);
      });
    } catch (e) {
      done((e as Error).message);
    }
  });
}

export const EDITOR_USAGE =
  "Usage: fleetctl screen editor list <machine> [--ssh <login>] | editor set <machine> <id> | editor set <machine> --command <cmd> [--gui] | editor reset <machine> | editor open <machine> [--ssh <login>] [--path <folder or file>] [--dry-run]  (always JSON)";

/**
 * What an app editor on this computer is given to open (task P8.SS1.SH1.T10: it opened an empty window).
 * The VS Code family and a custom command take a folder or a file; Notepad++ opens a folder as its workspace;
 * Notepad opens files only.
 */
export function openTarget(
  id: string | null,
  path: string,
  isDir: boolean,
  running = false,
): string[] {
  // A Notepad++ already running takes what a new notepad++.exe hands it, but drops -openFoldersAsWorkspace
  // (task P8.SS1.SH1.T33: the folder never showed). A window of its own shows the folder; -nosession keeps
  // the running one's session file as it is.
  if (id === "notepadpp" && isDir)
    return running
      ? ["-multiInst", "-nosession", "-openFoldersAsWorkspace", path]
      : ["-openFoldersAsWorkspace", path];
  if (id === "notepad" && isDir) return [];
  return [path];
}
const isDirHere = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The full path Notepad++ is handed (task P8.SS1.SH1.T33). The hand-off to a running Notepad++ reads a path
 * against its own folder, so "~/x" or "notes.txt" named a file that is not there; the running window then
 * asked "Create new file?" in a box behind other windows and the hand-off waited on it. "~" and a relative
 * path start at the home folder, the folder an app editor opens when none is given.
 */
export function fullLocalPath(path: string, home: string = homedir()): string {
  const p = path.trim();
  if (p === "~") return home;
  if (/^~[\\/]/.test(p)) return resolve(home, p.slice(2));
  return resolve(home, p);
}

/** True when a program of this image name runs on this computer (Windows only; elsewhere false). */
export function isRunningHere(image: string): Promise<boolean> {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise((done) => {
    execFile(
      "tasklist",
      ["/FI", `IMAGENAME eq ${image}`, "/NH", "/FO", "CSV"],
      { windowsHide: true, timeout: 10000 },
      (e, stdout) =>
        done(
          !e &&
            String(stdout).toLowerCase().includes(`"${image.toLowerCase()}"`),
        ),
    );
  });
}

export interface EditorCommandDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: FleetHomeOptions;
  here?: EditorHost;
  remote?: (login: string) => EditorHost;
  launch?: (argv: string[]) => Promise<string | null>;
  /** Whether a program (by image name, e.g. "notepad++.exe") already runs here. */
  running?: (image: string) => Promise<boolean>;
  /** The home folder a "~" or relative path starts at. */
  homeDir?: string;
}

/** `fleetctl screen editor …` (see EDITOR_USAGE). */
export async function runEditorCommand(
  args: string[],
  deps: EditorCommandDeps,
): Promise<number> {
  const { out, err } = deps;
  const [verb, machine, ...rest] = args;
  if (!verb || !machine || !["list", "set", "reset", "open"].includes(verb)) {
    err(EDITOR_USAGE);
    return 1;
  }
  let ssh: string | null = null;
  let command: string | null = null;
  let gui = false;
  let dry = false;
  let path: string | null = null;
  const pos: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--ssh" && rest[i + 1] !== undefined) ssh = rest[++i] as string;
    else if (a === "--path" && rest[i + 1] !== undefined)
      path = (rest[++i] as string).trim() || null;
    else if (a === "--command" && rest[i + 1] !== undefined)
      command = rest[++i] as string;
    else if (a === "--gui") gui = true;
    else if (a === "--dry-run") dry = true;
    else if (a === "--json") {
      // always JSON
    } else if (a.startsWith("--")) {
      err(`fleetctl screen editor: unexpected argument: ${a}`);
      return 1;
    } else pos.push(a);
  }
  try {
    if (verb === "set" || verb === "reset") {
      const value: EditorSetting | null =
        verb === "reset"
          ? null
          : command !== null
            ? { command, kind: gui ? "gui" : "terminal" }
            : pos[0]
              ? { id: pos[0] }
              : null;
      if (verb === "set" && !value) {
        err(EDITOR_USAGE);
        return 1;
      }
      setEditorSetting(machine, value, deps.home);
      out(JSON.stringify({ machine, choice: value }));
      return 0;
    }
    const settings = readFleetSettings(getFleetHome(deps.home));
    const here = deps.here ?? localHost();
    const target = ssh ? (deps.remote ?? ((l) => sshHost(l)))(ssh) : null;
    const list = await listEditors(
      machine,
      here,
      target,
      editorSettingFor(settings, machine),
    );
    if (verb === "list") {
      out(JSON.stringify(list));
      return 0;
    }
    const plan = await planEditor(list, {
      ssh,
      // On another machine the VS Code family opens this folder over Remote-SSH (the home folder when none is given).
      remoteHome: target ? (path ?? (await target.env("HOME")) ?? null) : null,
      fallback: async () => {
        const r = await findEditor(target ?? here, settings?.editor);
        return r.found ?? noEditorMessage(r);
      },
    });
    let launched: string | null | undefined;
    // A command of the owner's own is a program name: find it here (a Windows .cmd shim needs its path).
    if (plan.action === "gui" && plan.argv[0] && !/[\\/]/.test(plan.argv[0])) {
      const w = await here.which([plan.argv[0]]);
      const hit = w[plan.argv[0]];
      if (hit) plan.argv[0] = hit;
    }
    // Here, the app editor opens the folder or file it is given, not an empty window.
    let shown: EditorPlan = plan;
    if (plan.action === "gui" && path && !ssh) {
      const c = list.choice;
      const id = c && "id" in c ? c.id : null;
      if (id === "notepadpp") {
        const full = fullLocalPath(path, deps.homeDir);
        if (!existsSync(full))
          shown = {
            action: "none",
            chosen: plan.chosen,
            message: `${full} is not on this computer, so Notepad++ cannot open it. Check the path.`,
          };
        else {
          const dir = isDirHere(full);
          const running = dir
            ? await (deps.running ?? isRunningHere)("notepad++.exe")
            : false;
          plan.argv.push(...openTarget(id, full, dir, running));
        }
      } else plan.argv.push(...openTarget(id, path, isDirHere(path)));
    }
    if (shown.action === "gui" && !dry)
      launched = await (deps.launch ?? ((a) => launchDetached(a)))(shown.argv);
    out(
      JSON.stringify({
        ...shown,
        machine,
        where: list.where,
        ...(launched !== undefined
          ? {
              launched: launched === null,
              ...(launched ? { error: launched } : {}),
            }
          : {}),
      }),
    );
    return 0;
  } catch (e) {
    err(`fleetctl screen editor: ${(e as Error).message}`);
    return 1;
  }
}
