// `fleetctl livestore backup <machine>|none` (task P27.SS1.SH2.T2): give the live store a backup, or take it away. Run on
// the machine that runs the store. Two more, `backup-facts` and `take-grants -`, are what it asks the other machines.
// What it sends to them holds bcrypt hashes only; the passwords are in `fleetctl secret`.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type BackupSetup,
  backupSetup,
  CHARGE_BUCKET,
  COPY_KEY,
  forgetCharge,
  LEASE_KEY,
  LIVE_STORE,
  RELEASED_KEY,
  TERM_KEY,
} from "./livestore-backup.ts";
import { CONTAINER_NAME, reloadArgs } from "./livestore-guard.ts";
import {
  type Connect,
  keeperSecret,
  readCharge,
  readJoin,
  TCP_PORT,
  WS_PORT,
} from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";
import { connectNats, kvDelete } from "./livestore-nats.ts";
import {
  GRANTS_FILE,
  type Grant,
  readGrants,
  storeDir,
  writeUsers,
} from "./livestore-users.ts";
import {
  DEFAULT_LEASE_MS,
  FEWEST_VOTERS,
  type StoreAddress,
  twoMachineNotice,
} from "./services-backup.ts";
import {
  machineNamed,
  type ServicesFleet,
  syncList,
} from "./services-fleet.ts";
import { readList, stamped, writeList } from "./services-store.ts";
import { readJson, writeJson } from "./watch-outage.ts";

export interface BackupCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome: string;
  fleet: () => Promise<ServicesFleet>;
  run: (cmd: string, args: string[]) => { code: number; stderr: string };
  tailscaleIp: () => string | null;
  /** This machine's password for a secret name, made at its first use. */
  password: (name: string) => Promise<string>;
  hash: (password: string) => Promise<string>;
  /** `fleetctl livestore up` here. */
  up: () => Promise<number>;
  readStdin?: () => string;
  connect?: Connect;
}

export const BACKUP_COMMANDS = ["backup", "backup-facts", "take-grants"];

interface Facts {
  /** This machine's name in the store; null: it did not join. */
  machine: string | null;
  host: string | null;
  hash?: string;
}

async function facts(o: BackupCommandOptions, keeper: boolean): Promise<Facts> {
  const machine = readJoin(o.fleetHome)?.machine ?? null;
  return {
    machine,
    host: o.tailscaleIp(),
    ...(keeper && machine !== null
      ? { hash: await o.hash(await o.password(keeperSecret(machine))) }
      : {}),
  };
}

const lastJson = <T>(out: string): T | undefined => {
  const l = out
    .split(/\r?\n/)
    .filter((x) => x.startsWith("{"))
    .at(-1);
  return l === undefined ? undefined : (JSON.parse(l) as T);
};

/** Give the backup's store the users of the primary's. Throws when it did not take them. */
async function sendGrants(
  fleetHome: string,
  fleet: ServicesFleet,
  backup: string,
): Promise<void> {
  const to = fleet.machines.find((m) => nameToken(m.name) === backup);
  if (to === undefined) throw new Error(`${backup} is not in the fleet`);
  const r = await fleet.fleetctl(to.name, ["livestore", "take-grants", "-"], {
    timeoutMs: 60_000,
    input: JSON.stringify({ own: backup, grants: readGrants(fleetHome) }),
  });
  if (r.code !== 0)
    throw new Error(
      `${to.name} did not take the store's users: ${r.err.trim() || r.code}`,
    );
}

const SENT = "grants-sent.json";
/**
 * On the primary, from its loop: a machine that joined since must be able to sign in at the backup too. Says whether
 * there was something to send.
 */
export async function passGrantsOn(
  fleetHome: string,
  setup: BackupSetup,
  openFleet: () => Promise<ServicesFleet>,
): Promise<boolean> {
  const dir = storeDir(fleetHome);
  const at = statSync(join(dir, GRANTS_FILE), {
    throwIfNoEntry: false,
  })?.mtimeMs;
  const sent = readJson(join(dir, SENT));
  if (at === undefined || (sent?.at === at && sent.to === setup.backup))
    return false;
  const fleet = await openFleet();
  try {
    await sendGrants(fleetHome, fleet, setup.backup);
  } finally {
    fleet.close();
  }
  writeJson(dir, SENT, { at, to: setup.backup });
  return true;
}

function takeGrants(o: BackupCommandOptions): number {
  const v = JSON.parse((o.readStdin ?? (() => readFileSync(0, "utf8")))()) as {
    own?: string;
    grants?: Grant[];
  };
  if (v.own !== readJoin(o.fleetHome)?.machine || !Array.isArray(v.grants)) {
    o.err("these are not the users of the live store on this machine");
    return 1;
  }
  writeUsers(o.fleetHome, v.grants, v.own);
  // A store that does not run yet reads them when it starts.
  o.run("docker", reloadArgs(CONTAINER_NAME));
  return 0;
}

async function give(
  o: BackupCommandOptions,
  fleet: ServicesFleet,
  wanted: string,
): Promise<number> {
  const no = (why: string) => {
    o.err(`fleetctl livestore backup: ${why}; nothing was changed`);
    return 1;
  };
  const list = readList(o.fleetHome);
  const row = list?.services.find((s) => s.name === LIVE_STORE);
  if (!list || !row) return no("the live store is not in the services list");
  if (row.host !== fleet.here)
    return no(`run it on ${row.host ?? "the machine that runs the store"}`);
  const to = machineNamed(o.fleetHome, fleet, wanted);
  if (to === undefined) return no(`the fleet has no machine ${wanted}`);
  if (to.here) return no(`${to.name} runs the store itself`);
  if (row.backup && row.backup !== to.name)
    return no(
      `its backup is ${row.backup}; take that away first (livestore backup none)`,
    );

  const ask = async (
    name: string,
    keeper: boolean,
  ): Promise<Facts | string> => {
    if (name === fleet.here) return facts(o, keeper);
    const r = await fleet.fleetctl(
      name,
      ["livestore", "backup-facts", ...(keeper ? ["--keeper"] : [])],
      { timeoutMs: 60_000 },
    );
    return (
      lastJson<Facts>(r.out) ?? (r.err.trim() || `it ended with ${r.code}`)
    );
  };
  const names = fleet.machines.filter((m) => !m.away).map((m) => m.name);
  const asked = await Promise.all(
    names.map(
      async (n) =>
        [n, await ask(n, n === fleet.here || n === to.name)] as const,
    ),
  );
  const good = new Map<string, Facts>();
  for (const [n, a] of asked) {
    if (typeof a !== "string" && a.machine === nameToken(n)) good.set(n, a);
    else
      o.out(
        `${n} does not vote: ${typeof a === "string" ? a : a.machine === null ? "it did not join the live store" : `it joined as ${a.machine}; run fleetctl livestore join there again`}`,
      );
  }
  const stores: Record<string, StoreAddress> = {};
  for (const n of [fleet.here, to.name]) {
    const f = good.get(n);
    if (f === undefined) return no(`${n} must join the live store first`);
    if (!f.host || !f.hash) return no(`${n} has no Tailscale address`);
    stores[n] = { host: f.host, tcpPort: TCP_PORT, wsPort: WS_PORT };
  }
  if (good.size < FEWEST_VOTERS)
    return no(twoMachineNotice(good.size) ?? "too few machines vote");

  const mine = nameToken(fleet.here);
  const hashes = new Map(
    [fleet.here, to.name].map((n) => [nameToken(n), good.get(n)?.hash]),
  );
  const grants = readGrants(o.fleetHome);
  for (const m of hashes.keys())
    if (!grants.some((g) => g.machine === m))
      return no(
        `${m} has no users on this store; run fleetctl livestore join there`,
      );
  writeUsers(
    o.fleetHome,
    grants.map((g) => {
      const { keeperHash: _old, ...rest } = g;
      const h = hashes.get(g.machine);
      return h ? { ...rest, keeperHash: h } : rest;
    }),
    mine,
  );
  await sendGrants(o.fleetHome, fleet, nameToken(to.name));
  writeList(o.fleetHome, {
    ...list,
    services: list.services.map((s) =>
      s.name === LIVE_STORE
        ? stamped(
            {
              ...s,
              backup: to.name,
              voting: {
                voters: [...good.keys()].sort(),
                lease_ms: row.voting?.lease_ms ?? DEFAULT_LEASE_MS,
                stores,
              },
            },
            fleet.here,
          )
        : s,
    ),
  });
  for (const m of await syncList(o.fleetHome, fleet))
    o.out(`${m.name} does not have the list yet: ${m.why}`);
  const there = await fleet.fleetctl(to.name, ["livestore", "up"], {
    timeoutMs: 600_000,
  });
  if (there.code !== 0)
    o.err(`the store on ${to.name} did not start: ${there.err.trim()}`);
  const here = await o.up();
  o.out(
    `live store: ${to.name} is its backup; ${[...good.keys()].sort().join(", ")} vote. ${fleet.here} is in charge after about a minute, and pages show their last values until then`,
  );
  return there.code === 0 && here === 0 ? 0 : 1;
}

async function take(
  o: BackupCommandOptions,
  fleet: ServicesFleet,
): Promise<number> {
  const setup = backupSetup(o.fleetHome);
  const list = readList(o.fleetHome);
  const row = list?.services.find((s) => s.name === LIVE_STORE);
  if (!list || !row?.backup) {
    o.out("the live store has no backup");
    return 0;
  }
  if (row.host !== fleet.here) {
    o.err(`run it on ${row.host}`);
    return 1;
  }
  const c = readCharge(o.fleetHome);
  if (setup !== null && c !== null && c.holder !== setup.primary) {
    o.err(
      `${c.holder ?? "no machine"} is in charge of the live store now, and has changes ${fleet.here} may not have; nothing was changed`,
    );
    return 1;
  }
  const was = row.backup;
  writeList(o.fleetHome, {
    ...list,
    services: list.services.map((s) => {
      if (s.name !== LIVE_STORE) return s;
      const { backup: _b, voting: _v, ...rest } = s;
      return stamped(rest, fleet.here);
    }),
  });
  for (const m of await syncList(o.fleetHome, fleet))
    o.out(`${m.name} does not have the list yet: ${m.why}`);
  // Its loop stops holding the lease within a second; then the store starts without the guard.
  await Bun.sleep(1_500);
  forgetCharge(o.fleetHome);
  const up = await o.up();
  if (setup !== null && up === 0) await forgetTerm(o, setup);
  const down = await fleet.fleetctl(was, ["livestore", "down"], {
    timeoutMs: 120_000,
  });
  if (down.code !== 0)
    o.out(`the store on ${was} was not stopped: ${down.err.trim()}`);
  if (up === 0)
    o.out(`live store: no backup; it runs on ${fleet.here} as before`);
  else
    o.err(
      "live store: the backup is taken away, but the store did not start; run fleetctl livestore up",
    );
  return up;
}

/** A store without a backup has no term and no lease: a feed that finds one waits for a holder that is not there. */
async function forgetTerm(
  o: BackupCommandOptions,
  setup: BackupSetup,
): Promise<void> {
  for (let i = 0; ; i++)
    try {
      const c = await (o.connect ?? connectNats)(
        `nats://127.0.0.1:${setup.stores[setup.primary]?.tcpPort}`,
        {
          user: `${setup.primary}-keeper`,
          pass: await o.password(keeperSecret(setup.primary)),
        },
      );
      for (const k of [TERM_KEY, LEASE_KEY, RELEASED_KEY, COPY_KEY])
        await kvDelete(c, CHARGE_BUCKET, k);
      c.close();
      return;
    } catch (e) {
      if (i >= 20) throw e;
      await Bun.sleep(500);
    }
}

export async function runBackupCommand(
  args: string[],
  o: BackupCommandOptions,
): Promise<number> {
  const [sub, who, ...more] = args;
  if (sub === "take-grants") return takeGrants(o);
  if (sub === "backup-facts") {
    o.out(JSON.stringify(await facts(o, who === "--keeper")));
    return 0;
  }
  if (!who || who.startsWith("-") || more.length > 0) {
    o.err("Usage: fleetctl livestore backup <machine>|none");
    return 2;
  }
  const fleet = await o.fleet();
  try {
    return who === "none" ? await take(o, fleet) : await give(o, fleet, who);
  } catch (e) {
    o.err(
      `fleetctl livestore backup: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  } finally {
    fleet.close();
  }
}
