// A stand-in First Mate for dev/t132-chat-window.ts (task P10.SS1.SH1.T132): it shows what Claude Code shows for one
// turn, so FleetView's First Mate conversation reads an answer from its terminal. The chat types two lines (the screen
// line, then the words); after the second it prints the prompt, an answer marked "●" and a new prompt.
import { createInterface } from "node:readline";

const bullet = process.platform === "darwin" ? "⏺" : "●";
let context: string | null = null;
process.stdout.write("❯ \n");
for await (const line of createInterface({ input: process.stdin })) {
  if (context === null) {
    context = line.trim();
    continue;
  }
  process.stdout.write(
    `❯ ${context}\n  ${line.trim()}\n\n${bullet} T132 proof answer: kept in the ledger, Fleet Admiral.\n\n❯ \n`,
  );
  context = null;
}
