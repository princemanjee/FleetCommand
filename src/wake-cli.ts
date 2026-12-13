// `fleetctl wake` (plan task 50): the command line over src/wake-queue.ts.
import { getFleetHome } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { taskIsDone } from "./stale.ts";
import {
  deliverWakes,
  listPending,
  stopHookOutput,
  wakeQueuePaths,
} from "./wake-queue.ts";

export const WAKE_USAGE = `Usage: fleetctl wake ls [--json]
       fleetctl wake hook
       fleetctl wake deliver
  ls       the wakes queued and not yet delivered
  hook     the Claude Code Stop hook: prints {"decision":"block","reason":...} with the queued
           wakes, or nothing. Set it as a Stop hook command in the First Mate's settings.
  deliver  one delivery pass to the First Mate's terminal (label fleet.role=first-mate)`;

export async function runWakeCommand(
  args: string[],
  o: { out: (l: string) => void; err: (l: string) => void },
): Promise<number> {
  const paths = wakeQueuePaths(getFleetHome());
  const sub = args[0];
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
    // Claude Code passes the hook input on stdin; it is not needed, so it is left unread.
    const text = stopHookOutput(paths, (d, t) => taskIsDone(d, t));
    if (text !== "") o.out(text);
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
