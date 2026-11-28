// The chain of command (plan task P1.SS2.SH1.T7, decision D18). One Orchestrator at the top is
// the Fleet Admiral's single point of contact; under it each fleet (machine) has a First Mate;
// each Planet has an Admiral; each Ship has a Captain; each Task has a Commander, and a Target
// (one work item) may have a Fighter. Orders go down the chain and reports go up it, one link at
// a time, and each rank holds only its own scope: the Admiral the brief of its epic, the Captain
// its Ship's Tasks, the worker its one item. That keeps every context window small.
//
// This module is pure: it reads a plan that is handed to it and returns text and records. It
// starts, signals and removes nothing. `fleetctl chain <item>` prints the chain above an item.

import { findItem, type Plan, type PlanItem } from "./plan-store.ts";

export const CHAIN_USAGE = `Usage: fleetctl chain [<item>] [--repo DIR] [--json]
  With no item: the ranks of the chain of command, top to bottom, with what each one holds.
  With an item (a Planet, Space Station, Ship, Task or Target id): who commands it at each
  rank, from the Orchestrator down, and the context that rank is given.`;

export const CHAIN_RANKS = [
  "orchestrator",
  "first-mate",
  "admiral",
  "captain",
  "commander",
  "fighter",
] as const;
export type ChainRank = (typeof CHAIN_RANKS)[number];

export interface RankInfo {
  rank: ChainRank;
  /** The screen name. */
  title: string;
  /** How many there are. */
  one: string;
  /** What this rank is given and holds, nothing more. */
  holds: string;
  /** Who it reports to; null for the Orchestrator, which reports to the Fleet Admiral. */
  reportsTo: ChainRank | null;
}

export const RANKS: Readonly<Record<ChainRank, RankInfo>> = {
  orchestrator: {
    rank: "orchestrator",
    title: "Orchestrator",
    one: "one, at the top",
    holds:
      "what the Fleet Admiral says and one line of status from each fleet's First Mate",
    reportsTo: null,
  },
  "first-mate": {
    rank: "first-mate",
    title: "First Mate",
    one: "one in each fleet (machine)",
    holds: "its own fleet: the spacedocks, their Planets and each Admiral",
    reportsTo: "orchestrator",
  },
  admiral: {
    rank: "admiral",
    title: "Admiral",
    one: "one for each Planet",
    holds:
      "the brief of its epic: the Planet, its Space Stations and Ships by title and status, no Task detail",
    reportsTo: "first-mate",
  },
  captain: {
    rank: "captain",
    title: "Captain",
    one: "one for each Ship",
    holds: "its Ship and the Ship's Tasks",
    reportsTo: "admiral",
  },
  commander: {
    rank: "commander",
    title: "Commander",
    one: "one for each Task",
    holds: "its one Task and its Targets",
    reportsTo: "captain",
  },
  fighter: {
    rank: "fighter",
    title: "Fighter",
    one: "one for a Target, when its Commander asks",
    holds: "its one Target (a single work item)",
    reportsTo: "commander",
  },
};

/** The inbox an Admiral reads (from the First Mate above it and the Captains below it). */
export function admiralInbox(planet: string): string {
  return `adm-${planet}`;
}

/** The Planet an item sits under (itself for a Planet), or undefined for an item with no Planet. */
export function planetOf(plan: Plan, id: string): PlanItem | undefined {
  const top = ancestry(plan, id)[0];
  return top?.level === "epic" ? top : undefined;
}

/** The rank one link up, or null at the top (the Orchestrator answers to the Fleet Admiral). */
export function superiorOf(rank: ChainRank): ChainRank | null {
  return RANKS[rank].reportsTo;
}

/** The rank that holds an item of a plan level. A Space Station is held by its Planet's Admiral. */
export function rankForLevel(level: PlanItem["level"]): ChainRank {
  switch (level) {
    case "epic":
    case "feature":
      return "admiral";
    case "sprint":
      return "captain";
    case "task":
      return "commander";
    case "item":
      return "fighter";
  }
}

export interface ChainLink {
  rank: ChainRank;
  title: string;
  /** The plan item this rank holds, or null for the Orchestrator and First Mate. */
  item: string | null;
  /** The item's title, for a rank that holds one. */
  itemTitle?: string;
  reportsTo: ChainRank | null;
}

/** The plan items from the Planet down to `id`, top first. */
export function ancestry(plan: Plan, id: string): PlanItem[] {
  const out: PlanItem[] = [];
  let at: PlanItem | undefined = findItem(plan, id);
  const seen = new Set<string>();
  while (at !== undefined && !seen.has(at.id)) {
    seen.add(at.id);
    out.unshift(at);
    at = at.parent === null ? undefined : findItem(plan, at.parent);
  }
  return out;
}

/**
 * The chain of command above an item, top first: the Orchestrator, the First Mate, then one link
 * for each rank that holds an item on the way down (a Space Station adds no rank of its own).
 */
export function chainOf(plan: Plan, id: string): ChainLink[] {
  const links: ChainLink[] = [
    {
      rank: "orchestrator",
      title: RANKS.orchestrator.title,
      item: null,
      reportsTo: null,
    },
    {
      rank: "first-mate",
      title: RANKS["first-mate"].title,
      item: null,
      reportsTo: "orchestrator",
    },
  ];
  for (const it of ancestry(plan, id)) {
    if (it.level === "feature") continue;
    const rank = rankForLevel(it.level);
    links.push({
      rank,
      title: RANKS[rank].title,
      item: it.id,
      itemTitle: it.title,
      reportsTo: superiorOf(rank),
    });
  }
  return links;
}

const oneLine = (s: string): string => s.replace(/\s*\r?\n\s*/g, " ").trim();

function childrenIn(plan: Plan, id: string): PlanItem[] {
  return plan.items.filter((i) => i.parent === id);
}

/**
 * The context a rank is given for the item it holds, and nothing wider. Pure: the same plan gives
 * the same text on every system.
 *  - Admiral: the Planet's title and description, then each Space Station and Ship by id, title and
 *    status. No Task is named: the Captains hold those.
 *  - Captain: the Ship's title and description, and each Task by id, title, status and what it waits on.
 *  - Commander: the Task's title and description, and its Targets.
 *  - Fighter: the Target alone.
 */
export function scopedContext(plan: Plan, id: string): string {
  const it = findItem(plan, id);
  const head = (x: PlanItem) =>
    `${x.id}  ${x.title}  [${x.status}]${x.desc === "" ? "" : `\n  ${oneLine(x.desc)}`}`;
  const lines: string[] = [];
  switch (it.level) {
    case "epic":
    case "feature": {
      const planet =
        it.level === "epic" ? it : (ancestry(plan, it.id)[0] ?? it);
      lines.push(`Planet ${head(planet)}`);
      for (const ss of childrenIn(plan, planet.id)) {
        lines.push(`  Space Station ${ss.id}  ${ss.title}  [${ss.status}]`);
        for (const sh of childrenIn(plan, ss.id))
          lines.push(`    Ship ${sh.id}  ${sh.title}  [${sh.status}]`);
      }
      break;
    }
    case "sprint": {
      lines.push(`Ship ${head(it)}`);
      for (const t of childrenIn(plan, it.id).filter(
        (c) => c.level === "task",
      )) {
        const after = t.after ?? [];
        lines.push(
          `  Task ${t.id}  ${t.title}  [${t.status}${after.length === 0 ? "" : `; after ${after.join(", ")}`}]`,
        );
      }
      break;
    }
    case "task": {
      lines.push(`Task ${head(it)}`);
      for (const tg of childrenIn(plan, it.id))
        lines.push(`  Target ${tg.id}  ${tg.title}  [${tg.status}]`);
      break;
    }
    case "item":
      lines.push(`Target ${head(it)}`);
      break;
  }
  return `${lines.join("\n")}\n`;
}

/** The ranks, top to bottom, as text. */
export function renderRanks(): string {
  const lines = ["Fleet Admiral (the owner)"];
  CHAIN_RANKS.forEach((r, i) => {
    const info = RANKS[r];
    lines.push(
      `${"  ".repeat(i + 1)}${info.title}: ${info.one}; holds ${info.holds}`,
    );
  });
  return `${lines.join("\n")}\n`;
}

/** The chain above an item, as text: one line a link, then the context the holder is given. */
export function renderChain(plan: Plan, id: string): string {
  const links = chainOf(plan, id);
  const lines = [`Chain of command for ${id}`, "Fleet Admiral (the owner)"];
  links.forEach((l, i) => {
    const what =
      l.item === null
        ? RANKS[l.rank].holds
        : `${l.item}  ${l.itemTitle ?? ""}`.trimEnd();
    lines.push(`${"  ".repeat(i + 1)}${l.title}: ${what}`);
  });
  const holder = links[links.length - 1] as ChainLink;
  lines.push(
    "",
    `What the ${holder.title} of ${id} is given:`,
    scopedContext(plan, id).trimEnd(),
  );
  return `${lines.join("\n")}\n`;
}
