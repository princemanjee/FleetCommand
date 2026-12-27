/** A ledger line is at most 500 characters (src/report.ts MAX_LINE); the chat cuts at 480 (FleetView's CHAT_LINE_MAX). */
export const CHAT_LINE_MAX = 480;

/** A long text as ledger lines, cut between words; line breaks become spaces (the same as FleetView's chatChunks). */
export function chatChunks(text: string, max = CHAT_LINE_MAX): string[] {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const out: string[] = [];
  let rest = flat;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
