import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

// `bun run version:plan [--write] [--plan <export.json>]`: the version number the plan earns
// (decision D27). MAJOR stays 0 until the owner calls a 1.0 release. MINOR is the number of
// finished phase epics; the standing epics (Bugs, Default epic, Owner decisions) never count.
// PATCH is the number of finished features in the phase epics still open. The number changes
// only when an epic or a feature finishes; `fleetctl --version` adds the commit and date.

/** The fields of a plan item the count reads; `fleetctl plan export` and `plan list --json` both carry them. */
export interface VersionItem {
  id: string;
  level: string;
  parent: string | null;
  title: string;
  status: string;
  /** The description; an epic whose description starts with "Duplicate" is a copy folded in from another machine's plan. */
  desc?: string;
}

/** Epics that stand open for good and never count toward the version, by title. */
export const STANDING_EPICS = ["Bugs", "Default epic", "Owner decisions"];

export interface PlanVersion {
  version: string;
  major: number;
  /** The finished phase epics: MINOR. */
  finishedEpics: VersionItem[];
  /** The phase epics still open. */
  openEpics: VersionItem[];
  /** The finished features inside the open phase epics: PATCH. */
  finishedFeatures: VersionItem[];
  /** The standing epics left out of the count. */
  standingEpics: VersionItem[];
  /** The duplicate epics (another machine's plan folded in) left out of the count. */
  duplicateEpics: VersionItem[];
}

/** The items of a plan export (`{ items: [...] }`) or of `fleetctl plan list --json` (an array). */
export function planItems(json: unknown): VersionItem[] {
  const items = Array.isArray(json)
    ? json
    : json !== null &&
        typeof json === "object" &&
        Array.isArray((json as { items?: unknown }).items)
      ? (json as { items: unknown[] }).items
      : null;
  if (items === null)
    throw new Error(
      "not a plan: expected a plan export or `fleetctl plan list --json`",
    );
  return items.map((raw, n) => {
    const i = raw as Partial<VersionItem>;
    if (typeof i.id !== "string" || typeof i.level !== "string")
      throw new Error(`plan item ${n + 1} has no id or level`);
    return {
      id: i.id,
      level: i.level,
      parent: typeof i.parent === "string" ? i.parent : null,
      title: typeof i.title === "string" ? i.title : "",
      status: typeof i.status === "string" ? i.status : "",
      desc: typeof i.desc === "string" ? i.desc : "",
    };
  });
}

export function isStanding(epic: VersionItem): boolean {
  const t = epic.title.trim().toLowerCase();
  return STANDING_EPICS.some((s) => s.toLowerCase() === t);
}

/** A duplicate epic: a copy of another epic that a fold of another machine's plan brought in; its description says "Duplicate of ...". */
export function isDuplicate(epic: VersionItem): boolean {
  return /^duplicate\b/i.test((epic.desc ?? "").trim());
}

/** The plan's version, with the epics and features it counted. */
export function versionFromPlan(
  items: readonly VersionItem[],
  major = 0,
): PlanVersion {
  const children = new Map<string, VersionItem[]>();
  for (const i of items) {
    if (i.parent === null) continue;
    const list = children.get(i.parent) ?? [];
    list.push(i);
    children.set(i.parent, list);
  }
  const tasksUnder = (id: string): VersionItem[] =>
    (children.get(id) ?? []).flatMap((c) =>
      c.level === "task" ? [c] : tasksUnder(c.id),
    );
  // A feature is finished when it says done, or when it has Tasks and every one is done: a
  // Ship or Space Station status is not always rolled up in an export.
  const featureDone = (f: VersionItem): boolean => {
    if (f.status === "done") return true;
    const tasks = tasksUnder(f.id);
    return tasks.length > 0 && tasks.every((t) => t.status === "done");
  };
  const featuresOf = (e: VersionItem) =>
    (children.get(e.id) ?? []).filter((c) => c.level === "feature");
  const epicDone = (e: VersionItem): boolean => {
    if (e.status === "done") return true;
    const fs = featuresOf(e);
    return fs.length > 0 && fs.every(featureDone);
  };
  const epics = items.filter((i) => i.level === "epic");
  const standingEpics = epics.filter(isStanding);
  const duplicateEpics = epics.filter((e) => !isStanding(e) && isDuplicate(e));
  const phase = epics.filter((e) => !isStanding(e) && !isDuplicate(e));
  const finishedEpics = phase.filter(epicDone);
  const openEpics = phase.filter((e) => !epicDone(e));
  const finishedFeatures = openEpics.flatMap((e) =>
    featuresOf(e).filter(featureDone),
  );
  return {
    version: `${major}.${finishedEpics.length}.${finishedFeatures.length}`,
    major,
    finishedEpics,
    openEpics,
    finishedFeatures,
    standingEpics,
    duplicateEpics,
  };
}

/** The lines `version:plan` prints: the version, then what it counted. */
export function describe(v: PlanVersion): string[] {
  const row = (i: VersionItem) => `  ${i.id}  ${i.title}`;
  return [
    v.version,
    `MAJOR ${v.major}: stays 0 until the owner calls a 1.0 release`,
    `MINOR ${v.finishedEpics.length}: finished phase epics`,
    ...v.finishedEpics.map(row),
    `PATCH ${v.finishedFeatures.length}: finished features in the open epics (${v.openEpics.map((e) => e.id).join(", ") || "none"})`,
    ...v.finishedFeatures.map(row),
    `not counted: standing epics ${v.standingEpics.map((e) => e.id).join(", ") || "none"}; duplicate epics ${v.duplicateEpics.map((e) => e.id).join(", ") || "none"}`,
  ];
}

/** package.json with its version set, the rest of the text as it was. */
export function setPackageVersion(text: string, version: string): string {
  const re = /("version"\s*:\s*")[^"]*(")/;
  if (!re.test(text)) throw new Error("package.json has no version field");
  return text.replace(re, `$1${version}$2`);
}

/**
 * CHANGELOG.md with its Unreleased heading turned into `## <version> - <date>`. Unchanged when
 * the version already has a section; an error when there is neither.
 */
export function releaseChangelog(
  text: string,
  version: string,
  date: string,
): string {
  const unreleased = /^##\s+\[?Unreleased\]?[^\n]*$/im;
  if (unreleased.test(text))
    return text.replace(unreleased, `## ${version} - ${date}`);
  const has = new RegExp(
    `^##\\s+\\[?v?${version.replace(/\./g, "\\.")}\\]?(\\s|$)`,
    "m",
  );
  if (has.test(text)) return text;
  throw new Error(
    `CHANGELOG.md has no "## Unreleased" heading and no ${version} section; add the changes under "## Unreleased" first`,
  );
}

/** Today's date (UTC), as the changelog writes it. */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * How `fleetctl plan list --json` is read: a real plan prints megabytes (2 MB on 16 Dec 2026),
 * past spawnSync's 1 MB default, which cut the output off and failed the count.
 */
export const PLAN_LIST_SPAWN = {
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
} as const;

function readPlan(file: string | undefined): unknown {
  if (file !== undefined) {
    const path = file.startsWith("~/") ? `${homedir()}${file.slice(1)}` : file;
    return JSON.parse(readFileSync(path, "utf8"));
  }
  const r = spawnSync("fleetctl", ["plan", "list", "--json"], PLAN_LIST_SPAWN);
  if (r.status !== 0)
    throw new Error(
      `fleetctl plan list --json failed: ${(r.stderr || r.stdout || "").trim()}`,
    );
  return JSON.parse(r.stdout);
}

export function main(argv: string[]): number {
  let file: string | undefined;
  let write = false;
  for (let n = 0; n < argv.length; n++) {
    const a = argv[n];
    if (a === "--write") write = true;
    else if (a === "--plan") {
      file = argv[++n];
      if (file === undefined) {
        console.error("version:plan: --plan needs a file");
        return 2;
      }
    } else {
      console.error(
        `version:plan: unknown argument ${a}\nusage: bun run version:plan [--write] [--plan <export.json>]`,
      );
      return 2;
    }
  }
  try {
    const v = versionFromPlan(planItems(readPlan(file)));
    for (const l of describe(v)) console.log(l);
    if (!write) return 0;
    const changelog = releaseChangelog(
      readFileSync("CHANGELOG.md", "utf8"),
      v.version,
      today(),
    );
    const pkg = setPackageVersion(
      readFileSync("package.json", "utf8"),
      v.version,
    );
    writeFileSync("CHANGELOG.md", changelog);
    writeFileSync("package.json", pkg);
    console.log(`wrote ${v.version} to package.json and CHANGELOG.md`);
    return 0;
  } catch (e) {
    console.error(`version:plan: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
