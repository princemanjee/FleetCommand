// Child process for the ledger concurrency test: waits for a go file, then appends N records.
// Usage: bun test/ledger-writer.ts <root> <mirrorDir> <writerId> <count> <goFile>
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { appendEvent } from "../src/ledger.ts";

const [root, mirrorDir, writer, count, goFile] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
];
while (!existsSync(goFile)) await sleep(2);
for (let i = 0; i < Number(count); i++) {
  const r = await appendEvent(
    root,
    {
      kind: "test.write",
      actor: `writer-${writer}`,
      data: { writer: Number(writer), n: i },
    },
    { mirrorDir },
  );
  if (!r.mirrored) throw new Error(`mirror failed: ${r.mirrorError}`);
}
