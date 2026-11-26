// The shape of a decision's options (ticket 37a): 2 to 4 options, each with a recommendation
// flag and a reason, and a multi-select flag. Old decisions kept plain option text; they still
// read, through `normalizeOptions`.

import type { FleetHomeOptions } from "./fleet-home.ts";
import {
  DEFAULT_PROVIDER_NAME,
  type ProbeDeps,
  type Provider,
  probeProvider,
  providerAuth,
  reachProvider,
  readProviders,
} from "./providers.ts";
import type { SecretOptions } from "./secret-store.ts";

export interface DecisionOption {
  text: string;
  recommended: boolean;
  reason: string;
  /** Set on an option a cheap model suggested (ticket 37b); never chosen for the owner. */
  suggested?: true;
}

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;

/** An option as an old plan stored it (text only) or in the new shape. */
export type StoredOption = string | DecisionOption;

/** Every stored option as the new shape; a text-only one is recommended when it is the first. */
export function normalizeOptions(options: StoredOption[]): DecisionOption[] {
  return options.map((o, i) =>
    typeof o === "string" ? { text: o, recommended: i === 0, reason: "" } : o,
  );
}

export function optionTexts(options: StoredOption[]): string[] {
  return normalizeOptions(options).map((o) => o.text);
}

/**
 * The plain refusals for an agent's decision: 2 to 4 distinct options, each with a reason, at
 * least one recommended. Returns the first problem, or undefined when the options are fine.
 */
export function optionsProblem(options: DecisionOption[]): string | undefined {
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS)
    return `a decision needs ${MIN_OPTIONS} to ${MAX_OPTIONS} options, not ${options.length}`;
  for (const [i, o] of options.entries()) {
    if (o.text.trim() === "") return `option ${i + 1} has no text`;
    if (o.reason.trim() === "")
      return `option ${i + 1} ("${o.text}") has no reason; give every option a reason`;
  }
  if (new Set(options.map((o) => o.text)).size !== options.length)
    return "the options must differ";
  if (!options.some((o) => o.recommended))
    return "mark at least one option as recommended";
  return undefined;
}

/**
 * Build options from the flag lists of `--option`, `--reason` (one per option, in order) and
 * `--recommend` (an option's 1-based number or its text). Throws the plain refusal.
 */
export function optionsFromFlags(
  texts: string[],
  reasons: string[],
  recommend: string[],
): DecisionOption[] {
  if (texts.length < MIN_OPTIONS || texts.length > MAX_OPTIONS)
    throw new Error(
      `a decision needs ${MIN_OPTIONS} to ${MAX_OPTIONS} --option, not ${texts.length}`,
    );
  if (reasons.length < texts.length)
    throw new Error(
      `option ${reasons.length + 1} ("${texts[reasons.length]}") has no reason; give every --option a --reason`,
    );
  if (reasons.length > texts.length)
    throw new Error(
      `${reasons.length} --reason for ${texts.length} --option; give one reason per option`,
    );
  const picked = new Set<number>();
  for (const r of recommend) {
    const n = /^\d+$/.test(r) ? Number(r) - 1 : texts.findIndex((t) => t === r);
    if (n < 0 || n >= texts.length)
      throw new Error(`--recommend "${r}" is not one of the options`);
    picked.add(n);
  }
  const options = texts.map((text, i) => ({
    text,
    recommended: picked.has(i),
    reason: reasons[i] as string,
  }));
  const problem = optionsProblem(options);
  if (problem !== undefined) throw new Error(problem);
  return options;
}

/** Why the recommended options are recommended, as one line. */
export function recommendedReasons(options: DecisionOption[]): string {
  return options
    .filter((o) => o.recommended)
    .map((o) => o.reason)
    .join("; ");
}

// Ticket 37b: a decision that arrives with no options (or fewer than two) gets 2 to 4
// suggested ones from a cheap model. The free route comes first (the oMLX provider's
// Huihui model, over the OpenAI chat API); then each other configured provider's first
// listed model. If nothing answers, the options stay empty and only write-my-own shows.
// FleetCommand never pays: only providers in providers.json are used.

export const FREE_MODEL = "Huihui-GLM-4.7-Flash-abliterated-mlx-4bit";

export interface SuggestDeps extends FleetHomeOptions {
  secrets?: SecretOptions;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** For a provider on another machine; default an ssh tunnel to its stored destination. */
  openTunnel?: ProbeDeps["openTunnel"];
  exec?: ProbeDeps["exec"];
  localSector?: ProbeDeps["localSector"];
}

const SYSTEM =
  'You suggest answers to a decision for its owner. Reply with only a JSON array of 2 to 4 objects {"text": short option, "recommended": boolean, "reason": one sentence}. Exactly one has recommended true.';

/** Parse a model's reply into 2 to 4 suggested options, or null when it is not usable. */
export function parseSuggested(reply: string): DecisionOption[] | null {
  const start = reply.indexOf("[");
  const end = reply.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out: DecisionOption[] = [];
  for (const r of raw.slice(0, 4)) {
    const o = r as Partial<DecisionOption> | null;
    if (
      typeof o?.text !== "string" ||
      o.text.trim() === "" ||
      typeof o.reason !== "string" ||
      o.reason.trim() === ""
    )
      return null;
    out.push({
      text: o.text.trim(),
      recommended: o.recommended === true,
      reason: o.reason.trim(),
      suggested: true,
    });
  }
  if (out.length < 2) return null;
  const first = out.findIndex((o) => o.recommended);
  for (const [i, o] of out.entries())
    o.recommended = i === (first < 0 ? 0 : first);
  return out;
}

async function ask(
  p: Provider,
  model: string,
  prompt: string,
  d: SuggestDeps,
): Promise<DecisionOption[] | null> {
  let close = () => {};
  try {
    const headers = await providerAuth(p, d.secrets ?? d);
    const reached = await reachProvider(p, d);
    close = reached.close;
    const res = await (reached.fetch ?? d.fetch ?? fetch)(
      `${reached.base}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: prompt },
          ],
          max_tokens: 4000,
          stream: false,
        }),
        signal: AbortSignal.timeout(d.timeoutMs ?? 120_000),
      },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return parseSuggested(body.choices?.[0]?.message?.content ?? "");
  } catch {
    return null;
  } finally {
    close();
  }
}

/** Ask for suggested options: the free oMLX route first, then each other provider. Never throws. */
export async function suggestOptions(
  prompt: string,
  d: SuggestDeps = {},
): Promise<DecisionOption[] | null> {
  let providers: Provider[];
  try {
    providers = readProviders(d);
  } catch {
    return null;
  }
  const free = providers.find((p) => p.name === DEFAULT_PROVIDER_NAME);
  if (free) {
    const r = await ask(free, FREE_MODEL, prompt, d);
    if (r) return r;
  }
  for (const p of providers) {
    const st = await probeProvider(p, {
      secrets: d.secrets ?? d,
      fetch: d.fetch,
      openTunnel: d.openTunnel,
      exec: d.exec,
      localSector: d.localSector,
    });
    const model = st.models.find((m) => !(p === free && m === FREE_MODEL));
    if (!model) continue;
    const r = await ask(p, model, prompt, d);
    if (r) return r;
  }
  return null;
}

/** Keep a decision's own options when it has two or more; else fill in suggestions (or none). */
export async function ensureOptions<
  T extends { prompt: string; options: DecisionOption[] },
>(decision: T, d: SuggestDeps = {}): Promise<T> {
  if (decision.options.length >= 2) return decision;
  const suggested = await suggestOptions(decision.prompt, d);
  return { ...decision, options: suggested ?? [] };
}
