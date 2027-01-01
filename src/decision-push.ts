// Every answer reaches origin (task P4.SS1.SH1.T9). On 10 Dec four answers given on the PC were committed there and
// never pushed: the Mac had pushed plan commits meanwhile, so the one `git push` was refused as not a fast-forward,
// in a detached `fleetctl hold commit` whose output nobody reads, and nothing tried again. The Mac showed them open
// for five hours. So the push here:
//
//   * fetches first, and when origin moved, puts this machine's plan and decision changes on top of origin's
//     (the plan merged by src/plan-merge.ts, a decision file at its further state), then moves the branch to that
//     commit; a push refused because origin moved again is tried again;
//   * when the branch also holds other unpushed work, still sends an unsynced answer, in a commit of plan and
//     decision files only: the other work is never pushed by it;
//   * records how it went (`.fleet/decisions-push.json`), is tried again by `fleetctl bearings`, and an answer that
//     is not on origin is said loudly by `bearings`, `doctor` and the Decisions page (`unsyncedAnswers`).
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type CommitResult,
  commitInBackground,
  DECISIONS_DIR,
  type DecisionRecord,
  further,
  RANK,
  readDecisionFiles,
  SHARED_DIRS,
  sameDecision,
  thisMachine,
} from "./decision-files.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { tryWithLedgerLockSync } from "./ledger.ts";
import { stripBom } from "./paths.ts";
import { type MergeResult, mergePlans, type SharedPlan } from "./plan-merge.ts";
import { copyFor, OLD_PLAN_REL } from "./plan-old.ts";
import {
  parseShared,
  SHARED_PLAN_REL,
  serializeShared,
  stripConflicts,
} from "./plan-share.ts";
import { planPath, validatePlan } from "./plan-store.ts";
import {
  hasGitHubOrigin,
  publicPushProblem,
  repoVisibility,
} from "./repo-visibility.ts";

/** The trailer of a commit made here: the local commit whose plan and decision changes it carries. */
const CARRIES = "Fleet-Carries";
/** A push refused (origin moved again) or a network that did not answer is tried this many times. */
const ATTEMPTS = 5;
const NET_TIMEOUT_MS = 60_000;
/** An answer this young is still on its way, unless the last push already failed. */
export const UNSYNCED_GRACE_MS = 2 * 60_000;
/** How often `bearings` tries again to send an answer that is not on origin. */
export const PUSH_RETRY_MS = 60_000;

// A push from a detached process never waits for a sign-in window (Git Credential Manager on Windows).
const NET = ["-c", "credential.interactive=false"];

const lastLines = (r: { err: string; out: string }): string =>
  (r.err || r.out)
    .split(/\r?\n/)
    .filter((l) => l !== "" && !l.startsWith("hint:"))
    .slice(-2)
    .join(" ");

const text = (root: string, args: string[]): string | undefined => {
  const r = runGitHidden(root, args);
  return r.code === 0 && r.out !== "" ? r.out : undefined;
};

const lines = (root: string, args: string[]): string[] =>
  (text(root, args) ?? "").split(/\r?\n/).filter(Boolean);

interface Target {
  remote: string;
  branch: string;
  /** The local branch. */
  local: string;
  /** The remote-tracking ref. */
  ref: string;
}

function upstreamOf(root: string): Target | undefined {
  const local = text(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
  const up = text(root, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{u}",
  ]);
  if (local === undefined || up === undefined) return undefined;
  const slash = up.indexOf("/");
  if (slash < 1) return undefined;
  const remote = up.slice(0, slash);
  const branch = up.slice(slash + 1);
  return { remote, branch, local, ref: `refs/remotes/${remote}/${branch}` };
}

// ---------------------------------------------------------------------------
// How the last push went

export interface PushState {
  at: string;
  ok: boolean;
  line: string;
}

const stateFile = (root: string) => join(root, ".fleet", "decisions-push.json");

export function lastPush(root: string): PushState | undefined {
  try {
    return JSON.parse(readFileSync(stateFile(root), "utf8")) as PushState;
  } catch {
    return undefined;
  }
}

export function recordPush(root: string, ok: boolean, line: string): void {
  try {
    writeFileSync(
      stateFile(root),
      JSON.stringify({ at: new Date().toISOString(), ok, line }),
    );
  } catch {
    // no .fleet/ silo: the warning still comes from git itself
  }
}

// ---------------------------------------------------------------------------
// Which answers are not on origin

export interface UnsyncedAnswer {
  id: string;
  /** When it was answered. */
  at: string;
  option: string;
  /** Why it is not there, as far as this machine knows. */
  reason: string;
}

export interface SpacedockUnsynced {
  spacedock: string;
  path: string;
  answers: UnsyncedAnswer[];
}

function parseRecord(s: string | undefined): DecisionRecord | undefined {
  if (s === undefined) return undefined;
  try {
    return JSON.parse(stripBom(s)) as DecisionRecord;
  } catch {
    return undefined;
  }
}

/**
 * The answered decisions of this checkout that origin does not hold as answered: uncommitted, committed and not
 * pushed, or on a branch with no upstream. Read from git alone (no network but the visibility question), so it is
 * cheap enough for every `bearings`. Nothing in a repository whose decisions never go to origin (T91).
 */
export function unsyncedAnswers(
  root: string,
  o: { graceMs?: number; now?: number } = {},
): UnsyncedAnswer[] {
  const answered = [...readDecisionFiles(root).values()].filter(
    (r) => r.state === "answered",
  );
  if (answered.length === 0) return [];
  if (lines(root, ["remote"]).length === 0) return [];
  // Kept out of git (a public repository): shared over ssh instead, never through origin.
  if (
    runGitHidden(root, [
      "check-ignore",
      "-q",
      "--no-index",
      `${DECISIONS_DIR}/x.json`,
    ]).code === 0
  )
    return [];
  const up = upstreamOf(root);
  const ref =
    up?.ref ??
    ["origin/HEAD", "origin/main", "origin/master"].find(
      (r) => text(root, ["rev-parse", "-q", "--verify", r]) !== undefined,
    );
  // Only files this machine changed since it last met origin: one origin moved or removed since is not ours.
  let mine: Set<string> | undefined;
  const base = ref === undefined ? undefined : forkPoint(root, ref, "HEAD");
  if (base !== undefined)
    mine = new Set([
      ...lines(root, ["diff", "--name-only", base, "--", DECISIONS_DIR]),
      ...lines(root, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "--",
        DECISIONS_DIR,
      ]),
    ]);
  const missing = answered.filter((r) => {
    const file = `${DECISIONS_DIR}/${r.id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
    if (mine !== undefined && !mine.has(file)) return false;
    if (ref === undefined) return true;
    const there = parseRecord(text(root, ["show", `${ref}:${file}`]));
    return !(there?.state === "answered" && sameDecision(there, r));
  });
  if (missing.length === 0) return [];
  const visibility = repoVisibility(root);
  if (visibility === "public") return [];
  if (visibility === "unknown" && !hasGitHubOrigin(root)) return [];
  const last = lastPush(root);
  const failed = last !== undefined && !last.ok;
  const now = o.now ?? Date.now();
  const grace = o.graceMs ?? UNSYNCED_GRACE_MS;
  return missing
    .filter((r) => {
      const age = now - Date.parse(r.answer?.at ?? "");
      return failed || !(age < grace);
    })
    .map((r) => ({
      id: r.id,
      at: r.answer?.at ?? "",
      option: String(r.answer?.option ?? ""),
      reason:
        up === undefined
          ? "the checkout's branch has no upstream"
          : failed
            ? last.line
            : "not pushed yet",
    }));
}

/** The loud line of `bearings` and `doctor` for one spacedock's unsynced answers. */
export function unsyncedLine(root: string, list: UnsyncedAnswer[]): string {
  const n = list.length;
  return `UNSYNCED: ${n} answer${n === 1 ? " has" : "s have"} not reached origin (${list.map((a) => a.id).join(", ")}): ${list[0]?.reason}; other machines still show ${n === 1 ? "it" : "them"} open. Send: fleetctl hold commit --root "${root}"`;
}

/** Try again in the background to send answers that are not on origin, at most once a minute. */
export function retryUnsynced(root: string): boolean {
  if (process.env.FLEETCTL_NO_DECISION_COMMIT) return false;
  if (unsyncedAnswers(root).length === 0) return false;
  const mark = join(root, ".fleet", "decisions-push-tried");
  try {
    if (Date.now() - Number(readFileSync(mark, "utf8")) < PUSH_RETRY_MS)
      return false;
  } catch {
    // never tried
  }
  try {
    writeFileSync(mark, String(Date.now()));
  } catch {
    // no silo: try each time
  }
  return commitInBackground(root);
}

// ---------------------------------------------------------------------------
// Push

/** One push at a time: several answers start several background commits. */
function withPushLock<T>(root: string, run: () => T): T {
  const lock = join(root, ".fleet", "decisions-push.lock");
  let held = false;
  for (let i = 0; i < 120 && !held; i++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      held = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") break; // no silo
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10 * 60_000) unlinkSync(lock);
        else Bun.sleepSync(1000);
      } catch {
        // gone meanwhile
      }
    }
  }
  try {
    return run();
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

/** The blob of `path` in `rev`, when it has one. */
function blobAt(root: string, rev: string, path: string): string | undefined {
  return text(root, ["rev-parse", "-q", "--verify", `${rev}:${path}`]);
}

const recordAt = (root: string, blob: string | undefined) =>
  blob === undefined
    ? undefined
    : parseRecord(text(root, ["cat-file", "blob", blob]));

/** Of two copies of one decision file changed on both sides: whether `local` replaces `there`. */
function localWins(
  local: DecisionRecord | undefined,
  there: DecisionRecord | undefined,
): boolean {
  if (local === undefined) return false;
  if (there === undefined) return true;
  if (RANK[local.state] !== RANK[there.state])
    return RANK[local.state] > RANK[there.state];
  if (local.state === "answered") {
    // The same answer given on two machines (two watchers approving one decision, task P10.SS1.SH1.T108) is one
    // answer: origin's stands, whichever was given later, so nothing is carried and nothing is written back.
    if (sameAnswer(local, there)) return false;
    return String(local.answer?.at) > String(there.answer?.at);
  }
  const ahead = further(local, there);
  if (ahead !== 0) return ahead > 0;
  return local.held_on === thisMachine();
}

/**
 * Whether two records of one decision say the same: the same question, options and state, and (when answered) the
 * same choice in the same words. When each was answered and by whom does not count.
 */
export function sameAnswer(a: DecisionRecord, b: DecisionRecord): boolean {
  const said = (r: DecisionRecord) => {
    const { held_on: _h, origin_title: _t, answer, ...rest } = r;
    const { at: _at, ...given } = answer ?? { at: "" };
    return JSON.stringify({ ...rest, given });
  };
  return said(a) === said(b);
}

const movedId = (id: string, renamed: MergeResult["renamed"]): string => {
  for (const r of renamed)
    if (id === r.from || id.startsWith(`${r.from}.`))
      return r.to + id.slice(r.from.length);
  return id;
};

type Carried = { commit: string } | { done: true } | { problem: string };

/**
 * A commit on top of `onto` (origin's tip) that carries what `head` changed under the shared folders since `since`,
 * built in a scratch index: the working tree and the checkout's index are not touched.
 */
function carry(
  root: string,
  since: string,
  onto: string,
  head: string,
): Carried {
  const dir = text(root, ["rev-parse", "--absolute-git-dir"]);
  if (dir === undefined) return { problem: "no git folder" };
  const changed = lines(root, [
    "diff",
    "--name-only",
    "--no-renames",
    since,
    head,
    "--",
    ...SHARED_DIRS,
  ]);
  if (changed.length === 0) return { done: true };
  const index = join(dir, `fleet-push-index-${process.pid}`);
  const scratch = join(dir, `fleet-push-${process.pid}`);
  const env = { GIT_INDEX_FILE: index };
  const git = (args: string[]) => runGitHidden(root, args, undefined, env);
  const put = new Map<string, string | undefined>();
  let renamed: MergeResult["renamed"] = [];
  try {
    mkdirSync(scratch, { recursive: true });
    const planFile = SHARED_PLAN_REL;
    let mergedPlan: SharedPlan | undefined;
    // The plan first: an id both sides gave to different items is moved, and its decision file with it.
    const ordered = [...changed].sort(
      (a, b) => Number(b === planFile) - Number(a === planFile),
    );
    for (const path of ordered) {
      const was = blobAt(root, since, path);
      const there = blobAt(root, onto, path);
      const local = blobAt(root, head, path);
      if (there === local) continue;
      if (path === planFile && there !== undefined && local !== undefined) {
        const read = (blob: string | undefined) =>
          blob === undefined
            ? undefined
            : parseShared(text(root, ["cat-file", "blob", blob]));
        const ours = read(there);
        const theirs = read(local);
        if (ours === undefined || theirs === undefined)
          return {
            problem: `${ours === undefined ? "origin's" : "this machine's"} ${planFile} is not a valid plan`,
          };
        if (there === was) {
          put.set(path, local);
          continue;
        }
        const r = mergePlans(read(was), ours, theirs, {
          machine: thisMachine(),
          oursName: "origin",
          theirsName: "this machine",
        });
        const bad = validatePlan(stripConflicts(r.plan));
        if (bad.length > 0)
          return { problem: `the plan did not merge: ${bad[0]}` };
        renamed = r.renamed;
        mergedPlan = r.plan;
        const out = join(scratch, "plan.json");
        writeFileSync(
          out,
          serializeShared(stripConflicts(r.plan), r.plan.conflicts),
        );
        const blob = text(root, ["hash-object", "-w", "--no-filters", out]);
        if (blob === undefined)
          return { problem: "the merged plan was not stored" };
        put.set(path, blob);
        continue;
      }
      if (path === OLD_PLAN_REL && mergedPlan !== undefined) {
        // The copy for older builds is made from the merged plan, not merged; one an older build changed stays.
        const plan = mergedPlan;
        const its =
          there === undefined
            ? undefined
            : text(root, ["cat-file", "blob", there]);
        const copy = tryWithLedgerLockSync(planPath(root), () =>
          copyFor(root, plan, its),
        )?.value;
        if (copy === undefined) continue;
        const out = join(scratch, "copy.json");
        writeFileSync(out, copy);
        const blob = text(root, ["hash-object", "-w", "--no-filters", out]);
        if (blob !== undefined) put.set(path, blob);
        continue;
      }
      if (there === was) {
        put.set(path, local);
        continue;
      }
      if (!path.startsWith(`${DECISIONS_DIR}/`)) continue; // origin's stands
      const mine = recordAt(root, local);
      const other = recordAt(root, there);
      if (mine && other && !sameDecision(mine, other)) {
        // One id, two decisions: the one the plan merge moved takes its new id.
        const side = renamed.find((r) => movedId(mine.id, [r]) !== mine.id);
        if (side === undefined)
          return {
            problem: `${mine.id} is a different decision on origin`,
          };
        const moved = side.side === "theirs" ? mine : other;
        const kept = side.side === "theirs" ? there : local;
        const id = movedId(moved.id, renamed);
        const out = join(scratch, "decision.json");
        writeFileSync(
          out,
          `${JSON.stringify({ ...moved, id, origin: movedId(moved.origin, renamed) }, null, 1)}\n`,
        );
        const blob = text(root, ["hash-object", "-w", "--no-filters", out]);
        put.set(path, kept);
        put.set(`${DECISIONS_DIR}/${id}.json`, blob);
        continue;
      }
      if (localWins(mine, other)) put.set(path, local);
    }
    const read = git(["read-tree", onto]);
    if (read.code !== 0) return { problem: lastLines(read) };
    for (const [path, blob] of put) {
      const u = git(
        blob === undefined
          ? ["update-index", "--force-remove", "--", path]
          : ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`],
      );
      if (u.code !== 0) return { problem: lastLines(u) };
    }
    const tree = git(["write-tree"]);
    if (tree.code !== 0) return { problem: lastLines(tree) };
    if (tree.out === text(root, ["rev-parse", `${onto}^{tree}`]))
      return { done: true };
    const ids = [...put.keys()]
      .filter((p) => p.startsWith(`${DECISIONS_DIR}/`))
      .map((p) => p.slice(DECISIONS_DIR.length + 1).replace(/\.json$/, ""));
    const subject =
      ids.length === 0
        ? "Plan: carried over a moved branch"
        : `Decisions: ${ids.length <= 3 ? ids.join(", ") : `${ids.length} recorded`}`;
    const c = git([
      "commit-tree",
      tree.out,
      "-p",
      onto,
      "-m",
      subject,
      "-m",
      `${CARRIES}: ${head}`,
    ]);
    return c.code === 0 ? { commit: c.out } : { problem: lastLines(c) };
  } finally {
    rmSync(index, { force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The newest local commit origin already carries, so only what came after it is sent again. */
function alreadyCarried(
  root: string,
  base: string,
  onto: string,
  head: string,
): string {
  const log = text(root, [
    "log",
    `--format=%(trailers:key=${CARRIES},valueonly)`,
    `${base}..${onto}`,
  ]);
  for (const sha of (log ?? "").split(/\s+/).filter(Boolean))
    if (
      runGitHidden(root, ["merge-base", "--is-ancestor", sha, head]).code === 0
    )
      return sha;
  return base;
}

/** Whether every commit `head` has and `onto` lacks is an ordinary commit of plan and decision files only. */
function onlyShared(root: string, onto: string, head: string): boolean {
  return lines(root, ["rev-list", `${onto}..${head}`]).every((c) => {
    const parents = lines(root, ["rev-list", "--parents", "-n", "1", c])[0];
    if (parents?.split(" ").length !== 2) return false;
    return lines(root, [
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      c,
    ]).every((f) => SHARED_DIRS.some((d) => f.startsWith(`${d}/`)));
  });
}

/** The words a push line carries when the checkout stayed behind origin (task P10.SS1.SH1.T145). */
export const NOT_CAUGHT_UP = "this checkout did not catch up with origin";

/**
 * The untracked files in `root` at paths `to` adds over `head`: each with whether git already holds its exact bytes
 * at that path in `to`'s history (the file as `to` has it, or an earlier version of it), so writing `to`'s copy over
 * it loses nothing.
 */
function untrackedInTheWay(
  root: string,
  head: string,
  to: string,
): { path: string; held: boolean }[] {
  const added = lines(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    head,
    to,
  ]);
  const out: { path: string; held: boolean }[] = [];
  for (const path of added) {
    try {
      if (!statSync(join(root, path)).isFile()) continue;
    } catch {
      continue; // not on disk: nothing in the way
    }
    if (text(root, ["ls-files", "--", path]) !== undefined) continue; // in the index: git's own check decides
    const blob = text(root, ["hash-object", "--", path]);
    const versions = lines(root, [
      "log",
      "--no-renames",
      "--format=",
      "--raw",
      "--no-abbrev",
      to,
      "--",
      path,
    ]).map((l) => l.split(/\s+/)[3]);
    out.push({ path, held: blob !== undefined && versions.includes(blob) });
  }
  return out;
}

/**
 * Move the checkout from `head` (plan and decision commits only, all now on origin) to origin's `to`, as a checkout
 * would: it stops, changing nothing, when a file it must write has changes of its own. An untracked file in the way
 * whose bytes git already holds at that path in `to`'s history is taken away first, and put back if the move fails
 * (task P10.SS1.SH1.T145: on 16 Dec an untracked copy of two issue files that origin had since added kept the PC's
 * GambitFighters checkout from following for two days, and every plan write there made another local commit). An
 * untracked file git does not hold stops the move. Returns why the checkout did not move, or undefined when it did.
 */
function follow(
  root: string,
  t: Target,
  head: string,
  to: string,
): string | undefined {
  if (text(root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]))
    return "a merge is in progress";
  if (text(root, ["symbolic-ref", "-q", "--short", "HEAD"]) !== t.local)
    return `${t.local} is not checked out`;
  if (text(root, ["rev-parse", "HEAD"]) !== head)
    return `${t.local} moved meanwhile`;
  runGitHidden(root, ["update-index", "-q", "--refresh"]);
  const inTheWay = untrackedInTheWay(root, head, to);
  const own = inTheWay.filter((f) => !f.held).map((f) => f.path);
  if (own.length > 0)
    return `untracked ${own.length === 1 ? "file" : "files"} ${own.slice(0, 3).join(", ")}${own.length > 3 ? ", ..." : ""} would be overwritten by origin's; move or remove ${own.length === 1 ? "it" : "them"}`;
  const taken: { path: string; bytes: Buffer }[] = [];
  for (const f of inTheWay) {
    const file = join(root, f.path);
    taken.push({ path: file, bytes: readFileSync(file) });
    rmSync(file, { force: true });
  }
  const restore = () => {
    for (const f of taken) {
      try {
        statSync(f.path);
      } catch {
        writeFileSync(f.path, f.bytes);
      }
    }
  };
  const r = runGitHidden(root, ["read-tree", "-m", "-u", head, to]);
  if (r.code !== 0) {
    restore();
    return lastLines(r);
  }
  const moved = runGitHidden(root, [
    "update-ref",
    "-m",
    "fleetctl: plan and decisions on top of origin",
    `refs/heads/${t.local}`,
    to,
    head,
  ]);
  if (moved.code === 0) return undefined;
  runGitHidden(root, ["read-tree", "-m", "-u", to, head]);
  restore();
  return lastLines(moved);
}

/**
 * Join a carried commit back into a branch with other unpushed work, when origin had not moved: the merge's files
 * are exactly the branch's own, so only the branch moves, and the normal push stays a fast-forward.
 */
function rejoin(root: string, t: Target, head: string, commit: string): void {
  const m = runGitHidden(root, [
    "commit-tree",
    `${head}^{tree}`,
    "-p",
    head,
    "-p",
    commit,
    "-m",
    "Merge the answers sent to origin",
  ]);
  if (m.code === 0)
    runGitHidden(root, ["update-ref", `refs/heads/${t.local}`, m.out, head]);
}

type Step = CommitResult & { retry?: boolean; failed?: boolean };

function pushOnce(root: string, t: Target): Step {
  const fail = (line: string, retry = false): Step => ({
    committed: false,
    line,
    failed: true,
    retry,
  });
  const f = runGitHidden(
    root,
    [...NET, "fetch", "--quiet", "--no-tags", t.remote, t.branch],
    NET_TIMEOUT_MS,
  );
  if (f.code !== 0)
    return fail(`not pushed: git fetch failed: ${lastLines(f)}`, true);
  const head = text(root, ["rev-parse", "HEAD"]);
  const onto = text(root, ["rev-parse", t.ref]);
  if (head === undefined || onto === undefined)
    return fail("not pushed: the branch could not be read");
  const base = forkPoint(root, onto, head);
  if (base === undefined)
    return fail(`not pushed: ${t.local} shares no history with origin`);
  if (base === head)
    return { committed: false, line: "not pushed: nothing to push" };
  const own = onlyShared(root, onto, head);
  let send = head;
  if (!(own && base === onto)) {
    // Other work waits too: only an answer is worth a commit of its own; the rest goes with the normal push.
    if (!own && unsyncedAnswers(root, { graceMs: 0 }).length === 0)
      return {
        committed: false,
        line: `not pushed: ${t.local} has other unpushed work; the normal push carries the decisions and the plan`,
      };
    const since = alreadyCarried(root, base, onto, head);
    const c = carry(root, since, onto, head);
    if ("problem" in c) return fail(`not pushed: ${c.problem}`);
    if ("done" in c) {
      // Origin already holds every change here. A checkout that cannot follow is not "nothing to push": each plan
      // write would add another local commit on top, unseen (task P10.SS1.SH1.T145).
      const stuck = own ? follow(root, t, head, onto) : undefined;
      if (stuck !== undefined)
        return {
          committed: false,
          failed: true,
          line: `not pushed: origin already has this checkout's plan and decisions, but ${NOT_CAUGHT_UP}: ${stuck}`,
        };
      return { committed: false, line: "not pushed: nothing to push" };
    }
    send = c.commit;
  }
  const refused = publicPushProblem(root, [send], t.remote);
  if (refused !== undefined) return { committed: false, line: refused };
  const p = runGitHidden(
    root,
    [...NET, "push", "--quiet", t.remote, `${send}:refs/heads/${t.branch}`],
    NET_TIMEOUT_MS,
  );
  if (p.code !== 0)
    // Only a branch that moved is worth another go; anything else (a hook, a refused sign-in) would repeat.
    return fail(
      `not pushed: ${lastLines(p)}`,
      /non-fast-forward|fetch first|cannot lock ref|incorrect old value/.test(
        p.err,
      ),
    );
  const to = `${t.remote}/${t.branch}`;
  if (send === head) return { committed: true, line: `pushed to ${to}` };
  if (own) {
    const stuck = follow(root, t, head, send);
    return stuck === undefined
      ? { committed: true, line: `pushed to ${to} on top of its newer commits` }
      : {
          committed: true,
          failed: true,
          line: `pushed to ${to} on top of its newer commits, but ${NOT_CAUGHT_UP}: ${stuck}`,
        };
  }
  if (base === onto) rejoin(root, t, head, send);
  return {
    committed: true,
    line: `pushed the plan and decisions alone to ${to}; ${t.local}'s other work waits for the normal push`,
  };
}

/**
 * When the last push left this checkout behind origin and it still is: the line saying so, for doctor
 * (task P10.SS1.SH1.T145). Undefined when the checkout caught up since, or the last push said nothing of it.
 */
export function notCaughtUp(root: string): string | undefined {
  const last = lastPush(root);
  if (last === undefined || last.ok || !last.line.includes(NOT_CAUGHT_UP))
    return undefined;
  const t = upstreamOf(root);
  if (t === undefined) return undefined;
  const ahead = lines(root, ["rev-list", `${t.ref}..HEAD`]).length;
  const behind = lines(root, ["rev-list", `HEAD..${t.ref}`]).length;
  if (ahead === 0 || behind === 0) return undefined;
  return `${t.local} is ${ahead} ahead and ${behind} behind ${t.remote}/${t.branch}; ${last.line.replace(/^not pushed: /, "")}`;
}

/**
 * Send the checkout's committed plan and decision changes to its branch's upstream (see the top of this file),
 * trying again while origin moves or the network does not answer. The outcome is recorded for the warnings.
 */
export function pushDecisions(
  root: string,
  o: { attempts?: number; waitMs?: number } = {},
): CommitResult {
  const t = upstreamOf(root);
  if (t === undefined) {
    const line = "not pushed: the branch has no upstream";
    if (unsyncedAnswers(root, { graceMs: 0 }).length > 0)
      recordPush(root, false, line);
    return { committed: false, line };
  }
  const refused = publicPushProblem(root, ["HEAD"], t.remote);
  if (refused !== undefined) return { committed: false, line: refused };
  return withPushLock(root, () => {
    let r: Step = { committed: false, line: "not pushed" };
    const attempts = o.attempts ?? ATTEMPTS;
    for (let i = 0; i < attempts; i++) {
      if (i > 0) Bun.sleepSync((o.waitMs ?? 2000) * i);
      r = pushOnce(root, t);
      if (!r.retry) break;
    }
    recordPush(root, !r.failed, r.line);
    return { committed: r.committed, line: r.line };
  });
}
