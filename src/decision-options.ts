// Ticket 37b: a decision that arrives with no options (or fewer than two) gets 2 to 4
// suggested ones from a cheap model, each with a recommendation and a reason, marked
// `suggested` and never chosen. The free route comes first (the oMLX provider's
// Huihui model, over the OpenAI chat API); then each other configured provider's first
// listed model. If nothing answers, the options stay empty and the decision shows the
// write-my-own box only. FleetCommand never pays: only providers in providers.json are
// used. The key is read from the secret store for each request and sent in one header.
import type { FleetHomeOptions } from "./fleet-home.ts";
import {
  DEFAULT_PROVIDER_NAME,
  type Provider,
  probeProvider,
  readProviders,
} from "./providers.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";

export const FREE_MODEL = "Huihui-GLM-4.7-Flash-abliterated-mlx-4bit";

/** The shared option shape (ticket 37a), plus `suggested` for a model's suggestion. */
export interface DecisionOption {
  text: string;
  recommended: boolean;
  reason: string;
  suggested?: true;
}

export interface SuggestDeps extends FleetHomeOptions {
  secrets?: SecretOptions;
  fetch?: typeof fetch;
  timeoutMs?: number;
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
  try {
    const key = await readSecret(p.key, d.secrets ?? d);
    const res = await (d.fetch ?? fetch)(`${p.server}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key.trim()}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: prompt },
        ],
        max_tokens: 600,
        stream: false,
      }),
      signal: AbortSignal.timeout(d.timeoutMs ?? 60_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return parseSuggested(body.choices?.[0]?.message?.content ?? "");
  } catch {
    return null;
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
