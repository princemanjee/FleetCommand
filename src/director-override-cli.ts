// `fleetctl director override <target> <n|none> --until <time> --why <text> [--root <dir>]`,
// `director override --list`, `director override --end <n>` (task P27.SS2.SH1.T2): timed overrides of a
// cap or a machine limit, kept in the charter's [[director.overrides]]. The Director removes one by itself
// when its time passes. The charter file is edited as text, so its comments stay. Standard library only.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  CharterError,
  charterFile,
  parseCharter,
  SHIP_CLASSES,
} from "./charter.ts";
import {
  addOverrideText,
  parseOverrideTarget,
  parseWhen,
  rawOverrides,
  removeOverridesText,
  valueWords,
} from "./director-overrides.ts";
import { getFleetHome, spacedockMirrorDir } from "./fleet-home.ts";
import { appendEvent } from "./ledger.ts";
import { SUPERVISOR_OVERRIDE_ENDED_KIND } from "./supervisor-log.ts";

export const OVERRIDE_USAGE =
  'Usage: fleetctl director override <target> <n|none> --until <time> --why <text> [--root <dir>] | director override --list [--root <dir>] | director override --end <n> [--root <dir>]   (target: a class, <class>.<model>, or <machine>.<limit>; time: 2026-12-24T09:00:00Z or "in 2 hours")';

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  /** Test clock. */
  now?: number;
}

export async function runOverride(rest: string[], o: Io): Promise<number> {
  let root: string | undefined;
  let until: string | undefined;
  let why: string | undefined;
  let list = false;
  let end: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--list") list = true;
    else if (a === "--end") end = rest[++i] ?? "";
    else if (a === "--until") until = rest[++i];
    else if (a === "--why") why = rest[++i];
    else if (a === "--root") root = rest[++i];
    else if (a.startsWith("--")) {
      o.err(`fleetctl director override: unknown option ${a}`);
      o.err(OVERRIDE_USAGE);
      return 1;
    } else positional.push(a);
  }
  const now = o.now ?? Date.now();
  const file = charterFile(root ?? process.cwd());
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    o.err(`fleetctl director override: no charter file at ${file}`);
    return 1;
  }

  if (list) {
    const all = rawOverrides(text);
    if (all.length === 0) o.out("no overrides");
    all.forEach((x, i) => {
      const gone =
        Date.parse(x.until) <= now
          ? " (ended; the Director removes it on its next pass)"
          : "";
      o.out(
        `${i + 1}. ${x.target} = ${valueWords(x.value)} until ${x.until} — ${x.why}${gone}`,
      );
    });
    return 0;
  }

  if (end !== undefined) {
    const all = rawOverrides(text);
    const n = Number(end);
    if (!Number.isInteger(n) || n < 1 || n > all.length) {
      o.err(
        `fleetctl director override: --end wants a number from 1 to ${all.length} (see --list), not "${end}"`,
      );
      return 1;
    }
    const gone = all[n - 1] as (typeof all)[number];
    writeFileSync(file, removeOverridesText(text, [n - 1]));
    const sd = dirname(dirname(file));
    const fleetHome = o.fleetHome ?? getFleetHome();
    await appendEvent(
      sd,
      {
        kind: SUPERVISOR_OVERRIDE_ENDED_KIND,
        actor: "owner",
        data: {
          target: gone.target,
          value: valueWords(gone.value),
          until: gone.until,
          why: `override of ${gone.target} to ${valueWords(gone.value)} (${gone.why}) ended by hand; removed from the charter, the normal value applies again`,
        },
      },
      { mirrorDir: spacedockMirrorDir(sd, { fleetHome }) },
    );
    o.out(`ended override ${n}: ${gone.target} is back to its normal value`);
    return 0;
  }

  const [target, rawValue] = positional;
  if (target === undefined || rawValue === undefined || positional.length > 2) {
    o.err(OVERRIDE_USAGE);
    return 1;
  }
  if (until === undefined || until.trim() === "") {
    o.err("fleetctl director override: --until <time> is required");
    return 1;
  }
  if (why === undefined || why.trim() === "") {
    o.err("fleetctl director override: --why <text> is required");
    return 1;
  }
  const value = rawValue === "none" ? "none" : Number(rawValue);
  if (value !== "none" && (!Number.isInteger(value) || value < 0)) {
    o.err(
      `fleetctl director override: the value is a whole number, 0 or more, or none, not "${rawValue}"`,
    );
    return 1;
  }
  const when = parseWhen(until, now);
  if (Number.isNaN(when)) {
    o.err(
      `fleetctl director override: cannot read the time "${until}"; use 2026-12-24T09:00:00Z or "in 2 hours"`,
    );
    return 1;
  }
  if (when <= now) {
    o.err(`fleetctl director override: "${until}" is in the past`);
    return 1;
  }
  let machines: string[] | undefined;
  try {
    const dir = parseCharter(text).director;
    if (dir === undefined) {
      o.err(`fleetctl director override: ${file} has no [director] table`);
      return 1;
    }
    machines = dir.machines.map((m) => m.name);
  } catch (e) {
    o.err(
      `fleetctl director override: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
  const named = parseOverrideTarget(target, SHIP_CLASSES, machines);
  if (typeof named === "string") {
    o.err(`fleetctl director override: target "${target}" is not ${named}`);
    return 1;
  }
  const next = addOverrideText(text, {
    target,
    value,
    until: new Date(when).toISOString(),
    why: why.trim(),
  });
  try {
    parseCharter(next);
  } catch (e) {
    o.err(
      `fleetctl director override: refused, the charter would not pass its check:\n${e instanceof CharterError ? e.problems.join("\n") : String(e)}`,
    );
    return 1;
  }
  writeFileSync(file, next);
  o.out(
    `override added: ${target} = ${valueWords(value)} until ${new Date(when).toISOString()} (${why.trim()})`,
  );
  return 0;
}
