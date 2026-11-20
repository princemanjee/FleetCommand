// A stand-in for a Lieutenant (plan task 107): idle at start; the brief it is sent makes it
// report back the way the brief says, with `hc send <parent> <line>` (the parent's terminal is in
// FLEET_PARENT, the Target in FLEET_TARGET), then it reports `done`. It runs no model.
import { spawnSync } from "node:child_process";

const osc = (s) => process.stdout.write(`\x1b]7501;${s}\x07`);
osc("state=idle");
process.stdout.write("fake lieutenant ready\n");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
let busy = false;
process.stdin.on("data", (chunk) => {
  if (busy || !chunk.trim()) return;
  busy = true;
  osc("state=working");
  const r = spawnSync(
    process.env.FLEET_HC ?? "hc",
    [
      "send",
      process.env.FLEET_PARENT,
      `Target ${process.env.FLEET_TARGET} done`,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  process.stdout.write(`reported: exit ${r.status} ${r.stderr}\n`);
  setTimeout(() => osc("state=done"), 300);
});
setInterval(() => {}, 1000);
