// The ask tool (task P21.SS1.SH1.T1): every agent program can ask the owner a question with options, without
// knowing fleetctl's commands. fleetctl serves one MCP tool, `ask_owner` (`fleetctl mcp-ask`, over stdio), and
// dispatch adds it to each Ship Class's MCP configuration (src/adapters.ts `mcpServer`).
//
// A call is the same thing as `fleetctl report needs-decision --key <slug> --option ... --reason ... --recommend`:
// it appends the same `ship.report` and holds the same decision on the agent's own Task (src/report.ts,
// src/reported-decisions.ts), so the question shows on the Decisions page and `fleetctl answer <id> --option 1`
// answers it. The call then waits for the answer and returns the chosen options and words as the tool result. When
// no answer comes within the timeout (default 30 minutes, `FLEETCTL_ASK_TIMEOUT_S`), the result tells the agent to
// go on with its own recommendation and say so; the hold stays open and a late answer still counts as an answer.
//
// Who answers is decided by the existing flow, not here: decision D9 of 18 Dec (the First Mate answers routine
// questions; taste, money, irreversible steps and anything outside the ask go to the owner).
//
// The same server also serves `report_status` (task P23.SS1.SH1.T10): `fleetctl report` for an agent with no shell.
//
// Also `fleetctl ask-owner` (JSON of the same shape on stdin, the result on stdout), which Pi's extension runs,
// because Pi has no MCP of its own.
import {
  ASK_DESCRIPTION,
  ASK_INPUT_SCHEMA,
  ASK_SERVER_NAME,
  ASK_TOOL,
  type AskQuestion,
  DEFAULT_TIMEOUT_S,
  MAX_QUESTIONS,
  POLL_MS,
  REPORT_DESCRIPTION,
  REPORT_INPUT_SCHEMA,
  REPORT_TOOL,
  REPORT_TOOL_STATES,
} from "./ask-schema.ts";
import { type DecisionOption, optionsFromFlags } from "./decision-options.ts";
import { answeredHolds } from "./hold.ts";
import { type PlanOptions, readPlan } from "./plan-store.ts";
import {
  MAX_LINE,
  ReportError,
  type ReportOptions,
  report,
  resolveSpacedock,
} from "./report.ts";
import {
  holdOfReport,
  REPORT_SOURCE,
  taskOfBerth,
} from "./reported-decisions.ts";

export * from "./ask-schema.ts";

/** Plain refusal for a call that is not shaped right; the agent reads it and calls again. */
export class AskInputError extends Error {}

/** Read the tool's arguments; throws {@link AskInputError} saying what is wrong. */
export function parseAsk(input: unknown): AskQuestion[] {
  const qs = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(qs) || qs.length === 0)
    throw new AskInputError("give 1 to 4 questions in `questions`");
  if (qs.length > MAX_QUESTIONS)
    throw new AskInputError(
      `ask at most ${MAX_QUESTIONS} questions in one call, not ${qs.length}`,
    );
  return qs.map((raw, n) => {
    const q = raw as Record<string, unknown>;
    const at = `question ${n + 1}`;
    const question =
      typeof q?.question === "string"
        ? q.question.replace(/\s+/g, " ").trim()
        : "";
    if (question === "") throw new AskInputError(`${at} has no text`);
    if (question.length > MAX_LINE)
      throw new AskInputError(
        `${at} is longer than ${MAX_LINE} characters; shorten it`,
      );
    if (!Array.isArray(q.options))
      throw new AskInputError(`${at} needs \`options\``);
    const options = q.options.map((o) => {
      const x = o as Record<string, unknown>;
      return {
        label: typeof x?.label === "string" ? x.label.trim() : "",
        reason: typeof x?.reason === "string" ? x.reason.trim() : "",
      };
    });
    const rec = q.recommend;
    const recommend = (
      Array.isArray(rec) ? rec : rec === undefined ? [] : [rec]
    )
      .map((r) => Number(r))
      .filter((r) => Number.isInteger(r));
    try {
      optionsFromFlags(
        options.map((o) => o.label),
        options.map((o) => o.reason),
        recommend.map(String),
      );
    } catch (e) {
      throw new AskInputError(`${at}: ${(e as Error).message}`);
    }
    return { question, options, recommend, multi: q.multi === true };
  });
}

export interface AskAnswer {
  chosen: string[];
  words: string;
  by?: string;
}

export type AskOutcome =
  | { id: string; question: AskQuestion; answer: AskAnswer }
  | { id: string | undefined; question: AskQuestion; timedOut: true };

export interface AskDeps extends ReportOptions, PlanOptions {
  /** Seconds to wait; default FLEETCTL_ASK_TIMEOUT_S or 30 minutes. */
  timeoutS?: number;
  pollMs?: number;
  /** Tests stand in for the clock and for waiting. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function timeoutOf(d: AskDeps): number {
  if (d.timeoutS !== undefined) return d.timeoutS;
  const e = Number(process.env.FLEETCTL_ASK_TIMEOUT_S);
  return Number.isFinite(e) && e > 0 ? e : DEFAULT_TIMEOUT_S;
}

let seq = 0;

/**
 * Hold each question as a needs-decision report on this Task and wait for every answer or the timeout. A question
 * the plan could not hold (the berth's Task is not in the plan) comes back timed out with no id.
 */
export async function askOwner(
  questions: AskQuestion[],
  d: AskDeps = {},
): Promise<AskOutcome[]> {
  const { root, berth: actor } = resolveSpacedock(
    d.cwd ?? ".",
    d.platform,
    d.home,
  );
  const stamp = Date.now().toString(36);
  const ids: (string | undefined)[] = [];
  for (const [n, q] of questions.entries()) {
    const options: DecisionOption[] = q.options.map((o, i) => ({
      text: o.label,
      reason: o.reason,
      recommended: q.recommend.includes(i + 1),
    }));
    const key = `ask-${stamp}-${++seq}-${n + 1}`;
    await report(
      {
        state: "needs-decision",
        line: q.question,
        key,
        options,
        multi: q.multi,
      },
      { ...d, push: d.push },
    );
    // The hold this report made, or the one the same question already has on this Task (it is held once).
    const task = taskOfBerth(actor);
    const plan = readPlan(root, d);
    ids.push(
      task === undefined || plan === undefined
        ? undefined
        : holdOfReport(plan, {
            task,
            line: q.question,
            source: `${REPORT_SOURCE}${actor}#${key}`,
          })?.id,
    );
  }
  const now = d.now ?? Date.now;
  const sleep =
    d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = now() + timeoutOf(d) * 1000;
  const done = new Map<string, AskAnswer>();
  for (;;) {
    const held = new Map(answeredHolds(root, d).map((h) => [h.id, h]));
    for (const id of ids) {
      if (id === undefined || done.has(id)) continue;
      const h = held.get(id);
      if (h === undefined) continue;
      done.set(id, answerOf(root, id, h, d));
    }
    if (ids.every((id) => id === undefined || done.has(id))) break;
    if (now() >= deadline) break;
    await sleep(d.pollMs ?? POLL_MS);
  }
  return questions.map((question, n) => {
    const id = ids[n];
    const answer = id === undefined ? undefined : done.get(id);
    return answer === undefined
      ? { id, question, timedOut: true as const }
      : { id: id as string, question, answer };
  });
}

function answerOf(
  _root: string,
  _id: string,
  h: { option: string; words: string; by?: string },
  _d: AskDeps,
): AskAnswer {
  const chosen =
    h.option === "custom" ? [] : h.option.split("; ").filter((x) => x !== "");
  return {
    chosen,
    words: h.words,
    ...(h.by === undefined ? {} : { by: h.by }),
  };
}

/** The tool result's text, for the agent to read. */
export function formatOutcome(out: AskOutcome[], timeoutS: number): string {
  const lines: string[] = [];
  const many = out.length > 1;
  for (const [n, o] of out.entries()) {
    const head = many ? `Question ${n + 1}: ${o.question.question}` : "";
    if (head !== "") lines.push(head);
    if ("timedOut" in o) {
      const rec = o.question.recommend
        .map((r) => o.question.options[r - 1]?.label)
        .filter((x): x is string => x !== undefined)
        .join("; ");
      lines.push(
        o.id === undefined
          ? `Your question could not be put on the Decisions page (your Task is not in the plan). Go on with your own recommendation (${rec}) and say so in your next report.`
          : `No answer arrived within ${Math.round(timeoutS / 60)} minutes. Go on with your own recommendation (${rec}) and say so in your next report. The question stays open on the Decisions page (${o.id}).`,
      );
    } else {
      const a = o.answer;
      if (a.chosen.length > 0) lines.push(`Chosen: ${a.chosen.join("; ")}`);
      else lines.push("Chosen: none of the options (answered in own words)");
      if (a.words.trim() !== "" && a.words !== a.chosen.join("; "))
        lines.push(`Words: ${a.words}`);
    }
  }
  return lines.join("\n");
}

/** Parse, ask, wait and format: the one call both the MCP tool and `fleetctl ask-owner` make. */
export async function runAsk(
  input: unknown,
  d: AskDeps = {},
): Promise<{ text: string; isError: boolean }> {
  let qs: AskQuestion[];
  try {
    qs = parseAsk(input);
  } catch (e) {
    if (e instanceof AskInputError)
      return { text: `ask_owner refused: ${e.message}`, isError: true };
    throw e;
  }
  try {
    const out = await askOwner(qs, d);
    return { text: formatOutcome(out, timeoutOf(d)), isError: false };
  } catch (e) {
    return {
      text: `ask_owner could not ask: ${(e as Error).message}. Go on with your own recommendation and say so in your next report.`,
      isError: true,
    };
  }
}

/**
 * `report_status` (task P23.SS1.SH1.T10): the same record `fleetctl report <state> <line> [--key]` makes, for an
 * agent with no shell. A question is not one of its states; that is ask_owner.
 */
export async function runReportStatus(
  input: unknown,
  d: ReportOptions = {},
): Promise<{ text: string; isError: boolean }> {
  const a = (input ?? {}) as Record<string, unknown>;
  const state = typeof a.state === "string" ? a.state.trim() : "";
  const line =
    typeof a.line === "string" ? a.line.replace(/\s+/g, " ").trim() : "";
  const key =
    typeof a.key === "string" && a.key.trim() !== "" ? a.key.trim() : undefined;
  const proof =
    typeof a.proof === "string" && a.proof.trim() !== ""
      ? a.proof.trim()
      : undefined;
  if (!(REPORT_TOOL_STATES as readonly string[]).includes(state))
    return {
      text: `report_status refused: state must be one of ${REPORT_TOOL_STATES.join(", ")} (to ask a question use ask_owner)`,
      isError: true,
    };
  try {
    const r = await report(
      {
        state,
        line,
        ...(key === undefined ? {} : { key }),
        ...(proof === undefined ? {} : { proof }),
      },
      d,
    );
    const extra =
      r.pushWarning === undefined
        ? ""
        : ` Push to origin failed: ${r.pushWarning}.`;
    return { text: `Reported ${state}: ${line}.${extra}`, isError: false };
  } catch (e) {
    if (e instanceof ReportError)
      return { text: `report_status refused: ${e.message}`, isError: true };
    return {
      text: `report_status could not report: ${(e as Error).message}`,
      isError: true,
    };
  }
}

// ---- the MCP server (JSON-RPC, one message a line, over stdio) ----

export const MCP_VERSION = "2024-11-05";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** Answer one JSON-RPC message; undefined for a notification. */
export async function handleRpc(
  msg: RpcRequest,
  d: AskDeps = {},
): Promise<Record<string, unknown> | undefined> {
  if (msg.id === undefined || msg.id === null) return undefined;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id: msg.id,
    error: { code, message },
  });
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion:
          typeof msg.params?.protocolVersion === "string"
            ? msg.params.protocolVersion
            : MCP_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: ASK_SERVER_NAME, version: "1" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: [
          {
            name: ASK_TOOL,
            description: ASK_DESCRIPTION,
            inputSchema: ASK_INPUT_SCHEMA,
          },
          {
            name: REPORT_TOOL,
            description: REPORT_DESCRIPTION,
            inputSchema: REPORT_INPUT_SCHEMA,
          },
        ],
      });
    case "tools/call": {
      if (msg.params?.name !== ASK_TOOL && msg.params?.name !== REPORT_TOOL)
        return fail(-32602, `unknown tool ${String(msg.params?.name)}`);
      const r =
        msg.params?.name === REPORT_TOOL
          ? await runReportStatus(msg.params?.arguments, d)
          : await runAsk(msg.params?.arguments, d);
      return reply({
        content: [{ type: "text", text: r.text }],
        isError: r.isError,
      });
    }
    default:
      return fail(-32601, `method not found: ${String(msg.method)}`);
  }
}

/** Serve the tool until the input ends; calls run side by side, so a waiting ask never blocks a ping. */
export async function serveAsk(
  input: AsyncIterable<string | Uint8Array>,
  write: (line: string) => void,
  d: AskDeps = {},
): Promise<void> {
  const pending = new Set<Promise<void>>();
  const dec = new TextDecoder();
  let buf = "";
  const handle = (line: string) => {
    if (line.trim() === "") return;
    let msg: RpcRequest;
    try {
      msg = JSON.parse(line) as RpcRequest;
    } catch {
      write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "parse error" },
        }),
      );
      return;
    }
    const p = handleRpc(msg, d)
      .then((r) => {
        if (r !== undefined) write(JSON.stringify(r));
      })
      .catch((e) =>
        write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id ?? null,
            error: { code: -32603, message: (e as Error).message },
          }),
        ),
      )
      .finally(() => pending.delete(p));
    pending.add(p);
  };
  for await (const chunk of input) {
    buf +=
      typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
    let i = buf.indexOf("\n");
    while (i >= 0) {
      handle(buf.slice(0, i));
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
    }
  }
  handle(buf);
  await Promise.all(pending);
}

/** `fleetctl mcp-ask` and `fleetctl ask-owner`. */
export async function runAskCommand(
  which: "mcp-ask" | "ask-owner",
  stdin: AsyncIterable<string | Uint8Array>,
  out: (s: string) => void,
  err: (s: string) => void,
  d: AskDeps = {},
): Promise<number> {
  if (which === "mcp-ask") {
    await serveAsk(stdin, out, d);
    return 0;
  }
  let text = "";
  const dec = new TextDecoder();
  for await (const c of stdin)
    text += typeof c === "string" ? c : dec.decode(c, { stream: true });
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    err("Usage: echo '{\"questions\":[...]}' | fleetctl ask-owner");
    return 1;
  }
  const r = await runAsk(input, d);
  out(r.text);
  return r.isError ? 1 : 0;
}
