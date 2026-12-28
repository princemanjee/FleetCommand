// An agent that stopped on an error and stands at its prompt again gets its waiting messages (task P30.SS2.SH4.T4). On
// 27 Dec 2026 one had stopped on "API Error: The response stopped arriving": herdr-core reports such an agent as `error`,
// never `idle`, so the prompt its messages waited for never came. `error` alone does not say that text may be typed: the
// program may be at a sign-in, at a usage limit (src/quota-continue.ts sends it on when that is over), or trying again by
// itself. So the screen has to show an empty prompt and none of these. Standard library only.
import type { Terminal } from "./herdr/types.ts";
import {
  promptHolds,
  type ScreenReaders,
  screenWaitsOnlyOnShell,
} from "./prompt-idle.ts";

/** How many lines of text from the bottom are read for a sign-in. */
const SIGN_IN_LINES = 15;
/** Words of a sign-in, or of an error that only a sign-in ends. */
const SIGN_IN =
  /\brun \/login\b|\bnot (?:logged|signed) in\b|\bselect login method\b|\bplease (?:sign|log) in\b|\bpaste code here\b|\bwaiting for auth|\bhow would you like to authenticate\b|\binvalid (?:api key|authentication)\b|\bauthentication_error\b|\boauth token\b/i;

function atSignIn(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  return SIGN_IN.test(lines.slice(-SIGN_IN_LINES).join("\n"));
}

/**
 * Look once at the screen of `terminal`, an agent in the state `error`: whether it stands at its prompt, free to be typed
 * to, and whether somebody's typed text stands there. A screen that cannot be read, or shows no prompt, is not free.
 */
export async function lookAfterError(
  terminal: Pick<Terminal, "address" | "status">,
  r: ScreenReaders,
): Promise<{ free: boolean; typed: boolean }> {
  if (terminal.status?.kind === "auth") return { free: false, typed: false };
  const text = await r.readScreen(terminal.address).catch(() => "");
  const paint =
    promptHolds(text) === "unknown"
      ? await r.readPaint?.(terminal.address).catch(() => undefined)
      : undefined;
  const held = promptHolds(text, paint);
  if ((held !== "nothing" && held !== "suggestion") || atSignIn(text))
    return { free: false, typed: held === "typed" };
  // Imported here: both of these reach the inbox themselves.
  const { screenShowsWork } = await import("./stale.ts");
  if (screenShowsWork(text) && !screenWaitsOnlyOnShell(text, paint))
    return { free: false, typed: false };
  const { detectUsageLimit } = await import("./quota-continue.ts");
  return { free: detectUsageLimit(text) === null, typed: false };
}
