// The team chat is told what is going on, by code from the records (task P30.SS2.SH5.T7): a fix starts, lands, fails the
// check or is stuck for 2 hours, a stage (a Ship) ends, and one summary each evening at 20:00 local time.
//
//   * A start, a landing and a failed check are in the ledger of the one machine that did them, which tells them.
//   * A stage end, the summary and a decision that waits are in the plan every machine has: only the plan home tells them.
//   * Never twice: the line is found by its `input`, and what comes from the plan is also marked on its item.
//   * Nothing from before the first look is told (`news.json` in the fleet home keeps that time, and since when each
//     decision has waited, which the plan does not always say).
//   * Finished work nobody looked at is told by src/unhandled-work.ts, not here.
//
// A line holds a Task's title and words of this file, never a reason, a report line or other program output.
//
// Task P30.SS2.SH5.T12: the line of a fix that starts, lands or fails its check names the page its files are on, and a
// landed one carries the check's own picture of that page as an attached file (src/chat-files.ts), when there is one.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attachFiles, fmtSize, keepThumbs } from "./chat-files.ts";
import { taskFiles } from "./clashes.ts";
import { DISPATCH_EVENT } from "./dispatch.ts";
import {
  getFleetHome,
  isHeld,
  listSpacedocks,
  readFleetSettings,
  spacedockMirrorDir,
  thisSector,
} from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { waitsForOwner } from "./hold-fields.ts";
import { herdrHomeDir } from "./install.ts";
import {
  LAND_CATCHUP_EVENT,
  LAND_LANDED_EVENT,
  LAND_STUCK_EVENT,
  readLandQueue,
} from "./land.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { say } from "./mailbox.ts";
import {
  type Plan,
  type PlanItem,
  readPlan,
  updatePlan,
} from "./plan-store.ts";
import { SHIP_MERGE_EVENT } from "./ship-merge.ts";
import {
  checkRecordOf,
  FRAME_PAGE,
  listedPages,
  readRuns,
  resultsDir,
} from "./window-check-result.ts";
import { branchChange, gatedFiles, requiredPages } from "./window-proof.ts";

declare module "./plan-store.ts" {
  interface PlanItem {
    /** What the team chat was told from the plan about this item. */
    news?: string[];
  }
}

export const NEWS_EVERY_MS = 10_000;
export const NEWS_STUCK_MS = 2 * 60 * 60_000;
export const NEWS_EVENING_HOUR = 20;
export const NEWS_MAX_LINE = 200;
const NEWS_FILE = "news.json";
const FAULTS_FILE = ["dev", "window-check-known-faults.json"] as const;
const SPEAKER = "director";

export interface NewsRuntime {
  /** The `input` of every line this watcher has sent or found sent. */
  told: Set<string>;
}

export const createNewsRuntime = (): NewsRuntime => ({ told: new Set() });

export interface NewsOptions {
  fleetHome?: string;
  now?: number;
  log?: (line: string) => void;
  /** herdr-app's home, where the chat finds a picture's thumbnail; the usual one when left out. */
  appHome?: string;
}

/** A title as a line may carry it: no ticket number, quote, code, path, commit id or title of the owner. */
export function cleanWords(s: string, max = 120): string {
  const t = s
    .replace(/^\s*[A-Z]\d+\s*:\s*/, "")
    .replace(/`[^`]*`/g, " ")
    .replace(/"[^"]*"|“[^”]*”/g, " ")
    .replace(/\S*[\\/]\S*/g, " ")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, " ")
    .replace(/fleet admiral/gi, "owner")
    .replace(/[*_]/g, "")
    // An @name in a chat line wakes that agent.
    .replace(/@/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
}

const nameOf = (i: PlanItem): string =>
  cleanWords(i.title).replace(/[.\s]+$/, "") || i.id;

const machineName = (m: unknown): string =>
  m === "macos"
    ? "The Mac"
    : m === "windows"
      ? "The PC"
      : typeof m === "string" && m !== ""
        ? cleanWords(m, 30)
        : "An agent";

/** At most `max` characters, cut after a whole word and ended with an ellipsis. */
function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  const space = head.lastIndexOf(" ");
  const kept = space > 0 ? head.slice(0, space) : head.slice(0, max - 1);
  return `${kept.replace(/[\s:;,.(-]+$/, "")}…`;
}

/** The first step of a Task's "Try it", when it has one. */
function tryIt(desc: string): string | undefined {
  const at = /try it:\s*(?:1\.\s*)?/i.exec(desc);
  if (at === null) return undefined;
  const step = desc.slice(at.index + at[0].length).split(/\s\d\.\s|\n/)[0];
  const words = cleanWords(step ?? "", Number.POSITIVE_INFINITY)
    // What is taken out (a command, a path, a quote) leaves its punctuation behind.
    .replace(/^(?:[:;,.](?=\s|$)|\s)+/, "")
    .replace(/\s+([:;,.])(?=\s|$)/g, "$1");
  return clip(words, 110) || undefined;
}

/** The line of a landed Task: its title, then as much of its first step as there is room for. */
export function landedText(item: PlanItem, where: string): string {
  const title = cleanWords(item.title, Number.POSITIVE_INFINITY);
  const name = clip(title.replace(/[.\s]+$/, ""), 120) || item.id;
  const lead = `Landed: ${name}${where}.`;
  const how = tryIt(item.desc);
  if (how === undefined) return lead;
  const label = " To try it: ";
  return `${lead}${label}${clip(how, NEWS_MAX_LINE - lead.length - label.length)}`;
}

const faultsLeft = (root: string): number | undefined => {
  try {
    const v = JSON.parse(readFileSync(join(root, ...FAULTS_FILE), "utf8"));
    const list = Array.isArray(v) ? v : (v.faults ?? v.known);
    return Array.isArray(list) ? list.length : undefined;
  } catch {
    return undefined;
  }
};

const faultsText = (n: number): string =>
  `${n} known fault${n === 1 ? " is" : "s are"} left`;

interface Said {
  text: string;
  /** A picture the line carries. */
  picture?: { file: string; id: string };
}

interface Line {
  input: string;
  /** Made only for a line that is told: it may ask git and read the check's results. */
  say: () => Said;
  task?: string;
  /** The plan item that is marked once it is told. */
  mark?: string;
}

const tasks = (plan: Plan): PlanItem[] =>
  plan.items.filter((i) => i.level === "task" && i.hold === undefined);

const git = (root: string, args: string[]): string | undefined => {
  const r = runGitHidden(root, args);
  return r.code === 0 ? r.out : undefined;
};

/** The merges of a Task into the default branch, as the ledger has them. */
const mergesOf = (records: LedgerRecord[], task: string) =>
  records.flatMap((r) => {
    const { from, to } = r.data ?? {};
    return r.kind === SHIP_MERGE_EVENT &&
      r.data?.task === task &&
      typeof from === "string" &&
      typeof to === "string"
      ? [{ from, to }]
      : [];
  });

/** The files a Task changes: what was merged, else its branch, else the `Files:` line of its description. */
function filesOf(
  root: string,
  records: LedgerRecord[],
  item: PlanItem,
  landed: boolean,
): string[] {
  const merged = landed
    ? mergesOf(records, item.id).flatMap(
        (m) =>
          git(root, ["diff", "--name-only", "--no-renames", m.from, m.to])
            ?.split(/\r?\n/)
            .filter(Boolean) ?? [],
      )
    : [];
  if (merged.length > 0) return merged;
  try {
    const { files } = branchChange(root, item.id);
    if (files.length > 0) return files;
  } catch {
    // no branch yet, or it is gone
  }
  return taskFiles(item.desc) ?? [];
}

/** The pages of these files by their ids; "every" for a file many pages share; none when no page shows them. */
function pagesOf(files: string[]): string[] | "every" {
  const gated = gatedFiles(files);
  return gated.length === 0 ? [] : (requiredPages(gated) ?? "every");
}

function onPages(pages: string[] | "every"): string {
  if (pages === "every") return "on every page";
  if (pages.length === 0) return "";
  const titles = listedPages();
  const names = pages.map((p) =>
    p === FRAME_PAGE
      ? "banner and status bar"
      : // "Team chat, full width" is the Team chat page to a reader.
        (titles
          .find((t) => t.id === p)
          ?.title.split(/[,(:]/)[0]
          ?.trim() ?? p),
  );
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  const last = more > 0 ? `${more} more` : shown.pop();
  return shown.length === 0
    ? `on the ${last} page`
    : `on the ${shown.join(", ")} and ${last} pages`;
}

/** The check's own picture of the first of these pages that has one, from the commit that was merged. */
function pictureOf(
  root: string,
  records: LedgerRecord[],
  item: PlanItem,
  pages: string[],
): string | undefined {
  const to = mergesOf(records, item.id).at(-1)?.to;
  const commits = [
    to && git(root, ["rev-parse", "--verify", "--quiet", `${to}^2`]),
    to,
    checkRecordOf(item)?.commit,
  ].filter((c): c is string => typeof c === "string" && c !== "");
  for (const commit of new Set(commits)) {
    const runs = readRuns(root, commit);
    for (const page of pages)
      for (const run of runs) {
        if (!("result" in run)) continue;
        const shot = run.result.rows.find((x) => x.id === page)?.picture;
        if (shot !== undefined)
          return join(resultsDir(root, commit), shot.file);
      }
  }
  return undefined;
}

/** An attachment id of its own for a record, the same each time, so a line told again writes no second copy. */
function pictureId(r: { id: string; ts: string }): string {
  const t = r.ts.replace(/\D/g, "");
  const hash = createHash("sha256").update(r.id).digest("hex").slice(0, 8);
  return `${t.slice(0, 8)}-${t.slice(8, 14)}-${hash}`;
}

/** The lines this machine's own records give. */
function ownLines(
  root: string,
  plan: Plan,
  since: number,
  now: number,
): Line[] {
  const byId = new Map(plan.items.map((i) => [i.id.toLowerCase(), i]));
  const out: Line[] = [];
  const records = readLedger(ledgerPath(root)).records;
  for (const r of records) {
    if (Date.parse(r.ts) <= since) continue;
    const id = typeof r.data?.task === "string" ? r.data.task : "";
    const item = byId.get(id.toLowerCase());
    if (item === undefined) continue;
    const pages = () =>
      pagesOf(filesOf(root, records, item, r.kind === LAND_LANDED_EVENT));
    const where = (lead = " ") => {
      const on = onPages(pages());
      return on === "" ? "" : `${lead}${on}`;
    };
    let say: () => Said;
    if (r.kind === DISPATCH_EVENT)
      say = () => ({
        text: `Started: ${nameOf(item)}${where(", ")}. ${machineName(r.data?.machine)} is working on it.`,
      });
    else if (r.kind === LAND_LANDED_EVENT)
      say = () => {
        const on = pages();
        const file =
          on === "every" ? undefined : pictureOf(root, records, item, on);
        return {
          text: landedText(item, where(", ")),
          ...(file === undefined
            ? {}
            : { picture: { file, id: pictureId(r) } }),
        };
      };
    else if (r.kind === LAND_CATCHUP_EVENT)
      say = () => ({
        text: `${nameOf(item)} ${/check|test/i.test(String(r.data?.why)) ? `failed its check${where()}` : "could not be joined with the newest work"}. An agent is fixing it, then it is checked again.`,
      });
    else if (r.kind === LAND_STUCK_EVENT)
      say = () => ({
        text: `${nameOf(item)} could not be landed. The First Mate has to clear it.`,
      });
    else continue;
    // Started again (a restart, a new agent) is not told again.
    const input =
      r.kind === DISPATCH_EVENT ? `news-start-${item.id}` : `news-${r.id}`;
    out.push({ input, say, task: item.id });
  }
  for (const e of readLandQueue(root)) {
    const at = Date.parse(e.updated_at);
    const item = byId.get(e.task.toLowerCase());
    if (e.state !== "stuck" || item === undefined) continue;
    if (at <= since || now - at < NEWS_STUCK_MS) continue;
    out.push({
      input: `news-stuck-${item.id}-${e.updated_at}`,
      say: () => ({
        text: `Stuck for 2 hours: ${nameOf(item)}. It could not be landed; the First Mate has to clear it.`,
      }),
      task: item.id,
    });
  }
  return out;
}

/** The lines the shared plan gives: told by the plan home alone. */
function planLines(
  root: string,
  plan: Plan,
  since: number,
  now: number,
  waitingSince: (key: string, asked: string | undefined) => number,
): Line[] {
  const out: Line[] = [];
  const work = tasks(plan);
  const after = (iso: string | undefined) =>
    iso !== undefined && Date.parse(iso) > since;

  // A decision that has waited 2 hours. Those src/unhandled-work.ts raised are told by it.
  for (const q of plan.items) {
    const h = q.hold;
    if (h === undefined || h.state === "answered" || !waitsForOwner(h))
      continue;
    if (h.source?.startsWith("unhandled:")) continue;
    const at = waitingSince(`${root} ${q.id}`, h.asked ?? q.created);
    if (at <= since || now - at < NEWS_STUCK_MS) continue;
    const item = work.find((i) => i.id === h.origin);
    if (item === undefined || item.status === "done") continue;
    out.push({
      input: `news-waits-${q.id}`,
      say: () => ({
        text: `Stuck for 2 hours: ${nameOf(item)}. It needs you: it is on the Decisions page.`,
      }),
      task: item.id,
      mark: q.id,
    });
  }

  const stages = plan.items.filter((i) => i.level === "sprint");
  const workOf = (s: PlanItem) => work.filter((i) => i.parent === s.id);
  for (const stage of stages) {
    const its = workOf(stage);
    if (its.length === 0 || its.some((i) => i.status !== "done")) continue;
    if (!its.some((i) => after(i.completed))) continue;
    const left = faultsLeft(root);
    const next = stages.find((s) => workOf(s).some((i) => i.status !== "done"));
    out.push({
      input: `news-stage-${stage.id}`,
      say: () => ({
        text: [
          `A stage is finished: ${nameOf(stage)}.`,
          ...(left === undefined ? [] : [`${faultsText(left)}.`]),
          ...(next === undefined ? [] : [`Next: ${nameOf(next)}.`]),
        ].join(" "),
      }),
      mark: stage.id,
    });
  }

  const evening = new Date(now);
  evening.setHours(NEWS_EVENING_HOUR, 0, 0, 0);
  const holder = plan.items.find((i) => i.level === "epic");
  if (
    holder !== undefined &&
    now >= evening.getTime() &&
    since <= evening.getTime()
  ) {
    const day = `${evening.getFullYear()}-${evening.getMonth() + 1}-${evening.getDate()}`;
    const today = new Date(now).setHours(0, 0, 0, 0);
    const landed = work.filter(
      (i) => i.completed !== undefined && Date.parse(i.completed) >= today,
    ).length;
    // Stuck is blocked in the plan, held up at the landing, or waiting for the owner's answer; such a Task is not
    // counted as worked on too.
    const held = new Set([
      ...readLandQueue(root)
        .filter((e) => e.state === "stuck")
        .map((e) => e.task.toLowerCase()),
      ...plan.items.flatMap((q) =>
        q.hold && q.hold.state !== "answered" && waitsForOwner(q.hold)
          ? [q.hold.origin.toLowerCase()]
          : [],
      ),
    ]);
    const isStuck = (i: PlanItem) =>
      i.status !== "done" &&
      (i.status === "blocked" || held.has(i.id.toLowerCase()));
    const doing = work.filter(
      (i) => i.status === "doing" && !isStuck(i),
    ).length;
    const stuck = work.filter(isStuck).length;
    const left = faultsLeft(root);
    if (landed + doing + stuck > 0)
      out.push({
        input: `news-evening-${day}`,
        say: () => ({
          text: `Today: ${landed} landed, ${doing} being worked on, ${stuck} stuck${left === undefined ? "" : `, ${faultsText(left).replace(/ (is|are) left$/, " left")}`}.`,
        }),
        mark: holder.id,
      });
  }
  return out.filter(
    (l) => !plan.items.find((i) => i.id === l.mark)?.news?.includes(l.input),
  );
}

/** What `news.json` keeps. */
interface Kept {
  since: string;
  /** Since when each open decision has waited. */
  waiting: Record<string, string>;
}

const readKept = (file: string): Kept | undefined => {
  if (!existsSync(file)) return undefined;
  const v = JSON.parse(readFileSync(file, "utf8")) as Partial<Kept>;
  return Number.isFinite(Date.parse(v.since ?? ""))
    ? { since: v.since as string, waiting: v.waiting ?? {} }
    : undefined;
};

/** The `[attached]` part of a line for its picture; "" when it cannot be attached, so the line is told without. */
function attached(
  picture: NonNullable<Said["picture"]>,
  fleetHome: string,
  appHome: string,
): string {
  try {
    const files = attachFiles([picture.file], { fleetHome, id: picture.id });
    // The chat draws a picture only from the app's own folder; with no app here there is nothing to draw in.
    if (existsSync(appHome)) keepThumbs(files, join(appHome, "chat-thumbs"));
    return files
      .map((f) => ` [attached] ${f.name} (${fmtSize(f.size)}): ${f.path}`)
      .join("");
  } catch {
    return "";
  }
}

/** One look at every project: say in its team chat what its records hold that was not said. */
export async function newsPass(
  rt: NewsRuntime,
  o: NewsOptions = {},
): Promise<void> {
  const fleetHome = o.fleetHome ?? getFleetHome();
  const now = o.now ?? Date.now();
  const settings = readFleetSettings(fleetHome);
  const off = settings?.team_news === "off";
  const file = join(fleetHome, NEWS_FILE);
  const had = readKept(file);
  // Turned off, the start moves along: nothing of that time is told later.
  const fresh = had === undefined || off;
  const kept: Kept = fresh
    ? { since: new Date(now).toISOString(), waiting: {} }
    : had;
  const before = fresh ? "" : JSON.stringify(had);
  const since = Date.parse(kept.since);
  /** The time a decision says it was asked, else the first look that saw it; at the start, long ago. */
  const waitingSince = (key: string, asked: string | undefined): number => {
    kept.waiting[key] ??= asked ?? new Date(fresh ? 0 : now).toISOString();
    return Date.parse(kept.waiting[key] as string);
  };
  const keep = () => {
    if (JSON.stringify(kept) !== before)
      writeFileSync(file, `${JSON.stringify(kept)}\n`);
  };
  if (off) return keep();
  const home = settings?.plan_home_sector;
  const planHome = home === undefined || home === thisSector({ fleetHome });
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists || isHeld(s.status)) continue;
    try {
      const plan = readPlan(s.path);
      if (plan === undefined) continue;
      const lines = [
        ...ownLines(s.path, plan, since, now),
        ...(planHome ? planLines(s.path, plan, since, now, waitingSince) : []),
      ];
      const mirrorDir = spacedockMirrorDir(s.path, { fleetHome });
      for (const l of lines) {
        const key = `${s.path} ${l.input}`;
        if (rt.told.has(key)) continue;
        const said = l.say();
        const file =
          said.picture === undefined
            ? ""
            : attached(said.picture, fleetHome, o.appHome ?? herdrHomeDir({}));
        const text = `${said.text.slice(0, NEWS_MAX_LINE)}${file}`;
        await say(s.path, SPEAKER, "all", text, {
          mirrorDir,
          input: l.input,
          ...(l.task === undefined ? {} : { task: l.task }),
        });
        if (l.mark !== undefined) await markTold(s.path, l.mark, l.input);
        rt.told.add(key);
        o.log?.(`${s.name}: told the team chat (${l.input})`);
      }
    } catch (e) {
      o.log?.(`news ${s.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  keep();
}

async function markTold(
  root: string,
  id: string,
  input: string,
): Promise<void> {
  await updatePlan(root, {}, (current) => ({
    plan:
      current === undefined
        ? undefined
        : {
            ...current,
            items: current.items.map((i) =>
              i.id === id
                ? { ...i, news: [...(i.news ?? []).slice(-6), input] }
                : i,
            ),
          },
    result: undefined,
  }));
}
