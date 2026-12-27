// A question goes up one level at a time (task P28.SS5.SH1.T1, decisions D31 and D34; spec
// .scratch/orchestration-layers/spec.md, section 5). A needs-decision report is held `with` the level directly above
// who asked, on the plan's path: Fighter, Commander, Captain, Commodore, Admiral, Orchestrator, owner. The Director and
// the First Mate of a machine place work and are not on it; the Orchestrator and the First Mate are one role.
//
//   - The level that holds a question answers it (`fleetctl answer <id> --by <level>`) or passes it one level up
//     (`fleetctl hold up <id> "<why>"`), which `path` records.
//   - A question of one of the owner's categories is passed up at every level and answered by the owner's own act only.
//   - A hold without `with` is one from before this, or one made for the owner by hand: it waits for the owner.
//
// Who runs is not looked at here: src/question-wakes.ts wakes the holder and moves a question on when it does not run.
import {
  ancestry,
  type ChainRank,
  RANKS,
  rankForLevel,
  superiorOf,
} from "./chain.ts";
import { optionTexts, type StoredOption } from "./decision-options.ts";
import {
  type Category,
  type Holder,
  type HoldLevel,
  isHoldLevel,
} from "./hold-fields.ts";
import type { Hold, Plan } from "./plan-store.ts";

export * from "./hold-fields.ts";

const MONEY =
  /\b(buy|buying|purchas\w*|pay for|paid (plan|tier|licen[cs]e|account)|subscri(be to|ption)|spend(ing)? (money|budget)|costs? money)\b|[$€£]\s?\d/i;
const APPLICATION =
  /\b(submit|submitting|send|sending)\b.{0,40}\bapplications?\b|\bapply (for|to) (the |this |a )?(job|role|position)\b/i;
const DESTRUCTIVE =
  /\b(irreversibl\w*|cannot be undone|can't be undone|permanently (delete|remove)\w*|force[- ]push\w*|(delet|wip|eras|drop)(e|es|ing|ping)?\s(the |all |every |our |its )*(\w+ )?(repo\w*|branch\w*|databases?|tables?|data|accounts?|users?|backups?|records?|history))\b/i;
const OUTSIDE =
  /\b(out of scope|outside (of )?(the|this|its|my) (ask|scope|task))\b/i;
const TASTE =
  /\b(look and feel|colou?r scheme|which (colou?r|font|logo|wording|name)|product direction|visual design)\b/i;

/**
 * What a question is about: the category its asker named, or one of the owner's that its words show plainly. The words
 * also overrule "routine", so a question about money is not answered below the owner because its asker left that out.
 */
export function categoryFor(
  given: Category | undefined,
  question: string,
  options: readonly StoredOption[] = [],
): Category {
  if (given !== undefined && given !== "routine") return given;
  const words = [question, ...optionTexts([...options])].join("\n");
  if (MONEY.test(words)) return "money";
  if (APPLICATION.test(words)) return "application";
  if (DESTRUCTIVE.test(words)) return "destructive";
  if (OUTSIDE.test(words)) return "outside";
  return TASTE.test(words) ? "taste" : "routine";
}

/** The level a rank's own question goes to (D34): an Admiral asks the Orchestrator, not the machine's First Mate. */
function asks(rank: ChainRank): HoldLevel {
  const up = rank === "admiral" ? "orchestrator" : superiorOf(rank);
  return isHoldLevel(up) ? up : "owner";
}

/** Everyone a question about Task `origin` can reach, lowest first. A level its path in the plan lacks is left out. */
export function holdersAbove(
  plan: Plan,
  origin: string,
  asker: ChainRank,
): Holder[] {
  const items = new Map(
    ancestry(plan, origin).map((i) => [rankForLevel(i.level), i.id]),
  );
  const out: Holder[] = [];
  let at = asks(asker);
  while (at !== "owner") {
    const item = items.get(at);
    if (item !== undefined) out.push({ level: at, item });
    else if (at === "orchestrator") out.push({ level: at });
    at = asks(at);
  }
  return [...out, { level: "owner" }];
}

/** Who holds a question now, its item as the plan has it today. */
export function holderOf(plan: Plan, h: Hold): Holder {
  const level = h.with ?? "owner";
  return (
    holdersAbove(plan, h.origin, "fighter").find((x) => x.level === level) ?? {
      level,
    }
  );
}

/** "the Captain of P1.SS1.SH1", "the Orchestrator (First Mate)", "the owner". */
export function holderName(h: Holder): string {
  if (h.level === "owner") return "the owner";
  if (h.level === "orchestrator") return "the Orchestrator (First Mate)";
  const title = RANKS[h.level].title;
  return h.item === undefined ? `the ${title}` : `the ${title} of ${h.item}`;
}

/** The name a level's lines carry in the Ship's Log. */
export function holderSpeaker(h: Holder): string {
  if (h.level === "owner") return "admiral";
  if (h.level === "orchestrator") return "first-mate";
  if (h.level === "commander") return h.item ?? h.level;
  return h.item === undefined ? h.level : `${h.level}-${h.item}`;
}
