// `fleetctl report daily`, `fleetctl usage` and `fleetctl stats` (plan task 70).
import { homedir } from "node:os";
import { join } from "node:path";
import { recordOrder } from "./branch-scope.ts";
import {
  buildDailyReport,
  type DailyReport,
  formatDaily,
} from "./daily-report.ts";
import { readExtUsage } from "./ext-usage.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { recordsOfDay } from "./spend-panel.ts";
import { collectStats } from "./stats.ts";
import {
  DEFAULT_TOKEN_DRIFT_PERCENT,
  tokensByTaskRows,
} from "./token-views.ts";
import { buildUsage, checkRealDate } from "./usage.ts";
import { runUsageBackfill } from "./usage-backfill-cli.ts";
import { runUsageTask, tokenDays, tokenRecordsOf } from "./usage-tokens-cli.ts";

export const DAILY_USAGE =
  "Usage: fleetctl report daily [--date YYYY-MM-DD] [--json] [--repo <path> | --all]";
export const USAGE_USAGE =
  "Usage: fleetctl usage [--since YYYY-MM-DD] [--json] [--repo <path>] [--under <folder>] [--no-fleet-home]\n       fleetctl usage --task <id> [--repo <path>] [--json]\n       fleetctl usage backfill [--repo <path>] [--json]";
export const STATS_USAGE = "Usage: fleetctl stats [--json] [--path <folder>]";
export const ORDER_USAGE =
  "Usage: fleetctl report order <task> <the Task whose branch it may hold> <the order, one line> [--repo <path>]";

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** The folder `report order` runs in (tests). Default: the current folder. */
  cwd?: string;
}

function parse(args: string[], values: string[]) {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") flags.set("json", true);
    else if (a === "--all" && values.includes("all")) flags.set("all", true);
    else if (a === "--no-fleet-home" && values.includes("no-fleet-home"))
      flags.set("no-fleet-home", true);
    else if (a.startsWith("--") && values.includes(a.slice(2))) {
      const v = args[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      flags.set(a.slice(2), v);
    } else throw new Error(`unexpected argument ${a}`);
  }
  return flags;
}

function checkDay(v: string | true | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string")
    throw new Error("the date must be a real date as YYYY-MM-DD");
  return checkRealDate(v);
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;

export async function runReportQuery(
  cmd: "daily" | "usage" | "stats" | "order",
  args: string[],
  io: Io,
): Promise<number> {
  const home = io.home ?? homedir();
  try {
    // Task P32.SS1.SH2.T7: the order that lets a Task's branch hold another's, so its done report says nothing of it.
    if (cmd === "order") {
      const at = args.indexOf("--repo");
      const repo = at < 0 ? undefined : args[at + 1];
      const rest = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
      const [task, branch, words] = rest;
      if (rest.length !== 3 || !task || !branch || !words?.trim())
        throw new Error("give the Task, the other Task and the order");
      if (at >= 0 && !repo) throw new Error("--repo needs a value");
      const from = io.cwd ?? process.cwd();
      await recordOrder(repo ?? from, task, branch, words.trim(), from);
      io.out(`recorded: ${task}'s branch may hold ${branch}'s`);
      return 0;
    }
    if (cmd === "stats") {
      const f = parse(args, ["path"]);
      const s = await collectStats({
        path: f.get("path") as string | undefined,
      });
      if (f.has("json")) io.out(JSON.stringify(s, null, 2));
      else {
        io.out(`${s.host}: ${s.platform} ${s.arch}, ${s.cpu.cores} cores`);
        io.out(`processor: ${s.cpu.usagePercent}% busy`);
        io.out(
          `memory: ${gb(s.memory.usedBytes)} of ${gb(s.memory.totalBytes)} used`,
        );
        if (s.disk)
          io.out(
            `disk: ${gb(s.disk.usedBytes)} of ${gb(s.disk.totalBytes)} used`,
          );
      }
      return 0;
    }
    if (cmd === "usage" && args[0] === "backfill")
      return await runUsageBackfill(args.slice(1), {
        out: io.out,
        err: io.err,
        home,
      });
    if (cmd === "usage") {
      const f = parse(args, [
        "since",
        "repo",
        "under",
        "no-fleet-home",
        "task",
      ]);
      const repo = f.get("repo") as string | undefined;
      const task = f.get("task");
      if (task !== undefined)
        return runUsageTask(
          task as string,
          { repo, json: f.has("json"), cwd: process.cwd() },
          { out: io.out, home },
        );
      // T120: --repo counts only the sessions that ran in that repo and its berths (they sit inside it); an
      // explicit --under narrows or replaces it. Before, --repo only chose the charter and every session counted.
      const u = buildUsage({
        home,
        under: (f.get("under") as string | undefined) ?? repo,
        since: checkDay(f.get("since")),
        repo,
        // T124: the First Mate supervises from <repo>/.fleet/home, inside the repo; this leaves it out so the
        // project's own cost can be read.
        exclude: f.has("no-fleet-home")
          ? join(repo ?? process.cwd(), ".fleet", "home")
          : undefined,
      });
      // Task P10.SS1.SH1.T93: Gemini CLI tokens and Antigravity prompts too, so FleetView sums every machine's.
      // Task P20.SS2.SH1.T2: `tokens` is the per-day count from the `usage.tokens` records (the Dashboard's panel).
      if (f.has("json")) {
        let tokens: ReturnType<typeof tokenDays> = {};
        let byTask: ReturnType<typeof tokensByTaskRows> = [];
        try {
          const records = tokenRecordsOf(home, repo);
          tokens = tokenDays(records);
          // Today's Tokens by Task with no OmniRoute side: the Spend page shows them when StarFleet Command is down.
          byTask = tokensByTaskRows(
            recordsOfDay(records, new Date().toISOString().slice(0, 10)),
          );
        } catch {
          // no ledger to read: the panel falls back to the session-log days
        }
        io.out(
          JSON.stringify(
            {
              ...u,
              ext: readExtUsage(home),
              tokens,
              tokens_by_task: byTask,
              token_drift_percent: DEFAULT_TOKEN_DRIFT_PERCENT,
            },
            null,
            2,
          ),
        );
      } else {
        for (const d of u.days)
          io.out(
            `${d.day}  ${d.tokens} tokens  about $${d.costUsd.toFixed(2)}`,
          );
        io.out(
          `total  ${u.total.tokens} tokens  about $${u.total.costUsd.toFixed(2)}`,
        );
      }
      return 0;
    }
    const f = parse(args, ["date", "repo", "all"]);
    if (f.has("all")) {
      // One line for each registered spacedock, in the registry's order; nothing is sent.
      if (f.has("repo")) throw new Error("give --repo or --all, not both");
      const date = checkDay(f.get("date"));
      const all: (DailyReport & { name: string })[] = [];
      const lines: string[] = [];
      for (const s of listSpacedocks({ home })) {
        if (!s.exists) {
          lines.push(`${s.name}: skipped (its folder is missing)`);
          continue;
        }
        const r = buildDailyReport({ date, repo: s.path, home });
        all.push({ name: s.name, ...r });
        lines.push(
          `${s.name}: ${r.tasks.total} tasks, ${r.tasks.done.length} reported done, ${r.tasks.reported.length} reported on, ${r.events.total} events, ${r.decisions.open.length} decisions open, ${r.usage.total.tokens} tokens`,
        );
      }
      if (f.has("json")) io.out(JSON.stringify(all, null, 2));
      else if (lines.length === 0) io.out("no spacedocks registered");
      else for (const l of lines) io.out(l);
      return 0;
    }
    const r = buildDailyReport({
      date: checkDay(f.get("date")),
      repo: f.get("repo") as string | undefined,
      home,
    });
    if (f.has("json")) io.out(JSON.stringify(r, null, 2));
    else for (const l of formatDaily(r)) io.out(l);
    return 0;
  } catch (e) {
    const usage =
      cmd === "daily"
        ? DAILY_USAGE
        : cmd === "usage"
          ? USAGE_USAGE
          : cmd === "order"
            ? ORDER_USAGE
            : STATS_USAGE;
    const label = cmd === "daily" || cmd === "order" ? `report ${cmd}` : cmd;
    io.err(`fleetctl ${label}: ${(e as Error).message}`);
    io.err(usage);
    return 1;
  }
}
