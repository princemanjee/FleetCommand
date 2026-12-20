// `fleetctl lesson add|list|rm|approve|recall|queue|flush|config` (plan task P15.SS3.SH1.T1).
import {
  flushHindsightQueue,
  HindsightError,
  HindsightRefused,
  HindsightUnreachable,
  readHindsightConfig,
  readHindsightQueue,
  setHindsightConfig,
} from "./hindsight.ts";
import { LedgerError } from "./ledger.ts";
import {
  addLesson,
  approveProposedLesson,
  fetchHindsightLessons,
  type Lesson,
  LessonError,
  type LessonScope,
  type LessonStoreOptions,
  listLocalLessons,
  loadActiveLessons,
  removeLesson,
} from "./lessons.ts";
import type { Platform } from "./paths.ts";
import { findSpacedockRoot, PlanError } from "./plan-store.ts";

export const LESSON_USAGE = [
  "Usage: fleetctl lesson add <words> [--scope fleet|project|task] [--target <target>] [--meaning <text>] [--source <src>] [--id <id>] [--root <path>] [--json]",
  "       fleetctl lesson list [--scope fleet|project|task] [--target <target>] [--proposed | --all] [--local] [--no-library] [--library <path>] [--root <path>] [--json]",
  "       fleetctl lesson rm <id> [--reason <why>] [--root <path>] [--json]",
  "       fleetctl lesson approve <id> [--scope fleet|project|task] [--target <target>] [--meaning <text>] [--root <path>] [--json]",
  "       fleetctl lesson recall <query> [--json]",
  "       fleetctl lesson scan [--days <n>] [--dry-run] [--root <path>] [--json]",
  "       fleetctl lesson queue [--json]",
  "       fleetctl lesson flush [--json]",
  "       fleetctl lesson config [show | set [--sector <name>] [--address <url>] [--bank <id>] [--token-secret <name>]] [--json]",
];

export interface LessonCommandOptions extends LessonStoreOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  /** Test seam for `lesson scan`: the model call. */
  scanAsk?: (system: string, user: string) => Promise<string>;
}

interface ParsedArgs {
  flags: Map<string, string>;
  bools: Set<string>;
  pos: string[];
}

function parseArgs(
  args: string[],
  valueFlags: readonly string[],
  boolFlags: readonly string[],
): ParsedArgs {
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (boolFlags.includes(a)) {
      bools.add(a);
      continue;
    }
    const eq = a.indexOf("=");
    const key = eq === -1 ? a : a.slice(0, eq);
    if (valueFlags.includes(key)) {
      const val = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (val === undefined || (eq === -1 && val.startsWith("--")))
        throw new LessonError(`${key} needs a value`);
      flags.set(key, val);
      continue;
    }
    if (a.startsWith("--")) throw new LessonError(`unknown option ${a}`);
    pos.push(a);
  }
  return { flags, bools, pos };
}

function resolveOptionalRoot(
  rootFlag: string | undefined,
  o: LessonCommandOptions,
): string | undefined {
  const platform = o.platform ?? (process.platform as Platform);
  if (rootFlag !== undefined) {
    try {
      return findSpacedockRoot(rootFlag, { platform, home: o.home });
    } catch (e) {
      if (e instanceof PlanError) throw new LessonError(e.message);
      throw e;
    }
  }
  if (o.root !== undefined) return o.root;
  try {
    return findSpacedockRoot(o.cwd ?? ".", { platform, home: o.home });
  } catch {
    return undefined;
  }
}

function formatLessonLine(l: Lesson, tag?: string): string {
  const prefix = tag ? `[${tag}] ` : "";
  const extra = l.meaning !== l.words ? ` (words: ${l.words})` : "";
  return `${prefix}${l.id}  [${l.scope}/${l.target}]  ${l.meaning}${extra}  (source: ${l.source})`;
}

/** Run `fleetctl lesson ...`; returns the exit code. */
export async function runLessonCommand(
  args: string[],
  o: LessonCommandOptions,
): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === undefined || sub === "--help" || sub === "-h" || sub === "help") {
    for (const l of LESSON_USAGE) o.out(l);
    return 0;
  }
  try {
    if (sub === "add") {
      const p = parseArgs(
        rest,
        [
          "--scope",
          "--target",
          "--words",
          "--meaning",
          "--source",
          "--id",
          "--root",
          "--bank",
          "--sector",
          "--hindsight-url",
        ],
        ["--json", "--no-hindsight", "--no-mempalace"],
      );
      const words = p.flags.get("--words") ?? p.pos.join(" ").trim();
      if (words === "") {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const root = resolveOptionalRoot(p.flags.get("--root"), o);
      const scope = (p.flags.get("--scope") ?? "fleet") as LessonScope;
      const storeOpts: LessonStoreOptions = {
        ...o,
        root,
        ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
        ...(p.flags.has("--sector") ? { sector: p.flags.get("--sector") } : {}),
        ...(p.flags.has("--hindsight-url")
          ? { baseUrl: p.flags.get("--hindsight-url") }
          : {}),
        ...(p.bools.has("--no-hindsight") ? { syncHindsight: false } : {}),
        ...(p.bools.has("--no-mempalace") ? { syncMemPalace: false } : {}),
      };
      const res = await addLesson(
        {
          id: p.flags.get("--id"),
          scope,
          target: p.flags.get("--target"),
          words,
          meaning: p.flags.get("--meaning"),
          source: p.flags.get("--source"),
        },
        storeOpts,
      );
      if (p.bools.has("--json")) {
        o.out(JSON.stringify(res, null, 2));
      } else {
        const parts = [
          `added lesson ${res.lesson.id} [${res.lesson.scope}/${res.lesson.target}]`,
        ];
        if (res.hindsight.status === "retained")
          parts.push("hindsight: retained");
        else if (res.hindsight.status === "queued")
          parts.push(
            `hindsight: queued (${res.hindsight.waiting ?? 1} waiting)`,
          );
        if (res.mempalace.status === "filed") parts.push("mempalace: filed");
        else if (res.mempalace.status === "queued")
          parts.push(
            `mempalace: queued (${res.mempalace.waiting ?? 1} waiting)`,
          );
        o.out(parts.join("; "));
      }
      return 0;
    }

    if (sub === "list" || sub === "ls") {
      const p = parseArgs(
        rest,
        [
          "--scope",
          "--target",
          "--root",
          "--bank",
          "--hindsight-url",
          "--library",
        ],
        ["--json", "--proposed", "--all", "--local", "--no-library"],
      );
      if (p.pos.length > 0) {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const root = resolveOptionalRoot(p.flags.get("--root"), o);
      const scope = p.flags.get("--scope") as LessonScope | undefined;
      const target = p.flags.get("--target");
      const storeOpts: LessonStoreOptions = {
        ...o,
        root,
        ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
        ...(p.flags.has("--hindsight-url")
          ? { baseUrl: p.flags.get("--hindsight-url") }
          : {}),
      };
      const onlyProposed = p.bools.has("--proposed");
      const includeAll = p.bools.has("--all");
      const localOnly = p.bools.has("--local");
      const local = listLocalLessons({
        ...storeOpts,
        scope,
        target,
        allSpacedocks: p.flags.get("--root") === undefined,
      });
      if (onlyProposed) {
        if (p.bools.has("--json")) {
          o.out(JSON.stringify({ proposed: local.proposed }, null, 2));
        } else if (local.proposed.length === 0) {
          o.out("no proposed lessons");
        } else {
          for (const l of local.proposed)
            o.out(formatLessonLine(l, "proposed"));
        }
        return 0;
      }
      const activeRes: {
        lessons: Lesson[];
        hindsightReachable: boolean;
        libraryExpected?: boolean;
        libraryReachable?: boolean;
        libraryRoot?: string;
        libraryError?: string;
      } = localOnly
        ? {
            lessons: local.active,
            hindsightReachable: false,
          }
        : await loadActiveLessons({
            ...storeOpts,
            scope,
            target,
            allSpacedocks: p.flags.get("--root") === undefined,
            includeLibrary: !p.bools.has("--no-library"),
            ...(p.flags.has("--library")
              ? { library: { libraryRoot: p.flags.get("--library") } }
              : {}),
          });
      const library =
        activeRes.libraryExpected === true
          ? {
              reachable: activeRes.libraryReachable === true,
              ...(activeRes.libraryRoot === undefined
                ? {}
                : { root: activeRes.libraryRoot }),
              ...(activeRes.libraryError === undefined
                ? {}
                : { error: activeRes.libraryError }),
            }
          : undefined;
      if (p.bools.has("--json")) {
        o.out(
          JSON.stringify(
            includeAll
              ? {
                  lessons: activeRes.lessons,
                  proposed: local.proposed,
                  hindsight_reachable: activeRes.hindsightReachable,
                  ...(library === undefined ? {} : { library }),
                }
              : {
                  lessons: activeRes.lessons,
                  hindsight_reachable: activeRes.hindsightReachable,
                  ...(library === undefined ? {} : { library }),
                },
            null,
            2,
          ),
        );
      } else {
        const shown =
          activeRes.lessons.length + (includeAll ? local.proposed.length : 0);
        if (shown === 0) {
          o.out("no lessons");
        } else {
          for (const l of activeRes.lessons) o.out(formatLessonLine(l));
          if (includeAll) {
            for (const l of local.proposed)
              o.out(formatLessonLine(l, "proposed"));
          }
        }
        if (library !== undefined && !library.reachable)
          o.out(
            `note: the PRM library was not read (${library.error ?? "no library folder found; set FLEETCTL_PRM_LIBRARY or give --library <path>"})`,
          );
      }
      return 0;
    }

    if (sub === "rm" || sub === "remove") {
      const p = parseArgs(
        rest,
        ["--reason", "--root", "--bank", "--hindsight-url"],
        ["--json", "--no-hindsight"],
      );
      if (p.pos.length !== 1) {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const root = resolveOptionalRoot(p.flags.get("--root"), o);
      const res = await removeLesson(p.pos[0] as string, {
        ...o,
        root,
        reason: p.flags.get("--reason"),
        ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
        ...(p.flags.has("--hindsight-url")
          ? { baseUrl: p.flags.get("--hindsight-url") }
          : {}),
        ...(p.bools.has("--no-hindsight") ? { syncHindsight: false } : {}),
      });
      if (p.bools.has("--json")) {
        o.out(JSON.stringify(res, null, 2));
      } else {
        const note =
          res.hindsight.status === "deleted"
            ? "; hindsight: deleted"
            : res.hindsight.status === "queued"
              ? `; hindsight: queued (${res.hindsight.waiting ?? 1} waiting)`
              : "";
        o.out(`removed lesson ${res.id}${note}`);
      }
      return 0;
    }

    if (sub === "approve") {
      const p = parseArgs(
        rest,
        [
          "--scope",
          "--target",
          "--meaning",
          "--root",
          "--bank",
          "--hindsight-url",
        ],
        ["--json", "--no-hindsight", "--no-mempalace"],
      );
      if (p.pos.length !== 1) {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const root = resolveOptionalRoot(p.flags.get("--root"), o);
      const res = await approveProposedLesson(p.pos[0] as string, {
        ...o,
        root,
        scope: p.flags.get("--scope") as LessonScope | undefined,
        target: p.flags.get("--target"),
        meaning: p.flags.get("--meaning"),
        ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
        ...(p.flags.has("--hindsight-url")
          ? { baseUrl: p.flags.get("--hindsight-url") }
          : {}),
        ...(p.bools.has("--no-hindsight") ? { syncHindsight: false } : {}),
        ...(p.bools.has("--no-mempalace") ? { syncMemPalace: false } : {}),
      });
      if (p.bools.has("--json")) o.out(JSON.stringify(res, null, 2));
      else
        o.out(
          `approved lesson ${res.lesson.id} [${res.lesson.scope}/${res.lesson.target}]`,
        );
      return 0;
    }

    if (sub === "recall") {
      const p = parseArgs(rest, ["--bank", "--hindsight-url"], ["--json"]);
      const query = p.pos.join(" ").trim();
      if (query === "") {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const res = await fetchHindsightLessons({
        ...o,
        query,
        ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
        ...(p.flags.has("--hindsight-url")
          ? { baseUrl: p.flags.get("--hindsight-url") }
          : {}),
      });
      if (p.bools.has("--json")) {
        o.out(JSON.stringify(res, null, 2));
      } else if (!res.reachable) {
        o.err(
          `fleetctl lesson recall: Hindsight unreachable${res.error ? ` (${res.error})` : ""}`,
        );
        return 1;
      } else if (res.lessons.length === 0) {
        o.out("no matching lessons");
      } else {
        for (const l of res.lessons) o.out(formatLessonLine(l));
      }
      return 0;
    }

    if (sub === "scan") {
      const p = parseArgs(rest, ["--days", "--root"], ["--json", "--dry-run"]);
      if (p.pos.length > 0) {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const days = p.flags.has("--days")
        ? Number(p.flags.get("--days"))
        : undefined;
      if (days !== undefined && !(Number.isInteger(days) && days > 0))
        throw new LessonError("--days needs a whole number of days above 0");
      const root = resolveOptionalRoot(p.flags.get("--root"), o);
      if (root === undefined)
        throw new LessonError(
          "lesson scan reads a project's ledger: run it in a commissioned repository or give --root",
        );
      const { runLessonScan } = await import("./lesson-scan.ts");
      const res = await runLessonScan(root, {
        ...o,
        root,
        ...(days === undefined ? {} : { days }),
        ...(o.scanAsk === undefined ? {} : { ask: o.scanAsk }),
        dryRun: p.bools.has("--dry-run"),
      });
      if (p.bools.has("--json")) {
        o.out(JSON.stringify(res, null, 2));
        return 0;
      }
      for (const id of res.settled) o.out(`saved the lessons chosen in ${id}`);
      if (res.outcome === "open") {
        o.out(
          `a lesson scan decision is already open: ${res.id}; answer it on the Decisions page first`,
        );
        return 0;
      }
      if (res.outcome === "none" && res.proposals.length === 0) {
        o.out(
          res.dropped.length > 0
            ? `nothing new to propose (${res.dropped.length} dropped)`
            : "nothing new to propose",
        );
        for (const d of res.dropped) o.out(`  dropped: ${d.words} (${d.why})`);
        return 0;
      }
      o.out(
        res.outcome === "held"
          ? `held ${res.id}: ${res.proposals.length} proposed lessons on the Decisions page`
          : `${res.proposals.length} proposed lessons (dry run; nothing held)`,
      );
      for (const [i, l] of res.proposals.entries())
        o.out(
          `  ${i + 1}. ${l.recommended ? "* " : ""}[${l.scope}/${l.target}] ${l.words}`,
        );
      for (const d of res.dropped) o.out(`  dropped: ${d.words} (${d.why})`);
      return 0;
    }

    if (sub === "queue") {
      const p = parseArgs(rest, [], ["--json"]);
      if (p.pos.length > 0) {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const q = readHindsightQueue(o);
      if (p.bools.has("--json")) {
        o.out(JSON.stringify({ waiting: q.length, entries: q }, null, 2));
      } else {
        o.out(`${q.length} waiting`);
        for (const e of q) {
          const target =
            e.op === "retain" ? (e.item.document_id ?? e.id) : e.document_id;
          o.out(`${e.ts}  ${e.op}  ${e.bank}/${target}`);
        }
      }
      return 0;
    }

    if (sub === "flush") {
      const p = parseArgs(rest, ["--bank", "--hindsight-url"], ["--json"]);
      if (p.pos.length > 0) {
        for (const l of LESSON_USAGE) o.err(l);
        return 1;
      }
      const r = await flushHindsightQueue({
        ...o,
        ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
        ...(p.flags.has("--hindsight-url")
          ? { baseUrl: p.flags.get("--hindsight-url") }
          : {}),
      });
      if (p.bools.has("--json")) {
        o.out(JSON.stringify(r, null, 2));
      } else {
        o.out(
          `sent ${r.sent.length}, rejected ${r.rejected.length}, ${r.waiting} waiting${r.stopped ? ` (${r.stopped})` : ""}`,
        );
      }
      return 0;
    }

    if (sub === "config") {
      const verb =
        rest[0] === undefined || rest[0].startsWith("--") ? "show" : rest[0];
      const tail = verb === rest[0] ? rest.slice(1) : rest;
      if (verb === "show") {
        const p = parseArgs(tail, [], ["--json"]);
        const cfg = readHindsightConfig(o);
        if (p.bools.has("--json")) o.out(JSON.stringify(cfg, null, 2));
        else
          o.out(
            `hindsight: sector ${cfg.sector}, address ${cfg.address}, bank ${cfg.bank}${cfg.token_secret ? `, token secret ${cfg.token_secret}` : ""}`,
          );
        return 0;
      }
      if (verb === "set") {
        const p = parseArgs(
          tail,
          ["--sector", "--address", "--bank", "--token-secret"],
          ["--json"],
        );
        const cfg = setHindsightConfig(
          {
            ...(p.flags.has("--sector")
              ? { sector: p.flags.get("--sector") }
              : {}),
            ...(p.flags.has("--address")
              ? { address: p.flags.get("--address") }
              : {}),
            ...(p.flags.has("--bank") ? { bank: p.flags.get("--bank") } : {}),
            ...(p.flags.has("--token-secret")
              ? { token_secret: p.flags.get("--token-secret") }
              : {}),
          },
          o,
        );
        if (p.bools.has("--json")) o.out(JSON.stringify(cfg, null, 2));
        else
          o.out(
            `hindsight configured: sector ${cfg.sector}, address ${cfg.address}, bank ${cfg.bank}`,
          );
        return 0;
      }
      for (const l of LESSON_USAGE) o.err(l);
      return 1;
    }

    for (const l of LESSON_USAGE) o.err(l);
    return 1;
  } catch (e) {
    if (
      e instanceof LessonError ||
      e instanceof HindsightError ||
      e instanceof HindsightUnreachable ||
      e instanceof HindsightRefused ||
      e instanceof LedgerError
    ) {
      o.err(`fleetctl lesson: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
