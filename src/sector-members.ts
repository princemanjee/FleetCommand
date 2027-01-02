// The `fleetctl sector` commands for shared fleet membership (task P2.SS1.SH1.T65; the merge and
// the rules are in src/fleet-roster.ts): `sector sync` (apply here, share with every reachable
// machine), `sector merge` (what another machine's sync runs here: merge, apply, answer; it never
// sends on), `sector rename`, the member rows `sector ls` shows, and the change that `sector add`
// and `sector rm` record and share. Standard library only.

import { getFleetHome } from "./fleet-home.ts";
import {
  type ApplyOptions,
  applyRoster,
  type MemberRow,
  memberRows,
  observeCore,
  parseRoster,
  type Roster,
  type RosterSender,
  readAddFailures,
  readRoster,
  recordChange,
  type SelfCore,
  type SyncResult,
  selfCore,
  syncFleet,
  writeRoster,
} from "./fleet-roster.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import type { MachineView } from "./herdr/types.ts";
import { mergeProjectMarks, readProjectMarks } from "./project-marks.ts";
import {
  type ReplicateOptions,
  replicateLines,
  replicateSecrets,
} from "./secret-sync.ts";
import {
  execOnSector,
  listSectors,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";
import { plainText } from "./tailnet-trust.ts";

/** herdr-core's longest single exec: another machine's merge may dial machines it adds. */
const MERGE_TIMEOUT = 300;

function firstLine(bytes: Uint8Array): string {
  return (
    Buffer.from(bytes).toString("utf8").trim().split(/\r?\n/)[0] ?? ""
  ).trim();
}

/**
 * Sends the roster to another machine's own fleetctl (`sector merge --json`) through herdr-core,
 * and with it the project marks (src/project-marks.ts); the answer's marks are merged here.
 */
export function execSender(
  client: HcClient,
  env: Record<string, string | undefined> = process.env,
  fleetHome?: string,
  say: (line: string) => void = () => {},
): RosterSender {
  const homeDir = getFleetHome({ env, fleetHome });
  return async (machine, roster) => {
    const program = await fleetctlOn(client, machine, remoteProgram(env));
    const r = await execOnSector(
      client,
      [program, "sector", "merge", "--json"],
      {
        on: machine,
        input: new Uint8Array(
          Buffer.from(
            JSON.stringify({
              ...roster,
              projects: readProjectMarks(homeDir),
            }),
            "utf8",
          ),
        ),
        timeout: MERGE_TIMEOUT,
      },
    );
    if (r.timedOut) return { reason: "timed out" };
    if (r.code !== 0)
      return {
        reason:
          firstLine(r.stderr) ||
          firstLine(r.stdout) ||
          `fleetctl exited ${r.code ?? "abnormally"}`,
      };
    try {
      const j = JSON.parse(Buffer.from(r.stdout).toString("utf8")) as {
        roster?: unknown;
        projects?: unknown;
      };
      for (const l of mergeProjectMarks(homeDir, j.projects)) say(l);
      return { roster: parseRoster(j.roster) };
    } catch {
      return { reason: "its fleetctl did not answer with a member list" };
    }
  };
}

export interface MembersOptions extends SectorCommandOptions {
  env?: Record<string, string | undefined>;
  /** How the roster reaches other machines; default: their fleetctl through herdr-core. */
  send?: (client: HcClient) => RosterSender;
  /** `sector merge`: the list another machine sent (default: all of standard input). */
  readInput?: () => Promise<string>;
  now?: () => number;
  /** This machine's own network addresses (default: its network interfaces); tests pass their own. */
  addresses?: () => string[];
  /** This machine's Tailscale name and address (default: `tailscale status`); tests pass their own. */
  tailscale?: ApplyOptions["tailscale"];
  /** Whether a host answers on a port (default: a TCP connect); tests pass their own. */
  dial?: ApplyOptions["dial"];
  /** What `tailscale status --json` prints here (default: asked of it); tests pass their own. */
  tailscaleStatus?: ApplyOptions["tailscaleStatus"];
  /** A look at the ssh key held for an address, and the recording of one (default: ssh); tests pass their own. */
  checkHostKey?: ApplyOptions["checkHostKey"];
  learnHostKey?: ApplyOptions["learnHostKey"];
  /** How the secret store is replicated with the members (task P10.SS1.SH1.T65); tests pass stand-ins. */
  secrets?: Pick<ReplicateOptions, "backend" | "send" | "platform" | "home">;
}

/** Reconcile the secret store with every connected machine; a problem is a line, never a throw. */
export async function shareSecrets(
  client: HcClient,
  o: MembersOptions,
): Promise<string[]> {
  if (process.env.FLEETCTL_NO_SECRET_SYNC === "1" && o.secrets === undefined)
    return [];
  try {
    return replicateLines(
      await replicateSecrets(client, {
        ...o.secrets,
        fleetHome: o.fleetHome,
        env: o.env,
        clock: o.now,
      }),
    );
  } catch (e) {
    return [
      `secrets: not shared (${e instanceof Error ? e.message : String(e)}); the watcher shares them at its next sync`,
    ];
  }
}

function senderFor(
  client: HcClient,
  o: MembersOptions,
  say: (line: string) => void,
): RosterSender {
  return (
    o.send ?? ((c) => execSender(c, o.env ?? process.env, o.fleetHome, say))
  )(client);
}

function syncLines(s: SyncResult): string[] {
  const lines = [...s.done, ...s.failed];
  if (s.shared.length > 0) lines.push(`shared with ${s.shared.join(", ")}`);
  for (const u of s.unreached)
    lines.push(
      `not reached: ${u.name}: ${u.reason} (it catches up at its next sync)`,
    );
  return lines;
}

function syncJson(s: SyncResult) {
  return {
    done: s.done,
    failed: s.failed,
    shared: s.shared,
    unreached: s.unreached,
    members: s.roster.members.filter((m) => !m.removed).map((m) => m.name),
  };
}

/** Run a sync and say what it did; a problem is reported, never thrown. */
async function share(
  client: HcClient,
  self: SelfCore,
  o: MembersOptions,
): Promise<SyncResult | undefined> {
  try {
    const said: string[] = [];
    const send = senderFor(client, o, (l) => said.push(l));
    const s = await syncFleet(client, self, send, {
      fleetHome: o.fleetHome,
      now: o.now,
      addresses: o.addresses,
      tailscale: o.tailscale,
      dial: o.dial,
      tailscaleStatus: o.tailscaleStatus,
      checkHostKey: o.checkHostKey,
      learnHostKey: o.learnHostKey,
    });
    s.done.push(...said);
    return s;
  } catch (e) {
    o.err(
      `note: the change is saved here but was not shared yet (${e instanceof Error ? e.message : String(e)}); the watcher shares it at its next sync`,
    );
    return undefined;
  }
}

/**
 * Record a change a `sector` command made (added, renamed, removed) and share it with every
 * reachable machine. Does nothing with a core that does not give its id (an old core).
 */
export async function shareChange(
  client: HcClient,
  o: MembersOptions,
  change: { id: string; name: string; removed: boolean },
  self?: SelfCore | null,
): Promise<void> {
  const me = self === undefined ? await selfCore(client) : self;
  if (me === null) return;
  const now = (o.now ?? Date.now)();
  writeRoster(
    recordChange(readRoster(o.fleetHome), change, me.name, now),
    o.fleetHome,
  );
  const s = await share(client, me, o);
  if (s === undefined) return;
  for (const l of syncLines(s)) o.out(l);
  for (const l of await shareSecrets(client, o)) o.out(l);
}

/** The id of the machine a name means: this core's machine of that name, else a member's. */
export function idFor(
  name: string,
  machines: MachineView[],
  roster: Roster,
): string | undefined {
  return (
    machines.find((m) => m.name === name)?.id ??
    roster.members.find((m) => !m.removed && m.name === name)?.id
  );
}

/** Every member as this machine sees it, or null when the core does not give its id. */
export async function membersHere(
  client: HcClient,
  machines: MachineView[],
  fleetHome?: string,
): Promise<{ self: SelfCore; rows: MemberRow[]; roster: Roster } | null> {
  const self = await selfCore(client);
  if (self === null) return null;
  const roster = observeCore(readRoster(fleetHome), self, machines, Date.now());
  return {
    self,
    rows: memberRows(roster, self, machines, readAddFailures(fleetHome)),
    roster,
  };
}

/** One `sector ls` line for a member. */
export function memberLine(r: MemberRow): string {
  const name = plainText(r.name).padEnd(24);
  if (r.how === "this_machine") return `${name} this machine`;
  if (r.how === "direct")
    return `${name} ${(r.state ?? "").padEnd(12)} ${r.target ?? ""}${r.by_tailscale ? "  reached by Tailscale" : ""}${r.why === undefined ? "" : `  ${r.why}`}`;
  if (r.how === "through")
    return `${name} ${"through".padEnd(12)} ${r.through}${r.target === undefined ? "" : ` (${r.target} from there)`}`;
  return `${name} ${"not added".padEnd(12)} ${r.why ?? ""}`;
}

export const SYNC_MEMBERS_USAGE = "Usage: fleetctl sector sync [--json]";
export const MERGE_USAGE =
  "Usage: fleetctl sector merge --json  (reads a member list on standard input)";
export const RENAME_USAGE =
  "Usage: fleetctl sector rename <machine> <new-name> [--json]";

/** `fleetctl sector sync [--json]`: apply the member list here and share it with every reachable machine. */
export async function runSectorSync(
  args: string[],
  o: MembersOptions,
): Promise<number> {
  if (args.some((a) => a !== "--json")) {
    o.err(SYNC_MEMBERS_USAGE);
    return 1;
  }
  const json = args.includes("--json");
  return withClient(
    o,
    json,
    async (client) => {
      const self = await selfCore(client);
      if (self === null) {
        const message =
          "this machine's herdr-core does not give its id; update herdr-core";
        if (json)
          o.err(JSON.stringify({ error: { kind: "no_core_id", message } }));
        else o.err(`fleetctl sector sync: no_core_id: ${message}`);
        return 1;
      }
      const said: string[] = [];
      const send = senderFor(client, o, (l) => said.push(l));
      const s = await syncFleet(client, self, send, {
        fleetHome: o.fleetHome,
        now: o.now,
        addresses: o.addresses,
        tailscale: o.tailscale,
        dial: o.dial,
        tailscaleStatus: o.tailscaleStatus,
        checkHostKey: o.checkHostKey,
        learnHostKey: o.learnHostKey,
      });
      s.done.push(...said);
      const secretLines = await shareSecrets(client, o);
      if (json) o.out(JSON.stringify({ ...syncJson(s), secrets: secretLines }));
      else {
        const lines = syncLines(s);
        if (lines.length === 0 && secretLines.length === 0)
          o.out("nothing to share: no other machine is connected");
        for (const l of [...lines, ...secretLines]) o.out(l);
      }
      return s.failed.length > 0 ? 1 : 0;
    },
    "sector sync",
  );
}

async function readAllStdin(): Promise<string> {
  return await Bun.stdin.text();
}

/**
 * `fleetctl sector merge --json`: what another machine's sync runs here. Merges the list on
 * standard input into this machine's, applies it to this core, prints this machine's list. It
 * never sends the list on, so two machines syncing at once cannot loop.
 */
export async function runSectorMerge(
  args: string[],
  o: MembersOptions,
): Promise<number> {
  if (args.length !== 1 || args[0] !== "--json") {
    o.err(MERGE_USAGE);
    return 1;
  }
  let incoming: Roster;
  let projects: unknown;
  try {
    const raw = JSON.parse(await (o.readInput ?? readAllStdin)());
    incoming = parseRoster(raw);
    projects = raw?.projects;
  } catch {
    o.err(
      JSON.stringify({
        error: {
          kind: "bad_input",
          message: "standard input is not a member list",
        },
      }),
    );
    return 1;
  }
  return withClient(
    o,
    true,
    async (client) => {
      const self = await selfCore(client);
      if (self === null) {
        o.err(
          JSON.stringify({
            error: {
              kind: "no_core_id",
              message: "this machine's herdr-core does not give its id",
            },
          }),
        );
        return 1;
      }
      const a = await applyRoster(client, self, {
        fleetHome: o.fleetHome,
        incoming,
        now: o.now,
        addresses: o.addresses,
        tailscale: o.tailscale,
        dial: o.dial,
        tailscaleStatus: o.tailscaleStatus,
        checkHostKey: o.checkHostKey,
        learnHostKey: o.learnHostKey,
      });
      const homeDir = getFleetHome({ fleetHome: o.fleetHome });
      const done = [...a.done, ...mergeProjectMarks(homeDir, projects)];
      o.out(
        JSON.stringify({
          roster: a.roster,
          done,
          failed: a.failed,
          projects: readProjectMarks(homeDir),
        }),
      );
      return 0;
    },
    "sector merge",
  );
}

/**
 * `fleetctl sector rename <machine> <new-name>`: a new name for a machine on every machine. This
 * core's entry is renamed (when it holds one) and the change is shared; each other machine renames
 * its own entry and keeps its own way of reaching it.
 */
export async function runSectorRename(
  args: string[],
  o: MembersOptions,
): Promise<number> {
  const json = args.includes("--json");
  const names = args.filter((a) => a !== "--json");
  const [from, to] = names;
  if (
    names.length !== 2 ||
    names.some((n) => n.startsWith("-")) ||
    from === undefined ||
    to === undefined ||
    from === "" ||
    to === "" ||
    /[\s/]/.test(to)
  ) {
    o.err(RENAME_USAGE);
    return 1;
  }
  const fail = (kind: string, message: string): number => {
    if (json) o.err(JSON.stringify({ error: { kind, message } }));
    else o.err(`fleetctl sector rename: ${kind}: ${message}`);
    return 1;
  };
  return withClient(
    o,
    json,
    async (client) => {
      const self = await selfCore(client);
      if (self === null)
        return fail(
          "no_core_id",
          "this machine's herdr-core does not give its id; update herdr-core",
        );
      const machines = (await listSectors(client)).machines;
      const roster = observeCore(
        readRoster(o.fleetHome),
        self,
        machines,
        Date.now(),
      );
      const id = idFor(from, machines, roster);
      if (id === undefined)
        return fail("not_found", `no machine called ${from} in this fleet`);
      if (from !== to && idFor(to, machines, roster) !== undefined)
        return fail("name_taken", `a machine is already called ${to}`);
      const local = machines.find((m) => m.id === id);
      if (local !== undefined && local.name !== to)
        await client.call("machine.rename", {
          machine: local.name,
          new_name: to,
        });
      if (json) {
        const lines: string[] = [];
        await shareChange(
          client,
          { ...o, out: (l) => lines.push(l) },
          { id, name: to, removed: false },
          self,
        );
        o.out(JSON.stringify({ renamed: from, to, notes: lines }));
      } else {
        o.out(`renamed ${from} to ${to}`);
        await shareChange(client, o, { id, name: to, removed: false }, self);
      }
      return 0;
    },
    "sector rename",
  );
}
