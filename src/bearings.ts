// The shape of `fleetctl bearings --json` (plan task 55): decisions waiting on the Fleet Admiral
// (prompt, options, recommendation, reasons), and for each spacedock the work in flight, the
// work queued and the recent results. The skills /ahoy, /bearings and /stow read this document.
// `BEARINGS_SCHEMA` is the JSON Schema (`fleetctl bearings --schema` prints it) and
// `validateBearings` checks a document against it with the small subset of the language it uses.
import type { BudgetWindow } from "./bridge-log.ts";
import { CATEGORIES, HOLD_LEVELS } from "./hold-fields.ts";
import { countedPriority, pickOrder } from "./plan-order.ts";
import type { Plan, PlanItem } from "./plan-store.ts";

export interface HeldShip {
  ship: string;
  reason: "budget";
  limit: BudgetWindow;
  limit_usd?: number;
  rank?: string;
  key?: string;
  held_at: string;
  resets_at: string;
  held_agents: string[];
}

export interface SpacedockHeldShips {
  spacedock: string;
  path: string;
  ships: HeldShip[];
}

/** A Task accepted and not landed yet (task P2.SS1.SH1.T57), as `fleetctl land status` shows it. */
export interface WaitingLanding {
  task: string;
  state: string;
  accepted_at: string;
  waited_ms: number;
  /** One line: the Task, how long it waited, and where it stands. */
  line: string;
  step?: string;
  reason?: string;
}

export interface SpacedockLanding {
  spacedock: string;
  path: string;
  waiting: WaitingLanding[];
}

export interface WorkItem {
  id: string;
  title: string;
  status: string;
  priority: string;
  /** The Ship the task sits under. */
  ship: string;
  /** Ids of the tasks that must be done first. */
  after: string[];
}

export interface SpacedockWork {
  spacedock: string;
  path: string;
  inFlight: WorkItem[];
  queued: WorkItem[];
  recent: WorkItem[];
}

const RECENT_LIMIT = 5;

/** The work of one plan: held decisions are not work, they appear under `decisions`. */
export function planWork(
  plan: Plan,
): Omit<SpacedockWork, "spacedock" | "path"> {
  const tasks = plan.items.filter((i) => i.level === "task" && !i.hold);
  const byRef = (a: PlanItem, b: PlanItem) => (a.ref ?? 0) - (b.ref ?? 0);
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  // The priority it is picked by, so the queue reads the way the Director starts it (src/plan-order.ts).
  const workItem = (i: PlanItem): WorkItem => ({
    id: i.id,
    title: i.title,
    status: i.status,
    priority: countedPriority(plan, i, byId).priority,
    ship: i.parent ?? "",
    after: i.after ?? [],
  });
  return {
    inFlight: tasks
      .filter((i) => ["doing", "review", "blocked"].includes(i.status))
      .sort(byRef)
      .map(workItem),
    queued: tasks
      .filter((i) => i.status === "todo" || i.status === "backlog")
      .sort(pickOrder(plan))
      .map(workItem),
    recent: tasks
      .filter((i) => i.status === "done")
      .sort((a, b) => byRef(b, a))
      .slice(0, RECENT_LIMIT)
      .map(workItem),
  };
}

const str = { type: "string" } as const;
const workItemSchema = {
  type: "object",
  required: ["id", "title", "status", "priority", "ship", "after"],
  additionalProperties: false,
  properties: {
    id: str,
    title: str,
    status: str,
    priority: str,
    ship: str,
    after: { type: "array", items: str },
  },
} as const;
const workList = { type: "array", items: workItemSchema } as const;

export const BEARINGS_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "fleetctl bearings --json",
  type: "object",
  required: ["decisions", "work"],
  additionalProperties: false,
  properties: {
    unsynced: {
      type: "array",
      items: {
        type: "object",
        required: ["spacedock", "path", "answers"],
        additionalProperties: false,
        properties: {
          spacedock: str,
          path: str,
          answers: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "at", "option", "reason"],
              additionalProperties: false,
              properties: { id: str, at: str, option: str, reason: str },
            },
          },
        },
      },
    },
    decisions: {
      type: "array",
      items: {
        type: "object",
        required: ["spacedock", "path", "holds"],
        additionalProperties: false,
        properties: {
          spacedock: str,
          path: str,
          holds: {
            type: "array",
            items: {
              type: "object",
              required: [
                "id",
                "prompt",
                "options",
                "choices",
                "multi",
                "recommendation",
                "reasons",
                "state",
                "gates",
              ],
              additionalProperties: false,
              properties: {
                id: str,
                prompt: str,
                options: { type: "array", minItems: 1, items: str },
                choices: {
                  type: "array",
                  minItems: 1,
                  items: {
                    type: "object",
                    required: ["text", "recommended", "reason"],
                    additionalProperties: false,
                    properties: {
                      text: str,
                      recommended: { type: "boolean" },
                      reason: str,
                      // A model's suggestion (ticket 37b), a fixed fallback option (P8.SS1.SH1.T52).
                      suggested: { type: "boolean" },
                      fallback: { type: "boolean" },
                    },
                  },
                },
                multi: { type: "boolean" },
                recommendation: str,
                reasons: str,
                state: { enum: ["open", "deferred"] },
                until: str,
                gates: {
                  type: "object",
                  required: ["id", "title", "status"],
                  additionalProperties: false,
                  properties: { id: str, title: str, status: str },
                },
                // Where a decision held from a spec, ticket or ADR is recorded (P9.SS2.SH2.T2).
                source: str,
                // A permission prompt (task P21.SS1.SH1.T2): the Prompts tab's rows; absent reads as a decision.
                kind: { enum: ["permission"] },
                expires: str,
                // Which level holds it (src/hold-levels.ts); absent: it waits for the owner.
                with: { enum: [...HOLD_LEVELS] },
                holder: str,
                category: { enum: [...CATEGORIES] },
                since: str,
                woken: str,
              },
            },
          },
        },
      },
    },
    work: {
      type: "array",
      items: {
        type: "object",
        required: ["spacedock", "path", "inFlight", "queued", "recent"],
        additionalProperties: false,
        properties: {
          spacedock: str,
          path: str,
          inFlight: workList,
          queued: workList,
          recent: workList,
        },
      },
    },
    answered: {
      type: "array",
      items: {
        type: "object",
        required: ["spacedock", "path", "holds"],
        additionalProperties: false,
        properties: {
          spacedock: str,
          path: str,
          holds: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "prompt", "option", "words", "at"],
              additionalProperties: false,
              properties: {
                id: str,
                origin: str,
                prompt: str,
                option: str,
                words: str,
                at: str,
                // Who answered (task P10.SS1.SH1.T134).
                by: { enum: ["fleet-admiral", "first-mate", "proof"] },
                // Which level holds it (src/hold-levels.ts); absent: it waits for the owner.
                with: { enum: [...HOLD_LEVELS] },
                holder: str,
                // The docs update decision: how its publish went (task P2.SS1.SH1.T42).
                publish: {
                  type: "object",
                  required: ["state", "line", "at"],
                  additionalProperties: false,
                  properties: {
                    state: { enum: ["running", "published", "failed"] },
                    line: str,
                    at: str,
                    commit: str,
                    where: str,
                    pushed: str,
                  },
                },
              },
            },
          },
        },
      },
    },
    // Accepted work not landed yet (task P2.SS1.SH1.T57): the Dashboard's "Not landed" tile.
    landing: {
      type: "array",
      items: {
        type: "object",
        required: ["spacedock", "path", "waiting"],
        additionalProperties: false,
        properties: {
          spacedock: str,
          path: str,
          waiting: {
            type: "array",
            items: {
              type: "object",
              required: ["task", "state", "accepted_at", "waited_ms", "line"],
              additionalProperties: false,
              properties: {
                task: str,
                state: str,
                accepted_at: str,
                waited_ms: { type: "number" },
                line: str,
                step: str,
                reason: str,
              },
            },
          },
        },
      },
    },
    heldShips: {
      type: "array",
      items: {
        type: "object",
        required: ["spacedock", "path", "ships"],
        additionalProperties: false,
        properties: {
          spacedock: str,
          path: str,
          ships: {
            type: "array",
            items: {
              type: "object",
              required: [
                "ship",
                "reason",
                "limit",
                "held_at",
                "resets_at",
                "held_agents",
              ],
              additionalProperties: false,
              properties: {
                ship: str,
                reason: { enum: ["budget"] },
                limit: { enum: ["daily", "weekly", "monthly"] },
                limit_usd: { type: "number" },
                rank: str,
                key: str,
                held_at: str,
                resets_at: str,
                held_agents: { type: "array", items: str },
              },
            },
          },
        },
      },
    },
  },
} as const;

type Schema = Record<string, unknown>;

function typeOf(v: unknown): string {
  return Array.isArray(v) ? "array" : v === null ? "null" : typeof v;
}

function check(s: Schema, v: unknown, at: string, out: string[]): void {
  if (Array.isArray(s.enum)) {
    if (!s.enum.includes(v))
      out.push(
        `${at}: must be one of ${s.enum.map((x) => `"${x}"`).join(", ")}`,
      );
    return;
  }
  const t = s.type as string | undefined;
  if (t !== undefined && typeOf(v) !== t) {
    out.push(`${at}: expected ${t}, got ${typeOf(v)}`);
    return;
  }
  if (t === "array") {
    const a = v as unknown[];
    if (typeof s.minItems === "number" && a.length < s.minItems)
      out.push(`${at}: needs at least ${s.minItems} item(s)`);
    if (s.items !== undefined)
      a.forEach((x, i) => {
        check(s.items as Schema, x, `${at}[${i}]`, out);
      });
  } else if (t === "object") {
    const o = v as Record<string, unknown>;
    const props = (s.properties ?? {}) as Record<string, Schema>;
    for (const k of (s.required ?? []) as string[])
      if (!(k in o)) out.push(`${at}: missing "${k}"`);
    for (const [k, x] of Object.entries(o)) {
      if (props[k] !== undefined) check(props[k], x, `${at}.${k}`, out);
      else if (s.additionalProperties === false)
        out.push(`${at}: unexpected "${k}"`);
    }
  }
}

/** Problems found validating a bearings document; an empty list means it is valid. */
export function validateBearings(doc: unknown): string[] {
  const out: string[] = [];
  check(BEARINGS_SCHEMA as unknown as Schema, doc, "$", out);
  return out;
}
