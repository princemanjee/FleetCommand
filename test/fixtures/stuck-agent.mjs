// A stand-in agent that runs one real shell command, as an agent program does (task P10.SS1.SH1.T239):
//   node stuck-agent.mjs <command>
// It reports `idle`; the first line it is sent starts the command, and it reports `working` for as
// long as that runs, then `done`. Any later line is shown on its screen and answered with nothing, like
// a line queued while a command runs.
import { spawn } from "node:child_process";

const osc = (s) => process.stdout.write(`\x1b]7501;${s}\x07`);
process.stdout.write("\x1b[2J\x1b[Hstand-in agent ready\n");
osc("state=idle");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
let child;
process.stdin.on("data", (s) => {
  if (s.trim() === "") return;
  process.stdout.write(`> ${s.trim()}\n`);
  if (child !== undefined) return;
  osc("state=working");
  child = spawn("sh", ["-c", process.argv[2]], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.on("exit", () => osc("state=done"));
});
setInterval(() => {}, 1000);
