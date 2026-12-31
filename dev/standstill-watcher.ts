// A watcher for a throwaway fleet home that does only what the standstill alarm needs (task P32.SS1.SH2.T12): it looks
// for ordered work that stands still and, on a home joined to a store, feeds that store. No core, no agent, no model and
// no other machine is reached. Used by dev/try-standstill.ts, and run as a program by test/standstill-alarm.test.ts:
//   bun dev/standstill-watcher.ts <fleet home> [<throwaway store's password>]
import { runWatcher, type WatchOptions } from "../src/watcher.ts";

/** What a command of a throwaway fleet must not do: leave the machine, or start a program that stays. */
export const QUIET_ENV: Record<string, string> = {
  FLEETCTL_NO_AUTOLAND: "1",
  FLEETCTL_NO_AUTOSTART: "1",
  FLEETCTL_NO_DECISION_COMMIT: "1",
  FLEETCTL_NO_HOME_PULL: "1",
  FLEETCTL_NO_HOME_SYNC: "1",
  FLEETCTL_NO_ICON: "1",
  FLEETCTL_NO_PLAN_HOME_SPREAD: "1",
  FLEETCTL_NO_RETRO: "1",
  FLEETCTL_NO_ROSTER_SYNC: "1",
  FLEETCTL_NO_SECRET_SYNC: "1",
  FLEETCTL_NO_SHARED_PLAN: "1",
  FLEETCTL_NO_TOKENS: "1",
};

/** Every other thing a watcher does, turned off. */
const OFF: Partial<WatchOptions> = {
  connect: null,
  deltaSync: null,
  answerMs: null,
  autocommitAfterMs: null,
  berthPushMs: null,
  brandMs: null,
  budgetCheckMs: null,
  chatPollMs: null,
  clonesMs: null,
  directorMs: null,
  epicMs: null,
  firstMateMs: null,
  fleetMainMs: null,
  homePullMs: null,
  inboxMs: null,
  kernelMs: null,
  landMs: null,
  liveStoreMs: null,
  loopsMs: null,
  macSecurityMs: null,
  memoryMs: null,
  monitorMs: null,
  newsMs: null,
  nudgePollMs: null,
  presenceMs: null,
  providerMs: null,
  questionMs: null,
  quotaCheckMs: null,
  repeatMs: null,
  retroMs: null,
  rosterMs: null,
  routeMs: null,
  servicesMs: null,
  sleepAfterMs: null,
  standingMs: null,
  supervisorMs: null,
  sweepMs: null,
  tokensMs: null,
  unblockMs: null,
  unhandledMs: null,
  verifyMs: null,
};

/** Watches `fleetHome` until `signal` ends it; `password` is that of the store the home is joined to. */
export function standstillWatcher(
  fleetHome: string,
  o: { password?: string; signal?: AbortSignal; log?: (l: string) => void },
): Promise<unknown> {
  const password = o.password;
  return runWatcher({
    ...OFF,
    fleetHome,
    pollMs: 50,
    standstillMs: 500,
    ...(password === undefined
      ? { liveFeed: null }
      : {
          feedPassword: password,
          liveFeed: {
            password: async () => password,
            agentPass: async () => [],
            spendPass: async () => null,
            berths: () => [],
          },
        }),
    ...(o.signal === undefined ? {} : { signal: o.signal }),
    ...(o.log === undefined ? {} : { log: o.log }),
  });
}

if (import.meta.main) {
  const [fleetHome, password] = process.argv.slice(2);
  if (fleetHome === undefined) {
    console.error("usage: bun dev/standstill-watcher.ts <fleet home> [<pass>]");
    process.exit(2);
  }
  await standstillWatcher(fleetHome, {
    ...(password === undefined ? {} : { password }),
    log: (l) => console.log(l),
  });
}
