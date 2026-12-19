// A stand-in First Mate for dev/t164-chat-window.ts (task P10.SS1.SH1.T164). It does what Claude Code does for one
// turn that a Stop hook carries on: it writes its transcript (the chat line, a tool call, a 3,000-character answer),
// stops and runs the real Stop hook (`fleetctl wake hook`, the transcript's path on stdin) with a wake queued, so the
// hook blocks; it then answers the wake, stops again and runs the hook again. Its screen ends on the wake's answer,
// as the Fleet Admiral's First Mate's did on 19 Dec: what the window reads back from the screen is not the answer.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { makeRecord } from "../src/ledger.ts";
import {
  enqueueWake,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";

const bullet = process.platform === "darwin" ? "⏺" : "●";
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const dir = mkdtempSync(join(tmpdir(), "ft164-fm-"));
const transcript = join(dir, "session.jsonl");
const home = String(process.env.FLEET_HOME);
let n = 0;
const entry = (o: Record<string, unknown>) =>
  appendFileSync(
    transcript,
    `${JSON.stringify({ uuid: `e${++n}-${process.pid}`, timestamp: new Date().toISOString(), sessionId: "s", ...o })}\n`,
  );
const stop = () => {
  const r = spawnSync(process.execPath, [cli, "wake", "hook"], {
    input: JSON.stringify({
      session_id: "s",
      transcript_path: transcript,
      hook_event_name: "Stop",
      stop_hook_active: n > 4,
    }),
    encoding: "utf8",
    env: process.env,
  });
  appendFileSync(
    join(dir, "hook.log"),
    `exit ${r.status}\nout ${r.stdout}\nerr ${r.stderr}\n`,
  );
  return r.stdout.trim();
};
// The same words dev/t164-chat-window.ts checks the ledger for.
const LONG = Array.from(
  { length: 30 },
  (_, i) =>
    `Item ${i + 1}: the berth for task T${100 + i} is working and its last report came in on time.`,
)
  .join("\n\n")
  .padEnd(3000, " more.");

let context: string | null = null;
process.stdout.write("❯ \n");
for await (const line of createInterface({ input: process.stdin })) {
  if (context === null) {
    context = line.trim();
    continue;
  }
  const words = line.trim();
  process.stdout.write(`❯ ${context}\n  ${words}\n\n`);
  entry({
    type: "user",
    message: { role: "user", content: `${context}\n${words}` },
  });
  entry({
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "t1",
          name: "Bash",
          input: { command: "fleetctl status" },
        },
      ],
    },
  });
  entry({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
    },
  });
  entry({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: LONG }] },
  });
  process.stdout.write(
    `${bullet} Bash(fleetctl status)\n  ⎿  ok\n\n${bullet} ${LONG.slice(0, 90)}\n  …\n\n`,
  );
  // A wake is waiting, so the Stop hook carries the turn on (as the watcher's wakes did for the Fleet Admiral).
  const e = wakeFromRecord(
    "FleetCommand",
    makeRecord({
      kind: "ship.report",
      actor: "berth-a",
      data: { state: "done", line: "task T101 finished" },
    }),
  );
  if (e) enqueueWake(wakeQueuePaths(home), e);
  const first = stop();
  const reason = first ? (JSON.parse(first) as { reason?: string }).reason : "";
  if (reason) {
    entry({
      type: "user",
      isMeta: true,
      message: { role: "user", content: `Stop hook feedback:\n${reason}` },
    });
    entry({
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Wake handled: T101 is done." }],
      },
    });
    process.stdout.write(
      `  Stop hook feedback:\n  ${reason.slice(0, 80)}\n\n${bullet} Wake handled: T101 is done.\n\n`,
    );
    stop();
  }
  process.stdout.write("❯ \n");
  context = null;
}
