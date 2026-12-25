// The ask tool's name, description and input schema (task P21.SS1.SH1.T1); plain data, so adapters.ts can import it without the rest.
// Standalone on purpose (adapters.ts imports it early): the option limits repeat decision-options.ts, checked by test/ask-tool.test.ts.
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 4;

/** The most questions one call may carry. */
export const MAX_QUESTIONS = 4;
/** The tool's name, and the MCP server's. */
export const ASK_TOOL = "ask_owner";
export const ASK_SERVER_NAME = "fleet-ask";
/** How long a call waits for an answer, in seconds, when nothing says otherwise. */
export const DEFAULT_TIMEOUT_S = 30 * 60;
/** How often a waiting call looks for the answer, in milliseconds. */
export const POLL_MS = 2_000;

export interface AskOption {
  label: string;
  reason: string;
}

export interface AskQuestion {
  question: string;
  options: AskOption[];
  /** 1-based numbers of the recommended options. */
  recommend: number[];
  multi: boolean;
}

/** What the tool shows an agent program: its input schema, plain JSON Schema (also what Pi's extension registers). */
export const ASK_INPUT_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      minItems: 1,
      maxItems: MAX_QUESTIONS,
      description: `1 to ${MAX_QUESTIONS} questions; each is held on the Decisions page and answered by the First Mate or the owner.`,
      items: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description:
              "The question, one line. Say what you need decided and why it blocks you.",
          },
          options: {
            type: "array",
            minItems: MIN_OPTIONS,
            maxItems: MAX_OPTIONS,
            description: `${MIN_OPTIONS} to ${MAX_OPTIONS} real choices. The person can always answer in their own words too, so never add an "other" option.`,
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "The choice, short." },
                reason: {
                  type: "string",
                  description: "Why a person would pick it, one sentence.",
                },
              },
              required: ["label", "reason"],
            },
          },
          recommend: {
            type: "array",
            minItems: 1,
            items: { type: "integer", minimum: 1 },
            description:
              "The 1-based number of each option you advise (at least one).",
          },
          multi: {
            type: "boolean",
            description: "True when more than one option may be chosen.",
          },
        },
        required: ["question", "options", "recommend"],
      },
    },
  },
  required: ["questions"],
} as const;

/**
 * The report tool (task P23.SS1.SH1.T10): `fleetctl report` for an agent with no shell (a read-only Codex, a
 * template without Bash). Served by the same MCP server as ask_owner; a question still goes through ask_owner.
 */
export const REPORT_TOOL = "report_status";
export const REPORT_TOOL_STATES = [
  "working",
  "unknown",
  "blocked",
  "paused",
  "done",
  "failed",
  "resolved",
] as const;

export const REPORT_INPUT_SCHEMA = {
  type: "object",
  properties: {
    state: {
      type: "string",
      enum: REPORT_TOOL_STATES,
      description:
        "working, unknown (something you could not establish), blocked, paused, done, failed, or resolved (closes the unknown, blocked or paused record with the same key). To ask a question use ask_owner.",
    },
    line: {
      type: "string",
      description:
        "One line, at most 500 characters: what you did, or what is stuck.",
    },
    key: {
      type: "string",
      description:
        "A short slug (lower-case letters, digits, . _ -). Needed for unknown, blocked, paused and resolved; resolved names the record it closes.",
    },
    proof: {
      type: "string",
      description:
        "With done on a build Task: the proof file fleetctl proof run wrote, .fleet/proof/<task>.json.",
    },
  },
  required: ["state", "line"],
} as const;

export const REPORT_DESCRIPTION =
  "Report to the supervisor, the same as `fleetctl report <state> <line> [--key <slug>]`, when you have no shell to run it. " +
  "Say done when your work is ready for review, failed when it cannot be done, unknown (with a key) when you cannot establish something, " +
  "since a guess reported as fact is a failure, blocked or paused (with a key) when you must wait, " +
  "and resolved (with the same key) when the wait is over. Reports are sparse: report when the supervisor must act or when you finish.";

export const ASK_DESCRIPTION =
  "Ask the owner a question when you need a decision you cannot make yourself (taste, money, an irreversible step, " +
  "or a choice the brief does not settle). It is held on the Decisions page for your Task and the call waits for " +
  "the answer. Give 2 to 4 options, each with a reason, and recommend at least one. The answer comes back as the " +
  "chosen options and any words. If no answer arrives in time, go on with your recommendation and say so in your next report.";
