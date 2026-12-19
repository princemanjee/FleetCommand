// `fleetctl wake` (plan task 50): the command line over src/wake-queue.ts.
import {
  readHookInput,
  recordChatAnswers,
  transcriptOf,
} from "./chat-answer.ts";
import { getFleetHome } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { lessonsWakeBlock, resetLessonsSent } from "./lesson-wake.ts";
import { taskIsDone } from "./stale.ts";
import {
  deliverWakes,
  listPending,
  pendingCount,
  stopHookOutput,
  wakeQueuePaths,
} from "./wake-queue.ts";

export const WAKE_USAGE = `Usage: fleetctl wake ls [--json]
       fleetctl wake hook
       fleetctl wake deliver
       fleetctl wake compact
  ls       the wakes queued and not yet delivered
  hook     the Claude Code Stop hook: writes the First Mate's answer to each chat line to the chat's
           ledger (read from the transcript), then prints {"decision":"block","reason":...} with the
           queued wakes, or nothing. Set it as a Stop hook command in the First Mate's settings.
  deliver  one delivery pass to the First Mate's terminal (label fleet.role=first-mate)
  compact  forget which lessons the First Mate was given, so its next wake carries the full set.
           Set it as a SessionStart hook in the First Mate's settings (a new session or a compaction).`;

export async function runWakeCommand(
  args: string[],
  o: {
    out: (l: string) => void;
    err: (l: string) => void;
    /** The hook input (tests); by default Claude Code's, read from stdin. */
    stdin?: () => Promise<string>;
  },
): Promise<number> {
  const home = getFleetHome();
  const paths = wakeQueuePaths(home);
  const sub = args[0];
  if (sub === "compact" && args.length === 1) {
    // Claude Code passes the hook input on stdin; it is not needed. Nothing is printed, so nothing is added
    // to the First Mate's context here: the full set comes with its next wake.
    resetLessonsSent(home);
    return 0;
  }
  if (
    sub === "ls" &&
    (args.length === 1 || (args.length === 2 && args[1] === "--json"))
  ) {
    const list = listPending(paths);
    if (args[1] === "--json") o.out(JSON.stringify(list, null, 2));
    else if (list.length === 0) o.out("no wakes queued");
    else
      for (const e of list)
        o.out(`${e.ts}  ${e.state}  ${e.spacedock}  ${e.line}`);
    return 0;
  }
  if (sub === "hook" && args.length === 1) {
    // Claude Code passes the hook input on stdin: its transcript is where the First Mate's answer to a chat line is
    // read, and that answer is written to the chat's ledger before anything else (task P10.SS1.SH1.T164). A problem
    // there never stops the wakes; it is said on stderr, which Claude Code shows only in its debug log.
    try {
      const input = await (o.stdin ?? readHookInput)();
      const transcript = transcriptOf(input);
      if (transcript !== "")
        for (const n of await recordChatAnswers(transcript, { home }))
          if (n.includes("not kept")) o.err(n);
    } catch (e) {
      o.err(
        `chat answer not kept: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    // The lessons are read only when a wake is queued: an empty stop costs no Hindsight call.
    const block =
      pendingCount(paths) === 0
        ? { text: "", commit: () => {} }
        : await lessonsWakeBlock();
    const text = stopHookOutput(paths, (d, t) => taskIsDone(d, t), block.text);
    if (text !== "") {
      o.out(text);
      block.commit();
    }
    return 0;
  }
  if (sub === "deliver" && args.length === 1) {
    let session: Awaited<ReturnType<typeof connectHc>> | undefined;
    try {
      session = await connectHc();
      const client = createHcClient(session);
      await client.hello();
      const r = await deliverWakes(client, paths, {
        closed: (d, t) => taskIsDone(d, t),
        lessons: () => lessonsWakeBlock(),
      });
      o.out("delivered" in r ? `delivered ${r.delivered}` : `held: ${r.held}`);
      return 0;
    } catch (e) {
      o.err(
        `fleetctl wake deliver: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    } finally {
      session?.close();
    }
  }
  o.err(WAKE_USAGE);
  return 2;
}
