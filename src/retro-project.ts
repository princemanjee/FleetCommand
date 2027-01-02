// `fleetctl retro project <name> [--json]`: the retrospective of a project being de-registered
// (spec part 4.6). The facts are gathered with no model: at their top, what was left unfinished and
// what is finished but not on main; then finished work by Planet, its cost in tokens, and the retros
// already recorded. Unless `--json` asks for the facts alone, src/retro-project-report.ts then writes
// the report. Wired in by src/retro-cli.ts; step 3 of `project deregister` takes the last line as its
// result.
import { parseArgs } from "./args.ts";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { compareBranches, openBranches } from "./clashes.ts";
import { listSpacedocks, type SpacedockRecord } from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { readLandQueue } from "./land.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { normalizePath, type Platform } from "./paths.ts";
import { pullFromHome } from "./plan-home.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import type { RetroIo } from "./retro-cli.ts";
import { writeReport } from "./retro-project-report.ts";
import { epicRetroOf, retroOf } from "./retro-record.ts";
import { tokensByTask } from "./token-views.ts";

/** A Mission and the last commit of its branch; all three are null when it has no branch. */
interface Entry {
  mission: string;
  title: string;
  status: string | null;
  branch: string | null;
  commit: string | null;
  subject: string | null;
}

interface Facts {
  project: string;
  path: string;
  unfinished: Entry[];
  unmerged: (Entry & { reason: string })[];
  finished: {
    planet: string | null;
    title: string | null;
    tokens: number;
    missions: {
      mission: string;
      title: string;
      tokens: number | null;
      onMain: boolean;
    }[];
  }[];
  tokens: { total: number; uncounted: number };
  retros: {
    missions: {
      mission: string;
      wrong: string[];
      fixes: { tag: string; text: string }[];
    }[];
    planets: {
      planet: string;
      mistakes: { count: number; text: string }[];
    }[];
  };
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The Planet above `item`, if the plan has one. */
function planetOf(
  byId: Map<string, PlanItem>,
  item: PlanItem,
): PlanItem | undefined {
  const seen = new Set<string>();
  let up = item.parent;
  while (up != null && !seen.has(up)) {
    seen.add(up);
    const at = byId.get(up);
    if (at?.level === "epic") return at;
    up = at?.parent ?? null;
  }
  return undefined;
}

/** The tip of a Mission's branch, here or on origin, when it has one. */
function tipOf(root: string, branch: string): string | undefined {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const r = runGitHidden(root, ["rev-parse", "--verify", "-q", ref]);
    if (r.code === 0) return r.out.trim();
  }
  return undefined;
}

function entry(
  root: string,
  mission: string,
  item: PlanItem | undefined,
  tip: string | undefined,
): Entry {
  const branch = `${BERTH_BRANCH_PREFIX}${mission}`;
  const commit = tip ?? tipOf(root, branch) ?? null;
  let subject: string | null = null;
  if (commit !== null) {
    const r = runGitHidden(root, ["log", "-1", "--format=%s", commit]);
    if (r.code !== 0) throw new Error(`git could not read ${branch}`);
    subject = r.out.trim();
  }
  return {
    mission,
    title: item?.title ?? "not in the plan",
    status: item?.status ?? null,
    branch: commit === null ? null : branch,
    commit,
    subject,
  };
}

async function gather(project: SpacedockRecord): Promise<Facts> {
  const root = project.path;
  const items = readPlan(root)?.items ?? [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const missions = items.filter((i) => i.level === "task");

  const open = await openBranches(root);
  const clashes = await compareBranches(
    root,
    open.main,
    [...open.branches],
    () => false,
  );
  const queue = new Map(readLandQueue(root).map((e) => [e.task, e]));

  /** Why a finished branch is not on main: the landing's own words where it has said. */
  const reason = (id: string): string => {
    const said = queue.get(id)?.reason;
    if (said) return oneLine(said);
    const files = clashes.main.get(id);
    if (files) return `conflicts with ${open.main.name} in ${files.join(", ")}`;
    const item = byId.get(id);
    if (item?.withdrawn) return `withdrawn: ${oneLine(item.withdrawn.why)}`;
    if (item?.status === "review" && !item.accepted)
      return "waits for acceptance";
    return "not landed";
  };

  const finishedStatus = (i: PlanItem | undefined) =>
    i === undefined || i.status === "review" || i.status === "done";
  const stopped = (i: PlanItem) =>
    i.status === "doing" ||
    (i.status === "blocked" && i.started !== undefined) ||
    (open.branches.has(i.id) && !finishedStatus(i));

  const unfinished = missions
    .filter(stopped)
    .map((i) => entry(root, i.id, i, open.branches.get(i.id)));
  const unmerged = [...open.branches]
    .filter(([id]) => {
      const item = byId.get(id);
      return finishedStatus(item) && !(item && stopped(item));
    })
    .map(([id, tip]) => ({
      ...entry(root, id, byId.get(id), tip),
      reason: reason(id),
    }));

  // A Mission's count is the plan's, which travels, or this machine's ledger when that has more.
  const ledger = new Map(
    tokensByTask(readLedger(ledgerPath(root)).records).map((t) => [
      t.task,
      t.total,
    ]),
  );
  const tokensOf = (i: PlanItem): number | null => {
    const planned = Number(i.detail?.tokens ?? 0) || 0;
    return Math.max(planned, ledger.get(i.id) ?? 0) || null;
  };

  const finished: Facts["finished"] = [];
  for (const i of missions) {
    if (!finishedStatus(i) || i.withdrawn) continue;
    const planet = planetOf(byId, i);
    let group = finished.find((g) => g.planet === (planet?.id ?? null));
    if (!group) {
      group = {
        planet: planet?.id ?? null,
        title: planet?.title ?? null,
        tokens: 0,
        missions: [],
      };
      finished.push(group);
    }
    const tokens = tokensOf(i);
    group.tokens += tokens ?? 0;
    group.missions.push({
      mission: i.id,
      title: i.title,
      tokens,
      onMain: !open.branches.has(i.id),
    });
  }

  // The cost is the whole project's, unfinished work too; a Mission never started costs nothing.
  const worked = missions.filter(
    (i) => finishedStatus(i) || stopped(i) || tokensOf(i) !== null,
  );

  return {
    project: project.name,
    path: root,
    unfinished,
    unmerged,
    finished,
    tokens: {
      total: worked.reduce((sum, i) => sum + (tokensOf(i) ?? 0), 0),
      uncounted: worked.filter((i) => !i.withdrawn && tokensOf(i) === null)
        .length,
    },
    retros: {
      missions: missions.flatMap((i) => {
        const r = retroOf(i);
        return r?.state === "written"
          ? [
              {
                mission: i.id,
                wrong: r.wrong,
                fixes: r.fixes.map(({ tag, text }) => ({ tag, text })),
              },
            ]
          : [];
      }),
      planets: items.flatMap((i) => {
        const r = i.level === "epic" ? epicRetroOf(i) : undefined;
        return r
          ? [
              {
                planet: i.id,
                mistakes: r.mistakes.map(({ count, text }) => ({
                  count,
                  text,
                })),
              },
            ]
          : [];
      }),
    },
  };
}

const count = (n: number): string => `${n} Mission${n === 1 ? "" : "s"}`;

function entryLines(e: Entry): string[] {
  return [
    `  ${e.mission}  ${e.title}`,
    e.commit === null
      ? "    no branch"
      : `    ${e.branch}  ${e.commit.slice(0, 8)}  ${e.subject}`,
  ];
}

/** The facts as text: the two lists, the rest, and the one line that sums them up. */
function textLines(f: Facts): {
  top: string[];
  rest: string[];
  summary: string;
} {
  const done = f.finished.reduce((n, g) => n + g.missions.length, 0);
  const top =
    f.unfinished.length + f.unmerged.length === 0
      ? ["All finished work is on main."]
      : [
          `Left unfinished: ${f.unfinished.length}`,
          ...f.unfinished.flatMap(entryLines),
          `Finished but not on main: ${f.unmerged.length}`,
          ...f.unmerged.flatMap((e) => [...entryLines(e), `    ${e.reason}`]),
        ];
  const { uncounted } = f.tokens;
  const rest = [
    `Finished work: ${count(done)}`,
    ...f.finished.flatMap((g) => [
      `  ${g.planet === null ? "No Planet" : `${g.planet}  ${g.title}`}  (${g.tokens} tokens)`,
      ...g.missions.map((m) => {
        const cost = m.tokens === null ? "not counted" : `${m.tokens} tokens`;
        return `    ${m.mission}  ${m.title}  (${cost}${m.onMain ? "" : ", not on main"})`;
      }),
    ]),
    `Cost: ${f.tokens.total} tokens${uncounted === 0 ? "" : ` (${count(uncounted)} ${uncounted === 1 ? "has" : "have"} no count)`}`,
    `Mission retros: ${f.retros.missions.length}`,
    ...f.retros.missions.flatMap((r) => [
      ...r.wrong.map((t) => `  ${r.mission}  went wrong: ${oneLine(t)}`),
      ...r.fixes.map(
        (x) => `  ${r.mission}  fix (${x.tag}): ${oneLine(x.text)}`,
      ),
    ]),
    `Planet retros: ${f.retros.planets.length}`,
    ...f.retros.planets.flatMap((r) =>
      r.mistakes.map((m) => `  ${r.planet}  ${m.count}x ${oneLine(m.text)}`),
    ),
  ];
  return {
    top,
    rest,
    summary: `${f.project}: ${count(done)} finished, ${f.unfinished.length} left unfinished, ${f.unmerged.length} finished but not on main`,
  };
}

export async function runRetroProject(
  args: string[],
  io: RetroIo,
): Promise<number> {
  const fail = (reason: string): number => {
    io.err(`fleetctl retro project: ${reason}`);
    return 1;
  };
  const p = parseArgs(args, [], ["json"]);
  if (p.error) return fail(p.error);
  const [name] = p.positional;
  if (name === undefined || p.positional.length !== 1)
    return fail("takes a project's name, and --json");

  const here = {
    platform: io.platform ?? (process.platform as Platform),
    home: io.home,
  };
  const all = listSpacedocks();
  let hits = all.filter((s) => s.name === name);
  if (hits.length === 0)
    hits = all.filter((s) => s.path === normalizePath(name, here));
  // Two of one name: the one the caller stands in, as the de-register run does.
  if (hits.length > 1 && io.cwd !== undefined) {
    const cwd = normalizePath(io.cwd, here);
    const inside = hits.filter((s) => s.path === cwd);
    if (inside.length === 1) hits = inside;
  }
  const [project, second] = hits;
  if (!project) return fail(`no project named ${name}`);
  if (second)
    return fail(
      `${name} is ambiguous: name one by its path (${hits.map((h) => h.path).join(", ")})`,
    );
  if (!project.exists)
    return fail(`the folder of ${project.name} is not there: ${project.path}`);

  let facts: Facts;
  try {
    // Not the plan home: read the home's plan, not a copy that may lag it.
    await pullFromHome(project.path);
    facts = await gather(project);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  if (p.flags.has("json")) {
    io.out(JSON.stringify(facts));
    return 0;
  }
  const { top, rest, summary } = textLines(facts);
  for (const line of [`Retrospective of ${facts.project}`, ...top, ...rest])
    io.out(line);
  try {
    const report = await writeReport({
      project: facts.project,
      root: facts.path,
      top,
      rest,
      facts,
      platform: io.platform,
      home: io.home,
      ask: io.ask,
    });
    if (report.failed !== undefined)
      io.out(`the written part could not be made: ${report.failed}`);
    if (report.decision !== undefined)
      io.out(`Lessons on the Decisions page: ${report.decision}`);
    if (report.unheld !== undefined)
      io.out(`The lessons are not on the Decisions page: ${report.unheld}`);
    io.out(`Report: ${report.file}`);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  io.out(summary);
  return 0;
}
