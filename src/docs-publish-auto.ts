// The docs update publishes itself (task P10.SS1.SH1.T153). The owner answered "Publish the docs update"
// about 42 times, and his rule is that an approved outward action is not held for his authorization a
// second time. So when a merge to the default branch changes the manuals' sources, the publish
// (`bun run pages:publish`, built where Docker answers: src/docs-publish-run.ts) starts at once, in the
// background, with no decision opened. The Ship's Log (the ledger) gets one `docs.publish` line carrying the
// commit; the First Mate is woken only when the publish fails (`docs.publish_failed`, once).
//
// One publish per merge: a merge while one runs does not start a second; it sets a queued mark once, and
// the running job publishes the tip again when it finishes (only if the manuals changed since). A failed
// commit is not retried until the branch moves, so a broken publish wakes once, not on every look.
//
// `[docs] auto_publish = false` in `.fleet/ops.toml` turns it back to asking (src/docs-publish.ts).
import { spawn } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { loadCharter } from "./charter.ts";
import {
  closeDocsQuestions,
  type DocsSyncResult,
  pendingDocsChanges,
  publishesDocs,
  publishTip,
  raisesDocsDecision,
  syncDocsDecision,
  writePublished,
} from "./docs-publish.ts";
import {
  type PublishOutcome,
  type PublishPlace,
  publishPlaces,
  publishWhereDockerAnswers,
  type PushHere,
  pushStagedHere,
} from "./docs-publish-run.ts";
import { appendEvent } from "./ledger.ts";
import { ADMIRAL, say } from "./mailbox.ts";
import type { PlanOptions } from "./plan-store.ts";
import { selfCommand } from "./self-command.ts";

/** The Ship's Log line for a docs update that published. */
export const DOCS_PUBLISH_EVENT = "docs.publish";
/** The record that wakes the First Mate: a publish that failed (src/wake-queue.ts). */
export const DOCS_PUBLISH_FAILED_EVENT = "docs.publish_failed";

/** A publish marked running for longer than this is taken to be dead (its machine rebooted). */
const STALE_MS = 3 * 60 * 60 * 1000;

export interface AutoState {
  state: "running" | "failed";
  /** The commit being published, or the one that failed. */
  commit: string;
  pid?: number;
  at: string;
  /** A merge came while this publish ran: publish again afterwards. */
  queued?: boolean;
}

/** Whether a merge that changes the manuals publishes without asking: the charter's `[docs] auto_publish`. */
export function autoPublishOn(root: string, o: PlanOptions = {}): boolean {
  try {
    return loadCharter(root, o).charter.docs?.auto_publish ?? true;
  } catch {
    return false; // no readable charter: ask, as before
  }
}

export function autoStatePath(root: string): string {
  return join(root, ".fleet", "pages", "auto-publish.json");
}

export function readAutoState(root: string): AutoState | undefined {
  try {
    const v = JSON.parse(readFileSync(autoStatePath(root), "utf8"));
    return typeof v?.commit === "string" &&
      (v.state === "running" || v.state === "failed")
      ? v
      : undefined;
  } catch {
    return undefined;
  }
}

function writeAutoState(root: string, s: AutoState): void {
  mkdirSync(join(root, ".fleet", "pages"), { recursive: true });
  writeFileSync(autoStatePath(root), `${JSON.stringify(s, null, 2)}\n`);
}

function clearAutoState(root: string): void {
  rmSync(autoStatePath(root), { force: true });
}

function alive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts the background publish job; returns its process id when known. */
export type AutoStarter = (root: string, commit: string) => number | undefined;

/** This same fleetctl as `fleetctl hold auto-publish-docs --commit <sha>`, output to `.fleet/pages/publish.log`. */
export const spawnAutoPublish: AutoStarter = (root, commit) => {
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
        "auto-publish-docs",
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
    return child.pid;
  } finally {
    closeSync(fd);
  }
};

export interface AutoResult {
  outcome: "started" | "queued" | "running" | "failed-before" | "none";
  commit?: string;
}

export type SyncOptions = PlanOptions & {
  start?: string;
  /** Whether this machine publishes; by default raisesDocsDecision(). Tests pass it. */
  raises?: boolean;
  /** Whether this is a Linux test container; by default isFleetContainer(). Tests pass it. */
  container?: boolean;
  /** Starts the publish job (tests); the detached `fleetctl hold auto-publish-docs` by default. */
  autoStart?: AutoStarter;
};

async function recordFailure(
  root: string,
  commit: string,
  line: string,
  o: PlanOptions,
): Promise<void> {
  await appendEvent(
    root,
    {
      kind: DOCS_PUBLISH_FAILED_EVENT,
      actor: "fleetctl",
      data: { state: "failed", line, commit },
    },
    o,
  );
}

/**
 * Keep the docs update true to the default branch after a merge (or a look at the plan): with
 * `[docs] auto_publish` on, start the publish; with it off, keep the one decision for the owner.
 */
export async function syncDocs(
  root: string,
  o: SyncOptions = {},
): Promise<DocsSyncResult | AutoResult> {
  // Only the plan home publishes (tasks P10.SS1.SH1.T157, T175); other machines and containers take the decision path,
  // which does nothing there (or closes a container's own).
  if (
    !publishesDocs(root) ||
    !autoPublishOn(root, o) ||
    !(o.raises ?? raisesDocsDecision())
  )
    return syncDocsDecision(root, o);
  const pending = pendingDocsChanges(root, o);
  if (pending === undefined) return { outcome: "none" };
  const { tip } = pending;
  const at = (o.planNow?.() ?? new Date()).toISOString();
  const st = readAutoState(root);
  if (st?.state === "running") {
    const fresh = Date.now() - Date.parse(st.at) < STALE_MS;
    if (fresh && alive(st.pid)) {
      // One publish at a time; a merge that came after it started queues one more, once.
      if (st.commit === tip) return { outcome: "running", commit: tip };
      if (st.queued !== true) writeAutoState(root, { ...st, queued: true });
      return { outcome: "queued", commit: tip };
    }
  }
  // A failed commit already woke the First Mate; it is tried again only when the branch has moved.
  if (st?.state === "failed" && st.commit === tip)
    return { outcome: "failed-before", commit: tip };
  writeAutoState(root, { state: "running", commit: tip, pid: process.pid, at });
  try {
    const pid = (o.autoStart ?? spawnAutoPublish)(root, tip);
    writeAutoState(root, {
      state: "running",
      commit: tip,
      ...(pid === undefined ? {} : { pid }),
      at,
    });
  } catch (e) {
    writeAutoState(root, { state: "failed", commit: tip, at });
    await recordFailure(
      root,
      tip,
      `docs update not published (${tip.slice(0, 7)}): the publish could not start: ${e instanceof Error ? e.message : String(e)}`,
      o,
    );
  }
  return { outcome: "started", commit: tip };
}

export interface AutoRunDeps extends PlanOptions {
  places?: { places: PublishPlace[]; skipped: string[] };
  pushHere?: PushHere;
  note?: (l: string) => void;
  now?: () => Date;
}

/**
 * The background job: publish `commit` where Docker answers, write one line on the Ship's Log (the commit
 * and where it was built), or wake the First Mate once if it failed. A merge that queued while it ran
 * gets its own publish afterwards (only when the manuals changed since); never more than one at a time.
 */
export async function runAutoPublish(
  root: string,
  commit: string,
  o: AutoRunDeps = {},
): Promise<PublishOutcome> {
  const now = () => o.now?.() ?? new Date();
  let current = commit;
  for (;;) {
    const prior = readAutoState(root);
    writeAutoState(root, {
      state: "running",
      commit: current,
      pid: process.pid,
      at: now().toISOString(),
      ...(prior?.queued === true ? { queued: true } : {}),
    });
    const { places, skipped } = o.places ?? publishPlaces(root);
    const r = await publishWhereDockerAnswers(places, current, {
      skipped,
      now,
      pushHere: o.pushHere ?? pushStagedHere(root),
      ...(o.note === undefined ? {} : { note: o.note }),
    });
    if (!r.ok) {
      writeAutoState(root, {
        state: "failed",
        commit: current,
        at: now().toISOString(),
      });
      await recordFailure(
        root,
        current,
        `docs update not published (${current.slice(0, 7)}): ${r.status.line}`,
        o,
      );
      // Only a failure asks the owner (task P30.SS1.SH1.T20): the one decision, opened or brought up to date.
      await syncDocsDecision(root, { ...o, raises: true });
      return r;
    }
    writePublished(root, current, now());
    await closeDocsQuestions(
      root,
      o,
      `published automatically (${current.slice(0, 7)}); nothing left to ask`,
    );
    // Said once per commit in the First Mate's chat.
    await say(
      root,
      "first-mate",
      ADMIRAL,
      `Docs update published (${current.slice(0, 7)}).`,
      { ...o, input: `docs-publish-${current}` },
    );
    await appendEvent(
      root,
      {
        kind: DOCS_PUBLISH_EVENT,
        actor: "fleetctl",
        data: {
          commit: current,
          line: `docs update published (${current.slice(0, 7)}): ${r.status.line}`,
          ...(r.status.where === undefined ? {} : { where: r.status.where }),
        },
      },
      o,
    );
    const after = readAutoState(root);
    clearAutoState(root);
    if (after?.queued !== true) return r;
    // A merge came while this ran: publish the tip as it stands, if the manuals changed since.
    const next = pendingDocsChanges(root, o);
    const tip = publishTip(root);
    if (next === undefined || tip === undefined || tip === current) return r;
    current = tip;
  }
}
