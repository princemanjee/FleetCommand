// A stand-in for `cursor-agent` (task P20.SS1.SH1.T3): `create-chat` prints a chat id;
// `-p [flags] <prompt>` prints "cursor answer (<chat>): <prompt>". FAKE_CURSOR_LOG gets its argv.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_CURSOR_LOG)
  appendFileSync(process.env.FAKE_CURSOR_LOG, `${JSON.stringify(args)}\n`);
if (args[0] === "create-chat") {
  console.log("chat-fake-1");
} else if (args.includes("-p")) {
  const chat = args[args.indexOf("--resume") + 1];
  const prompt = args[args.length - 1];
  if (prompt.includes("fail")) {
    process.stderr.write("Not signed in\n");
    process.exit(3);
  }
  process.stdout.write(`cursor answer (${chat}): ${prompt}`);
} else {
  console.log("fake cursor-agent 0.0.0");
}
