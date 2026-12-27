// Two throwaway live stores and three made-up machines for the tests and the window proof of the backup (task
// P27.SS1.SH2.T2): homes with the services list, the stores in containers under the guard, and a fleet whose machines
// vote in this process. Never the live store: its own names, and ports that are free now.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { writeJoin } from "../src/livestore-health.ts";
import { type Keeper, startKeeper, voteHere } from "../src/livestore-keeper.ts";
import { keepGuard } from "../src/livestore-lease.ts";
import { usersDir, writeUsers } from "../src/livestore-users.ts";
import type { ServiceDef } from "../src/mac-services.ts";
import type { ServicesFleet } from "../src/services-fleet.ts";
import { writeList } from "../src/services-store.ts";

export const MACHINES = ["mac", "rog", "pc"];
export const LEASE = 5_000;
export const PASSWORD = "pw";

/** Each store's port for feeds, and the one for windows when a window is part of it. */
export interface Ports {
  mac: number;
  rog: number;
  macWs?: number;
  rogWs?: number;
}

export const machines = Object.fromEntries(
  MACHINES.map((m) => [m, { host: `${m}.local`, sector: `s-${m}` }]),
);
export const solo: ServiceDef = {
  name: "solo",
  what: "a service without a backup",
  probe: { docker: "solo" },
  host: "mac",
};
export function liveRow(p: Ports, backup = true): ServiceDef {
  const at = (tcpPort: number, wsPort = 1) => ({
    ...{ host: "127.0.0.1", tcpPort, wsPort },
  });
  return {
    name: "live-store",
    what: "the live store",
    probe: { docker: "p27-not-there" },
    host: "mac",
    ...(backup
      ? {
          backup: "rog",
          voting: {
            voters: MACHINES,
            lease_ms: LEASE,
            stores: { mac: at(p.mac, p.macWs), rog: at(p.rog, p.rogWs) },
          },
        }
      : {}),
  };
}

/** `name`'s fleet home, joined to the primary's store. */
export function makeMachine(
  home: string,
  name: string,
  p: Ports,
  backup = true,
): string {
  writeJoin(home, {
    ...{ machine: name, hub: "mac", host: "127.0.0.1", tcpPort: p.mac },
    ...{ wsPort: p.macWs ?? 1, joinedAt: "2026-12-26T00:00:00Z" },
  });
  writeList(home, { machines, services: [liveRow(p, backup), solo] });
  return home;
}

export const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });

export function docker(...args: string[]): void {
  const r = spawnSync("docker", args, { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0) throw new Error(`docker ${args[0]}: ${r.stderr}`);
}

/** `name`'s store as `fleetctl livestore up` runs it, under the guard. Returns its container's name. */
export async function startStore(
  home: string,
  name: string,
  port: number,
  wsPort?: number,
): Promise<string> {
  const hash = await Bun.password.hash(PASSWORD, {
    algorithm: "bcrypt",
    cost: 4,
  });
  const grants = MACHINES.map((m) => ({
    ...{ machine: m, feedHash: hash, windowHash: hash },
    ...(m === "pc" ? {} : { keeperHash: hash }),
  }));
  writeUsers(home, grants, name);
  const conf = join(home, "nats.conf");
  const shipped = join(import.meta.dir, "../containers/live-store/nats.conf");
  writeFileSync(conf, readFileSync(shipped, "utf8"));
  const box = `p27bk-test-${name}-${port}`;
  docker(
    ...["run", "-d", "--name", box, "-p", `127.0.0.1:${port}:4222`],
    ...(wsPort === undefined ? [] : ["-p", `127.0.0.1:${wsPort}:8080`]),
    ...["-v", `${conf}:/etc/nats/nats.conf:ro`],
    ...["-v", `${usersDir(home)}:/etc/nats/users:ro`],
    ...["-v", `${keepGuard(home)}:/guard`],
    ...["--entrypoint", "/bin/sh", "nats:2.15.4-alpine", "/guard/guard.sh"],
  );
  return box;
}

/** The loop of every machine, each asking the others through the homes here. */
export function startKeepers(home: (m: string) => string): Keeper[] {
  const fleet = async (here: string): Promise<ServicesFleet> => ({
    here,
    machines: MACHINES.map((name) => ({ name, here: name === here })),
    run: async () => ({ code: 1, out: "", err: "" }),
    close: () => {},
    fleetctl: async (m, args) => {
      if (args[0] !== "services") return { code: 0, out: "", err: "" };
      const v = (n: string) => args[args.indexOf(n) + 1] as string;
      const said = await voteHere(
        home(m),
        v("--ask") as "take",
        v("--machine"),
        Number(v("--term")),
        async () => PASSWORD,
      );
      return { code: 0, out: JSON.stringify(said), err: "" };
    },
  });
  return MACHINES.map((m) =>
    startKeeper({
      fleetHome: home(m),
      password: async () => PASSWORD,
      fleet: () => fleet(m),
    }),
  );
}
