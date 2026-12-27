// The chat-only file beside the ledger (task P10.SS1.SH1.T176).
//
// The owner, 19 Dec 15:54: "chat window is empty AGAIN.. when are we going to have apermenant fix for this??" The
// PC's ledger is about 2.9 MB; FleetView's readTextFile reads at most 1 MiB, so the chat fell back to `fleetctl
// screen events`, which stalls when the PC is busy. Now every chat record (a message, an approval asked for and its
// answer, a Ship's report or status) is also written to `.fleet/ledger/chat.jsonl`, appended as the ledger is, under
// the same lock, and the window reads that file itself: no fleetctl call is needed to show the chat.
//
// The file always stays under CHAT_LOG_MAX (512 KiB). When an append would take it past CHAT_LOG_TRIM_AT, it is
// written again with only its newest records (CHAT_LOG_KEEP), by a rename. The ledger stays the record: this file is
// a copy of some of its lines, built from the ledger whenever it is missing.
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const CHAT_LOG_FILE = "chat.jsonl";
/** The file is never this big. */
export const CHAT_LOG_MAX = 512 * 1024;
/** An append that would take the file past this keeps only the newest records instead. */
export const CHAT_LOG_TRIM_AT = 448 * 1024;
/** How much a trim keeps (the newest whole records). */
export const CHAT_LOG_KEEP = 256 * 1024;
/** A message longer than this is cut in the chat file (the ledger holds it whole). */
export const CHAT_TEXT_MAX = 32 * 1024;

/** The records the chat and the Mailbox draw (mods/fleet-view/lib.js mapLedgerEvent). */
export const CHAT_KINDS = new Set([
  "message.say",
  "approval.ask",
  "approval.decide",
  "ship.report",
  "ship.status",
]);

/** `<repo>/.fleet/ledger/chat.jsonl` for the ledger file at `ledgerFile`. */
export const chatLogPath = (ledgerFile: string) =>
  join(dirname(ledgerFile), CHAT_LOG_FILE);

const CUT_NOTE = " … (cut here; the whole message is in the ledger)";

/** The chat file's line for a ledger line, or null when the record is no chat record. */
export function chatLine(ledgerLine: string): string | null {
  const raw = ledgerLine.trim();
  if (raw === "") return null;
  let rec: { kind?: unknown; data?: Record<string, unknown> };
  try {
    rec = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!rec || typeof rec.kind !== "string" || !CHAT_KINDS.has(rec.kind))
    return null;
  if (Buffer.byteLength(raw, "utf8") <= CHAT_TEXT_MAX) return `${raw}\n`;
  // A very long record: its long text fields are cut so one record never fills the file.
  const data = { ...(rec.data ?? {}) };
  for (const k of ["text", "prompt", "line"]) {
    const v = data[k];
    if (typeof v === "string" && v.length > CHAT_TEXT_MAX / 2)
      data[k] = `${v.slice(0, CHAT_TEXT_MAX / 2)}${CUT_NOTE}`;
  }
  return `${JSON.stringify({ ...rec, data })}\n`;
}

/** The newest whole lines of `text` that fit in `bytes`. */
export function newestLines(text: string, bytes: number): string {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const keep: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const n = Buffer.byteLength(lines[i] as string, "utf8") + 1;
    if (size + n > bytes) break;
    keep.push(lines[i] as string);
    size += n;
  }
  keep.reverse();
  return keep.length ? `${keep.join("\n")}\n` : "";
}

const MAIN_VOICES = new Set(["ty", "first-mate", "director", "orchestrator"]);
/** A line of the main chat: the owner's, the First Mate's, the Director's or the Orchestrator's, or an approval. */
function isMainLine(line: string): boolean {
  try {
    const r = JSON.parse(line) as { kind?: string; data?: { from?: string } };
    return (
      r.kind?.startsWith("approval.") === true ||
      (r.kind === "message.say" && MAIN_VOICES.has(r.data?.from ?? ""))
    );
  } catch {
    return false;
  }
}

/**
 * The records a trim keeps, in their order: the main chat's newest in at most three quarters of `bytes`, then the newest of
 * the rest in what is left. The Ships' reports pushed 103 of the owner's 135 lines out of the PC's file (26 Dec 2026, task
 * P30.SS1.SH1.T96).
 */
export function chatTail(text: string, bytes: number): string {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const keep = new Set<number>();
  let left = bytes;
  const take = (main: boolean, floor: number) => {
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i] as string;
      if (isMainLine(l) !== main) continue;
      const n = Buffer.byteLength(l, "utf8") + 1;
      if (left - n < floor) return;
      left -= n;
      keep.add(i);
    }
  };
  take(true, Math.floor(bytes / 4));
  take(false, 0);
  const out = lines.filter((_l, i) => keep.has(i));
  return out.length ? `${out.join("\n")}\n` : "";
}

/** The chat file's text built from a whole ledger's text: its chat records, as many as a trim keeps (chatTail). */
export function chatFromLedger(ledgerText: string): string {
  const out: string[] = [];
  for (const l of ledgerText.split("\n")) {
    const c = chatLine(l);
    if (c !== null) out.push(c);
  }
  const all = out.join("");
  return Buffer.byteLength(all, "utf8") <= CHAT_LOG_KEEP
    ? all
    : chatTail(all, CHAT_LOG_KEEP);
}

/** Replace the file whole: by a rename, or (Windows refuses a rename over a file being read) in place. */
function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, file);
  } catch {
    rmSync(tmp, { force: true });
    writeFileSync(file, text, "utf8");
  }
}

function endsOnNewline(file: string, size: number): boolean {
  if (size === 0) return true;
  const fd = openSync(file, "r");
  try {
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

/**
 * Keep the chat file of the ledger at `ledgerFile` up to date after `ledgerLine` was appended to it. Called with the
 * ledger lock held. A missing file is built from the whole ledger (which already holds `ledgerLine`). Never throws:
 * the ledger append is what counts, and a missing chat file is built again next time.
 */
export function noteChat(ledgerFile: string, ledgerLine: string): void {
  try {
    const file = chatLogPath(ledgerFile);
    if (!existsSync(file)) {
      writeWhole(file, chatFromLedger(readFileSync(ledgerFile, "utf8")));
      return;
    }
    const line = chatLine(ledgerLine);
    if (line === null) return;
    const size = statSync(file).size;
    const add = Buffer.byteLength(line, "utf8");
    if (size + add > CHAT_LOG_TRIM_AT) {
      // From the ledger (it holds this line already), so the owner's lines an earlier trim dropped come back.
      writeWhole(file, chatFromLedger(readFileSync(ledgerFile, "utf8")));
      return;
    }
    appendFileSync(
      file,
      endsOnNewline(file, size) ? line : `\n${line}`,
      "utf8",
    );
  } catch {
    // the next append (or the next build) puts it right
  }
}

/** Drop the chat file so the next append builds it from the ledger again (after the ledger was restored). */
export function forgetChat(ledgerFile: string): void {
  rmSync(chatLogPath(ledgerFile), { force: true });
}
