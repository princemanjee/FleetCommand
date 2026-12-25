// Replaces the owner's private details in the built site: home network addresses, machine and user names,
// drive folders and the names of other projects. The sources keep them; only what is published changes.
// Pictures are not read. The owner's quoted words are dropped where a line says they are their words;
// a quote introduced any other way is not found.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RULES: [RegExp, string][] = [
  // 192.0.2.x is the range set aside for examples.
  [/\b10\.0\.0\.\d{1,3}\b/g, "192.0.2.10"],
  [
    /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g,
    "192.0.2.10",
  ],
  [/\b(?:princ|macstudio)@/g, "user@"],
  [/macstudios-mac-studio/gi, "my-mac"],
  [/prince-desktop/gi, "my-pc"],
  [/W:(\\{1,2}|\/)Code\1GitHub/gi, "C:$1Code"],
  [/W:(\\{1,2})TRANSCRIPTS/g, "C:$1transcripts"],
  [/PRMLLMLibrary/g, "rules-library"],
  [/GambitFighters/g, "sample-game"],
  [/wipEout/g, "sample-racer"],
  [/MPS-Open/g, "sample-app"],
  [/JobApplyFramework/g, "sample-jobs"],
  [/StartupGenerator/g, "sample-ideas"],
  [/\bToolManager(?=’|'s| and\b|\b[^.(\w])/g, "sample-tools"],
];

const TEXT = /\.(html|md|js|json|txt|xml|svg|yml|vtt|sh|ps1|cmd)$/i;

const KEPT = "[quote kept off the site]";
// "The owner's words", "The owner, 16 Dec:", "The owner wrote", "(reported 4 Dec 2026):".
const HIS_WORDS =
  /(?:owner|Fleet Admiral)(?:'|’|&#39;)s (?:words|own words)\b|[Tt]he owner(?:, [^“"]{0,80}:| (?:wrote|said|asked|reported)\b)|\(reported \d{1,2} \w+ \d{4}\):/;

/** Quotes that follow "the owner's words" on the same line, and the block quoted below such a line. */
function dropQuotes(text: string): string {
  const lines = text.split("\n").map((line) => {
    const at = line.search(HIS_WORDS);
    if (at < 0) return line;
    // HTML attributes use straight quotes, so only curly ones are touched in a line with a tag.
    const quote = /<[a-z/]/i.test(line) ? /“[^”]+”/g : /“[^”]+”|"[^"<>]+"/g;
    return line.slice(0, at) + line.slice(at).replace(quote, KEPT);
  });
  return lines
    .join("\n")
    .replace(
      /(quoted exactly[^\n]*\n\s*<blockquote>)[\s\S]*?(<\/blockquote>)/g,
      `$1<p>${KEPT}</p>$2`,
    )
    .replace(
      /(quoted exactly[^\n]*\n\n)(?:[ \t]*>[^\n]*(?:\n|$))+/g,
      `$1  > ${KEPT}\n`,
    );
}

export function scrubText(text: string): string {
  return dropQuotes(
    RULES.reduce((t, [find, put]) => t.replace(find, put), text),
  );
}

/** Rewrites every text file under `dir`; returns how many changed. */
export function scrubSite(dir: string): number {
  let changed = 0;
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, name);
    if (!TEXT.test(name) || !statSync(path).isFile()) continue;
    const before = readFileSync(path, "utf8");
    const after = scrubText(before);
    if (after === before) continue;
    writeFileSync(path, after);
    changed += 1;
  }
  return changed;
}
