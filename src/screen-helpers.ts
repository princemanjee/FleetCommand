// Helpers the fleet-view screens call through `fleetctl screen ...`, so the mod needs no
// platform-specific script (plan task 77). Standard library only; paths from the path module.
//
//   screen activity <request.json> <response.txt>
//       Incremental reader of Claude Code and Codex session logs for the Activity screen. It lists
//       the logs of every project and writes only the bytes appended since the offsets the screen
//       sent. Request: { cap, full, days, projects: [{slug, dir}], known: [{p, off, prov, slug}],
//       seen: [path] }. Response: text, one header line per item, then the raw JSON lines:
//         @@HVD {"slug","dir"}   a Claude folder matched to a project
//         @@HVA {"p","prov","slug","off","next","size","mt","reset"}  followed by the new lines
//         @@HVC {"p","cwd"}      a Codex rollout not seen before and its working folder
//         @@HVU {"dir"}          a Claude folder of a herdr project that is not listed
//         @@HVE {"more"}         end; more = some logs still have unread bytes
//   screen events [--root <path>] [--limit N] [--older-days D]
//       Prints the last N (default 2000) ledger records of the spacedock at root (default `.`) as a
//       JSON array, so another fleet's screens read them through `--fleet`. With --older-days D the
//       records before those N come first, cut down (bug B19): a message or approval record whole, however
//       old, and every other record of the last D days as { ts, kind, brief: true }, so the other machine
//       counts the same mail and the same events a day as this machine does from the whole ledger.
//   screen write-tree <bundle.json> <root>
//       Writes the files of a JSON object {relative/path: text} under root (UTF-8, no BOM).
//   screen live-save <fleet home>/live-last.<id>.tmp
//       Renames the window's newly written live values over <fleet home>/live/last.json (task P26.SS3.SH1.T1); with a
//       page's cache name after it, over <fleet home>/live/pages/<page>/last.json (task P30.SS1.SH1.T13).
//   screen agent-here <terminal>
//       { here: true } or { here: false, why }: whether an agent runs in that terminal of this machine and can take a
//       line (src/agent-here.ts, task P30.SS1.SH1.T96).
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { askAgentHere } from "./agent-here.ts";
import { runEditorCommand } from "./editor-choice.ts";
import {
  findEditor,
  localHost,
  noEditorMessage,
  sshHost,
} from "./editor-find.ts";
import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { isReservedWindowsName, type Platform, stripBom } from "./paths.ts";
import { claudeLogDir, codexLogDir } from "./session-logs.ts";

interface Known {
  p: string;
  off: number;
  prov: string;
  slug: string;
}
interface Request {
  cap: number;
  full?: boolean;
  days?: number;
  projects?: { slug: string; dir: string }[];
  known?: Known[];
  seen?: string[];
}

export interface ActivityOptions {
  home?: string;
  claudeDir?: string;
  codexDir?: string;
  now?: number;
}

function listJsonl(dir: string, accept: (name: string) => boolean): string[] {
  const out: string[] = [];
  const visit = (d: string): void => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = resolve(d, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.isFile() && accept(e.name)) out.push(p);
    }
  };
  visit(dir);
  return out;
}

const folderKey = (p: string): string =>
  resolve(p)
    .replace(/[\\/]+$/, "")
    .replace(/[^a-zA-Z0-9]/g, "-")
    .toLowerCase();

/** Build the response text for a request (pure apart from reading the logs). */
export function readActivity(req: Request, o: ActivityOptions = {}): string {
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now();
  const cap = Number(req.cap) || 0;
  let budget = cap;
  let more = false;
  const out: string[] = [];
  const known = new Map<string, Known>();
  for (const k of req.known ?? []) if (k?.p) known.set(String(k.p), k);
  const seen = new Set((req.seen ?? []).map(String));
  const done = new Set<string>();

  // Reads from off up to the last complete line, within the budget.
  const readChunk = (
    path: string,
    off: number,
    size: number,
  ): { text: string; next: number } => {
    const fd = openSync(path, "r");
    try {
      const want = Math.min(size - off, budget);
      if (want <= 0) return { text: "", next: off };
      const buf = Buffer.alloc(want);
      let n = 0;
      while (n < want) {
        const k = readSync(fd, buf, n, want - n, off + n);
        if (k <= 0) break;
        n += k;
      }
      if (n <= 0) return { text: "", next: off };
      const last = buf.subarray(0, n).lastIndexOf(10);
      if (last < 0) {
        // Still being written, or the budget is used up.
        if (off + n >= size || want < cap) return { text: "", next: off };
        // One line longer than the whole budget (a huge tool output): skip it.
        let pos = off + n;
        const one = Buffer.alloc(65536);
        for (;;) {
          const k = readSync(fd, one, 0, one.length, pos);
          if (k <= 0) return { text: "", next: off };
          const i = one.subarray(0, k).indexOf(10);
          if (i >= 0) return { text: "", next: pos + i + 1 };
          pos += k;
        }
      }
      budget -= last + 1;
      return {
        text: buf.toString("utf8", 0, last + 1),
        next: off + last + 1,
      };
    } finally {
      closeSync(fd);
    }
  };

  const processFile = (path: string, prov: string, slug: string): void => {
    if (done.has(path)) return;
    done.add(path);
    let st: import("node:fs").Stats;
    try {
      st = statSync(path);
    } catch {
      return;
    }
    const size = st.size;
    const k = known.get(path);
    let off = k ? Number(k.off) || 0 : 0;
    let reset = 0;
    if (size < off) {
      off = 0;
      reset = 1;
    }
    if (k && size === off) return;
    if (budget <= 0) {
      more = true;
      return;
    }
    const res = readChunk(path, off, size);
    if (res.next < size) more = true;
    out.push(
      `@@HVA ${JSON.stringify({ p: path, prov, slug, off, next: res.next, size, mt: Math.trunc(st.mtimeMs), reset })}\n`,
    );
    if (res.text) out.push(res.text);
  };

  // Claude Code: <home>/.claude/projects/<project folder, non-alphanumerics as '-'>
  const cands = (req.projects ?? [])
    .filter((p) => p?.dir)
    .map((p) => ({ slug: String(p.slug), esc: folderKey(String(p.dir)) }));
  const croot = o.claudeDir ?? claudeLogDir({ home });
  if (cands.length) {
    let dirs: import("node:fs").Dirent[] = [];
    try {
      dirs = readdirSync(croot, { withFileTypes: true }).filter((d) =>
        d.isDirectory(),
      );
    } catch {}
    for (const d of dirs) {
      const n = d.name.toLowerCase();
      let best: { slug: string; esc: string } | undefined;
      for (const c of cands)
        if (
          (n === c.esc || n.startsWith(`${c.esc}-`)) &&
          (!best || c.esc.length > best.esc.length)
        )
          best = c;
      if (!best) {
        if (n.includes("-herdr-projects-"))
          out.push(`@@HVU ${JSON.stringify({ dir: d.name })}\n`);
        continue;
      }
      const full = resolve(croot, d.name);
      out.push(`@@HVD ${JSON.stringify({ slug: best.slug, dir: full })}\n`);
      for (const f of listJsonl(full, (x) => x.endsWith(".jsonl")))
        processFile(f, "claude", best.slug);
    }
  }

  // Codex: <codex home>/sessions/YYYY/MM/DD/rollout-*.jsonl
  const xroot =
    o.codexDir ??
    (process.env.CODEX_HOME
      ? resolve(process.env.CODEX_HOME, "sessions")
      : codexLogDir({ home }));
  let list: string[] = [];
  const isRollout = (x: string) =>
    x.startsWith("rollout-") && x.endsWith(".jsonl");
  if (req.full) {
    const since = now - (Number(req.days) || 400) * 86400000;
    list = listJsonl(xroot, isRollout).filter((f) => {
      try {
        return statSync(f).mtimeMs > since;
      } catch {
        return false;
      }
    });
  } else {
    const pad = (n: number) => String(n).padStart(2, "0");
    for (const i of [-1, 0, 1]) {
      const d = new Date(now + i * 86400000);
      const dd = resolve(
        xroot,
        String(d.getFullYear()),
        pad(d.getMonth() + 1),
        pad(d.getDate()),
      );
      list.push(...listJsonl(dd, isRollout));
    }
  }
  for (const k of known.values())
    if (k.prov === "codex") processFile(String(k.p), "codex", String(k.slug));
  for (const p of list) {
    if (known.has(p) || seen.has(p)) continue;
    let first = "";
    try {
      const fd = openSync(p, "r");
      try {
        const buf = Buffer.alloc(65536);
        const n = readSync(fd, buf, 0, buf.length, 0);
        first = buf.toString("utf8", 0, n).split("\n")[0] ?? "";
      } finally {
        closeSync(fd);
      }
    } catch {
      continue;
    }
    if (!first) continue; // still empty: look again next time
    const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(first);
    let cwd = "";
    if (m?.[1] !== undefined) {
      try {
        cwd = JSON.parse(`"${m[1]}"`) as string;
      } catch {
        cwd = m[1];
      }
    }
    out.push(`@@HVC ${JSON.stringify({ p, cwd })}\n`);
  }
  out.push(`@@HVE ${JSON.stringify({ more })}\n`);
  return out.join("");
}

/** The record kinds the Mailbox reads: what was said to someone, an approval asked for and its answer. */
export const MAIL_KINDS = new Set([
  "message.say",
  "approval.ask",
  "approval.decide",
]);

/**
 * The records `screen events` prints: the last `limit`, and with `olderDays` the records before
 * them, cut down (bug B19). A machine reads its own ledger whole and another machine's through
 * this command; with the last 300 records only, a message older than those needed the Fleet
 * Admiral on its own machine and not on the other, and the other machine's Activity chart
 * counted 300 of 927 events. Before the last `limit`: a mail record whole (MAIL_KINDS), and any
 * other record of the last `olderDays` days as `{ ts, kind, brief: true }`.
 */
export function eventsForScreen(
  records: LedgerRecord[],
  limit: number,
  olderDays = 0,
  now: number = Date.now(),
): unknown[] {
  if (limit <= 0) return [];
  const tail = records.slice(-limit);
  if (olderDays <= 0 || records.length <= limit) return tail;
  const since = now - olderDays * 86400000;
  const older: unknown[] = [];
  for (const r of records.slice(0, records.length - limit)) {
    if (MAIL_KINDS.has(r.kind)) older.push(r);
    else if (new Date(r.ts).getTime() >= since)
      older.push({ ts: r.ts, kind: r.kind, brief: true });
  }
  return [...older, ...tail];
}

/** Write {relative/path: text} under root; a path that leaves root is refused. */
export function writeTree(
  bundle: Record<string, string>,
  root: string,
  platform: Platform = process.platform as Platform,
): number {
  const base = resolve(root);
  let n = 0;
  for (const [rel, text] of Object.entries(bundle)) {
    if (rel.split("/").some((seg) => isReservedWindowsName(seg, platform)))
      throw new Error(`name Windows cannot hold: ${rel}`);
    const target = resolve(base, ...rel.split("/"));
    const back = relative(base, target);
    if (back === "" || back.startsWith(`..${sep}`) || back === "..")
      throw new Error(`path leaves the folder: ${rel}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, String(text), "utf8");
    n++;
  }
  return n;
}

/** The window's saved live values (task P26.SS3.SH1.T1). */
export const LIVE_LAST = join("live", "last.json");
const LIVE_TMP = /^live-last\.[A-Za-z0-9_-]+\.tmp$/;
const LIVE_PART_TMP = /^live-last\.[A-Za-z0-9_-]+(\.\d+)?\.tmp$/;
/** One page's cache (mods/fleet-view/pagereads.js cacheName): `live/pages/<page>/`. */
const LIVE_PAGE = /^[A-Za-z0-9_-]{1,120}$/;
const LIVE_PART = /^part\.[A-Za-z0-9_-]+\.\d+\.json$/;

/** Errors Windows gives for a rename over a file another process has open at that moment. */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
export const RENAME_TRIES_MS = 2000;

/**
 * Rename `from` over `to`. On Windows a reader holding `to` open makes the rename fail (EPERM, EBUSY or EACCES) for as
 * long as it reads; this tries again every few milliseconds for up to two seconds, then gives up with the error.
 */
export function renameOver(
  from: string,
  to: string,
  rename: (a: string, b: string) => void = renameSync,
  limitMs = RENAME_TRIES_MS,
): void {
  const until = Date.now() + limitMs;
  let wait = 1;
  for (;;) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (!BUSY.has(code) || Date.now() >= until) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
      wait = Math.min(wait * 2, 50);
    }
  }
}

/**
 * `screen live-save <tmp>`: FleetView wrote its live values to `<fleet home>/live-last.<id>.tmp`; move that file over
 * `<fleet home>/live/last.json` in one rename, so a reader sees the old file or the new one, never half of either.
 * Only such a file in the fleet home is taken. Leftovers of saves that never finished (older than a minute) go.
 */
export function liveSave(
  tmp: string,
  fleetHome: string,
  now = Date.now(),
  page?: string,
): void {
  if (page !== undefined && !LIVE_PAGE.test(page))
    throw new Error(`live-save: "${page}" is not a page's cache name`);
  const home = resolve(fleetHome);
  const from = resolve(tmp);
  if (dirname(from) !== home || !LIVE_TMP.test(basename(from)))
    throw new Error(
      "live-save takes only a live-last.<id>.tmp file in the fleet home",
    );
  const live =
    page === undefined ? join(home, "live") : join(home, "live", "pages", page);
  mkdirSync(live, { recursive: true });
  // A long copy is an index of parts (task P10.SS1.SH1.T231): the parts go in first, so the index never names one
  // that is not there.
  let id: string | undefined;
  try {
    const head = readFileSync(from, "utf8");
    if (head.startsWith('{"liveParts":')) {
      const index = JSON.parse(head) as { liveParts: number; id: string };
      id = index.id;
      if (basename(from) !== `live-last.${id}.tmp`)
        throw new Error("the index names another save's parts");
      for (let n = 0; n < index.liveParts; n++)
        renameOver(
          join(home, `live-last.${id}.${n}.tmp`),
          join(live, `part.${id}.${n}.json`),
        );
    }
    renameOver(from, join(live, "last.json"));
  } catch (e) {
    rmSync(from, { force: true });
    throw e;
  }
  // Parts of earlier saves, and new files of saves that never finished, go once they are a minute old.
  const stale = (dir: string, old: (f: string) => boolean) => {
    for (const f of readdirSync(dir)) {
      if (!old(f)) continue;
      try {
        if (now - statSync(join(dir, f)).mtimeMs > 60_000)
          rmSync(join(dir, f), { force: true });
      } catch {
        /* another save took it */
      }
    }
  };
  stale(home, (f) => LIVE_PART_TMP.test(f));
  stale(live, (f) => LIVE_PART.test(f) && !f.startsWith(`part.${id}.`));
}

/** `screen find-editor [--ssh <login>] [--setting <cmd>]`: prints the EditorReport as JSON. */
async function runFindEditor(
  args: string[],
  out: (line: string) => void,
): Promise<number> {
  let ssh: string | undefined;
  let setting: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (args[i] === "--ssh" && v !== undefined) ssh = v;
    else if (args[i] === "--setting" && v !== undefined) setting = v;
    else throw new Error(`unexpected argument: ${args[i]}`);
  }
  setting ??= readFleetSettings(getFleetHome())?.editor;
  const report = await findEditor(ssh ? sshHost(ssh) : localHost(), setting);
  out(
    JSON.stringify({
      ...report,
      message: report.found ? null : noEditorMessage(report),
    }),
  );
  return 0;
}

export function runScreenCommand(
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): number | Promise<number> {
  if (args[0] === "sleep" && args.length === 2) {
    const ms = Number(args[1]);
    if (!Number.isFinite(ms) || ms < 0 || ms > 600000) {
      err("fleetctl screen sleep: milliseconds from 0 to 600000");
      return 1;
    }
    return new Promise((done) => setTimeout(() => done(0), ms));
  }
  try {
    if (args[0] === "editor")
      return runEditorCommand(args.slice(1), { out, err });
    if (args[0] === "find-editor")
      return runFindEditor(args.slice(1), out).catch((e) => {
        err(`fleetctl screen: ${(e as Error).message}`);
        return 1;
      });
    if (args[0] === "events") {
      let root = ".";
      let limit = 2000;
      let olderDays = 0;
      for (let i = 1; i < args.length; i += 2) {
        const v = args[i + 1];
        if (args[i] === "--json") {
          i--; // a flag with no value; the output is always JSON
        } else if (args[i] === "--root" && v !== undefined) root = v;
        else if (args[i] === "--limit" && v !== undefined)
          limit = Math.max(0, Math.floor(Number(v)) || 0);
        else if (args[i] === "--older-days" && v !== undefined)
          olderDays = Math.max(0, Math.floor(Number(v)) || 0);
        else throw new Error(`unexpected argument: ${args[i]}`);
      }
      const { records } = readLedger(ledgerPath(resolve(root)));
      out(JSON.stringify(eventsForScreen(records, limit, olderDays)));
      return 0;
    }
    if (args[0] === "activity" && args.length === 3) {
      const req = JSON.parse(
        stripBom(readFileSync(args[1] as string, "utf8")),
      ) as Request;
      writeFileSync(args[2] as string, readActivity(req), "utf8");
      return 0;
    }
    if (args[0] === "live-save" && (args.length === 2 || args.length === 3)) {
      liveSave(args[1] as string, getFleetHome(), Date.now(), args[2]);
      return 0;
    }
    // Asked before the owner's words are typed into a First Mate's terminal (task P30.SS1.SH1.T96).
    if (args[0] === "agent-here" && args[1] !== undefined)
      return askAgentHere(args[1]).then(
        (r) => {
          out(JSON.stringify(r));
          return 0;
        },
        (e) => {
          err(`fleetctl screen agent-here: ${(e as Error).message}`);
          return 1;
        },
      );
    if (args[0] === "write-tree" && args.length === 3) {
      const bundle = JSON.parse(
        stripBom(readFileSync(args[1] as string, "utf8")),
      ) as Record<string, string>;
      out(String(writeTree(bundle, args[2] as string)));
      return 0;
    }
  } catch (e) {
    err(`fleetctl screen: ${(e as Error).message}`);
    return 1;
  }
  err(
    "Usage: fleetctl screen activity <request.json> <response.txt> | screen write-tree <bundle.json> <root> | screen events [--root <path>] [--limit N] [--older-days D] | screen find-editor [--ssh <login>] [--setting <cmd>] | screen editor list|set|reset|open <machine> … | screen sleep <ms> | screen live-save <tmp> | screen agent-here <terminal>",
  );
  return 1;
}
