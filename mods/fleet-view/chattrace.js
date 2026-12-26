// Task P4.SS1.SH1.T2: how long a line the Fleet Admiral sends in the team chat takes to show in it. Each send is
// timed from the press (or the palette's chat-say command) to the answer of `fleetctl say` and to the first frame
// whose list holds the line, and the last 100 lines go to <fleet home>/fleet-view-chat-trace.log, so the owner's
// own window can be measured without a debugger. One write at a time, each with every line so far.
import { appHome, readTextFile } from "herdr";
import { fleetHome, writeHerdrFile } from "./lib.js";
import * as fs from "./safefs.js";

const CT = (globalThis.__fvChatTrace ??= { lines: [], sends: [], writing: false, again: false });

function write() {
  if (CT.writing) { CT.again = true; return; }
  CT.writing = true;
  const go = function go() {
    return writeHerdrFile(`${fleetHome()}/fleet-view-chat-trace.log`, `${CT.lines.join("\n")}\n`).catch(() => {})
      .then(() => { if (CT.again) { CT.again = false; return go(); } CT.writing = false; });
  };
  go();
}
export function traceChat(what) {
  CT.lines.push(`${new Date().toISOString()} ${what}`);
  if (CT.lines.length > 100) CT.lines.splice(0, CT.lines.length - 100);
  write();
}
// A send starts: returns its record, which `traceSaid` and `traceShown` complete.
export function traceSend(text, to) {
  const s = { text: String(text), to: String(to ?? "all"), at: Date.now(), shown: null, confirmed: null };
  CT.sends.push(s);
  if (CT.sends.length > 20) CT.sends.shift();
  traceChat(`send to=${s.to} "${s.text.slice(0, 60)}"`);
  return s;
}
export function traceSaid(s, ok) {
  if (s) traceChat(`said ${ok ? "ok" : "FAILED"} +${Date.now() - s.at} ms "${s.text.slice(0, 60)}"`);
}
// The first frame that lists any line after the chat panel starts, once per window (task P10.SS1.SH1.T176): how long
// the owner looked at an empty chat, and where the lines came from ("saved", "chat file" or "conversation"). The last
// 50 starts go to `<app home>/mods/fleet-view/.gen/chat-first.log` (the mod's own folder: a proof window with its own
// app home never writes into the fleet home the owner's window uses).
export function traceChatStart() { CT.start ??= Date.now(); }
const firstLog = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/chat-first.log`;
export function traceFirstLines(list, from) {
  if (CT.start == null || CT.first || !Array.isArray(list) || list.length === 0) return;
  CT.first = Date.now();
  writeFirst(`${new Date(CT.first).toISOString()} first lines n=${list.length} +${CT.first - CT.start} ms after the chat started (${new Date(CT.start).toISOString()}) from ${from}`);
}
// The Mailbox page's first frame with items (task P10.SS1.SH1.T176, the supervisor's message 0001), timed from when
// FleetView's code loaded in this window.
const LOADED = (globalThis.__fvLoadedAt ??= Date.now());
export function traceFirstMailbox(n, from) {
  if (CT.mailboxFirst || !n) return;
  CT.mailboxFirst = Date.now();
  writeFirst(`${new Date(CT.mailboxFirst).toISOString()} first mailbox items n=${n} +${CT.mailboxFirst - LOADED} ms after FleetView loaded (${new Date(LOADED).toISOString()}) from ${from}`);
}
// One write at a time (the chat's and the Mailbox's lines can come in the same moment).
function writeFirst(line, file = firstLog()) {
  CT.firstQ = (CT.firstQ ?? Promise.resolve()).then(async () => {
    const old = (await readTextFile(file).catch(() => null)) ?? ""; // fs reads only inside the home folder
    const keep = `${old}${line}\n`.split("\n").filter(Boolean).slice(-50);
    await fs.mkdir(file.replace(/\/[^/]+$/, ""), { recursive: true }).catch(() => {});
    await fs.writeFile(file, `${keep.join("\n")}\n`);
  }).catch(() => {});
}
// The Projects page's first frames (task P10.SS1.SH1.T183): when its first cards were drawn and when every card had
// its count, timed from the page's first draw in this window, to `<app home>/mods/fleet-view/.gen/projects-first.log`.
const projectsLog = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/projects-first.log`;
export function traceProjects(what) { writeFirst(`${new Date().toISOString()} ${what}`, projectsLog()); }
// Called with each frame's list: notes the first frame that shows each send (`pending`: only as the line kept on the
// screen until the ledger has it) and the first that shows it from the ledger.
export function traceShown(list, drawMs) {
  if (!CT.sends.length) return;
  for (const s of CT.sends) {
    if (s.confirmed) continue;
    const hit = list.find((e) => e?.type === "message" && e.from === "ty" && String(e.text ?? "").trim() === s.text.trim() && (e.sentAt ?? Date.parse(e.ts)) >= s.at - 60000);
    if (!hit) continue;
    if (!s.shown) { s.shown = Date.now(); traceChat(`shown${hit.pending ? " (kept on screen)" : ""} +${s.shown - s.at} ms draw ${drawMs ?? "?"} ms "${s.text.slice(0, 60)}"`); }
    if (!hit.pending) { s.confirmed = Date.now(); traceChat(`in ledger view +${s.confirmed - s.at} ms "${s.text.slice(0, 60)}"`); }
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./chattrace.js";
import { registerMod } from "./modreg.js";
registerMod("chattrace", SELF_MOD);
