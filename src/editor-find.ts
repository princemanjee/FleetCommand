// Which text editor the Editor page of FleetView can start on a machine (task 168).
// Order: the editor the owner configured (the FleetCommand setting `editor`, then $VISUAL, then
// $EDITOR), then nvim, vim, vi, nano, and on Windows also the vim that ships with Git for Windows
// and finally notepad. The check runs on the machine where the editor will run: this one, or a
// remote one over ssh. The mod only starts what this reports; it holds no per-system code.
import { spawnSync } from "node:child_process";
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";

/** Editors tried after the configured ones, in order. */
export const SEARCH_ORDER = ["nvim", "vim", "vi", "nano"] as const;

export interface EditorChoice {
  /** Short name shown to the owner, e.g. "vim". */
  name: string;
  /** Program to start (a full path when one was found). */
  path: string;
  /** Arguments that go before the file, from a configured editor such as "code -w". */
  args: string[];
  source: "setting" | "VISUAL" | "EDITOR" | "search";
}

export interface EditorReport {
  found: EditorChoice | null;
  /** Every name that was looked for, in order. */
  looked: string[];
  /** Where it was looked: "this computer" or the ssh target. */
  where: string;
  platform: "windows" | "posix";
  /** Set when the machine could not be asked at all (ssh failed). */
  error?: string;
}

/** What the check needs from a machine: its environment and its PATH. */
export interface EditorHost {
  where: string;
  platform: "windows" | "posix";
  env(name: string): Promise<string | undefined>;
  /** Resolve each name (or absolute path) to a runnable file, or null. */
  which(names: string[]): Promise<Record<string, string | null>>;
  /** Why the machine could not be asked, once it failed. */
  failure?(): string | null;
}

/** "code -w" -> program "code", args ["-w"]; a quoted program may hold spaces. */
export function splitCommand(value: string): {
  program: string;
  args: string[];
} {
  const parts = value.trim().match(/"[^"]*"|\S+/g) ?? [];
  const unq = parts.map((s) => s.replace(/^"(.*)"$/, "$1"));
  return { program: unq[0] ?? "", args: unq.slice(1) };
}

const baseName = (p: string): string =>
  (p.split(/[\\/]/).pop() ?? p).replace(/\.(exe|cmd|bat|com)$/i, "");

export async function findEditor(
  host: EditorHost,
  setting?: string,
): Promise<EditorReport> {
  const looked: string[] = [];
  const note = (s: string) => {
    if (!looked.includes(s)) looked.push(s);
  };
  const done = (found: EditorChoice | null): EditorReport => {
    const error = !found ? host.failure?.() : null;
    return {
      found,
      looked,
      where: host.where,
      platform: host.platform,
      ...(error ? { error } : {}),
    };
  };
  const configured: { raw: string; source: EditorChoice["source"] }[] = [];
  if (setting?.trim()) configured.push({ raw: setting, source: "setting" });
  const visual = (await host.env("VISUAL"))?.trim();
  if (visual) configured.push({ raw: visual, source: "VISUAL" });
  const editorEnv = (await host.env("EDITOR"))?.trim();
  if (editorEnv) configured.push({ raw: editorEnv, source: "EDITOR" });
  const named = configured.map((c) => ({ ...c, ...splitCommand(c.raw) }));
  const win = host.platform === "windows";
  const hits = await host.which([
    ...named.map((c) => c.program).filter(Boolean),
    ...SEARCH_ORDER,
    ...(win ? ["git", "notepad"] : []),
  ]);
  for (const c of named) {
    note(
      c.source === "setting"
        ? `the editor setting (${c.program})`
        : `$${c.source} (${c.program})`,
    );
    const hit = c.program ? hits[c.program] : null;
    if (hit)
      return done({
        name: baseName(hit),
        path: hit,
        args: c.args,
        source: c.source,
      });
  }
  for (const n of SEARCH_ORDER) {
    note(n);
    const hit = hits[n];
    if (hit) return done({ name: n, path: hit, args: [], source: "search" });
  }
  if (win) {
    note("vim from Git for Windows");
    const pf = await host.env("ProgramFiles");
    const p = { platform: "win32" as Platform };
    const roots: string[] = [];
    if (hits.git) roots.push(joinPath(p, hits.git, "..", ".."));
    if (pf) roots.push(joinPath(p, pf, "Git"));
    const probes = roots.flatMap((r) => [
      joinPath(p, r, "usr", "bin", "vim.exe"),
      joinPath(p, r, "bin", "vim.exe"),
    ]);
    const gv = probes.length ? await host.which(probes) : {};
    const gvim = probes.find((x) => gv[x]);
    if (gvim)
      return done({
        name: "vim (Git for Windows)",
        path: gv[gvim] as string,
        args: [],
        source: "search",
      });
    note("notepad");
    if (hits.notepad)
      return done({
        name: "notepad",
        path: hits.notepad,
        args: [],
        source: "search",
      });
  }
  return done(null);
}

/** The sentence the page shows when nothing was started. */
export function noEditorMessage(r: EditorReport): string {
  if (r.error) return `Could not check ${r.where} for an editor: ${r.error}`;
  return `No text editor was found on ${r.where}. Looked for: ${r.looked.join(", ")}. Set the editor setting, $VISUAL or $EDITOR, or install one of them.`;
}

/** The check for this computer. */
export function localHost(
  platform: Platform = process.platform as Platform,
  env: Record<string, string | undefined> = process.env,
): EditorHost {
  const win = platform === "win32";
  const envGet = (n: string) =>
    win
      ? Object.entries(env).find(
          ([k]) => k.toLowerCase() === n.toLowerCase(),
        )?.[1]
      : env[n];
  return {
    where: "this computer",
    platform: win ? "windows" : "posix",
    env: async (n) => envGet(n),
    which: async (names) => {
      const out: Record<string, string | null> = {};
      const extra = win ? [] : ["/opt/homebrew/bin", "/usr/local/bin"];
      const pathEnv = [envGet("PATH") ?? "", ...extra]
        .filter(Boolean)
        .join(win ? ";" : ":");
      for (const n of names)
        out[n] =
          resolveProgram(n, {
            platform,
            pathEnv,
            pathExt: envGet("PATHEXT"),
            isFile: fsIsFile(platform),
          }) ?? null;
      return out;
    },
  };
}

// One short script, run by the remote machine's own shell. The names follow it as arguments and
// each is checked to be plain before it is sent.
const REMOTE_SCRIPT =
  'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"; export PATH; ' +
  'printf "ENV VISUAL %s\\n" "$VISUAL"; printf "ENV EDITOR %s\\n" "$EDITOR"; printf "ENV HOME %s\\n" "$HOME"; ' +
  'for n in "$@"; do p=$(command -v "$n" 2>/dev/null); ' +
  'if [ -n "$p" ] && [ -x "$p" ] && [ ! -d "$p" ]; then printf "FOUND %s\\t%s\\n" "$n" "$p"; fi; done';
const PLAIN = /^[A-Za-z0-9._+/~-]+$/;

export type Spawn = (
  cmd: string,
  args: string[],
) => { status: number | null; stdout: string; stderr: string };

const realSpawn: Spawn = (cmd, args) => {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  });
  return {
    status: r.status,
    stdout: String(r.stdout ?? ""),
    stderr: String(r.stderr ?? r.error?.message ?? ""),
  };
};

// The same check for a Windows machine, whose ssh shell is cmd.exe (task P1.SS2.SH1.T10: from the Mac the PC's
// row in Settings > Editor said "Could not check …: The system cannot find the path specified", the answer
// cmd.exe gives to `sh -c`). PowerShell runs it from -EncodedCommand, so nothing in it is quoted for cmd.exe.
const WIN_NAME = /^[A-Za-z0-9._+\\/:~ ()-]+$/;
export function windowsProbe(names: string[]): string {
  const list = names
    .filter((n) => WIN_NAME.test(n))
    .map((n) => `'${n.replace(/'/g, "''")}'`)
    .join(",");
  const script =
    "$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'; " +
    "'WINDOWS'; 'ENV VISUAL ' + $env:VISUAL; 'ENV EDITOR ' + $env:EDITOR; 'ENV HOME ' + $env:USERPROFILE; " +
    "'ENV ProgramFiles ' + $env:ProgramFiles; " +
    `foreach ($n in @(${list})) { $c = Get-Command -CommandType Application -Name $n | Select-Object -First 1; ` +
    'if ($c) { "FOUND $n`t$($c.Source)" } }; exit 0';
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
}

/** The check for another machine, over ssh with the given login ("user@host" or an alias). */
export function sshHost(target: string, spawn: Spawn = realSpawn): EditorHost {
  let failure: string | null = null;
  // "posix" until the sh script fails on a machine ssh reached and PowerShell answers there.
  let platform: "windows" | "posix" = "posix";
  const run = (command: string) =>
    spawn("ssh", [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "--",
      target,
      command,
    ]);
  const ask = (names: string[]) => {
    const posix = () =>
      run(
        `sh -c '${REMOTE_SCRIPT}' sh ${names.filter((n) => PLAIN.test(n)).join(" ")}`,
      );
    let r = platform === "windows" ? run(windowsProbe(names)) : posix();
    // 255 is ssh's own failure (not reached): asking again in another shell would not help.
    if (r.status !== 0 && r.status !== 255 && platform === "posix") {
      const w = run(windowsProbe(names));
      if (w.status === 0 && /^WINDOWS\r?$/m.test(w.stdout)) {
        platform = "windows";
        r = w;
      }
    }
    const env: Record<string, string> = {};
    const found: Record<string, string> = {};
    if (r.status !== 0) {
      failure =
        (r.stderr.trim().split(/\r?\n/).pop() ?? "").trim() ||
        `ssh exited with ${r.status}`;
      return { env, found };
    }
    failure = null;
    for (const line of r.stdout.split(/\r?\n/)) {
      const e = line.match(/^ENV (\w+) ?(.*)$/);
      if (e) env[e[1] as string] = e[2] as string;
      const f = line.match(/^FOUND ([^\t]+)\t(.+)$/);
      if (f) found[f[1] as string] = f[2] as string;
    }
    return { env, found };
  };
  let envCache: Record<string, string> | null = null;
  return {
    where: target,
    get platform() {
      return platform;
    },
    env: async (n) => {
      envCache ??= ask([]).env;
      return envCache[n];
    },
    which: async (names) => {
      const got = ask(names).found;
      const out: Record<string, string | null> = {};
      for (const n of names) out[n] = got[n] ?? null;
      return out;
    },
    failure: () => failure,
  };
}
