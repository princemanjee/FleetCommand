// A stand-in First Mate for dev/p30-t96-kept-lines-window.ts (task P30.SS1.SH1.T96), started inside a shell as the owner's
// is: it says what it does the way an agent does (OSC 7501), writes each line it is given to the file in its first argument,
// and ends when the file in its second one is there.
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const [got, end] = process.argv.slice(2) as [string, string];
const state = (s: string) => process.stdout.write(`\x1b]7501;state=${s}\x07`);
setInterval(() => {
  if (existsSync(end)) process.exit(0);
}, 200);
process.stdout.write("The stand-in First Mate runs.\n❯ \n");
state("done");
for await (const raw of createInterface({ input: process.stdin })) {
  const line = raw.trim();
  if (line === "") continue;
  state("working");
  appendFileSync(got, `${line}\n`);
  process.stdout.write(`● I have it: ${line.slice(-60)}\n❯ \n`);
  state("done");
}
