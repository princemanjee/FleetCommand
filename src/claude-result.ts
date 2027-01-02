/**
 * The one reader of what `claude -p --output-format json` prints (task P29.SS3.SH1.T4). That is one result
 * object; with the user's `verbose` setting on it is a list of events, and the answer is the last result
 * event of the list. Output in neither form is an error, never an answer.
 */
import type { Tokens } from "./token-count.ts";

export interface ClaudeResult {
  text: string;
  model?: string;
  usage?: Tokens;
  /** The whole run's, subagents among them, where `usage` is the main agent's only. */
  totalTokens?: Tokens;
  costUsd?: number;
}

type Fields = Record<string, unknown>;

const fields = (v: unknown): Fields | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Fields)
    : undefined;

function parsed(out: string): unknown {
  try {
    return JSON.parse(out);
  } catch {
    return undefined;
  }
}

/** The result object, alone or the list's last one. */
function resultEvent(j: unknown): Fields | undefined {
  if (Array.isArray(j))
    return j
      .map(fields)
      .filter((e) => e?.type === "result")
      .at(-1);
  const one = fields(j);
  const isResult =
    one?.type === "result" ||
    (one?.type === undefined && typeof one?.result === "string");
  return isResult ? one : undefined;
}

function tokensOf(u: unknown): Tokens | undefined {
  const r = fields(u);
  if (r === undefined) return undefined;
  const n = (k: string): number =>
    typeof r[k] === "number" && Number.isFinite(r[k]) ? (r[k] as number) : 0;
  return {
    input: n("input_tokens"),
    cached: n("cache_read_input_tokens"),
    cacheWrite: n("cache_creation_input_tokens"),
    output: n("output_tokens"),
  };
}

/** `modelUsage` summed over its models; undefined when it counts nothing. */
function totalOf(modelUsage: unknown): Tokens | undefined {
  const total = { input: 0, cached: 0, cacheWrite: 0, output: 0 };
  for (const model of Object.values(fields(modelUsage) ?? {})) {
    const m = fields(model) ?? {};
    const n = (k: string): number =>
      typeof m[k] === "number" && Number.isFinite(m[k]) ? (m[k] as number) : 0;
    total.input += n("inputTokens");
    total.cached += n("cacheReadInputTokens");
    total.cacheWrite += n("cacheCreationInputTokens");
    total.output += n("outputTokens");
  }
  return Object.values(total).some((v) => v > 0) ? total : undefined;
}

/** The model's own words for what went wrong, or the kind of error claude names. */
function errorOf(e: Fields): string {
  if (typeof e.result === "string" && e.result.trim() !== "") return e.result;
  if (Array.isArray(e.errors) && e.errors.length > 0)
    return e.errors.map(String).join("; ");
  return typeof e.subtype === "string" ? e.subtype : "no words for the error";
}

const short = (s: string): string => s.trim().slice(0, 300);

/**
 * The answer in `out`, claude's stdout, given its stderr and exit code. Throws when claude failed or the
 * output holds no result.
 */
export function readClaudeResult(
  out: string,
  err = "",
  code: number | null = 0,
): ClaudeResult {
  const j = parsed(out);
  const e = resultEvent(j);
  const failed = code === 0 ? "claude failed" : `claude failed (exit ${code})`;
  if (e?.is_error === true) throw new Error(`${failed}: ${short(errorOf(e))}`);
  if (code !== 0) {
    // Words claude printed outside JSON are its error; JSON with no error in it is not.
    const said = short(err) || (j === undefined ? short(out) : "");
    throw new Error(`${failed}: ${said || "no error text"}`);
  }
  if (e === undefined)
    throw new Error(
      `claude gave no result: its ${out.length} characters of output are neither a result object nor a list with one`,
    );
  if (typeof e.result !== "string")
    throw new Error(`${failed}: ${short(errorOf(e))}`);
  const usage = tokensOf(e.usage);
  const model = Object.keys(fields(e.modelUsage) ?? {})[0];
  const totalTokens = totalOf(e.modelUsage);
  return {
    text: e.result,
    ...(model === undefined ? {} : { model }),
    ...(usage === undefined ? {} : { usage }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(typeof e.total_cost_usd === "number"
      ? { costUsd: e.total_cost_usd }
      : {}),
  };
}
