// The berth write guard (task P30.SS1.SH1.T17): a Commander may not write the installed app
// (herdr-app's home, with the installed mods) or the fleet home. Pure rules over a file path or a
// shell command; `command-guard-hook.ts` runs them. Like the command guard (ADR 0007) it is an
// accident net, not a sandbox: a path built at run time gets through, and doctor's `berth-write`
// finding looks for what did. Standard library only.
import { homedir } from "node:os";
import { posix } from "node:path";
import { type GuardRefusal, segments } from "./command-guard.ts";

export interface WriteScope {
  /** Folders no Commander writes. */
  roots: string[];
  /** The Commander's working folder: relative targets start here. */
  cwd: string;
  home?: string;
  env?: Record<string, string | undefined>;
}

/** One comparable spelling: forward slashes, `/c/x` as `c:/x`, no `..`, lower case. */
function canon(path: string): string {
  let s = path.replace(/\\/g, "/");
  s = s.replace(/^\/([A-Za-z])(?=\/|$)/, "$1:");
  return posix.normalize(s).replace(/\/+$/, "").toLowerCase();
}

type Vars = Map<string, string>;

/** `~`, `$VAR`, `${VAR}`, `$env:VAR` and `%VAR%` replaced where the value is known. */
function expand(word: string, s: WriteScope, vars: Vars): string {
  const home = s.home ?? homedir();
  const env = s.env ?? process.env;
  const value = (name: string): string | undefined =>
    vars.get(name.toLowerCase()) ??
    (/^(home|userprofile)$/i.test(name) ? home : env[name]);
  return word
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(
      /\$env:(\w+)|\$\{(\w+)\}|\$(\w+)|%(\w+)%/gi,
      (all, a, b, c, d) => value(a ?? b ?? c ?? d) ?? all,
    );
}

function resolvePath(path: string, cwd: string): string {
  return /^([A-Za-z]:|[\\/])/.test(path) ? path : `${cwd}/${path}`;
}

/** The protected root a target lies in, or null. */
function hit(target: string, s: WriteScope, cwd: string, vars: Vars) {
  const t = canon(resolvePath(expand(target, s, vars), cwd));
  return s.roots.some((r) => t === canon(r) || t.startsWith(`${canon(r)}/`))
    ? target
    : null;
}

const refusal = (reason: string): GuardRefusal => ({
  blocked: true,
  rule: "write-outside-berth",
  reason,
});

const writeTo = (target: string) =>
  refusal(
    `it writes ${target}, which is outside your berth (the installed app and the fleet home are the owner's)`,
  );

/** A file an edit tool is about to write. */
export function checkFileWrite(
  path: string,
  s: WriteScope,
): GuardRefusal | null {
  return hit(path, s, s.cwd, new Map()) === null ? null : writeTo(path);
}

/** The files a Codex `apply_patch` call names. */
export function patchTargets(patch: string): string[] {
  return [
    ...patch.matchAll(
      /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm,
    ),
  ].map((m) => (m[1] as string).trim());
}

/** Heredoc bodies are data (a commit message, say), not commands. */
function withoutHeredocBodies(command: string): string {
  return command.replace(
    /(<<-?\s*(['"]?)([A-Za-z_]\w*)\2[^\n]*)\n[\s\S]*?\n\s*\3(?=\s|$)/g,
    "$1",
  );
}

const programName = (w: string) =>
  (w.split(/[\\/]/).pop() ?? w).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");

/** Every non-flag argument is written (or removed). */
const WRITES_ALL = new Set([
  "rm",
  "rmdir",
  "rd",
  "del",
  "erase",
  "unlink",
  "touch",
  "mkdir",
  "md",
  "tee",
  "truncate",
  "mv",
  "move",
  "remove-item",
  "ri",
  "move-item",
  "mi",
  "rename-item",
  "ren",
]);
/** The last argument (or -Destination) is written. */
const WRITES_LAST = new Set([
  "cp",
  "copy",
  "install",
  "rsync",
  "ln",
  "xcopy",
  "scp",
  "copy-item",
  "cpi",
]);
/** PowerShell writers that take the path first. */
const PS_CONTENT = new Set([
  "set-content",
  "add-content",
  "out-file",
  "new-item",
  "clear-content",
  "tee-object",
  "sc",
  "ac",
  "ni",
]);
const PS_PATH = /^-(path|literalpath|filepath|destination)$/i;
const PS_VALUED = /^-(value|itemtype|type|encoding|filter|include|exclude)$/i;
const SCRIPT_WRITES =
  /\b(writeFile|appendFile|copyFile|cpSync|rmSync|unlink|rename|mkdir|createWriteStream)(Sync)?\s*\(|\bBun\.write\b|\.write_(text|bytes)\b|\bshutil\.|\bos\.(remove|replace|rename)\b|\bopen\s*\([^)]*['"][wax]/;

/** The words of one command that name something it writes. */
function targetsOf(words: string[]): string[] {
  const prog = programName(words[0] as string);
  const out: string[] = [];
  const plain: string[] = [];
  const named: Record<string, string> = {};
  const args: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const w = words[i] as string;
    const redirect = /^(?:\d|\*)?>>?\|?(.*)$/.exec(w) ?? />>?([^>=]+)$/.exec(w);
    if (redirect !== null) {
      const target = redirect[1] || words[++i];
      if (target !== undefined && target !== "") out.push(target);
      continue;
    }
    args.push(w);
    if (PS_PATH.test(w)) named[w.slice(1).toLowerCase()] = words[++i] ?? "";
    else if (PS_VALUED.test(w)) i++;
    else if (!w.startsWith("-") && !/^\/[a-z]{1,2}$/i.test(w)) plain.push(w);
  }
  if (WRITES_ALL.has(prog))
    out.push(...plain.flatMap((p) => p.split(",")), ...Object.values(named));
  else if (WRITES_LAST.has(prog)) {
    const last = named.destination ?? plain.at(-1);
    if (last !== undefined && (named.destination || plain.length > 1))
      out.push(last);
  } else if (prog === "robocopy" && plain[1] !== undefined) out.push(plain[1]);
  else if (PS_CONTENT.has(prog)) {
    const path = named.path ?? named.literalpath ?? named.filepath ?? plain[0];
    if (path !== undefined) out.push(path);
  } else if (
    prog === "sed" &&
    args.some((a) => /^(-[a-z]*i|--in-place)/.test(a))
  )
    out.push(...plain.slice(1));
  else if (prog === "dd")
    out.push(...args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  return out;
}

/** Whether the words run the installer, which copies the berth's UI over the installed one. */
function installsUi(words: string[]): boolean {
  const w = words.map(programName);
  const line = w.join(" ");
  if (w.includes("--dry-run")) return false;
  return (
    /^bun (run )?(upgrade|scripts\/upgrade\.ts)\b/.test(line) ||
    /^bun (run )?scripts\/upgrade\.ts\b/.test(words.join(" ")) ||
    /^(fleetctl|bun (run )?(fleetctl|cli\.ts)) (install ui|upgrade)\b/.test(
      line,
    )
  );
}

function check(
  command: string,
  s: WriteScope,
  start: string,
  depth: number,
): GuardRefusal | null {
  let cwd = start;
  const vars: Vars = new Map();
  let ownHome = false;
  for (const raw of segments(withoutHeredocBodies(command))) {
    let words = raw;
    // `D=x`, `export D=x` and PowerShell's `$d = x`.
    const ps = /^\$(\w+)$/.exec(words[0] ?? "");
    if (ps !== null && words[1] === "=" && words[2] !== undefined) {
      vars.set((ps[1] as string).toLowerCase(), expand(words[2], s, vars));
      continue;
    }
    while (words.length > 0) {
      const first = words[0] as string;
      const set = /^([A-Za-z_]\w*)=(.*)$/.exec(first);
      if (set !== null) {
        if (set[1] === "HERDR_APP_HOME") ownHome = true;
        vars.set(
          (set[1] as string).toLowerCase(),
          expand(set[2] as string, s, vars),
        );
      } else if (
        !/^(sudo|env|command|exec|nohup|time|then|do|else|export|call|!|\{)$/.test(
          first,
        )
      )
        break;
      words = words.slice(1);
    }
    if (words.length === 0) continue;
    if (/^\$env:herdr_app_home/i.test(words[0] as string)) ownHome = true;
    const prog = programName(words[0] as string);
    if (/^(cd|pushd|set-location|sl|chdir)$/.test(prog)) {
      const to = words.slice(1).find((w) => !w.startsWith("-") && w !== "/d");
      if (to !== undefined) cwd = resolvePath(expand(to, s, vars), cwd);
      continue;
    }
    if (!ownHome && installsUi(words))
      return refusal(
        "it installs this berth's UI over the installed app, which is outside your berth; only accepted work is installed",
      );
    for (const t of targetsOf(words))
      if (hit(t, s, cwd, vars) !== null) return writeTo(t);
    if (depth < 3 && /^(bash|sh|zsh|pwsh|powershell|cmd)$/.test(prog)) {
      const i = words.findIndex((w) => /^(-l?c|-command|\/c|\/k)$/i.test(w));
      if (i >= 0) {
        const inner = check(words.slice(i + 1).join(" "), s, cwd, depth + 1);
        if (inner !== null) return inner;
      }
    }
  }
  // An interpreter's script that writes and names a protected folder.
  if (
    depth === 0 &&
    /\b(node|bun|deno|python[0-9.]*|py|perl|ruby)\b/.test(command) &&
    SCRIPT_WRITES.test(command)
  ) {
    const text = canon(command.replace(/\\\\/g, "\\"));
    const root = s.roots.find((r) => text.includes(canon(r)));
    if (root !== undefined) return writeTo(root);
  }
  return null;
}

/** A shell command about to run. */
export function checkShellWrite(
  command: string,
  s: WriteScope,
): GuardRefusal | null {
  return check(command, s, s.cwd, 0);
}

export function writeRefusalMessage(v: GuardRefusal, task: string): string {
  return [
    `Berth guard: refused. ${v.reason.charAt(0).toUpperCase()}${v.reason.slice(1)}.`,
    "Write only inside your berth. Reports, messages and secrets go through fleetctl verbs.",
    "Do not retry this another way. If the task cannot be done without it, run",
    `fleetctl report blocked "the berth guard refused a write" --key guard-refused (task ${task}).`,
  ].join(" ");
}
