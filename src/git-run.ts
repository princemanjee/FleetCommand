// The one way the watcher's own checks run git: no console window (windowsHide), longpaths on.
// Every start is counted so a check can report how many processes it began.
import { execFile, spawnSync } from "node:child_process";
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

let starts = 0;

/** How many git processes this process has started through {@link runGitHidden}. */
export function gitStartCount(): number {
  return starts;
}

interface GitAnswer {
  code: number;
  out: string;
  err: string;
  timedOut?: boolean;
}

// The answers a read such as `fleetctl bearings` got (task P30.SS1.SH1.T125), each used again only while what it rests
// on in the repository is as it was when it was asked, within the read and, in the file `keepGitReadsIn` names, by
// the next one. Nothing is written into a repository. Outside `withGitReads` nothing is kept or read.
interface Kept {
  state: string;
  answer: GitAnswer;
}
interface Repo {
  /** What the last read left. */
  before: Map<string, Kept>;
  /** What this read asked: all that is left for the next one. */
  now: Map<string, Kept>;
}
interface Reads {
  repos: Map<string, Repo>;
  /** Where the answers are left for the next read, for these projects only. */
  file?: string;
  listed: string[];
  text: string;
  saved: Record<string, Record<string, Kept>>;
}
let kept: Reads | undefined;

/** An address with a user or password in it is never kept. */
const LOGIN = /:\/\/[^/\s]*@/;

/** Whether git's answer follows from the refs, the config, the index and stored objects alone, and asking writes nothing. */
function repeatable(args: string[]): boolean {
  const [cmd, a, b] = args;
  switch (cmd) {
    case "for-each-ref":
    case "log":
    case "merge-base":
    case "rev-parse":
    case "show-ref":
      return true;
    case "ls-files":
      return a === "-u";
    case "config":
      return args.includes("--get") || args.includes("--get-regexp");
    case "remote":
      return a === undefined || a === "get-url";
    case "symbolic-ref":
      // The form that reads names one ref; with two it sets one.
      return (
        !args.includes("-d") &&
        !args.includes("--delete") &&
        b !== undefined &&
        args.slice(1).filter((x) => !x.startsWith("-")).length === 1
      );
    default:
      return false;
  }
}

const stamp = (path: string): string => {
  const s = statSync(path, { throwIfNoEntry: false });
  return s === undefined ? "-" : `${s.mtimeMs}:${s.size}:${s.ino}`;
};

/**
 * What a repeatable answer rests on. git replaces a ref by renaming over it, which changes its folder's time.
 * Undefined (nothing is kept) where that cannot be told: a worktree, a reftable, no repository at `cwd` itself.
 */
function repoState(cwd: string, cmd = ""): string | undefined {
  const dir = join(cwd, ".git");
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    return undefined;
  if (stamp(join(dir, "reftable")) !== "-") return undefined;
  // A file the config includes can change with nothing here changing.
  try {
    if (/^\s*\[\s*include/im.test(readFileSync(join(dir, "config"), "utf8")))
      return undefined;
  } catch {
    return undefined;
  }
  const files = ["config", "HEAD", "packed-refs", "shallow"];
  // Only these can name what is in the index, or an object a fetch brought without moving a ref.
  if (cmd === "ls-files" || cmd === "rev-parse") files.push("index");
  if (["rev-parse", "log", "merge-base"].includes(cmd))
    files.push("FETCH_HEAD");
  const parts = files.map((f) => stamp(join(dir, f)));
  // The user's own config can rewrite a remote's address.
  parts.push(
    stamp(process.env.GIT_CONFIG_GLOBAL ?? join(homedir(), ".gitconfig")),
  );
  const walk = (folder: string): void => {
    parts.push(`${folder}=${stamp(folder)}`);
    for (const e of readdirSync(folder, { withFileTypes: true }))
      if (e.isDirectory()) walk(join(folder, e.name));
  };
  try {
    walk(join(dir, "refs"));
  } catch {
    return undefined;
  }
  return parts.join("|");
}

function repoOf(into: Reads, cwd: string): Repo {
  let repo = into.repos.get(cwd);
  if (repo === undefined) {
    const before = new Map(Object.entries(into.saved[cwd] ?? {}));
    repo = { before, now: new Map() };
    into.repos.set(cwd, repo);
  }
  return repo;
}

/**
 * Leave this read's answers in `file` for the next one, for the projects `listed` only, and take up what the last one
 * left there. Only inside {@link withGitReads}. A file that cannot be read or written means nothing is kept between
 * reads, never an error.
 */
export function keepGitReadsIn(file: string, listed: string[]): void {
  if (kept === undefined) return;
  kept.file = file;
  kept.listed = listed;
  try {
    const text = readFileSync(file, "utf8");
    kept.saved = JSON.parse(text) ?? {};
    kept.text = text;
  } catch {
    // none yet, or unreadable: every question is asked
  }
  kept.repos.clear();
}

/** The kept answer to a question whose repository is still in `state`. */
function known(repo: Repo, key: string, state: string): GitAnswer | undefined {
  const hit = repo.now.get(key) ?? repo.before.get(key);
  if (hit?.state !== state) return undefined;
  repo.now.set(key, hit);
  return { ...hit.answer };
}

/** git says 0, 1 or 2 when it has answered; anything else may answer differently the next time. */
function keep(repo: Repo, key: string, state: string, answer: GitAnswer): void {
  if (answer.code > 2 || LOGIN.test(answer.out) || LOGIN.test(answer.err))
    return;
  repo.now.set(key, { state, answer: { ...answer } });
}

/** Written whole, by rename, so a read at the same time finds the old file or the new one. */
function store({ file, listed, repos, saved, text }: Reads): void {
  if (file === undefined) return;
  const next: Reads["saved"] = {};
  for (const path of listed) {
    const read = repos.get(path);
    const answers = read ? Object.fromEntries(read.now) : saved[path];
    if (answers !== undefined) next[path] = answers;
  }
  const whole = JSON.stringify(next);
  if (whole === text) return;
  const tmp = `${file}.${process.pid}`;
  try {
    writeFileSync(tmp, whole);
    renameSync(tmp, file);
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // nothing of ours to remove
    }
  }
}

/** Run `read` with repeatable git questions asked only when their answer can have changed. */
export async function withGitReads<T>(read: () => Promise<T>): Promise<T> {
  if (kept !== undefined) return read();
  const mine: Reads = { repos: new Map(), listed: [], text: "", saved: {} };
  kept = mine;
  try {
    return await read();
  } finally {
    kept = undefined;
    store(mine);
  }
}

/**
 * Ask repeatable questions side by side, at most `atOnce` git processes, so that the reads which follow find them
 * answered. Only inside {@link withGitReads}; anything that is not repeatable is left for its caller to ask.
 */
export async function askGitAhead(
  asks: { cwd: string; args: string[] }[],
  atOnce = 8,
): Promise<void> {
  const into = kept;
  if (into === undefined) return;
  let next = 0;
  const worker = async () => {
    for (let q = asks[next++]; q !== undefined; q = asks[next++]) {
      const state = repeatable(q.args)
        ? repoState(q.cwd, q.args[0])
        : undefined;
      if (state === undefined) continue;
      const repo = repoOf(into, q.cwd);
      const key = q.args.join("\0");
      if (known(repo, key, state) === undefined)
        keep(repo, key, state, await runGitFree(q.cwd, q.args));
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
}

export function runGitHidden(
  cwd: string,
  args: string[],
  timeoutMs?: number,
  env?: Record<string, string>,
): GitAnswer {
  // Only whether git may prompt leaves an answer as it is; any other variable may name another repository or index.
  const sameAnswer = Object.keys(env ?? {}).every(
    (k) => k === "GIT_TERMINAL_PROMPT",
  );
  const state =
    kept !== undefined && sameAnswer && repeatable(args)
      ? repoState(cwd, args[0])
      : undefined;
  if (kept === undefined || state === undefined)
    return startGit(cwd, args, timeoutMs, env);
  const repo = repoOf(kept, cwd);
  const key = args.join("\0");
  const hit = known(repo, key, state);
  if (hit !== undefined) return hit;
  const answer = startGit(cwd, args, timeoutMs, env);
  keep(repo, key, state, answer);
  return answer;
}

function startGit(
  cwd: string,
  args: string[],
  timeoutMs?: number,
  env?: Record<string, string>,
): GitAnswer {
  starts += 1;
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    // A shared plan read back from git (`git show :2:.fleet-plan/v2/plan.json`) is over 1 MB, spawnSync's default
    // limit, for FleetCommand (task P8.SS1.SH1.T90).
    maxBuffer: 256 * 1024 * 1024,
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  });
  // A time limit (B42) ends git with ETIMEDOUT: say so rather than report a plain failure.
  const timedOut =
    (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return {
    code: r.error ? (timedOut ? 124 : 127) : (r.status ?? 1),
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
    ...(timedOut ? { timedOut } : {}),
  };
}

/**
 * The same git, without holding up the caller's process while it runs (task P30.SS1.SH1.T44): the watcher asks git of
 * every isolated copy, and pushes, and while it waited for those its heartbeat stood still.
 */
export function runGitFree(
  cwd: string,
  args: string[],
  timeoutMs?: number,
  env?: Record<string, string>,
  /** Text for git's standard input. */
  input?: string,
): Promise<{ code: number; out: string; err: string; timedOut?: boolean }> {
  starts += 1;
  return new Promise((res) => {
    const child = execFile(
      "git",
      ["-c", "core.longpaths=true", ...args],
      {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, ...env },
        maxBuffer: 256 * 1024 * 1024,
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
      },
      (e, stdout, stderr) => {
        const timedOut = e?.killed === true && timeoutMs !== undefined;
        const code =
          e === null
            ? 0
            : timedOut
              ? 124
              : typeof e.code === "number"
                ? e.code
                : 127;
        res({
          code,
          out: stdout.trim(),
          err: stderr.trim() || (code === 127 ? (e?.message ?? "") : ""),
          ...(timedOut ? { timedOut } : {}),
        });
      },
    );
    // git may end before it has read everything; its exit code says why.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
