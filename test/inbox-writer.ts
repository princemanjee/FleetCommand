// Child process for the steering inbox concurrency test: waits for a go file, then sends
// N messages to one task.
// Usage: bun test/inbox-writer.ts <root> <task> <writerId> <count> <goFile>
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { sendInbox } from "../src/inbox.ts";

const [root, task, writer, count, goFile] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
];
while (!existsSync(goFile)) await sleep(2);
for (let i = 0; i < Number(count); i++)
  await sendInbox(root, task, `writer ${writer} message ${i}`, {
    lockTimeoutMs: 120_000,
  });
