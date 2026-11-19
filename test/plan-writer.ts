// Child process for the plan store concurrency test: waits for a go file, then adds N tasks.
// Usage: bun test/plan-writer.ts <root> <ship> <writerId> <count> <goFile>
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { addItem } from "../src/plan-store.ts";

const [root, ship, writer, count, goFile] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
];
while (!existsSync(goFile)) await sleep(2);
for (let i = 0; i < Number(count); i++)
  await addItem(
    root,
    { level: "task", parent: ship, title: `writer ${writer} task ${i}` },
    { lockTimeoutMs: 120_000 },
  );
