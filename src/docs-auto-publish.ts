// The docs update publishes by itself (task P10.SS1.SH1.T153). The owner answered "The manuals changed: publish
// the docs update?" with "Publish the docs update" about 42 times (P12.SS1.SH1.T2.D1-D41, P3.SS1.SH1.T2.D19-D22),
// and his rule is that an approved outward action is not held for his authorization a second time. So when a merge to
// the default branch changes the manuals' sources, the publish (the existing `pages:publish` path, built where Docker
// answers, src/docs-publish-run.ts) starts at once, with no decision:
//   - one publish per merge; a merge that lands while one runs queues once (one slot, the newest tip), and the
//     running job publishes that tip when it finishes;
//   - a success is one line on the Ship's Log (the ledger, kind `docs.publish`) with the commit; nothing wakes anyone;
//   - a failure is one `ship.report` record with state `failed`, which wakes the First Mate once, the same wake a
//     Commander's failed report gets. Nothing else does;
//   - no change to the manuals' sources, no publish.
// The charter's `[docs] auto_publish = false` turns it back to asking (src/docs-publish.ts `syncDocsDecision`). A
// repository with no readable charter keeps asking. Only the plan home publishes, as before (T157, T175).
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { defaultBase } from "./berth.ts";
import { loadCharter } from "./charter.ts";
import {
  changesSince,
  type DocsSyncResult,
  publishesDocs,
  raisesDocsDecision,
  readPublished,
  syncDocsDecision,
  writePublished,
} from "./docs-publish.ts";
import { type PublishJobDeps, runPublishJob } from "./docs-publish-run.ts";
import { appendEvent } from "./ledger.ts";
import type { PlanOptions } from "./plan-store.ts";
import { REPORT_KIND } from "./report.ts";
import { selfCommand } from "./self-command.ts";

/** The Ship's Log record of a docs publish that worked. */
export const DOCS_PUBLISH_EVENT = "docs.publish";
/** The actor of the records this writes. */
export const DOCS_PUBLISH_ACTOR = "docs-publish";

/** A publish that has shown no sign of life for this long is taken as dead, so a crash never blocks publishing. */
const STALE_MS = 3 * 3600_000;
/** A job just started has not written its process id yet; it counts as running for this long. */
const START_GRACE_MS = 10 * 60_000;

export interface AutoState {
  /** The publish in flight: its commit, its process (once it has started) and when it started. */
  running?: { commit: string; pid?: number; at: string };
  /** The one queued publish: the newest tip a merge left while one ran. */
  queued?: string;
}

export const autoStatePath = (root: string): string =>
  join(root, ".fleet", "pages", "auto-publish.json");

export function readAutoState(root: string): AutoState {
  try {
    const v = JSON.parse(readFileSync(autoStatePath(root), "utf8"));
    return v !== null && typeof v === "object" ? (v as AutoState) : {};
  } catch {
    return {};
  }
}

function writeAutoState(root: string, s: AutoState): void {
  mkdirSync(join(root, ".fleet", "pages"), { recursive: true });
  writeFileSync(autoStatePath(root), `${JSON.stringify(s)}\n`);
}

/** Whether the charter lets the docs update publish by itself. No readable charter means it asks. */
export function autoPublishEnabled(root: string): boolean {
  try {
    return loadCharter(root).charter.docs.auto_publish;
  } catch {
    return false;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function running(s: AutoState, now: Date, alive: (pid: number) => boolean) {
  const r = s.running;
  if (r === undefined) return false;
  const age = now.getTime() - Date.parse(r.at);
  if (Number.isNaN(age) || age > STALE_MS) return false;
  return r.pid === undefined ? age < START_GRACE_MS : alive(r.pid);
}

/** Starts the background publish job for `commit`; its output goes to `.fleet/pages/publish.log`. */
export type JobSpawner = (root: string, commit: string) => void;

export const spawnAutoJob: JobSpawner = (root, commit) => {
  const dir = join(root, ".fleet", "pages");
  mkdirSync(dir, { recursive: true });
  const fd = openSync(join(dir, "publish.log"), "w");
  try {
    const [program, ...lead] = selfCommand();
    const child = spawn(
      program as string,
      [
        ...lead,
        "hold",
        "publish-docs",
        "--auto",
        "--root",
        root,
        "--commit",
        commit,
      ],
      {
        cwd: root,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", fd, fd],
      },
    );
    child.on("error", () => {});
    child.unref();
  } finally {
    closeSync(fd);
  }
};

export interface SyncDocsResult {
  outcome: DocsSyncResult["outcome"] | "started" | "queued";
  commit?: string;
}

/**
 * After a merge (or any move of the default branch): publish the docs update by itself when the manuals' sources
 * changed since the last publish, or keep the owner's decision when the charter says to ask. Starts a background job
 * and returns; nothing is built here.
 */
export async function syncDocs(
  root: string,
  o: PlanOptions & {
    start?: string;
    raises?: boolean;
    container?: boolean;
    spawnJob?: JobSpawner;
    alive?: (pid: number) => boolean;
  } = {},
): Promise<SyncDocsResult> {
  const ask = () => syncDocsDecision(root, o);
  if (!autoPublishEnabled(root)) return ask();
  if (!(o.raises ?? raisesDocsDecision())) return ask();
  if (!publishesDocs(root)) return { outcome: "none" };
  let branch: string;
  try {
    branch = defaultBase(root);
  } catch {
    return { outcome: "none" };
  }
  if (branch.startsWith("origin/")) return { outcome: "none" };
  const tip = spawnSync(
    "git",
    ["rev-parse", "--verify", `refs/heads/${branch}`],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  if (tip.status !== 0) return { outcome: "none" };
  const head = tip.stdout.trim();
  let published = readPublished(root);
  if (published === undefined) {
    published = { commit: o.start ?? head, at: "" };
    writePublished(root, published.commit, o.planNow?.());
  }
  const { changes } = changesSince(root, published, head);
  if (changes.length === 0) return { outcome: "none" };
  const now = o.planNow?.() ?? new Date();
  const state = readAutoState(root);
  if (running(state, now, o.alive ?? pidAlive)) {
    if (state.running?.commit === head || state.queued === head)
      return { outcome: "queued", commit: head };
    writeAutoState(root, { ...state, queued: head });
    return { outcome: "queued", commit: head };
  }
  writeAutoState(root, { running: { commit: head, at: now.toISOString() } });
  try {
    (o.spawnJob ?? spawnAutoJob)(root, head);
  } catch (e) {
    writeAutoState(root, {});
    await logFailure(
      root,
      head,
      `the publish could not start: ${e instanceof Error ? e.message : String(e)}`,
      o,
    );
    return { outcome: "none" };
  }
  return { outcome: "started", commit: head };
}

async function logFailure(
  root: string,
  commit: string,
  why: string,
  o: PlanOptions,
): Promise<void> {
  try {
    await appendEvent(
      root,
      {
        kind: REPORT_KIND,
        actor: DOCS_PUBLISH_ACTOR,
        data: {
          state: "failed",
          line: `Docs publish failed for ${commit.slice(0, 7)}: ${why}`.slice(
            0,
            500,
          ),
          commit,
        },
      },
      o,
    );
  } catch {
    // The failure is still on the console log; a ledger that cannot be written cannot carry it.
  }
}

async function logPublished(
  root: string,
  commit: string,
  where: string | undefined,
  o: PlanOptions,
): Promise<void> {
  try {
    await appendEvent(
      root,
      {
        kind: DOCS_PUBLISH_EVENT,
        actor: DOCS_PUBLISH_ACTOR,
        data: {
          state: "published",
          commit,
          line: `Docs published: ${commit.slice(0, 7)}${where === undefined ? "" : ` (${where})`}`,
        },
      },
      o,
    );
  } catch {
    // Not fatal: the publish itself worked.
  }
}

/**
 * The background job `fleetctl hold publish-docs --auto --commit <sha>` runs: publish `commit` where Docker answers,
 * log the outcome, then publish the queued tip if a merge left one. After a failure the queue is dropped (one wake,
 * not a run of them); the next merge tries again.
 */
export async function runAutoPublishJob(
  root: string,
  commit: string,
  o: PublishJobDeps & { planNow?: () => Date } = {},
): Promise<{ ok: boolean; line: string }> {
  let current = commit;
  for (;;) {
    const now = o.now?.() ?? o.planNow?.() ?? new Date();
    writeAutoState(root, {
      ...readAutoState(root),
      running: { commit: current, pid: process.pid, at: now.toISOString() },
    });
    let ok = false;
    let line = "";
    let where: string | undefined;
    try {
      const r = await runPublishJob(root, "auto", current, o);
      ok = r.ok;
      line = r.status.line;
      where = r.status.where;
    } catch (e) {
      line = e instanceof Error ? e.message : String(e);
    }
    const { queued } = readAutoState(root);
    writeAutoState(root, {});
    if (!ok) {
      await logFailure(root, current, line, o);
      return { ok, line };
    }
    await logPublished(root, current, where, o);
    if (queued === undefined || queued === current) return { ok, line };
    const published = readPublished(root);
    if (
      published !== undefined &&
      changesSince(root, published, queued).changes.length === 0
    )
      return { ok, line };
    current = queued;
  }
}
