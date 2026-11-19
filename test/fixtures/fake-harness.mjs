// A stand-in for a coding harness (plan task 44): reports its status to
// herdr-core the way a real one does (OSC 7501), so adapter tests need no model.
//   --trust    first asks "Do you trust this folder?" and stays unreported until it gets a key
//   --crash    exits with code 3 before it ever reports
// Each line it is sent makes it report `working` for a moment, then `done`.
const osc = (s) => process.stdout.write(`\x1b]7501;${s}\x07`);
const args = process.argv.slice(2);
if (args.includes("--crash")) process.exit(3);

let ready = !args.includes("--trust");
const start = () => {
  ready = true;
  process.stdout.write("fake harness ready\n");
  osc("state=idle");
};
if (ready) start();
else process.stdout.write("Do you trust this folder? (y/n)\n");

if (process.stdin.isTTY) process.stdin.setRawMode(true); // keys arrive one by one, like a real harness
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (!ready) return start();
  if (!chunk.trim()) return;
  osc("state=working");
  setTimeout(() => osc("state=done"), 1200);
});
setInterval(() => {}, 1000);
