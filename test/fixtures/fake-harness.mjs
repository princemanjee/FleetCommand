// A stand-in for a coding harness (plan task 44): reports its status to
// herdr-core the way a real one does (OSC 7501), so adapter tests need no model.
//   --trust    first asks "Do you trust this folder?" and stays unreported until it gets a key
//   --menu     first shows a two-entry menu that starts on "No, exit" like Claude Code's
//              folder-trust check, and draws it a second time 130 ms later with the selection
//              back on "No, exit" (a `down` sent in between is lost); Enter on "No, exit"
//              ends the program with exit code 1, Enter on "Yes" starts it
//   (a line `block` makes it report `blocked` at once, like a program waiting on a permission)
//   (a line `hang` prints a few lines, then reports `working` and never prints or reports again)
//   --crash    exits with code 3 before it ever reports
// Each line it is sent makes it report `working` for a moment, then `done`.
const osc = (s) => process.stdout.write(`\x1b]7501;${s}\x07`);
const args = process.argv.slice(2);
if (args.includes("--crash")) process.exit(3);

let ready = !args.includes("--trust") && !args.includes("--menu");
const start = () => {
  ready = true;
  process.stdout.write("\x1b[2J\x1b[Hfake harness ready\n");
  osc("state=idle");
};

let choice = 0; // 0 is "No, exit", 1 is "Yes, I trust this folder"
const drawMenu = () => {
  const mark = (i) => (choice === i ? "❯" : " ");
  process.stdout.write(
    `\x1b[2J\x1b[HQuick safety check: Is this a project you created or one you trust?\n ${mark(0)} No, exit\n ${mark(1)} Yes, I trust this folder\n`,
  );
};

if (ready) start();
else if (args.includes("--menu")) {
  drawMenu();
  setTimeout(() => {
    if (!ready) {
      choice = 0;
      drawMenu();
    }
  }, 130);
} else process.stdout.write("Do you trust this folder? (y/n)\n");

if (process.stdin.isTTY) process.stdin.setRawMode(true); // keys arrive one by one, like a real harness
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (!ready && args.includes("--menu")) {
    if (chunk.includes("\x1b[B") || chunk.includes("\x1bOB")) {
      choice = 1;
      drawMenu();
    } else if (chunk.includes("\r") || chunk.includes("\n")) {
      if (choice === 1) start();
      else process.exit(1);
    }
    return;
  }
  if (!ready) return start();
  if (!chunk.trim()) return;
  if (chunk.trim() === "block") return osc("state=blocked");
  if (chunk.trim() === "hang") {
    let n = 0;
    const t = setInterval(() => {
      process.stdout.write(`step ${++n}\n`);
      if (n === 3) clearInterval(t);
    }, 100);
    return osc("state=working");
  }
  osc("state=working");
  setTimeout(() => osc("state=done"), 1200);
});
setInterval(() => {}, 1000);
