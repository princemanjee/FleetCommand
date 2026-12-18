// The plan and decisions of a public repository travel over ssh, never through its remote (task P8.SS1.SH1.T91).
// In a repository that is not private (src/repo-visibility.ts) `.fleet-plan/` and `.fleet-decisions/` are kept out
// of git, so the T84/T90 commit-push-pull cannot carry them. `fleetctl sync` does instead, through herdr-core's
// file calls to the other Sector (the same link it already fetches main over):
//
//   * the plan: the other Sector's `.fleet-plan/plan.json` is merged with this one's, three-way against the text
//     this machine and that Sector last agreed (`.fleet/ledger/plan.pair-base-<sector>.json`; none yet: a merge
//     with no base, which keeps every item of both), and the merge is written to both and becomes that pair's base;
//     each machine's next plan read takes it in (src/plan-share.ts `incoming`). Task P10.SS1.SH1.T105: the base used
//     to be `plan.shared-base.json`, the copy this machine last wrote, which every local write keeps equal to this
//     machine's own copy; so a Task added here that the other side did not hold yet looked removed there and was
//     dropped from both. With the plan home `fleetctl sync` uses `syncWithHome` and its base instead (fleet-sync.ts);
//   * the decisions: each `.fleet-decisions/<id>.json` goes to the side that lacks it or holds it at an earlier
//     state (open < deferred < answered); at one state the machine that held it keeps its content (T84's rule).
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  DECISIONS_DIR,
  type DecisionRecord,
  readDecisionFiles,
  writeDecisionFile,
} from "./decision-files.ts";
import { mergePlans } from "./plan-merge.ts";
import {
  PLAN_DIR,
  parseShared,
  SHARED_PLAN_FILE,
  serializeShared,
  sharedPlanPath,
  stripConflicts,
} from "./plan-share.ts";
import { validatePlan } from "./plan-store.ts";
import { stripBom } from "./paths.ts";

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
  return here.held_on === me ? "here" : "there";
}

/** The two sides' plan texts merged against this machine's base: the text both should hold, or undefined. */
export function mergePlanTexts(
  base: string | undefined,
  here: string | undefined,
  there: string | undefined,
  o: { machine?: string; now?: string } = {},
): string | undefined {
  const ours = parseShared(here);
  const theirs = parseShared(there);
  if (ours === undefined) return theirs === undefined ? undefined : there;
  if (theirs === undefined) return here;
  const b =
    base === undefined || base.trim() === "" ? undefined : parseShared(base);
  const r = mergePlans(b, ours, theirs, {
    machine: o.machine ?? hostname(),
    now: o.now,
    oursName: "this machine",
    theirsName: "the other machine",
  });
  if (validatePlan(stripConflicts(r.plan)).length > 0) return undefined;
  return serializeShared(stripConflicts(r.plan), r.plan.conflicts ?? []);
}

/** How this side reaches the other Sector's copy of the repository: injected, so tests use a folder. */
export interface OtherSide {
  /** A file under the other checkout (`rel` is repository-relative), or undefined when there is none. */
  read(rel: string): Promise<string | undefined>;
  write(rel: string, text: string): Promise<void>;
  /** The file names in a folder of the other checkout (none when it is missing). */
  list(rel: string): Promise<string[]>;
}

export interface ShareResult {
  plan: "none" | "same" | "merged";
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
  return join(root, ".fleet", "ledger", `plan.pair-base-${safe}.json`);
}

/**
 * Share the plan and decisions of `root` with the other side, both ways. `otherName` names the other Sector, whose
 * agreed text is the merge's base (none: a merge with no base, which drops nothing). `plan: false` shares the
 * decisions only (the caller merged the plan another way).
 */
export async function shareWithOther(
  root: string,
  other: OtherSide,
  o: {
    machine?: string;
    now?: string;
    otherName?: string;
    plan?: boolean;
  } = {},
): Promise<ShareResult> {
  const me = o.machine ?? hostname();
  const planRel = `${PLAN_DIR}/${SHARED_PLAN_FILE}`;
  // The plan.
  let plan: ShareResult["plan"] = "none";
  const baseFile =
    o.otherName === undefined ? undefined : pairBasePath(root, o.otherName);
  const hereText =
    o.plan === false ? undefined : readLocal(sharedPlanPath(root));
  const thereText = o.plan === false ? undefined : await other.read(planRel);
  if (hereText !== undefined || thereText !== undefined) {
    const merged = mergePlanTexts(
      baseFile === undefined ? undefined : readLocal(baseFile),
      hereText,
      thereText,
      { machine: me, now: o.now },
    );
    if (merged !== undefined) {
      plan = merged === hereText && merged === thereText ? "same" : "merged";
      const silo = existsSync(join(root, ".fleet"));
      if (merged !== hereText && silo)
        writeFileSync(sharedPlanPath(root), merged);
      if (merged !== thereText) await other.write(planRel, merged);
      // Both sides now hold `merged`: it is what this pair agreed.
      if (baseFile !== undefined && silo) {
        mkdirSync(join(baseFile, ".."), { recursive: true });
        if (readLocal(baseFile) !== merged) writeFileSync(baseFile, merged);
      }
    }
  }
  // The decisions.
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
  const line = `${o.plan === false ? "decisions" : "plan and decisions"} shared over ssh (not through the public remote): ${o.plan === false ? "" : `plan ${plan}, `}${toHere.length} decision${toHere.length === 1 ? "" : "s"} taken here, ${toThere.length} sent`;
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
    list: async (rel) => {
      try {
        return readdirSync(join(dir, rel));
      } catch {
        return [];
      }
    },
  };
}
