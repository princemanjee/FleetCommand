// Makes one rule card per level of the chain from the owner's rule pack (task P29.SS5.SH1.T1) into
// this machine's fleet home: <fleet home>/rule-cards/<rank>.md. The pack is the owner's private
// text, so a card is never written into a git repository; a launch takes its card from the fleet
// home (src/rule-cards.ts). The cards are this script's output and are never edited by hand.
//
// Run: bun scripts/rule-cards.ts [<rule pack>] [--out <folder>] [--check]
//   <rule pack>   the pack to read; default: the fleet setting `rule_pack`
//   --out         the folder to write into; default: <fleet home>/rule-cards
//   --check       write nothing; non-zero when a card is missing or stale
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  getFleetHome,
  readFleetSettings,
  thisSector,
} from "../src/fleet-home.ts";
import {
  RuleCardError,
  ruleCards,
  ruleCardsDir,
  taggedRules,
  unmarkedMustKeys,
  untaggedTextHeadings,
  writeRuleCards,
} from "../src/rule-cards.ts";

const USAGE =
  "usage: bun scripts/rule-cards.ts [<rule pack>] [--out <folder>] [--check]";

function fail(line: string, code = 1): never {
  console.error(line);
  process.exit(code);
}

let packArg: string | undefined;
let out: string | undefined;
let check = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] as string;
  if (a === "--check") check = true;
  else if (a === "--out") {
    out = argv[++i];
    if (out === undefined) fail(USAGE, 2);
  } else if (a.startsWith("--") || packArg !== undefined) fail(USAGE, 2);
  else packArg = a;
}

function settingPack(): string {
  const set = readFleetSettings(getFleetHome())?.rule_pack;
  if (set === undefined)
    fail(
      `rule-cards: no rule pack: name the file, or set "rule_pack" in the fleet home's settings.json\n${USAGE}`,
      2,
    );
  return set;
}
const pack = packArg ?? settingPack();
if (!existsSync(pack)) fail(`rule-cards: no rule pack at ${pack}`, 2);

/** The git repository a folder is in, if any: the nearest existing folder is asked. */
function repoOf(folder: string): string | null {
  let at = folder;
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: at,
    encoding: "utf8",
  });
  if (r.status !== 0) return null;
  // A folder git ignores (the fleet home under a repo's .fleet/) is not part of the repo.
  const ignored = spawnSync("git", ["check-ignore", "-q", folder], {
    cwd: at,
    encoding: "utf8",
  });
  return ignored.status === 0 ? null : r.stdout.trim();
}

const dir = out === undefined ? ruleCardsDir(getFleetHome()) : resolve(out);
// Each card names the machine it was made on; a launch uses a card only on that machine.
const machine = thisSector();
const repo = repoOf(dir);
if (repo !== null)
  fail(
    `rule-cards: ${dir} is inside the git repository ${repo}; the cards hold the owner's private rules and are never written into a repo`,
    2,
  );

try {
  if (check) {
    let stale = false;
    for (const [rank, text] of ruleCards(readFileSync(pack, "utf8"), {
      machine,
    })) {
      const file = join(dir, `${rank}.md`);
      const ok = existsSync(file) && readFileSync(file, "utf8") === text;
      if (ok) console.log(`${file} is up to date`);
      else {
        console.error(`${file} is stale; run bun scripts/rule-cards.ts`);
        stale = true;
      }
    }
    if (stale) process.exitCode = 1;
  } else
    for (const { file, wrote } of writeRuleCards(pack, dir, { machine }))
      console.log(wrote ? `wrote ${file}` : `${file} is up to date`);
  const text = readFileSync(pack, "utf8");
  const headings = untaggedTextHeadings(text);
  if (headings.length > 0)
    console.log(
      `on no card: the tables and plain text under the unmarked headings at lines ${headings.join(", ")} of the pack`,
    );
  const own = unmarkedMustKeys(taggedRules(text));
  if (own.length > 0)
    console.log(
      `the pack marks no rule for ${own.join(", ")}: the cards carry the program's own sentence for each`,
    );
} catch (e) {
  if (e instanceof RuleCardError) fail(`rule-cards: ${pack}: ${e.message}`);
  throw e;
}
