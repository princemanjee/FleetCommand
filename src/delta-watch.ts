// The delta sync inside the watcher (task P30.SS1.SH1.T15): on a machine that joined, it holds the machine's copy, feeds
// it from the ledgers, plans and terminals as the live store is fed (src/livestore-feed.ts), and keeps it in step with
// the master. The two feeds run side by side until the live store goes (the owner's Q7: after proof).
import { join } from "node:path";
import {
  DeltaMachine,
  deltaDir,
  readDeltaJoin,
  SECRET_DELTA,
} from "./delta-machine.ts";
import { createFeed, type Feed, type FeedOptions } from "./livestore-feed.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";

/** One answer shared by callers within `ms` of each other, so two feeds do not start the same programs twice. */
export function shared<T>(
  read: () => Promise<T>,
  ms: number,
  now: () => number = Date.now,
): () => Promise<T> {
  let at = Number.NEGATIVE_INFINITY;
  let held: Promise<T> | undefined;
  return () => {
    if (held === undefined || now() - at >= ms) {
      at = now();
      held = read();
    }
    return held;
  };
}

export interface DeltaWatchOptions {
  fleetHome: string;
  log?: (line: string) => void;
  secrets?: SecretOptions;
  /** What the live store's feed also reads. */
  feed: Pick<
    FeedOptions,
    "agentPass" | "spendPass" | "machinePass" | "spacedocks"
  >;
  password?: () => Promise<string>;
}

export interface DeltaWatch {
  /** One turn of the watcher's loop: starts after a join, and feeds. Never throws, never waits on the network. */
  pass(): void;
  /** A ledger or a plan was written: its new records go at once (task P10.SS1.SH1.T225). */
  push(): Promise<number>;
  close(): Promise<void>;
}

const TRY_MS = 1000;

export function createDeltaWatch(o: DeltaWatchOptions): DeltaWatch {
  let machine: DeltaMachine | undefined;
  let feed: Feed | null = null;
  let feeding: Promise<void> | undefined;
  let tried = Number.NEGATIVE_INFINITY;
  let said = "";
  const start = (): void => {
    const j = readDeltaJoin(o.fleetHome);
    if (j === null) return;
    const m = new DeltaMachine({
      fleetHome: o.fleetHome,
      join: j,
      password: o.password ?? (() => readSecret(SECRET_DELTA, o.secrets ?? {})),
      ...(o.log !== undefined ? { log: o.log } : {}),
    }).start();
    machine = m;
    feed = createFeed({
      fleetHome: o.fleetHome,
      ...o.feed,
      // The machine's own beat goes to every machine: a few hundred bytes twice a minute.
      heartbeatMs: 30_000,
      ...(o.log !== undefined
        ? { log: (l: string) => o.log?.(l.replace(/^live store:/, "delta:")) }
        : {}),
      to: {
        machine: j.machine,
        dir: join(deltaDir(o.fleetHome), "feed"),
        open: async () => m.feedStore(),
      },
    });
    o.log?.(`delta: this machine's copy is open (${j.machine})`);
  };
  return {
    pass() {
      if (machine === undefined) {
        if (Date.now() - tried < TRY_MS) return;
        tried = Date.now();
        try {
          start();
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          if (why !== said) o.log?.(`delta: not started: ${why}`);
          said = why;
        }
        return;
      }
      if (feed !== null && feeding === undefined)
        feeding = feed.pass().finally(() => {
          feeding = undefined;
        });
    },
    async push() {
      return (await feed?.push()) ?? 0;
    },
    async close() {
      await feeding?.catch(() => {});
      feed?.close();
      await machine?.stop();
    },
  };
}
