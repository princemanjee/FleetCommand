// Task P4.SS1.SH1.T2: how long a line the Fleet Admiral sends in the team chat takes to show in it. Each send is
// timed from the press (or the palette's chat-say command) to the answer of `fleetctl say` and to the first frame
// whose list holds the line, and the last 100 lines go to <fleet home>/fleet-view-chat-trace.log, so the owner's
// own window can be measured without a debugger. One write at a time, each with every line so far.
import { fleetHome, writeHerdrFile } from "./lib.js";

const CT = (globalThis.__fvChatTrace ??= { lines: [], sends: [], writing: false, again: false });

function write() {
  if (CT.writing) { CT.again = true; return; }
  CT.writing = true;
  const go = () => writeHerdrFile(`${fleetHome()}/fleet-view-chat-trace.log`, `${CT.lines.join("\n")}\n`).catch(() => {})
    .then(() => { if (CT.again) { CT.again = false; return go(); } CT.writing = false; });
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
// the owner looked at an empty chat, and where the lines came from ("saved", "chat file" or "conversation").
export function traceChatStart() { CT.start ??= Date.now(); }
export function traceFirstLines(list, from) {
  if (CT.start == null || CT.first || !Array.isArray(list) || list.length === 0) return;
  CT.first = Date.now();
  traceChat(`first lines n=${list.length} +${CT.first - CT.start} ms from ${from}`);
}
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
