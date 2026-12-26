// A stand-in First Mate for dev/p30-t91-first-mate-space-window.ts (task P30.SS1.SH1.T91): it shows what Claude Code
// shows for one turn, so FleetView's First Mate conversation reads an answer from its terminal. The chat types the
// screen line and then the words. On Windows the core's paste hands both over as one line (seen in the proof of
// 25 Dec: dev/t132-fake-first-mate.ts waited for a second line for good), so both forms are taken: the screen line
// alone, followed by the words on the next line, or both on one line.
import { createInterface } from "node:readline";

const bullet = process.platform === "darwin" ? "⏺" : "●";
let context: string | null = null;
const answer = (ctx: string, words: string) =>
  process.stdout.write(
    `❯ ${ctx}\n  ${words}\n\n${bullet} T91 proof answer: your space shows the whole conversation, Fleet Admiral.\n\n❯ \n`,
  );
process.stdout.write("❯ \n");
for await (const raw of createInterface({ input: process.stdin })) {
  const line = raw.trim();
  if (context !== null) {
    answer(context, line);
    context = null;
    continue;
  }
  const m = /^(\[Screen: [^\]]*\])\s*(.*)$/.exec(line);
  if (m?.[2]) answer(m[1] as string, m[2]);
  else context = line;
}
