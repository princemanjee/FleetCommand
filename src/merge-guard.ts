// The two guards `fleetctl ship merge` puts in front of a merge (plan task P8.SS1.SH1.T54):
// a branch may not quietly change the rules it is checked by (biome.json, tsconfig.json or the
// package.json scripts) unless its Task names the file, and the merged tree must pass the
// repository's own `check` script, run in a temporary worktree outside the repository so no
// parent folder's configuration is picked up. Workers had reported done after deleting
// biome.json or setting biome `root: false`; these guards catch both before anything moves.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** Files whose change alters how a branch is checked. Matched by name at any depth. */
export const GUARDED_CONFIGS = ["biome.json", "biome.jsonc", "tsconfig.json"];

function git(
  cwd: string,
  args: string[],
): { status: number; out: string; err: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status ?? 1,
    out: r.stdout ?? "",
    err: (r.stderr ?? "").trim(),
  };
}

/** The `scripts` of package.json at `rev:path`, or undefined where there is no such file. */
function scriptsAt(
  root: string,
  rev: string,
  path: string,
): Record<string, unknown> | undefined {
  const r = git(root, ["show", `${rev}:${path}`]);
  if (r.status !== 0) return undefined;
  try {
    const s = (JSON.parse(r.out) as { scripts?: unknown }).scripts;
    return s !== null && typeof s === "object"
      ? (s as Record<string, unknown>)
      : {};
  } catch {
    // A package.json that no longer parses has lost its scripts.
    return { "(unreadable package.json)": true };
  }
}

function sameScripts(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  const norm = (s: Record<string, unknown> | undefined) =>
    JSON.stringify(
      Object.entries(s ?? {}).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
    );
  return norm(a) === norm(b);
}

/** Whether the Task's description (or title) names `path` or its file name. */
function named(text: string, path: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes(path.toLowerCase()) || t.includes(basename(path).toLowerCase())
  );
}

/**
 * The guarded changes `tip` makes since it left `base`, one line each, leaving out those the
 * Task's text names. Empty when the branch leaves the checking rules alone.
 */
export function configTampering(
  root: string,
  base: string,
  tip: string,
  taskText: string,
): string[] {
  const mb = git(root, ["merge-base", base, tip]);
  const from = mb.status === 0 ? mb.out.trim() : base;
  const d = git(root, [
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    from,
    tip,
  ]);
  if (d.status !== 0) return [`could not read the branch's changes: ${d.err}`];
  const parts = d.out.split("\0").filter((p) => p !== "");
  const found: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] as string;
    const path = parts[i + 1] as string;
    const name = basename(path).toLowerCase();
    const verb =
      status === "D" ? "deletes" : status === "A" ? "adds" : "changes";
    if (GUARDED_CONFIGS.includes(name)) {
      if (!named(taskText, path)) found.push(`${verb} ${path}`);
    } else if (name === "package.json") {
      if (sameScripts(scriptsAt(root, from, path), scriptsAt(root, tip, path)))
        continue;
      if (!named(taskText, path)) found.push(`${verb} the scripts in ${path}`);
    }
  }
  return found;
}

export type CheckOutcome =
  | { ran: false }
  | { ran: true; ok: true; steps: string[] }
  | { ran: true; ok: false; step: string; code: number; output: string };

/** Split a script on `&&` outside quotes, so each step can be named when it fails. */
export function checkSteps(script: string): string[] {
  const steps: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (let i = 0; i < script.length; i++) {
    const c = script[i] as string;
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "&" && script[i + 1] === "&") {
      steps.push(cur.trim());
      cur = "";
      i++;
    } else cur += c;
  }
  steps.push(cur.trim());
  return steps.filter((s) => s !== "");
}

/** The last `n` lines of `text`. */
function tail(text: string, n: number): string {
  const lines = text.replace(/\s+$/, "").split(/\r?\n/);
  return lines.slice(-n).join("\n");
}

/**
 * Run the `check` script of package.json in `commit`'s tree, in a temporary worktree outside
 * the repository, one `&&` step at a time through Bun's shell (so a step reads the same in
 * PowerShell, Git Bash and zsh). The repository's own node_modules is linked in when present;
 * the link is removed before the worktree, so nothing under it is touched. A tree with no
 * package.json or no `check` script runs nothing.
 */
export function runRepoCheck(root: string, commit: string): CheckOutcome {
  const pkg = git(root, ["show", `${commit}:package.json`]);
  if (pkg.status !== 0) return { ran: false };
  let script: unknown;
  try {
    script = (JSON.parse(pkg.out) as { scripts?: Record<string, unknown> })
      .scripts?.check;
  } catch {
    return {
      ran: true,
      ok: false,
      step: "read package.json",
      code: 1,
      output: "package.json does not parse",
    };
  }
  if (typeof script !== "string" || script.trim() === "") return { ran: false };

  const holder = mkdtempSync(join(tmpdir(), "fleetctl-check-"));
  const dir = join(holder, "tree");
  const add = git(root, [
    "worktree",
    "add",
    "--detach",
    "--quiet",
    dir,
    commit,
  ]);
  if (add.status !== 0) {
    rmSync(holder, { recursive: true, force: true });
    return {
      ran: true,
      ok: false,
      step: "make the temporary worktree",
      code: add.status,
      output: add.err,
    };
  }
  const link = join(dir, "node_modules");
  let linked = false;
  try {
    const modules = join(root, "node_modules");
    if (existsSync(modules) && !existsSync(link)) {
      symlinkSync(modules, link, "junction");
      linked = true;
    }
    const steps = checkSteps(script);
    for (const step of steps) {
      const r = spawnSync("bun", ["exec", step], {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 256 * 1024 * 1024,
      });
      if (r.error !== undefined)
        return {
          ran: true,
          ok: false,
          step,
          code: 1,
          output: `could not start bun: ${r.error.message}`,
        };
      if (r.status !== 0)
        return {
          ran: true,
          ok: false,
          step,
          code: r.status ?? 1,
          output: tail(`${r.stdout ?? ""}\n${r.stderr ?? ""}`, 30),
        };
    }
    return { ran: true, ok: true, steps };
  } finally {
    // The link first: removing it never reaches into the repository's node_modules.
    // If the link will not go, the worktree is left in place rather than risk a removal
    // that follows it.
    if (linked) {
      try {
        rmSync(link, { force: true });
      } catch {}
    }
    if (!linked || !existsSync(link)) {
      git(root, ["worktree", "remove", "--force", dir]);
      rmSync(holder, { recursive: true, force: true });
      git(root, ["worktree", "prune"]);
    }
  }
}
