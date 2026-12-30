// A stand-in for a Commander (plan task 107): idle at start, and prints `GOT <line>` for every
// line it is sent (a Lieutenant's report), reporting `done` after each.
const osc = (s) => process.stdout.write(`\x1b]7501;${s}\x07`);
// Its empty prompt, as a real idle agent shows.
process.stdout.write("❯ \n");
osc("state=idle");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  const line = chunk.replace(/[\r\n]+/g, " ").trim();
  if (!line) return;
  osc("state=working");
  process.stdout.write(`GOT ${line}\n`);
  osc("state=done");
});
setInterval(() => {}, 1000);
