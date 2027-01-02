// The plan and decisions of a public repository travel over ssh, never through its remote (task P8.SS1.SH1.T91).
// In a repository that is not private (src/repo-visibility.ts) `.fleet-plan/` and `.fleet-decisions/` are kept out
// of git, so the T84/T90 commit-push-pull cannot carry them. `fleetctl sync` does instead, through herdr-core's
// file calls to the other Sector (the same link it already fetches main over):
//
//   * the plan: the other Sector's `.fleet-plan/v2/plan.json` is merged with this one's, three-way against the text
//     this machine and that Sector last agreed (`.fleet/ledger/plan.v2-pair-base-<sector>.json`; none yet: a merge
//     with no base, which keeps every item of both), and the merge is written to both and becomes that pair's base;
//     each machine's next plan read takes it in (src/plan-share.ts `incoming`). Task P10.SS1.SH1.T105: the base used
//     to be `plan.shared-base.json`, the copy this machine last wrote, which every local write keeps equal to this
//     machine's own copy; so a Task added here that the other side did not hold yet looked removed there and was
//     dropped from both. With the plan home `fleetctl sync` uses `syncWithHome` and its base instead (fleet-sync.ts);
//   * the decisions: each `.fleet-decisions/<id>.json` goes to the side that lacks it or holds it at an earlier
//     state (open < deferred < answered); at one state the machine that held it keeps its content (T84's rule).
//   * the proposal of a project scan: src/project-proposal-store.ts says which versions go where.
//   * an archive of chats kept out of git: each file goes one way, from here (`shareArchive`, spec part 4.7).
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  DECISIONS_DIR,
  type DecisionRecord,
  further,
  readDecisionFiles,
  writeDecisionFile,
} from "./decision-files.ts";
import { stripBom } from "./paths.ts";
import { mergePlans, type SharedPlan } from "./plan-merge.ts";
import { oldPending } from "./plan-old.ts";
import {
  covers,
  HISTORY_REL,
  keptBefore,
  meet,
  parseIndex,
  pickKept,
  unpack,
  type Version,
  versionOf,
} from "./plan-seal.ts";
import {
  parseShared,
  planTextHash,
  planTextProblem,
  SHARED_PLAN_REL,
  sealedText,
  serializeShared,
  sharedPlanPath,
  stripConflicts,
  swapShared,
} from "./plan-share.ts";
import { readPlan, validatePlan } from "./plan-store.ts";
import {
  clearUnreadable,
  noteUnreadable,
  unreadableAdvice,
} from "./plan-unreadable.ts";
import { writeAtomic } from "./rename-over.ts";

const RANK = { open: 0, deferred: 1, answered: 2 } as const;

function same(a: DecisionRecord, b: DecisionRecord): boolean {
  const { held_on: _a, origin_title: _at, ...ra } = a;
  const { held_on: _b, origin_title: _bt, ...rb } = b;
  return JSON.stringify(ra) === JSON.stringify(rb);
}

/**
 * Which copy of one decision both sides should hold: "here", "there" or "same" (nothing to write). A further state
 * wins; at one state an answer made later wins, else the machine that held it (`held_on`) keeps its content.
 */
export function pickDecision(
  here: DecisionRecord,
  there: DecisionRecord,
  me: string = hostname(),
): "here" | "there" | "same" {
  if (same(here, there)) return "same";
  if (RANK[here.state] !== RANK[there.state])
    return RANK[here.state] > RANK[there.state] ? "here" : "there";
  const ah = here.answer?.at;
  const at = there.answer?.at;
  if (ah !== undefined && at !== undefined && ah !== at)
    return String(ah) > String(at) ? "here" : "there";
  const ahead = further(here, there);
  if (ahead !== 0) return ahead > 0 ? "here" : "there";
  return here.held_on === me ? "here" : "there";
}

/** The two sides' plan texts merged against this machine's base: the text both should hold, or undefined. */
export function mergePlanTexts(
  base: string | undefined,
  here: string | undefined,
  there: string | undefined,
  o: {
    machine?: string;
    now?: string;
    /** The checkout that writes the result: it seals it (src/plan-seal.ts). */
    root?: string;
    ancestor?: (v: Version) => SharedPlan | undefined;
  } = {},
): string | undefined {
  // A side that holds a text which cannot be read as a plan is not "no plan" (task P30.SS1.SH1.T73): taking it
  // for none sent the other side's copy over it. Nothing is merged; the caller says which side and why.
  if (
    planTextProblem(here) !== undefined ||
    planTextProblem(there) !== undefined
  )
    return undefined;
  const ours = parseShared(here);
  const theirs = parseShared(there);
  if (ours === undefined) return theirs === undefined ? undefined : there;
  if (theirs === undefined) return here;
  if (here === there && (base === undefined || base === here)) return here;
  const b =
    base === undefined || base.trim() === "" ? undefined : parseShared(base);
  const r = mergePlans(b, ours, theirs, {
    machine: o.machine ?? hostname(),
    now: o.now,
    oursName: "this machine",
    theirsName: "the other machine",
    ...(o.ancestor === undefined ? {} : { ancestor: o.ancestor }),
  });
  const plan = stripConflicts(r.plan);
  if (validatePlan(plan).length > 0) return undefined;
  return o.root === undefined
    ? serializeShared(plan, r.plan.conflicts ?? [])
    : sealedText(o.root, plan, r.plan.conflicts, "sync");
}

/**
 * The newest copy both sides have seen: `agreed`, the one a sync wrote to both last, or a later one this checkout
 * kept (task P30.SS1.SH1.T76). A sync that wrote the other side and was then refused here, by a save made meanwhile,
 * leaves `agreed` behind; merged from that, a text changed twice here looked changed on both sides, and the older
 * of the two won.
 */
export function newestCommon(
  root: string,
  agreed: string | undefined,
  here: string | undefined,
  there: string | undefined,
): string | undefined {
  if (agreed === undefined || here === undefined || there === undefined)
    return agreed;
  if (here === there) return agreed;
  const kept = keptBefore(
    root,
    meet(versionOf(parseShared(here)), versionOf(parseShared(there))),
  );
  if (kept === undefined) return agreed;
  const had = versionOf(parseShared(agreed));
  return covers(kept.version, had) && !covers(had, kept.version)
    ? serializeShared(stripConflicts(kept.plan), kept.plan.conflicts)
    : agreed;
}

/**
 * Where a merge finds the copy an old copy was made from (task P30.SS1.SH1.T76): this checkout's history, or the
 * other machine's when that one knows a newer. It is asked only when a side has not seen all of the base.
 */
export async function ancestorsFor(
  root: string,
  other: OtherSide,
  base: string | undefined,
  sides: (string | undefined)[],
): Promise<(v: Version) => SharedPlan | undefined> {
  const found: { version: Version; plan: SharedPlan }[] = [];
  const vb = versionOf(parseShared(base));
  for (const side of sides) {
    const v = versionOf(parseShared(side));
    if (base === undefined || side === undefined || covers(v, vb)) continue;
    const want = meet(vb, v);
    const mine = keptBefore(root, want);
    if (mine !== undefined) {
      found.push(mine);
      if (covers(mine.version, want)) continue;
    }
    const k = pickKept(
      parseIndex(await other.read(`${HISTORY_REL}/index.json`)),
      want,
    );
    if (k === undefined || (mine && covers(mine.version, k.version))) continue;
    const plan = unpack(await other.read(`${HISTORY_REL}/${k.hash}.txt`));
    if (plan !== undefined) found.push({ version: k.version, plan });
  }
  return (v) => {
    let best: (typeof found)[number] | undefined;
    for (const f of found)
      if (
        covers(v, f.version) &&
        (best === undefined || covers(f.version, best.version))
      )
        best = f;
    return best?.plan;
  };
}

/** The other machine's FleetCommand is too old to check its plan before it is written, so nothing is written there. */
export class SwapUnavailable extends Error {}

/** How many times two copies are read, merged and written again when one of them changed meanwhile. */
export const SYNC_TRIES = 5;

/** Wait a little before another try, longer each time and not in step with the machine that got in first. */
export function pauseBeforeRetry(attempt: number): Promise<void> {
  return new Promise((r) =>
    setTimeout(r, Math.random() * Math.min(1_000, 40 * 2 ** attempt)),
  );
}

/** How this side reaches the other Sector's copy of the repository: injected, so tests use a folder. */
export interface OtherSide {
  /** A file under the other checkout (`rel` is repository-relative), or undefined when there is none. */
  read(rel: string): Promise<string | undefined>;
  /** Write a file whole, whatever is there now. Never the shared plan: that is `swap`. */
  write(rel: string, text: string): Promise<void>;
  /**
   * Write the other side's shared plan only when it is still `seen`, the text `read` gave (undefined: none there),
   * checked and written in one step on that machine (`swapShared`, task P30.SS1.SH1.T76). "changed": another write
   * landed meanwhile and nothing was written. Throws {@link SwapUnavailable} when that machine cannot do it.
   */
  swap(
    rel: string,
    seen: string | undefined,
    text: string,
  ): Promise<"written" | "changed">;
  /** The file names in a folder of the other checkout (none when it is missing). */
  list(rel: string): Promise<string[]>;
  /**
   * Why the last `read` of `rel` failed for a reason other than "no such file" (the link dropped, the file is not
   * text); undefined when it was read or is not there. A plan whose read failed is never taken for "no plan"
   * (task P30.SS1.SH1.T73).
   */
  failed?(rel: string): string | undefined;
}

export interface ShareResult {
  /**
   * unreadable: a copy exists but could not be read; neither copy was changed (task P30.SS1.SH1.T73). busy: no merge
   * got through (a copy changed at every try, or the other FleetCommand is too old; task P30.SS1.SH1.T76).
   */
  plan: "none" | "same" | "merged" | "unreadable" | "busy";
  /** Decision ids written here and there. */
  here: string[];
  there: string[];
  line: string;
}

function readLocal(file: string): string | undefined {
  try {
    return stripBom(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The plan text this machine and the Sector `other` last agreed on (task P10.SS1.SH1.T105): the base of their next
 * merge. Never this machine's own last write, which a local write keeps equal to its copy.
 */
export function pairBasePath(root: string, other: string): string {
  const safe = other.toLowerCase().replace(/[^a-z0-9._-]/g, "_") || "other";
  return join(root, ".fleet", "ledger", `plan.v2-pair-base-${safe}.json`);
}

/**
 * Share the plan and decisions of `root` with the other side, both ways. `otherName` names the other Sector, whose
 * agreed text is the merge's base (none: a merge with no base, which drops nothing). `plan: false` shares the
 * decisions only (the caller merged the plan another way).
 */
export async function shareWithOther(
  root: string,
  other: OtherSide,
  o: ShareOptions = {},
): Promise<ShareResult> {
  const me = o.machine ?? hostname();
  let shared: PlanShare | undefined;
  const busyKey = `busy:${o.otherName ?? "other"}`;
  let busy = `one of the two copies changed at each of ${SYNC_TRIES} tries`;
  try {
    for (let i = 1; i <= SYNC_TRIES && shared === undefined; i++) {
      if (i > 1) await pauseBeforeRetry(i);
      shared = await sharePlanOnce(root, other, o, me);
    }
  } catch (e) {
    if (!(e instanceof SwapUnavailable)) throw e;
    busy = e.message;
  }
  if (shared !== undefined) {
    if (o.plan !== false) clearUnreadable(root, busyKey);
  } else {
    noteUnreadable(root, {
      where: busyKey,
      file: `${o.otherName ?? "the other machine"}'s ${SHARED_PLAN_REL}`,
      why: busy,
      ...(o.now === undefined ? {} : { now: o.now }),
    });
    shared = { plan: "busy", stopped: busy };
  }
  const { plan, stopped, stoppedWhy } = shared;
  return shareDecisions(root, other, o, me, plan, stopped, stoppedWhy);
}

interface ShareOptions {
  machine?: string;
  now?: string;
  otherName?: string;
  plan?: boolean;
}

interface PlanShare {
  plan: ShareResult["plan"];
  stopped?: string | undefined;
  stoppedWhy?: string | undefined;
}

/** One try at the plan; undefined when either copy changed after it was read, and the merge must start again. */
async function sharePlanOnce(
  root: string,
  other: OtherSide,
  o: ShareOptions,
  me: string,
): Promise<PlanShare | undefined> {
  const planRel = SHARED_PLAN_REL;
  // What an older build wrote here comes in first.
  if (o.plan !== false && oldPending(root)) readPlan(root);
  let plan: ShareResult["plan"] = "none";
  const baseFile =
    o.otherName === undefined ? undefined : pairBasePath(root, o.otherName);
  const hereText =
    o.plan === false ? undefined : readLocal(sharedPlanPath(root));
  const thereText = o.plan === false ? undefined : await other.read(planRel);
  // A copy that exists and cannot be read: both stay as they are and this plan is not shared (task T73).
  let stopped: string | undefined;
  let stoppedWhy: string | undefined;
  if (o.plan !== false) {
    const whereThere = `sector:${o.otherName ?? "other"}`;
    const thereName = `${o.otherName ?? "the other machine"}'s ${planRel}`;
    const failed =
      thereText === undefined ? other.failed?.(planRel) : undefined;
    const whyThere = planTextProblem(thereText);
    const whyHere = planTextProblem(hereText);
    if (failed !== undefined)
      stopped = `${thereName} could not be read (${failed})`;
    else if (whyThere !== undefined) {
      stopped = `${thereName} cannot be read as a plan (${whyThere})`;
      stoppedWhy = whyThere;
      noteUnreadable(root, {
        where: whereThere,
        file: thereName,
        why: whyThere,
        ...(o.now === undefined ? {} : { now: o.now }),
      });
    } else {
      clearUnreadable(root, whereThere);
      if (whyHere !== undefined) {
        stopped = `${sharedPlanPath(root)} cannot be read as a plan (${whyHere})`;
        stoppedWhy = whyHere;
        noteUnreadable(root, {
          where: "here",
          file: sharedPlanPath(root),
          why: whyHere,
          ...(o.now === undefined ? {} : { now: o.now }),
        });
      }
    }
  }
  if (stopped !== undefined) plan = "unreadable";
  else if (hereText !== undefined || thereText !== undefined) {
    const base = newestCommon(
      root,
      baseFile === undefined ? undefined : readLocal(baseFile),
      hereText,
      thereText,
    );
    const merged = mergePlanTexts(base, hereText, thereText, {
      machine: me,
      now: o.now,
      root,
      ancestor: await ancestorsFor(root, other, base, [hereText, thereText]),
    });
    if (merged !== undefined) {
      plan = merged === hereText && merged === thereText ? "same" : "merged";
      // Each copy is written only while it is still the one that was read (task P30.SS1.SH1.T76).
      if (
        merged !== thereText &&
        (await other.swap(planRel, thereText, merged)) === "changed"
      )
        return undefined;
      if (existsSync(join(root, ".fleet"))) {
        const here = await swapShared(root, planTextHash(hereText), merged, {
          // Both sides now hold `merged`: it is what this pair agreed.
          also: () => {
            if (baseFile === undefined || readLocal(baseFile) === merged)
              return;
            writeAtomic(baseFile, merged);
          },
        });
        if (here === "changed") return undefined;
      }
    }
  }
  return { plan, stopped, stoppedWhy };
}

/** The decisions of both sides, and the line that says how the plan and they went. */
async function shareDecisions(
  root: string,
  other: OtherSide,
  o: ShareOptions,
  me: string,
  plan: ShareResult["plan"],
  stopped: string | undefined,
  stoppedWhy: string | undefined,
): Promise<ShareResult> {
  const mine = readDecisionFiles(root);
  const theirs = new Map<string, DecisionRecord>();
  for (const n of await other.list(DECISIONS_DIR)) {
    if (!n.endsWith(".json")) continue;
    const t = await other.read(`${DECISIONS_DIR}/${n}`);
    try {
      const v = JSON.parse(stripBom(t ?? "")) as DecisionRecord;
      if (typeof v?.id === "string" && v.state in RANK) theirs.set(v.id, v);
    } catch {
      // not a decision
    }
  }
  const toHere: string[] = [];
  const toThere: string[] = [];
  for (const id of new Set([...mine.keys(), ...theirs.keys()])) {
    const a = mine.get(id);
    const b = theirs.get(id);
    const pick =
      a === undefined
        ? "there"
        : b === undefined
          ? "here"
          : pickDecision(a, b, me);
    if (pick === "there" && b !== undefined) {
      if (writeDecisionFile(root, b)) toHere.push(id);
    } else if (pick === "here" && a !== undefined) {
      await other.write(
        `${DECISIONS_DIR}/${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`,
        `${JSON.stringify(a, null, 1)}\n`,
      );
      toThere.push(id);
    }
  }
  const planWord =
    stopped === undefined
      ? `plan ${plan}, `
      : `plan NOT shared: ${stopped}; neither copy was changed${stoppedWhy === undefined ? "" : `; ${unreadableAdvice(stoppedWhy)}`}, `;
  // Loaded here: the proposal's check imports plan-store.ts, which imports this file.
  const { shareProposal } = await import("./project-proposal-store.ts");
  const proposal = await shareProposal(root, other);
  const line = `${o.plan === false ? "decisions" : "plan and decisions"} shared over ssh (not through the public remote): ${o.plan === false ? "" : planWord}${toHere.length} decision${toHere.length === 1 ? "" : "s"} taken here, ${toThere.length} sent${proposal === undefined ? "" : `; ${proposal}`}`;
  return { plan, here: toHere, there: toThere, line };
}

/** An {@link OtherSide} that is a folder on this machine (tests, and a second checkout here). */
export function folderSide(dir: string): OtherSide {
  return {
    read: async (rel) => readLocal(join(dir, rel)),
    write: async (rel, text) => {
      const f = join(dir, rel);
      mkdirSync(join(f, ".."), { recursive: true });
      writeFileSync(f, text);
    },
    swap: (_rel, seen, text) => swapShared(dir, planTextHash(seen), text),
    list: async (rel) => {
      try {
        return readdirSync(join(dir, rel));
      } catch {
        return [];
      }
    },
  };
}

/** Copy the archive folder `rel` to the other side, with the ignore file that keeps it out of git there. */
export async function shareArchive(
  root: string,
  rel: string,
  other: OtherSide,
): Promise<void> {
  // First, so that git there never sees a byte of it.
  await other.write(`${rel.split("/")[0]}/.gitignore`, "*\n");
  const names = readdirSync(join(root, rel), { recursive: true }) as string[];
  for (const name of names) {
    const file = join(root, rel, name);
    if (!statSync(file).isFile()) continue;
    await other.write(
      `${rel}/${name.split("\\").join("/")}`,
      readFileSync(file, "utf8"),
    );
  }
}
