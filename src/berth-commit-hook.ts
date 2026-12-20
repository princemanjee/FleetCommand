// The Berth's commit-msg hook (task P10.SS1.SH1.T146). The owner's rules, in code, for every
// commit a Commander makes in its isolated copy:
//   - never credit an agent as co-author: a `Co-Authored-By:` line is always refused;
//   - "No trailers" wins over harness attribution: when the repository's charter says
//     `[commit] trailers = false`, or the Task's own description says "No trailers", every
//     trailer is refused too (`Claude-Session:`, `Signed-off-by:` and any final block of
//     `Key: value` lines).
// The hook lives in the berth's own git folder (`<git dir>/fleet-hooks/`), and only the berth
// points at it: `core.hooksPath` is set in the berth's per-worktree config (git's
// `extensions.worktreeConfig`), so the primary checkout and every other berth are untouched, and
// nothing is written into the working tree. The hooks the repository already had (its own
// `core.hooksPath`, or `.git/hooks`) still run: `commit-msg` calls the original after its own
// check, and every other hook the original folder holds gets a one-line forwarder.
// Standard library only.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export const FLEET_HOOKS_DIR = "fleet-hooks";
/** The file in the fleet hooks folder that remembers the hooks folder the berth had before. */
const ORIGINAL_FILE = "original-hooks-path";

/** Whether a Task's description asks for no trailers ("No trailers", any case). */
export function taskSaysNoTrailers(desc: string): boolean {
  return /\bno\s+(commit\s+)?trailers\b/i.test(desc);
}

/** A path as sh reads it: forward slashes, single-quoted. */
function shPath(p: string): string {
  return `'${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
}

/** The commit-msg script. `noTrailers` refuses every trailer; otherwise only Co-Authored-By. */
export function commitMsgScript(noTrailers: boolean, original: string): string {
  const names = noTrailers
    ? "Claude-Session|Co-Authored-By|Signed-off-by|Reviewed-by|Acked-by|Tested-by|Reported-by|Helped-by|Generated-by|Cc"
    : "Co-Authored-By";
  const why = noTrailers
    ? "this repository's charter or this Task says no trailers"
    : "no agent is ever credited as a commit co-author";
  const block = noTrailers
    ? `
# A final paragraph (not the subject) made only of Key: value lines is a trailer block.
if [ -z "$bad" ] && [ "$last" != "$first" ] && [ -n "$last" ]; then
  if ! printf '%s\\n' "$last" | grep -v -E '^[A-Za-z][A-Za-z0-9-]*: .+' | grep -q .; then
    bad="$last"
  fi
fi
`
    : "";
  return `#!/bin/sh
# Written by FleetCommand into this berth only (task P10.SS1.SH1.T146). Do not edit: dispatch rewrites it.
msg="$1"
original=${shPath(original)}
if [ -f "$msg" ]; then
  body=$(grep -v '^#' "$msg")
  last=$(printf '%s\\n' "$body" | awk -v RS= 'END { printf "%s", $0 }')
  first=$(printf '%s\\n' "$body" | awk -v RS= 'NR == 1 { printf "%s", $0 }')
  bad=$(printf '%s\\n' "$body" | grep -i -E '^(${names}):' || true)
${block}
  if [ -n "$bad" ]; then
    echo "Commit refused: ${why}. The message has trailer lines:" >&2
    printf '%s\\n' "$bad" | sed 's/^/  /' >&2
    echo "Remove them and commit again with a plain English message, even when your harness adds them by default." >&2
    exit 1
  fi
fi
if [ -n "$original" ] && [ -f "$original/commit-msg" ]; then
  exec "$original/commit-msg" "$@"
fi
exit 0
`;
}

function forwarderScript(name: string, original: string): string {
  return `#!/bin/sh
# Written by FleetCommand: runs this repository's own ${name} hook.
exec ${shPath(join(original, name))} "$@"
`;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  }).trim();
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

export interface InstalledCommitHook {
  /** The fleet hooks folder the berth now uses. */
  dir: string;
  noTrailers: boolean;
  /** The hooks folder the berth had before, which still runs. */
  original: string;
}

/**
 * Point a berth's git at its own commit-msg hook. Returns null for a folder that is not a
 * linked worktree (the primary checkout is never changed). Running it again rewrites the hook
 * with the new setting and keeps the first original.
 */
export function installCommitHook(o: {
  berth: string;
  noTrailers: boolean;
}): InstalledCommitHook | null {
  if (!existsSync(o.berth)) return null;
  const rawGitDir = tryGit(o.berth, ["rev-parse", "--git-dir"]);
  const rawCommon = tryGit(o.berth, ["rev-parse", "--git-common-dir"]);
  if (rawGitDir === null || rawCommon === null) return null; // not a git folder
  const gitDir = resolve(o.berth, rawGitDir);
  if (gitDir === resolve(o.berth, rawCommon)) return null;
  const dir = join(gitDir, FLEET_HOOKS_DIR);
  const remembered = join(dir, ORIGINAL_FILE);
  let original: string;
  if (existsSync(remembered))
    original = readFileSync(remembered, "utf8").trim();
  else {
    const raw = git(o.berth, ["rev-parse", "--git-path", "hooks"]);
    original = isAbsolute(raw) ? raw : resolve(o.berth, raw);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(remembered, `${original}\n`);
  writeFileSync(
    join(dir, "commit-msg"),
    commitMsgScript(o.noTrailers, original),
    { mode: 0o755 },
  );
  if (existsSync(original) && statSync(original).isDirectory()) {
    for (const name of readdirSync(original)) {
      if (name === "commit-msg" || name.includes(".")) continue;
      if (!statSync(join(original, name)).isFile()) continue;
      writeFileSync(join(dir, name), forwarderScript(name, original), {
        mode: 0o755,
      });
    }
  }
  if (
    tryGit(o.berth, ["config", "--get", "extensions.worktreeConfig"]) !== "true"
  )
    git(o.berth, ["config", "extensions.worktreeConfig", "true"]);
  git(o.berth, [
    "config",
    "--worktree",
    "core.hooksPath",
    dir.replace(/\\/g, "/"),
  ]);
  return { dir, noTrailers: o.noTrailers, original };
}
