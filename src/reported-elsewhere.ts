// Which other machine holds a Task's done report (task P29.SS2.SH1.T1). A report is in the ledger of the machine its
// agent ran on, so a Task that ran on one machine and landed was never closed on another. Every machine's feed puts its
// agents' last report in the live store (`agents`, `<machine>.<project>.<task>`), and this reads it there. A machine that
// has not joined the store, or a store that does not answer, says nothing: the Task then stays with the First Mate.
import { getFleetHome } from "./fleet-home.ts";
import { feedUser, readJoin, SECRET_FEED, tcpUrl } from "./livestore-health.ts";
import { idToken, nameToken, parseLiveKey } from "./livestore-keys.ts";
import {
  connectNats,
  kvGet,
  type NatsAuth,
  type NatsConn,
  streamSubjects,
} from "./livestore-nats.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";

/** A Task nobody was found to have reported is not asked about again for this long. */
export const ASK_AGAIN_MS = 5 * 60_000;
const asked = new Map<string, number>();

export interface ElsewhereOptions {
  fleetHome?: string;
  secrets?: SecretOptions;
  connect?: (url: string, auth: NatsAuth) => Promise<NatsConn>;
  /** The feed user's password, in place of the one in the secret store. */
  password?: () => Promise<string>;
  now?: () => number;
}

/** The name of another machine whose agent reported `task` of project `dock` done, or undefined. Never throws. */
export async function reportedElsewhere(
  dock: string,
  task: string,
  o: ElsewhereOptions = {},
): Promise<string | undefined> {
  const fleetHome = o.fleetHome ?? getFleetHome({});
  const now = o.now ?? Date.now;
  const id = `${fleetHome}|${dock}|${task}`;
  if (now() - (asked.get(id) ?? Number.NEGATIVE_INFINITY) < ASK_AGAIN_MS)
    return undefined;
  const joined = readJoin(fleetHome);
  if (joined === null) return undefined;
  let c: NatsConn | undefined;
  try {
    const pass = await (o.password?.() ??
      readSecret(SECRET_FEED, o.secrets ?? {}));
    c = await (o.connect ?? connectNats)(tcpUrl(joined), {
      user: feedUser(joined.machine),
      pass,
    });
    const prefix = "$KV.agents.";
    const subjects = await streamSubjects(
      c,
      "KV_agents",
      `${prefix}*.${nameToken(dock)}.${idToken(task)}`,
    );
    for (const s of subjects) {
      const key = s.slice(prefix.length);
      const machine = parseLiveKey(key)?.machine;
      if (machine === undefined || machine === nameToken(joined.machine))
        continue;
      const got = await kvGet(c, "agents", key);
      if (got === null) continue;
      const v = JSON.parse(got.value) as {
        state?: unknown;
        gone?: { state?: unknown };
      } | null;
      if (v?.state === "done" || v?.gone?.state === "done") return machine;
    }
  } catch {
    // The store is away, or holds something else there: nothing is known.
  } finally {
    c?.close();
  }
  asked.set(id, now());
  return undefined;
}
