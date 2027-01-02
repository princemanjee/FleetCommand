// A machine that does not answer on its address is tried on its Tailscale address before it is called offline (task
// P32.SS1.SH2.T72). The Tailscale address is the one this machine's own `tailscale status --json` lists for the peer
// with the machine's name. With no Tailscale here there are no peers, and nothing changes. Nothing here writes the
// ssh config, the hosts file or a network setting, and no new host key is accepted. Standard library only.
import {
  canDial,
  localPeers,
  readRoster,
  type RosterMember,
  type TailscalePeer,
  targetHost,
} from "./fleet-roster.ts";
import {
  readCharge,
  readJoin,
  readReached,
  writeReached,
} from "./livestore-health.ts";

/** How long an address that worked is used before the first one is tried again. */
export const RETRY_FIRST_MS = 5 * 60_000;

/** A machine name as Tailscale writes it in a DNS name. */
function label(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/\.local$/, "")
      .split(".")[0] ?? ""
  )
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The peer that goes by one of `names`; none when no peer, or more than one, does. */
export function tailnetPeer(
  names: string[],
  peers: TailscalePeer[],
): TailscalePeer | undefined {
  const want = new Set(names.map(label).filter((n) => n !== ""));
  const found = peers.filter((p) => want.has(label(p.name)));
  return found.length === 1 ? found[0] : undefined;
}

/** That peer's IPv4 address, then its name (a tailnet with MagicDNS off gives names that do not resolve). */
export function tailnetHosts(
  names: string[],
  peers: TailscalePeer[],
): string[] {
  const p = tailnetPeer(names, peers);
  if (p === undefined) return [];
  return [...p.ips.filter((ip) => !ip.includes(":")), p.name].filter(
    (h) => h !== "",
  );
}

export type Reached =
  | { via: "first" | "tailscale"; host: string }
  | { via: "offline" }
  | { via: "refused"; host: string };

export interface ReachDeps {
  first: string;
  port: number;
  /** What the machine is called. */
  names: string[];
  /** Asked only when the first address does not answer. */
  peers: () => TailscalePeer[];
  dial: (host: string, port: number) => Promise<boolean>;
  /** For ssh: whether the key that answers at `host` is one already known for the machine. Not given for other services. */
  key?: (host: string) => Promise<"same" | "differs" | "unknown" | "unreached">;
}

/** Where a machine is reached: its first address, else its Tailscale one. Offline only when both are silent. */
export async function reachAddress(d: ReachDeps): Promise<Reached> {
  if (await d.dial(d.first, d.port)) return { via: "first", host: d.first };
  for (const host of tailnetHosts(d.names, d.peers())) {
    if (host === d.first.toLowerCase() || !(await d.dial(host, d.port)))
      continue;
    const key = d.key === undefined ? "same" : await d.key(host);
    if (key === "unreached") continue;
    return key === "same"
      ? { via: "tailscale", host }
      : { via: "refused", host };
  }
  return { via: "offline" };
}

/** Every name the member list gives the machine that has `host`, as an address of its own or as a way to it. */
function namesFor(host: string, members: RosterMember[]): string[] {
  const h = host.toLowerCase();
  return members
    .filter(
      (m) =>
        !m.removed &&
        ((m.addresses?.list ?? []).includes(h) ||
          Object.values(m.reach).some((r) => targetHost(r.target) === h)),
    )
    .map((m) => m.name);
}

export interface StoreReachDeps {
  peers?: () => TailscalePeer[];
  dial?: (host: string, port: number) => Promise<boolean>;
  now?: () => number;
}

/**
 * Note where the live store answers, for `storeNow`: its own address, or its Tailscale one while that is silent. A
 * Tailscale address in use is kept for RETRY_FIRST_MS, then the first is tried again.
 */
export async function reachStore(
  fleetHome: string,
  d: StoreReachDeps = {},
): Promise<void> {
  const join = readJoin(fleetHome);
  if (join === null) return;
  const charge = readCharge(fleetHome);
  const first = charge?.host ?? join.host;
  const port = charge?.tcpPort ?? join.tcpPort;
  const now = (d.now ?? Date.now)();
  const had = readReached(fleetHome);
  if (had?.first === first && now - had.at_ms < RETRY_FIRST_MS) return;
  const named = namesFor(first, readRoster(fleetHome).members);
  const r = await reachAddress({
    first,
    port,
    // The member the address belongs to; else who the store says is in charge, and the machine that granted the join.
    names: named.length > 0 ? named : [charge?.holder ?? join.hub],
    peers: d.peers ?? localPeers,
    dial: d.dial ?? ((h, p) => canDial(h, p, 3000)),
  });
  if (r.via === "tailscale")
    writeReached(fleetHome, { first, host: r.host, at_ms: now });
  else if (had !== null) writeReached(fleetHome, null);
}
