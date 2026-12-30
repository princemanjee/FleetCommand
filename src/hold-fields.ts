// The fields a held question carries on its level and its category, and what is read from them alone. The rules are in
// src/hold-levels.ts. This file loads no other: the plan's own files and the bearings schema read it while they load.
import type { Hold } from "./plan-store.ts";

/** Who can hold a question, lowest first. */
export const HOLD_LEVELS = [
  "commander",
  "captain",
  "commodore",
  "admiral",
  "orchestrator",
  "owner",
] as const;
export type HoldLevel = (typeof HOLD_LEVELS)[number];

/** What only the owner answers. */
export const OWNER_CATEGORIES = [
  "taste",
  "money",
  "application",
  "destructive",
  "outside",
] as const;
export const CATEGORIES = ["routine", ...OWNER_CATEGORIES] as const;
export type Category = (typeof CATEGORIES)[number];

/** What each category is called in a sentence. */
export const CATEGORY_WORDS: Readonly<Record<Category, string>> = {
  routine: "a routine question",
  taste: "a question of taste",
  money: "a money question",
  application: "a question about submitting an application",
  destructive: "a question about a destructive or irreversible step",
  outside: "a question about something outside the ask",
};

/** One move of a question from the level that held it to a higher one. */
export interface HoldStep {
  from: HoldLevel;
  to: HoldLevel;
  why: string;
  at: string;
  /** Who moved it: the level itself, or the watcher when that level does not run. */
  by: HoldLevel | "watcher";
}

/** The fields of a hold that this file is about. Older holds and older versions of fleetctl have none of them. */
export interface HoldLevelFields {
  with?: HoldLevel;
  /** The plan item that level holds (the Captain's Ship); none for the Orchestrator and the owner. */
  holder?: string;
  category?: Category;
  /** The Target, when a Fighter asked. */
  asker?: string;
  /** When it was asked. */
  asked?: string;
  /** Set to `first-mate` when the First Mate raised it by hand with `fleetctl hold` (task P31.SS1.SH1.T19). */
  raisedBy?: "first-mate";
  /** When the present holder's wake was queued. */
  woken?: string;
  path?: HoldStep[];
}

declare module "./plan-store.ts" {
  // Kept beside the rules for them; the plan's own check passes keys it does not know.
  interface Hold extends HoldLevelFields {}
}

const FIELDS = [
  "with",
  "holder",
  "category",
  "asker",
  "asked",
  "raisedBy",
  "woken",
  "path",
] as const;

/** Those fields of a hold, or of its file, that are set. */
export function levelFields(h: HoldLevelFields): HoldLevelFields {
  return Object.fromEntries(
    FIELDS.filter((k) => h[k] !== undefined).map((k) => [k, h[k]]),
  );
}

export const isHoldLevel = (v: unknown): v is HoldLevel =>
  (HOLD_LEVELS as readonly unknown[]).includes(v);
export const isCategory = (v: unknown): v is Category =>
  (CATEGORIES as readonly unknown[]).includes(v);
export const ownersOnly = (h: { category?: Category }): boolean =>
  h.category !== undefined && h.category !== "routine";
/** Whether a hold waits for the owner, and not for a level below. */
export const waitsForOwner = (h: { with?: HoldLevel }): boolean =>
  h.with === undefined || h.with === "owner";
/** Whether the level that held a question gave its answer; the owner may answer one that a level holds. */
export const answeredByLevel = (
  h: { with?: HoldLevel },
  by: string | undefined,
): boolean => by === "first-mate" && !waitsForOwner(h);

/** How far a question has come. Of two copies of one open question the further one stands. */
export const holdProgress = (h: HoldLevelFields): number =>
  2 * (h.path?.length ?? 0) + (h.woken === undefined ? 0 : 1);

/** When the present holder got it. */
export const heldSince = (h: HoldLevelFields): string | undefined =>
  h.path?.at(-1)?.at ?? h.asked;

/** Who holds a question. */
export interface Holder {
  level: HoldLevel;
  item?: string;
}

/** The hold given to `to`, with the step on its path. */
export function movedUp(
  h: Hold,
  to: Holder,
  step: Pick<HoldStep, "why" | "at" | "by">,
): Hold {
  const { holder: _item, woken: _told, ...rest } = h;
  return {
    ...rest,
    with: to.level,
    ...(to.item === undefined ? {} : { holder: to.item }),
    path: [
      ...(h.path ?? []),
      { from: h.with ?? "owner", to: to.level, ...step },
    ],
  };
}
