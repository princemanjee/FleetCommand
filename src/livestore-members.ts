// Which members of the fleet have not joined the live store (task P30.SS1.SH1.T37). The ROG was a member for weeks and never
// joined; nothing said so, and FleetView left it out of its list of machines. `fleetctl doctor` names such a member.
//
// With the store answering, it says who is there: a machine that joined has a value in it. Without it, each machine's own
// word in the fleet's member list counts (`live_store`, src/fleet-roster.ts); a member whose fleetctl is too old to say is
// not named.
import { readPresence } from "./fleet-presence.ts";
import { type Roster, readRoster } from "./fleet-roster.ts";
import { type SelfHealth, selfHealth } from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";

/** The members' names, each once, without this machine's (`self`, its name in the store). */
export function memberNames(roster: Roster, self: string | null): string[] {
  const names = roster.members.filter((m) => !m.removed).map((m) => m.name);
  return [...new Set(names)].filter((n) => nameToken(n) !== self).sort();
}

/** What each member last said itself: joined, not joined, or null when it did not say. */
export function saysJoined(roster: Roster, name: string): boolean | null {
  const said = roster.members
    .filter((m) => !m.removed && m.name === name)
    .flatMap((m) => m.live_store ?? [])
    .sort((a, b) => b.at_ms - a.at_ms)[0];
  return said === undefined ? null : said.name !== null;
}

/** The members that have not joined. `absent`: the names the store holds nothing of, when it was asked. */
export function notJoined(
  roster: Roster,
  self: string | null,
  absent?: readonly string[],
): string[] {
  return memberNames(roster, self).filter(
    (n) =>
      saysJoined(roster, n) === false ||
      absent?.includes(nameToken(n)) === true,
  );
}

/** This machine's place in the live store, and the members that are not in it. */
export async function fleetHealth(
  fleetHome: string,
  self: string | null = readPresence(fleetHome)?.self.name ?? null,
): Promise<SelfHealth> {
  const roster = readRoster(fleetHome);
  const h = await selfHealth({
    fleetHome,
    members: memberNames(roster, null).map(nameToken),
  });
  const { absent, machine, ...rest } = h;
  const names = notJoined(
    roster,
    machine ?? (self === null ? null : nameToken(self)),
    absent,
  );
  return { ...rest, ...(names.length === 0 ? {} : { notJoined: names }) };
}
