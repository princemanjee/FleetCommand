// The shape of a decision's options (ticket 37a): 2 to 4 options, each with a recommendation
// flag and a reason, and a multi-select flag. Old decisions kept plain option text; they still
// read, through `normalizeOptions`.

export interface DecisionOption {
  text: string;
  recommended: boolean;
  reason: string;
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
