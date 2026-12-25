// The docs update decision (task P2.SS1.SH1.T20, mirror of PC task P10.SS1.SH1.T34). The owner's
// rule: FleetCommand never rebuilds or publishes the manuals site on its own. When merged work
// changes what the site build reads, it keeps ONE open decision for the owner, "The manuals changed:
// publish the docs update?", listing every such change since the last publish. A later change joins
// that same decision; it never opens a second one. Choosing to publish runs `bun run pages:publish`
// (built where Docker answers, no GitHub Actions; src/docs-publish-run.ts) once for all of them; `pages:publish` records the commit
// it published in `.fleet/pages/published.json`, and the list starts again from there. A recorded
// commit that is no longer in the branch's history (a rewrite changed the ids) is matched by its tree,
// else the changes since the published date are listed (task P10.SS1.SH1.T81).
//
// The decision is a hold on a Task in the standing "Owner decisions" Ship, the way recorded decisions
// are (src/recorded-decisions.ts); its `source` is `docs-publish:<newest listed commit>`, so a
// decision answered "Not now" is not raised again until another change lands.
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { defaultBase } from "./berth.ts";
import { isFleetContainer } from "./container-self.ts";
import { type DecisionOption, normalizeOptions } from "./decision-options.ts";
import type { FleetHomeOptions } from "./fleet-home.ts";
import { addHold } from "./hold.ts";
import { isPlanHome, planHome } from "./plan-home.ts";
import {
  answeringDecision,
  type Hold,
  nextId,
  type Plan,
  type PlanItem,
  type PlanOptions,
  stampStatus,
  standingShip,
  updatePlan,
} from "./plan-store.ts";
import { OWNER_DECISIONS_TITLE } from "./recorded-decisions.ts";
import { selfCommand } from "./self-command.ts";

export const DOCS_PROMPT = "The manuals changed: publish the docs update?";
/** The one yes a question offered before task P30.SS2.SH5.T6: it publishes once, never more. */
export const PUBLISH_OPTION = "Publish the docs update";
export const ONCE_OPTION = "Publish this once";
/** The yes that lasts. A question that offers it is one whose answer may hold; no older question did. */
export const ALWAYS_OPTION = "Publish this and later changes";
export const LATER_OPTION = "Not now";
/** The prefix of a docs update hold's `source`; the newest listed commit follows it. */
export const DOCS_SOURCE = "docs-publish:";
export const DOCS_TASK_TITLE = "Publish the docs update";
const DOCS_TASK_DESC =
  "The standing Task for the docs update decision. FleetCommand never publishes the manuals site on its own: when merged work changes the manuals' sources it holds this Task with one decision listing every change since the last publish, and once the owner chooses to publish, bun run pages:publish runs once, on a machine where Docker answers (this one, else the Mac), and the decision shows how it went. Between decisions the Task waits in the backlog; there is nothing to dispatch.";

/**
 * What the Pages build reads (scripts/pages-publish.ts, scripts/docs-site.ts, scripts/pages-site.ts):
 * the docs library with the manuals, the glossary, the root site's pages and theme, and the scripts
 * that build them. The generated manuals site is left out: it is never committed (bug B25).
 */
export const DOCS_SOURCES = [
  "docs",
  "GLOSSARY.md",
  "_config.yml",
  "_layouts",
  "_includes",
  "_data",
  "assets",
  "index.md",
  "about.md",
  "creator.md",
  "scripts/docs-site.ts",
  "scripts/pages-site.ts",
  "scripts/pages-publish.ts",
  "scripts/site-redirects.ts",
  ":(exclude)docs/manuals/site",
];

const MAX_LISTED = 40;

export interface DocsChange {
  commit: string;
  subject: string;
}

export interface PublishedRecord {
  /** The full commit `pages:publish` built and published. */
  commit: string;
  at: string;
}

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

/** `.fleet/pages/published.json`: the last commit published, kept beside the publish's own folders. */
export function publishedPath(root: string): string {
  return join(root, ".fleet", "pages", "published.json");
}

export function readPublished(root: string): PublishedRecord | undefined {
  try {
    const v = JSON.parse(readFileSync(publishedPath(root), "utf8"));
    return typeof v?.commit === "string" && v.commit !== "" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Record `commit` as published (pages:publish does this after a publish; the first sync sets a start). */
export function writePublished(
  root: string,
  commit: string,
  now = new Date(),
): void {
  mkdirSync(join(root, ".fleet", "pages"), { recursive: true });
  writeFileSync(
    publishedPath(root),
    `${JSON.stringify({ commit, at: now.toISOString() }, null, 2)}\n`,
  );
}

/** Whether the repository publishes a Pages site with `pages:publish` (FleetCommand does). */
export function publishesDocs(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return typeof pkg?.scripts?.["pages:publish"] === "string";
  } catch {
    return false;
  }
}

/**
 * The commits `range` selects that change what the site build reads, newest first; undefined when git
 * could not say, which is never the same as no changes.
 */
function listChanges(root: string, range: string[]): DocsChange[] | undefined {
  const r = git(root, [
    "log",
    "--no-merges",
    "--format=%H%x09%s",
    ...range,
    "--",
    ...DOCS_SOURCES,
  ]);
  if (!r.ok) return undefined;
  if (r.out === "") return [];
  return r.out.split(/\r?\n/).map((l) => {
    const [commit = "", ...rest] = l.split("\t");
    return { commit, subject: rest.join("\t") };
  });
}

/** What changed since the last publish. `lost` is set when the published commit could not be placed. */
export interface DocsSince {
  base: string;
  changes: DocsChange[];
  lost?: { since?: string };
}

/**
 * The changes from the published commit to `tip`. When that commit is not in `tip`'s history, the
 * newest commit there with the same tree stands in for it; with no such commit, the changes are
 * unknown and the ones since the published date (all of them, without a date) are listed.
 */
export function changesSince(
  root: string,
  published: { commit: string; at?: unknown },
  tip: string,
): DocsSince {
  const base = published.commit;
  const ancestor = (a: string, b: string) =>
    git(root, ["merge-base", "--is-ancestor", a, b]).ok;
  if (ancestor(base, tip)) {
    const changes = listChanges(root, [`${base}..${tip}`]);
    if (changes !== undefined) return { base, changes };
  } else {
    // A branch that is behind what was published has nothing new.
    if (ancestor(tip, base)) return { base, changes: [] };
    const tree = git(root, ["rev-parse", "--verify", `${base}^{tree}`]);
    const history = tree.ok ? git(root, ["log", "--format=%H %T", tip]) : tree;
    const twin = history.ok
      ? history.out
          .split(/\r?\n/)
          .find((l) => l.endsWith(` ${tree.out}`))
          ?.split(" ")[0]
      : undefined;
    if (twin !== undefined) {
      const changes = listChanges(root, [`${twin}..${tip}`]);
      if (changes !== undefined) return { base: twin, changes };
    }
  }
  const since =
    typeof published.at === "string" && !Number.isNaN(Date.parse(published.at))
      ? published.at
      : undefined;
  const changes =
    listChanges(
      root,
      since === undefined ? [tip] : [`--since=${since}`, tip],
    ) ?? [];
  return { base, changes, lost: since === undefined ? {} : { since } };
}

/** The decision's reasons: every change since the last publish, one line each. */
export function docsReasons({ base, changes, lost }: DocsSince): string {
  const shown = changes.slice(0, MAX_LISTED);
  const lines = shown.map((c) => `- ${c.commit.slice(0, 7)} ${c.subject}`);
  if (changes.length > shown.length)
    lines.push(`- and ${changes.length - shown.length} more`);
  const count = `${changes.length} merged change${changes.length === 1 ? "" : "s"} to the manuals' sources`;
  let head = `${count} since the last publish (${base.slice(0, 7)}).`;
  if (lost !== undefined) {
    const when =
      lost.since === undefined ? "" : ` since ${lost.since.slice(0, 10)}`;
    head = `The last published commit (${base.slice(0, 7)}) is not in main's history, so what changed since it cannot be counted exactly. ${
      changes.length === 0
        ? `No change to the manuals' sources could be listed${when}; changes unknown.`
        : `${count}${when === "" ? " in main's history" : when}.`
    }`;
  }
  return [
    `${head} Nothing is rebuilt or published until you choose. "${ALWAYS_OPTION}" is a yes that lasts: later manuals changes publish with no question until you change it. Publishing runs bun run pages:publish for all of them, on a machine where Docker answers (this one, else the Mac; no GitHub Actions), and this decision then shows whether it published.`,
    ...lines,
  ].join("\n");
}

export function docsOptions(): DecisionOption[] {
  return [
    {
      text: ALWAYS_OPTION,
      recommended: true,
      reason:
        "A yes that lasts: these changes publish now, and later manuals changes publish with no new question until you change it (tell the First Mate). The site is built where Docker answers, never by GitHub Actions, and the Decisions page shows whether it published.",
    },
    {
      text: ONCE_OPTION,
      recommended: false,
      reason:
        "Publishes the changes listed here and no more: the next manuals change asks again.",
    },
    {
      text: LATER_OPTION,
      recommended: false,
      reason:
        "Nothing is built or published, and you are not asked again until you change it (tell the First Mate); the changes stay counted.",
    },
  ];
}

function isDocsHold(i: PlanItem): boolean {
  return (
    i.hold?.source?.startsWith(DOCS_SOURCE) === true ||
    i.hold?.prompt === DOCS_PROMPT
  );
}

/**
 * The open docs update question anywhere in the plan (task P10.SS1.SH1.T143): it is asked once across the plan,
 * not once per task, so another path asking it again (a report, a hand-made hold) finds this one instead.
 */
export function openDocsQuestion(plan: {
  items: PlanItem[];
}): PlanItem | undefined {
  return plan.items.find((i) => isDocsHold(i) && i.hold?.state !== "answered");
}

export interface DocsSyncResult {
  /** `opened` a new decision, `updated` the open one, `closed` a container's own (task P10.SS1.SH1.T175), or `none`. */
  outcome: "opened" | "updated" | "closed" | "none";
  /** The decision's id, when one is open. */
  id?: string;
  /** The decisions closed as copies, for `closed`. */
  closed?: string[];
  changes: DocsChange[];
}

/** The words a container's docs question is closed with (task P10.SS1.SH1.T175). */
export const DOCS_COPY_WORDS =
  "closed as a copy: only the plan home asks to publish the docs update, and only it publishes; this copy (a Linux test container) never does";

/**
 * Close every open docs update question, with `words` saying why: a container's copy of the plan home's (task
 * P10.SS1.SH1.T175; questions raised before T157 showed each container "Waiting on you"), or one a publish has
 * since made moot (task P30.SS1.SH1.T20). The answer is the First Mate's, choosing neither option, so nothing
 * publishes; the standing Task goes back to the backlog as after any answer. Returns the ids closed.
 */
export async function closeDocsQuestions(
  root: string,
  o: PlanOptions,
  words: string,
): Promise<string[]> {
  return updatePlan(root, answeringDecision(o), (current) => {
    if (current === undefined) return { plan: undefined, result: [] };
    const open = current.items.filter(
      (i) =>
        isDocsHold(i) && i.hold !== undefined && i.hold.state !== "answered",
    );
    if (open.length === 0) return { plan: undefined, result: [] };
    const at = (o.planNow?.() ?? new Date()).toISOString();
    const ids = new Set(open.map((i) => i.id));
    const origins = new Set(open.map((i) => i.hold?.origin));
    const items = current.items.map((i): PlanItem => {
      if (ids.has(i.id)) {
        const h = i.hold as Hold;
        const { until: _until, ...rest } = h;
        return {
          ...stampStatus(i, "done", at),
          hold: {
            ...rest,
            state: "answered",
            answer: {
              option: "custom",
              words,
              at,
              chosen: [],
              by: "first-mate",
            },
          },
        };
      }
      if (origins.has(i.id) && i.status !== "backlog") {
        const { blocked_reason: _b, ...back } = stampStatus(i, "backlog", at);
        return back;
      }
      return i;
    });
    return { plan: { ...current, items }, result: [...ids] };
  });
}

/**
 * Whether this machine raises the docs update decision (task P10.SS1.SH1.T157): only the plan home does, as only it
 * publishes. On 19 Dec each Linux container's FleetCommand copy (a clone of the Mac's) had raised its own
 * (P3.SS1.SH1.T2.D14, D16 on fc-fedora) at every `fleetctl bearings`, and the Mac its own, though the plan home is the
 * PC. A container never raises it: it has no plan home of its own (src/fleet-roster.ts never gives it one), which
 * would make it count as its own home. With no plan home set on a real machine, every machine is its own home, as
 * before.
 */
export function raisesDocsDecision(
  o: FleetHomeOptions & { isContainer?: () => boolean } = {},
): boolean {
  if ((o.isContainer ?? (() => isFleetContainer()))()) return false;
  return isPlanHome(planHome(o), {}, o);
}

export interface PendingDocs {
  /** The default branch's tip. */
  tip: string;
  found: DocsSince;
}

/**
 * The changes to the manuals' sources on the default branch since the last publish, or undefined when
 * there are none (or the repository publishes no docs, or git could not say). Shared by the decision
 * and the automatic publish (task P10.SS1.SH1.T153).
 */
export function pendingDocsChanges(
  root: string,
  o: PlanOptions & { start?: string } = {},
): PendingDocs | undefined {
  if (!publishesDocs(root)) return undefined;
  let branch: string;
  try {
    branch = defaultBase(root);
  } catch {
    return undefined;
  }
  if (branch.startsWith("origin/")) return undefined;
  const tip = git(root, ["rev-parse", "--verify", `refs/heads/${branch}`]);
  if (!tip.ok) return undefined;
  let published: { commit: string; at?: unknown } | undefined =
    readPublished(root);
  if (published === undefined) {
    published = { commit: o.start ?? tip.out };
    writePublished(root, published.commit, o.planNow?.());
  }
  const found = changesSince(root, published, tip.out);
  if (found.changes.length === 0 && found.lost === undefined) return undefined;
  return { tip: tip.out, found };
}

/**
 * Keep the one docs update decision true to the default branch: list every change to the manuals'
 * sources since the last publish on the open decision, or open it when there is none. Builds and
 * publishes nothing. `start` is where counting begins when nothing was ever published (the commit a
 * merge started from); without it the branch as it is now is the start.
 */
export async function syncDocsDecision(
  root: string,
  o: PlanOptions & {
    start?: string;
    /** Whether this machine raises the decision; by default raisesDocsDecision(). Tests pass it. */
    raises?: boolean;
    /** Whether this is a Linux test container; by default isFleetContainer(). Tests pass it. */
    container?: boolean;
  } = {},
): Promise<DocsSyncResult> {
  const none: DocsSyncResult = { outcome: "none", changes: [] };
  if (!(o.raises ?? raisesDocsDecision())) {
    // A container closes the questions it raised before T157 (task P10.SS1.SH1.T175). A real machine that is not
    // the plan home does not: its plan is merged with the home's, so an open question there may be the home's own.
    if (!(o.container ?? isFleetContainer())) return none;
    const closed = await closeDocsQuestions(root, o, DOCS_COPY_WORDS);
    return closed.length === 0
      ? none
      : { outcome: "closed", closed, changes: [] };
  }
  const pending = pendingDocsChanges(root, o);
  if (pending === undefined) return none;
  const found = pending.found;
  const { changes } = found;
  const newest = changes[0]?.commit ?? `unknown:${found.base}`;
  const source = `${DOCS_SOURCE}${newest}`;
  const reasons = docsReasons(found);
  return updatePlan(root, o, (current) => {
    if (current === undefined) return { plan: undefined, result: none };
    const open = current.items.find(
      (i) => isDocsHold(i) && i.hold?.state !== "answered",
    );
    if (open !== undefined) {
      if (open.hold?.source === source && open.hold.reasons === reasons)
        return {
          plan: undefined,
          result: { outcome: "updated", id: open.id, changes },
        };
      const next: PlanItem = {
        ...open,
        desc: reasons,
        hold: {
          ...(open.hold as NonNullable<PlanItem["hold"]>),
          reasons,
          source,
        },
      };
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === open.id ? next : i)),
        },
        result: { outcome: "updated", id: open.id, changes },
      };
    }
    // An answered decision that already listed the newest change is not asked again.
    if (current.items.some((i) => isDocsHold(i) && i.hold?.source === source))
      return { plan: undefined, result: none };
    const now = (o.planNow?.() ?? new Date()).toISOString();
    const made: PlanItem[] = [];
    const ship = standingShip(
      current,
      made,
      now,
      OWNER_DECISIONS_TITLE,
      "The standing Ship for owner decisions recorded as open in a spec, ticket or ADR: each gets a Task here, held for the owner, whose work once answered is to write the answer into the record.",
    );
    let plan: Plan = { ...current, items: [...current.items, ...made] };
    // One standing Task carries every docs update decision; it waits in the backlog between them.
    const standing = plan.items.find(
      (i) =>
        i.level === "task" &&
        i.parent === ship &&
        i.title === DOCS_TASK_TITLE &&
        i.status !== "done",
    );
    let origin: PlanItem;
    if (standing !== undefined) {
      origin = {
        ...stampStatus(standing, "blocked", now),
        blocked_reason: "Waits on the owner's decision.",
      };
      plan = {
        ...plan,
        items: plan.items.map((i) => (i.id === origin.id ? origin : i)),
      };
    } else {
      const refs = plan.items.flatMap((i) =>
        i.ref === undefined ? [] : [i.ref],
      );
      origin = {
        id: nextId(plan, "task", ship),
        level: "task",
        parent: ship,
        title: DOCS_TASK_TITLE,
        status: "blocked",
        blocked_reason: "Waits on the owner's decision.",
        desc: DOCS_TASK_DESC,
        created: now,
        ref: Math.max(0, ...refs) + 1,
        after: [],
        priority: "normal",
      };
      plan = { ...plan, items: [...plan.items, origin] };
    }
    const r = addHold(plan, {
      origin: origin.id,
      prompt: DOCS_PROMPT,
      options: docsOptions(),
      reasons,
      source,
    });
    return {
      plan: r.plan,
      result: { outcome: "opened", id: r.item.id, changes },
    };
  });
}

/** The job a publish is started with: the docs decision answered and the commit to publish. */
export interface DocsPublishJob {
  id: string;
  commit: string;
}

/** Starts the one publish; returns where its output goes. */
export type DocsPublisher = (
  root: string,
  job: DocsPublishJob,
) => { log: string };

/**
 * The publish, started in the background so answering does not wait on the Docker build: this same
 * fleetctl as `fleetctl hold publish-docs <id> --commit <commit>` (src/docs-publish-run.ts), which builds
 * where Docker answers and keeps the outcome on the decision. Its output goes to `.fleet/pages/publish.log`;
 * no window opens.
 */
export const spawnPublish: DocsPublisher = (root, job) => {
  const dir = join(root, ".fleet", "pages");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "publish.log");
  const fd = openSync(log, "w");
  try {
    const [program, ...lead] = selfCommand();
    const child = spawn(
      program as string,
      [
        ...lead,
        "hold",
        "publish-docs",
        job.id,
        "--root",
        root,
        "--commit",
        job.commit,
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
  return { log };
};

/** Keep `status` on decision `id`'s hold, so the Decisions page shows it under the answer. */
export async function setPublishStatus(
  root: string,
  id: string,
  status: NonNullable<Hold["publish"]>,
  o: PlanOptions = {},
): Promise<void> {
  await updatePlan(root, o, (current) => {
    const item = current?.items.find((i) => i.id === id);
    if (current === undefined || item?.hold === undefined)
      return { plan: undefined, result: undefined };
    const next: PlanItem = { ...item, hold: { ...item.hold, publish: status } };
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? next : i)),
      },
      result: undefined,
    };
  });
}

/** The commit to publish: the default branch's tip, as the owner saw it when answering. */
export function publishTip(root: string): string | undefined {
  try {
    const branch = defaultBase(root);
    const ref = branch.startsWith("origin/") ? branch : `refs/heads/${branch}`;
    const r = git(root, ["rev-parse", "--verify", ref]);
    return r.ok && r.out !== "" ? r.out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * After a decision is answered: when it is the docs update decision, its standing Task goes back to
 * the backlog (nothing to dispatch), and when the owner chose to publish, the one publish starts and the
 * decision says so ("running"; the publish itself keeps its outcome there). Returns the line to show, or
 * undefined for any other decision.
 */
export async function afterDocsAnswer(
  root: string,
  id: string,
  o: PlanOptions & {
    publish?: DocsPublisher;
    /** Whether this machine publishes; by default raisesDocsDecision() (task P10.SS1.SH1.T175). Tests pass it. */
    raises?: boolean;
  } = {},
): Promise<string | undefined> {
  const found = await updatePlan<PlanItem | undefined>(root, o, (current) => {
    const item = current?.items.find((i) => i.id === id);
    if (current === undefined || item === undefined || !isDocsHold(item))
      return { plan: undefined, result: undefined };
    const origin = item.hold?.origin;
    const at = (o.planNow?.() ?? new Date()).toISOString();
    return {
      plan: {
        ...current,
        items: current.items.map((i) =>
          i.id === origin && i.status !== "backlog"
            ? stampStatus(i, "backlog", at)
            : i,
        ),
      },
      result: item,
    };
  });
  if (found === undefined) return undefined;
  const hold = found.hold;
  const chosen = hold?.answer?.chosen ?? [];
  if (
    ![PUBLISH_OPTION, ONCE_OPTION, ALWAYS_OPTION].some((x) =>
      chosen.includes(x),
    )
  ) {
    const owners =
      hold?.answer?.by === "fleet-admiral" || hold?.answer?.quoted === true;
    // Only an answer to a question that offered the lasting yes can hold.
    const holds =
      owners &&
      normalizeOptions(hold?.options ?? []).some(
        (x) => x.text === ALWAYS_OPTION,
      );
    if (holds && chosen.length === 0)
      return "docs update not published, and not asked again: the First Mate settles these words (fleetctl hold docs-answer publish|not-now|ask)";
    return holds && chosen.includes(LATER_OPTION)
      ? "docs update not published, and not asked again until this answer is changed (fleetctl hold docs-answer publish|ask)"
      : "docs update not published; the next manuals change asks again, listing every change since the last publish";
  }
  // Only the plan home publishes (task P10.SS1.SH1.T175): a container or another machine's copy never does.
  if (!(o.raises ?? raisesDocsDecision()))
    return "docs update not published here: only the plan home publishes; answer the plan home's question";
  const at = (o.planNow?.() ?? new Date()).toISOString();
  const fail = async (line: string) => {
    await setPublishStatus(root, id, { state: "failed", line, at }, o);
    return line;
  };
  if (!existsSync(join(root, "package.json")))
    return fail("Not published: there is no package.json here.");
  const commit = publishTip(root);
  if (commit === undefined)
    return fail("Not published: the default branch could not be read.");
  await setPublishStatus(
    root,
    id,
    {
      state: "running",
      line: `Publishing ${commit.slice(0, 7)}: starting the publish.`,
      at,
      commit,
    },
    o,
  );
  try {
    const { log } = (o.publish ?? spawnPublish)(root, { id, commit });
    return `publishing the docs update (${commit.slice(0, 7)}, built where Docker answers); its output: ${log}; the Decisions page shows how it went`;
  } catch (e) {
    return fail(
      `Not published: the publish could not start: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
