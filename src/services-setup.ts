// Choosing the machines for a service and setting it up there (task P27.SS1.SH2.T1).
//
// `choices` says for every service which machines can run it, and why the others cannot. `planChange` turns a choice
// into steps, which are shown before anything is done; `runSteps` does them one after the other and, when one fails, puts
// the ones before it back in the opposite order and says why.
//
// Some services are one thing: a group of containers from one compose file, or two sites that one container serves. They
// are a `Unit` here, move together and are written into the list together (task P27.SS1.SH2.T3). How its containers are
// made is read from what runs (services-read.ts) each time, unless FleetCommand made them.
//
// The order for a container: look again, get the image, make it, start it, wait until it answers, tell every machine,
// and only then stop the old one. A container whose data must be kept is stopped before its data is copied, so nothing
// is written meanwhile; the new one starts with the copy when every checksum is the same (services-data.ts). The old
// container and its data stay where they were, stopped. No volume and no data that was there before is ever deleted.
// A secret's value reaches Docker in its environment only (`fleetctl run --secret`): it is on no command line, in no
// step's text and in no file.
import {
  boxesOf,
  type ContainerDef,
  EVERY,
  type ServiceDef,
  type ServicesFile,
} from "./mac-services.ts";
import { hostOf, noteAnswer, readCheck } from "./services.ts";
import { Group, type InPlace } from "./services-boxes.ts";
import {
  askData,
  type Carried,
  clearCopy,
  copyData,
  count,
  type DataSeen,
  kept as keptOf,
  sameData,
  size,
  whyNoCopy,
} from "./services-data.ts";
import { type Facts, factsRequest, whyNot } from "./services-facts.ts";
import {
  type FleetMachine,
  machineNamed,
  type ServicesFleet,
  said,
  syncList,
} from "./services-fleet.ts";
import { machinesOf } from "./services-join.ts";
import { moveService } from "./services-move.ts";
import { lastPart, type ReadService } from "./services-read.ts";
import { fleetNameOf, readList, stamped, writeList } from "./services-store.ts";
import type { TarSum } from "./tar-sum.ts";

export { createArgs } from "./services-boxes.ts";

export interface SetupContext {
  fleetHome: string;
  fleet: ServicesFleet;
  sleep?: (ms: number) => Promise<void>;
  /** How long the new one has to answer (default 90 s; five minutes for a group). */
  probeWithinMs?: number;
}

export interface Step {
  text: string;
  /** Does it, and says in a few words what came of it. Throws when it failed. */
  run(): Promise<string>;
  /** Puts back what `run` did, also when it failed half way. Says what it put back; empty: nothing was to do. */
  undo?(): Promise<string>;
}

export interface Change {
  primary?: string;
  /** Null: no backup. */
  backup?: string | null;
}

export interface Plan {
  service: string;
  /** Every service that this moves, the one asked for too. */
  together: string[];
  from: string | null;
  to: string | null;
  backup: string | null;
  /** Why it is not done at all. */
  refused?: string;
  /** What to know before saying yes: what happens to the data, what is away meanwhile. */
  notes: string[];
  steps: Step[];
}

// ------------------------------------------------------------ what each machine can run

type Answer = Facts | { away: string };

/** Ask one machine what it has. */
export async function askFacts(
  fleet: ServicesFleet,
  m: FleetMachine,
  defs: ServiceDef[],
): Promise<Answer> {
  if (m.away) return { away: m.away };
  const r = await fleet.fleetctl(m.name, ["services", "facts", "-"], {
    timeoutMs: 45_000,
    input: JSON.stringify(factsRequest(defs)),
  });
  try {
    const v = JSON.parse(r.out) as Facts;
    if (v.docker && v.programs && v.paths) return v;
  } catch {}
  return {
    away: `its fleetctl did not say what it has (${said(r)}); bring it to this version: fleetctl upgrade`,
  };
}

export interface ChoiceRow {
  name: string;
  primary: string | null;
  backup: string | null;
  choices: { machine: string; ok: boolean; why: string }[];
  /** The services that move with it. */
  together: string[];
}
export interface ChoicesView {
  here: string;
  machines: { name: string; here: boolean; away: string | null }[];
  services: ChoiceRow[];
}

/** What moves as one: a service, the ones that are part of it, and its containers as they are made now. */
interface Unit {
  /** The service that has the definition. */
  lead: ServiceDef;
  names: string[];
  /** Its definition was just read, from containers FleetCommand did not make. */
  read?: ReadService;
  /** Why it is not known how it is made, with what to do. */
  problem?: string;
}

const leadOf = (list: ServicesFile, s: ServiceDef): ServiceDef =>
  (s.with && list.services.find((x) => x.name === s.with)) || s;

/** These services' units, by the lead's name. Machines that run one whose definition is read are asked for it. */
async function unitsOf(
  c: SetupContext,
  list: ServicesFile,
  services: ServiceDef[] = list.services,
): Promise<Map<string, Unit>> {
  const leads = [...new Set(services.map((s) => leadOf(list, s)))];
  const units = new Map(
    leads.map((lead): [string, Unit] => [
      lead.name,
      {
        lead,
        names: list.services
          .filter((s) => s === lead || s.with === lead.name)
          .map((s) => s.name),
      },
    ]),
  );
  const ask = new Map<string, ServiceDef[]>();
  for (const lead of leads) {
    if (!lead.read_from || lead.container) continue;
    const on = primaryOf(lead, list, c.fleetHome);
    if (on === null)
      (units.get(lead.name) as Unit).problem =
        "how it is made is read from its running containers, and it runs nowhere; start it on one machine first";
    else ask.set(on, [...(ask.get(on) ?? []), lead]);
  }
  await Promise.all(
    [...ask].map(async ([on, defs]) => {
      const got = await readOn(c, on, defs, false).catch((e) =>
        String(e.message),
      );
      for (const lead of defs) {
        const unit = units.get(lead.name) as Unit;
        const r =
          typeof got === "string"
            ? undefined
            : got.find((x) => x.name === lead.name);
        // What FleetCommand made is in the list; what runs has this machine's own names for its volumes.
        if (lead.containers && (r === undefined || r.ours)) continue;
        if (r === undefined || r.problem) {
          unit.problem = `how it is made could not be read on ${on}: ${r?.problem ?? got}`;
          continue;
        }
        unit.read = r;
        unit.lead = { ...lead, containers: r.containers, read_on: on };
      }
    }),
  );
  return units;
}

/** The definitions of these services, from the machine that runs them. */
async function readOn(
  c: SetupContext,
  on: string,
  defs: ServiceDef[],
  store: boolean,
): Promise<ReadService[]> {
  const m = c.fleet.machines.find((x) => x.name === on);
  if (m === undefined) throw new Error("it is not one of the fleet's machines");
  if (m.away) throw new Error(m.away);
  const r = await c.fleet.fleetctl(on, ["services", "read", "-"], {
    timeoutMs: 60_000,
    input: JSON.stringify({
      services: defs.map((d) => ({ name: d.name, from: d.read_from })),
      store,
    }),
  });
  try {
    const v = JSON.parse(r.out) as ReadService[];
    if (r.code === 0 && Array.isArray(v)) return v;
  } catch {}
  throw new Error(
    /^Usage/m.test(`${r.err}\n${r.out}`)
      ? "its fleetctl is older than this; bring it to this version: fleetctl upgrade"
      : said(r),
  );
}

/** Every service with every machine: whether it can run it there, else the reason. */
export async function choices(c: SetupContext): Promise<ChoicesView> {
  const list = readList(c.fleetHome) ?? { services: [] };
  const units = await unitsOf(c, list);
  const leads = [...units.values()].map((u) => u.lead);
  const answers = new Map(
    await Promise.all(
      c.fleet.machines.map(
        async (m) => [m.name, await askFacts(c.fleet, m, leads)] as const,
      ),
    ),
  );
  return {
    here: c.fleet.here,
    machines: c.fleet.machines.map((m) => ({
      name: m.name,
      here: m.here,
      away: m.away ?? null,
    })),
    services: list.services.map((s) => {
      const u = units.get(leadOf(list, s).name) as Unit;
      const primary = primaryOf(u.lead, list, c.fleetHome);
      return {
        name: s.name,
        primary,
        backup: u.lead.backup ?? null,
        choices: c.fleet.machines.map((m) => {
          const why =
            m.name === primary
              ? undefined
              : (u.problem ??
                whyNot(
                  u.lead,
                  m.name,
                  answers.get(m.name) as Answer,
                  u.read !== undefined,
                ));
          return { machine: m.name, ok: why === undefined, why: why ?? "" };
        }),
        together: u.names.filter((n) => n !== s.name),
      };
    }),
  };
}

function primaryOf(
  s: ServiceDef,
  list: ServicesFile,
  fleetHome: string,
): string | null {
  const h = hostOf(s, fleetHome);
  return h === undefined || h === EVERY
    ? (h ?? null)
    : fleetNameOf(h, list.machines);
}

// ------------------------------------------------------------ the steps

/** Ask the new one until it answers. */
async function untilAnswers(
  c: SetupContext,
  def: ServiceDef,
  machine: string,
): Promise<string> {
  const sleep = c.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const within =
    c.probeWithinMs ?? (boxesOf(def).length > 1 ? 300_000 : 90_000);
  const t0 = Date.now();
  for (;;) {
    const r = await c.fleet.fleetctl(machine, ["services", "probe", "-"], {
      timeoutMs: 30_000,
      input: JSON.stringify(def),
    });
    if (r.code === 0) return r.out.trim() || "it answers";
    if (Date.now() - t0 >= within)
      throw new Error(
        `it did not answer within ${Math.round(within / 1000)} s (${said(r)})`,
      );
    await sleep(2000);
  }
}

/** Change services in the list and tell every machine; `must`: the ones that have to know. */
async function point(
  c: SetupContext,
  names: string[],
  change: (s: ServiceDef) => ServiceDef,
  must: string[],
): Promise<string> {
  const f = readList(c.fleetHome);
  if (f === undefined) throw new Error("the services list is gone");
  writeList(c.fleetHome, {
    ...f,
    services: f.services.map((s) =>
      names.includes(s.name) ? stamped(change(s), c.fleet.here, s.changed) : s,
    ),
  });
  const missed = await syncList(c.fleetHome, c.fleet);
  const bad = missed.filter((m) => must.includes(m.name));
  if (bad.length)
    throw new Error(bad.map((m) => `${m.name}: ${m.why}`).join("; "));
  return missed.length
    ? `done; ${missed.map((m) => m.name).join(", ")} will learn it at the next contact`
    : "every machine knows it";
}

/** `s` on these machines. */
function placed(
  s: ServiceDef,
  to: { host: string | null; backup: string | null },
): ServiceDef {
  const { host: _h, primary: _p, backup: _b, ...rest } = s;
  return {
    ...rest,
    ...(to.host === null ? { primary: null } : { host: to.host }),
    ...(to.backup === null ? {} : { backup: to.backup }),
  };
}

/** A move's own number, in names of volumes and folders. */
const moveId = () => new Date().toISOString().replace(/\D/g, "").slice(0, 17);

/** What a change of a unit needs to know, worked out once. */
interface Way {
  c: SetupContext;
  plan: Plan;
  unit: Unit;
  from: string | null;
  to: string;
}

/** Where its containers find what they reach on the machine they were made on. Undefined: on the new machine itself. */
async function gatewayOf(
  { c, plan, unit: { lead }, to }: Way,
  list: ServicesFile,
): Promise<{ address?: string; refused?: string }> {
  const reaches = boxesOf(lead).some((b) =>
    b.extra_hosts?.some((h) => h.endsWith(":host-gateway")),
  );
  if (!reaches || lead.read_on === undefined) return {};
  const used = (lead.uses ?? []).flatMap((n) => {
    const s = list.services.find((x) => x.name === n);
    const on = s && primaryOf(s, list, c.fleetHome);
    return s && on ? [{ s, on }] : [];
  });
  const machines = [...new Set(used.map((u) => u.on))];
  if (machines.length > 1)
    return {
      refused: `it reaches ${used.map((u) => `${u.s.name} on ${u.on}`).join(" and ")}, and can find only one machine; put them on one machine first`,
    };
  const on = machines[0] ?? lead.read_on;
  if (on === to) return {};
  const m = c.fleet.machines.find((x) => x.name === on);
  const facts: Answer = m
    ? await askFacts(c.fleet, m, [])
    : { away: "it is not one of the fleet's machines" };
  const address = "away" in facts ? undefined : facts.address;
  if (address === undefined)
    return {
      refused: `what it reaches on ${on} could not be found from ${to}: ${"away" in facts ? facts.away : `${on} has no address in a private network; connect it to one, for example with Tailscale`}`,
    };
  for (const { s } of used) {
    const http = s.probe.http?.replace(
      /\/\/(?:127\.0\.0\.1|localhost)(?=[:/]|$)/,
      `//${address}`,
    );
    if (http === undefined || http === s.probe.http) continue;
    const r = await c.fleet.fleetctl(to, ["services", "probe", "-"], {
      timeoutMs: 30_000,
      input: JSON.stringify({ ...s, probe: { ...s.probe, http } }),
    });
    if (r.code !== 0)
      return {
        refused: `it needs ${s.name}, which runs on ${on} and does not answer ${to} at ${new URL(http).host}; let ${s.name} listen on every address of ${on} (0.0.0.0, not 127.0.0.1) and let ${on}'s firewall pass it, or move ${s.name} to ${to} first`,
      };
  }
  plan.notes.push(
    used.length
      ? `${used.map((u) => u.s.name).join(" and ")} stay on ${on}; it reaches them there, at ${address}.`
      : `Programs of ${on} that it uses it goes on reaching there, at ${address}. One that listens for its own machine only (127.0.0.1) does not answer it.`,
  );
  return { address };
}

/** The images that no registry has: they come from the machine that runs it. */
async function imagesToSend(
  { c, plan, unit, from }: Way,
  fresh: string[],
): Promise<
  { from: string; images: Set<string>; ids: Record<string, string> } | undefined
> {
  if (from === null || !fresh.length || !unit.lead.read_from) return undefined;
  const on = async (m: string, args: string[]) =>
    c.fleet.run(m, ["docker", ...args], { timeoutMs: 30_000 });
  const ids = unit.read?.unnamed ?? {};
  const all = [...new Set(boxesOf(unit.lead).map((b) => b.image))];
  const sizes = await Promise.all(
    all.map(async (image): Promise<[string, number] | undefined> => {
      const there = await Promise.all(
        fresh.map((m) => on(m, ["image", "inspect", image])),
      );
      if (there.every((r) => r.code === 0)) return undefined;
      if (
        !ids[image] &&
        (await on(from, ["manifest", "inspect", image])).code === 0
      )
        return undefined;
      const r = await on(from, [
        ...["image", "inspect", "--format", "{{.Size}}"],
        ids[image] ?? image,
      ]);
      // Neither there nor here: Docker's own words at the step say it best.
      return r.code === 0 ? [image, Number(r.out.trim()) || 0] : undefined;
    }),
  );
  const send = sizes.filter((x) => x !== undefined);
  if (!send.length) return undefined;
  const bytes = send.reduce((n, [, b]) => n + b, 0);
  plan.notes.push(
    `${send.length === all.length ? (all.length === 1 ? "Its image is" : "Its images are") : `${send.length} of its images ${send.length === 1 ? "is" : "are"}`} in no registry, so ${send.length === 1 ? "it is" : "they are"} copied from ${from} first, while it still runs there: at most ${size(bytes)}${long(bytes)}.`,
  );
  return { from, images: new Set(send.map(([i]) => i)), ids };
}

/** About how long this much takes between two machines at home, when that is long. */
const long = (bytes: number) => {
  const minutes = Math.round(bytes / (4 * 1024 ** 2) / 60);
  return minutes >= 5 ? `, about ${minutes} minutes` : "";
};

/** What a choice means, step by step. Nothing is changed here. */
export async function planChange(
  c: SetupContext,
  name: string,
  change: Change,
): Promise<Plan> {
  const list = readList(c.fleetHome);
  const asked = list?.services.find((s) => s.name === name);
  const none = (refused: string): Plan => ({
    service: name,
    together: [name],
    from: null,
    to: null,
    backup: null,
    refused,
    notes: [],
    steps: [],
  });
  if (list === undefined || asked === undefined)
    return none(`no service named ${name} in the list`);
  const lead = leadOf(list, asked);
  const from = primaryOf(lead, list, c.fleetHome);
  const wasBackup = lead.backup ?? null;
  const wanted = (n: string) => machineNamed(c.fleetHome, c.fleet, n);
  for (const n of [change.primary, change.backup])
    if (n && wanted(n) === undefined)
      return none(
        `no machine called ${n}; the machines are ${c.fleet.machines.map((m) => m.name).join(", ")}`,
      );
  const to = change.primary ? (wanted(change.primary)?.name ?? null) : from;
  const backup =
    change.backup === undefined
      ? wasBackup
      : change.backup === null
        ? null
        : (wanted(change.backup)?.name ?? null);
  const plan: Plan = {
    service: name,
    together: [name],
    from,
    to,
    backup,
    notes: [],
    steps: [],
  };
  const refuse = (why: string): Plan => ({ ...plan, refused: why, steps: [] });
  if (to !== null && to === backup)
    return refuse(
      `${to} would be both its primary and its backup; choose another backup, or none`,
    );
  if (to === null)
    return refuse("choose its primary first: it is set up nowhere yet");
  if (to === from && backup === wasBackup) return plan;

  // Every machine that gets something new is asked now, and again when the steps run.
  const moves = to !== from;
  const machine = (n: string) =>
    c.fleet.machines.find((m) => m.name === n) as FleetMachine;
  const fresh = [
    ...(moves ? [to] : []),
    ...(backup !== null && backup !== wasBackup && backup !== from
      ? [backup]
      : []),
  ];
  // To take a backup away, nobody has to be asked how it is made.
  const unit: Unit = fresh.length
    ? ((await unitsOf(c, list, [asked])).get(lead.name) as Unit)
    : {
        lead,
        names: list.services
          .filter((s) => s === lead || s.with === lead.name)
          .map((s) => s.name),
      };
  const { lead: def, read } = unit;
  const all = unit.names.join(", ");
  plan.together = unit.names;
  if (unit.problem) return refuse(unit.problem);
  const secretsCome = (read?.secrets.length ?? 0) > 0;
  const check = async (
    n: string,
    come = secretsCome,
  ): Promise<string | undefined> => {
    const facts = await askFacts(c.fleet, machine(n), [def]);
    const why = whyNot(def, n, facts, come);
    return why && `${n} cannot run ${def.name}: ${why}`;
  };
  const whys = await Promise.all(fresh.map((n) => check(n)));
  const why = whys.find((w) => w !== undefined);
  if (why !== undefined) return refuse(why);
  const boxes = boxesOf(def);
  const many = boxes.length > 1;
  if (unit.names.length > 1)
    plan.notes.push(`${unit.names.join(", ")} move together: they are one.`);

  for (const n of fresh)
    plan.steps.push({
      text: `Look again whether ${n} can run it`,
      run: async () => {
        const w = await check(n);
        if (w) throw new Error(w);
        return "it can";
      },
    });
  const kept = boxes.flatMap((b) => keptOf(b.volumes));
  const move =
    moves && from !== null && boxes.length && (kept.length || def.read_from)
      ? moveId()
      : undefined;
  const moveIds = boxes.map(
    (_b, i) => `${move}${many ? String(i).padStart(2, "0") : ""}`,
  );
  /** What the new ones answered. */
  const saw = new Map<string, string>();
  const before = new Map(list.services.map((s) => [s.name, s]));
  const tell: Step = {
    text: `Tell every machine: ${all} ${unit.names.length > 1 ? "run" : "runs"} on ${to}${backup ? `, its backup is ${backup}` : ", without a backup"}`,
    run: async () => {
      // The list says it is up at once, not only after the new machine's next check.
      for (const [n, s] of saw)
        noteAnswer(c.fleetHome, to, { name: n, ok: true, saw: s });
      const told = await point(
        c,
        unit.names,
        (s) => ({
          ...placed(s, { host: to, backup }),
          ...(s.name === def.name && read
            ? { containers: def.containers, read_on: def.read_on }
            : {}),
        }),
        [to, ...(from ? [from] : []), ...(backup ? [backup] : [])],
      );
      // From here on the copy is the service's data: the notes for taking it back go.
      if (move !== undefined)
        for (const id of moveIds)
          await clearCopy(c.fleet, to, id).catch(() => {});
      return told;
    },
    undo: async () => {
      await point(
        c,
        unit.names,
        (s) => {
          const was = before.get(s.name) as ServiceDef;
          return s.name === def.name
            ? was
            : placed(s, { host: was.host ?? null, backup: was.backup ?? null });
        },
        [],
      );
      return `every machine is told: ${from ? `it runs on ${from}` : "it is set up nowhere"}`;
    },
  };
  if (!boxes.length) {
    if (moves) {
      const step = moveProgram(c, name, to, from);
      plan.steps.push({
        ...step,
        run: async () => {
          const answer = await step.run();
          saw.set(name, answer);
          return answer;
        },
      });
      const users = list.services.filter((s) => s.uses?.includes(name));
      if (users.length)
        plan.notes.push(
          `${users.map((s) => s.name).join(", ")} ${users.length > 1 ? "look" : "looks"} for it on ${from ?? "its machine"} and will not find it on ${to}: move ${users.length > 1 ? "them" : "it"} to ${to} next.`,
        );
    }
    if (moves && def.after_move) plan.notes.push(def.after_move);
    plan.steps.push(tell);
    return plan;
  }

  const way: Way = { c, plan, unit, from, to };
  const gateway = moves ? await gatewayOf(way, list) : {};
  if (gateway.refused) return refuse(gateway.refused);
  const send = await imagesToSend(way, fresh);
  if (read?.secrets.length && from !== null)
    plan.steps.push(keepSecrets(way, fresh, check));
  /** A read-only folder is used where it is on the machine its path belongs to. */
  const inPlace =
    (n: string): InPlace =>
    (v) =>
      v.place === "fleet" && v.read_only === true && n === def.read_on;
  const groups = new Map(
    fresh.map((n) => [
      n,
      new Group(c, def, n, boxes, {
        ...(n === to && move ? { move } : {}),
        ...(n === to && gateway.address ? { gateway: gateway.address } : {}),
        ...(send ? { send } : {}),
        inPlace: inPlace(n),
      }),
    ]),
  );
  const group = (n: string) => groups.get(n) as Group;
  const its = many ? `its ${boxes.length} containers` : "its container";
  const images = new Set(boxes.map((b) => b.image));
  for (const n of fresh)
    plan.steps.push({
      text:
        images.size > 1
          ? `Get its ${images.size} images on ${n}`
          : `Get its image on ${n} (${[...images][0]})`,
      run: () => group(n).pull(),
    });
  // The backup first: nothing that runs is touched until everything that can fail beforehand is done.
  for (const n of [...fresh].reverse())
    plan.steps.push({
      text:
        n === backup
          ? `Make ${its} on ${n}, ready but not started`
          : `Make ${its} on ${n}`,
      run: () => group(n).create(),
      undo: () => group(n).uncreate(),
    });
  if (backup !== null && backup === from && moves)
    plan.notes.push(
      `The one on ${from} stays there, stopped, and is the backup.`,
    );
  if (backup !== null && backup !== wasBackup && kept.length)
    plan.notes.push(
      `The backup on ${backup} has no copy of the data yet; keeping one there comes with P27.SS1.SH2.T2.`,
    );
  if (!moves) {
    plan.steps.push(tell);
    return plan;
  }

  if (from !== null) {
    const m = c.fleet.machines.find((x) => x.name === from);
    const a: Answer = m
      ? await askFacts(c.fleet, m, [def])
      : { away: "it is not one of the fleet's machines" };
    const stuck =
      "away" in a
        ? a.away
        : a.docker.running
          ? undefined
          : "Docker does not answer there; start it";
    if (stuck)
      return refuse(`the one on ${from} could not be stopped: ${stuck}`);
  }
  const old = from === null ? undefined : new Group(c, def, from, boxes);
  const theOld = many
    ? `the old one on ${from} (${boxes.length} containers)`
    : `the old one on ${from}`;
  const copy: Step[] = [];
  if (old !== undefined && from !== null && move !== undefined) {
    const looked = await lookAt(way, old, inPlace(to)).catch((e) => reason(e));
    if (typeof looked === "string") return refuse(looked);
    const { seen, carried } = looked;
    const target = await askFacts(c.fleet, machine(to), [def]);
    const no = whyNoCopy(
      seen,
      from,
      to,
      "away" in target ? null : target.free_disk_mb,
      def.needs?.disk_mb ?? 2048,
    );
    if (no) return refuse(no);
    const much = `${size(seen.bytes)} in ${count(seen.files)}`;
    const names = [
      ...new Set(
        carried
          .flat()
          .filter((v) => !v.inside)
          .map((v) => (v.place ? lastPart(v.name) : v.name)),
      ),
    ];
    if (names.length || seen.files)
      plan.notes.push(
        `${def.name} is away while its data is copied from ${from} to ${to}: ${much}${long(seen.bytes)}${names.length ? ` (${names.join(", ")})` : ""}.`,
      );
    plan.notes.push(`The old one and its data stay on ${from}, stopped.`);
    const files = carried
      .flat()
      .filter((v) => v.place === "fleet" && v.read_only)
      .map((v) => lastPart(v.name));
    if (files.length)
      plan.notes.push(
        `${[...new Set(files)].join(", ")} ${new Set(files).size > 1 ? "come" : "comes"} from folders of ${def.read_on}. ${to} gets a copy as ${new Set(files).size > 1 ? "they are" : "it is"} now; what is changed on ${def.read_on} later does not reach it.`,
      );
    if (seen.outside.length)
      plan.notes.push(
        `It also keeps files outside its volumes (${seen.outside.slice(0, 3).join(", ")}${seen.outside.length > 3 ? ` and ${seen.outside.length - 3} more` : ""}); they come along.`,
      );
    if (seen.changed.length)
      plan.notes.push(
        `${count(seen.changed.length)} of its image ${seen.changed.length === 1 ? "was" : "were"} changed inside the old one (${seen.changed.slice(0, 3).join(", ")}); the new one starts with the image's own.`,
      );
    const parts = boxes.flatMap((b, i) =>
      carried[i]?.length
        ? [
            {
              id: moveIds[i] as string,
              container: b.name,
              volumes: carried[i],
              from,
              to,
            },
          ]
        : [],
    );
    const packed: TarSum[][] = [];
    copy.push(
      {
        text: `Stop ${theOld}`,
        run: () => old.stop(),
        undo: () => old.unstop(),
      },
      ...(parts.length
        ? [
            {
              text: `Copy its data from ${from} to ${to} (${much})`,
              run: async () => {
                for (const o of parts)
                  try {
                    packed.push(await copyData(c.fleet, o));
                  } finally {
                    await clearCopy(c.fleet, from, o.id).catch(() => {});
                  }
                return "copied";
              },
            },
            {
              text: "Compare the copy with the old data: files, sizes and checksums",
              run: async () => {
                let [files, bytes] = [0, 0];
                for (const [i, o] of parts.entries()) {
                  const same = await sameData(
                    c.fleet,
                    o,
                    packed[i] as TarSum[],
                  );
                  files += same.files;
                  bytes += same.bytes;
                }
                return `the same: ${count(files)}, ${size(bytes)}, every checksum`;
              },
            },
          ]
        : []),
    );
  }
  const news = group(to);
  for (const v of boxes.flatMap((b) => b.volumes ?? []))
    if (from !== null && v.data === "fresh")
      plan.notes.push(
        `${v.name} starts empty on ${to}; the one on ${from} stays as it is.`,
      );
  if (def.after_move) plan.notes.push(def.after_move);
  const join = def.fleet_user ? machinesOf(boxes) : [];
  const inFleet = async (on: string, op: "join" | "leave") => {
    const r = await c.fleet.fleetctl(on, ["services", op, "-"], {
      timeoutMs: 600_000,
      input: JSON.stringify({ user: def.fleet_user, machines: join }),
    });
    if (r.code !== 0) throw new Error(`${on}: ${said(r)}`);
  };
  // A service that did not answer before is not asked to answer now, but the unit's own always is.
  const down = new Set(
    (from === null ? undefined : readCheck(c.fleetHome, from))?.answers
      .filter((a) => !a.ok)
      .map((a) => a.name),
  );
  const answering = list.services.filter(
    (s) =>
      unit.names.includes(s.name) && (s.name === def.name || !down.has(s.name)),
  );
  if (join.length && from !== null)
    plan.steps.push({
      text: `Take ${join.map((m) => m.name).join(", ")} out of the machines of ${from}`,
      run: async () => {
        await inFleet(from, "leave");
        return "done";
      },
      undo: async () => {
        await inFleet(from, "join");
        return `they are machines of ${from} again`;
      },
    });
  plan.steps.push(...copy, {
    text: many
      ? `Start them on ${to}, one after the other`
      : `Start it on ${to}`,
    run: () => news.start(),
    undo: () => news.unstart(),
  });
  if (join.length)
    plan.steps.push({
      text: `Add ${join.map((m) => m.name).join(", ")} to the machines of ${to}`,
      run: async () => {
        await inFleet(to, "join");
        return "done";
      },
      undo: async () => {
        await inFleet(to, "leave");
        return `they are taken out of ${to}'s machines`;
      },
    });
  plan.steps.push(
    {
      text: `Wait until ${answering.length > 1 ? `${answering.map((s) => s.name).join(", ")} answer` : "it answers"} on ${to}`,
      run: async () => {
        for (const s of answering)
          saw.set(
            s.name,
            await untilAnswers(
              c,
              s.name === def.name
                ? def
                : { ...s, containers: def.containers as ContainerDef[] },
              to,
            ),
          );
        return [...new Set(saw.values())].join("; ");
      },
    },
    tell,
  );
  if (old !== undefined && move === undefined) {
    plan.steps.push({
      text: `Stop ${theOld}`,
      run: () => old.stop(),
      undo: () => old.unstop(),
    });
  }
  return plan;
}

/** What each of its containers takes along, and how much that is. A string: why it cannot be moved. */
async function lookAt(
  { c, unit: { lead }, from }: Way,
  old: Group,
  inPlace: InPlace,
): Promise<{ seen: DataSeen; carried: Carried[][] } | string> {
  const boxes = boxesOf(lead);
  try {
    const gone = await old.lacking();
    if (gone.length)
      return `there is no container ${gone.join(", ")} on ${from}, so its data cannot be found`;
    // A volume that several of them use travels once, with the first.
    const had = new Set<string>();
    const carried = boxes.map((b) =>
      keptOf(b.volumes).filter((v): v is Carried => {
        if (v.place === "repo" || inPlace(v) || had.has(v.name)) return false;
        had.add(v.name);
        return true;
      }),
    );
    const looks = await Promise.all(
      boxes.map((b, i) => {
        const its = carried[i] as Carried[];
        return askData<DataSeen>(
          c.fleet,
          from as string,
          {
            op: "look",
            container: b.name,
            volumes: its,
            also: (b.volumes ?? [])
              .filter((v) => !its.includes(v))
              .map((v) => v.path),
            with: boxes.map((x) => x.name),
          },
          120_000,
        );
      }),
    );
    for (const [i, l] of looks.entries())
      carried[i]?.push(
        ...l.outside.map(
          (path): Carried => ({ name: path, path, inside: true }),
        ),
      );
    const every = <
      K extends "outside" | "changed" | "unlisted" | "shared" | "single",
    >(
      k: K,
    ) => [...new Set(looks.flatMap((l) => l[k]))];
    return {
      carried,
      seen: {
        bytes: looks.reduce((n, l) => n + l.bytes, 0),
        files: looks.reduce((n, l) => n + l.files, 0),
        counted: looks.every((l) => l.counted),
        outside: every("outside"),
        changed: every("changed"),
        unlisted: every("unlisted"),
        shared: every("shared"),
        single: every("single"),
        free_mb: looks[0]?.free_mb ?? null,
      },
    };
  } catch (e) {
    return `its data could not be looked at: ${reason(e)}`;
  }
}

/** Its secret settings go from the containers into the secret store, there and on every machine that gets them. */
function keepSecrets(
  { c, unit, from }: Way,
  fresh: string[],
  check: (n: string, come?: boolean) => Promise<string | undefined>,
): Step {
  const { lead, read } = unit;
  const secrets = (read as ReadService).secrets;
  const on = from as string;
  return {
    text: `Keep its ${secrets.length === 1 ? "secret setting" : `${secrets.length} secret settings`} (passwords, keys) in the secret store of ${[on, ...fresh].join(", ")}`,
    run: async () => {
      const [now] = await readOn(c, on, [lead], true);
      if (now?.problem) throw new Error(now.problem);
      if (JSON.stringify(now?.containers) !== JSON.stringify(lead.containers))
        throw new Error(
          `it was changed on ${on} meanwhile; choose again to see the steps as they are now`,
        );
      // This machine reaches the others; a store that has a name already keeps it when the value is the same.
      await c.fleet.fleetctl(c.fleet.here, ["secret", "sync"], {
        timeoutMs: 120_000,
      });
      for (const n of fresh) {
        const m = c.fleet.machines.find((x) => x.name === n) as FleetMachine;
        const facts = await askFacts(c.fleet, m, [lead]);
        for (const s of secrets)
          if ("away" in facts || !facts.secrets[s])
            await c.fleet.fleetctl(n, ["secret", "pull", s], {
              timeoutMs: 60_000,
            });
        const w = await check(n, false);
        if (w) throw new Error(w);
      }
      return "they are there; none is shown anywhere";
    },
  };
}

/** A service that is a program, not a container: `services move` does it, with its own way back. */
function moveProgram(
  c: SetupContext,
  name: string,
  to: string,
  from: string | null,
): Step {
  return {
    text: from
      ? `Move it from ${from} to ${to}: stop it, start it there, wait until it answers`
      : `Start it on ${to} and wait until it answers`,
    run: async () => {
      if (from === null) {
        const r = await c.fleet.fleetctl(to, ["services", "start", name], {
          timeoutMs: 120_000,
        });
        if (r.code !== 0) throw new Error(said(r));
        const def = readList(c.fleetHome)?.services.find(
          (s) => s.name === name,
        ) as ServiceDef;
        return untilAnswers(c, def, to);
      }
      const errs: string[] = [];
      const ok = await moveService(name, to, {
        out: () => {},
        err: (l) => errs.push(l),
        fleetHome: c.fleetHome,
        exec: async (host, argv, timeoutMs) => {
          const m = machineNamed(c.fleetHome, c.fleet, host)?.name ?? host;
          const r =
            argv[0] === "fleetctl"
              ? await c.fleet.fleetctl(m, argv.slice(1), { timeoutMs })
              : await c.fleet.run(m, argv, { timeoutMs });
          return { code: r.code, stdout: r.out || r.err };
        },
        machines: async () =>
          c.fleet.machines.filter((m) => !m.away).map((m) => m.name),
        ...(c.sleep ? { sleep: c.sleep } : {}),
      });
      if (!ok) throw new Error(errs.join("; ") || "it was not moved");
      return "it answers there";
    },
  };
}

// ------------------------------------------------------------ doing them

export type StepState = "waiting" | "running" | "done" | "failed" | "undone";
export interface StepNow {
  text: string;
  state: StepState;
  result: string;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Do the steps in order; `see` is told after every change. A step that fails puts back what was done, last first. */
export async function runSteps(
  steps: Step[],
  see: (now: StepNow[]) => void = () => {},
): Promise<{ ok: boolean; why: string; steps: StepNow[] }> {
  const now = steps.map(
    (s): StepNow => ({ text: s.text, state: "waiting", result: "" }),
  );
  const set = (i: number, state: StepState, result: string) => {
    now[i] = { ...(now[i] as StepNow), state, result };
    see(now);
  };
  for (const [i, s] of steps.entries()) {
    set(i, "running", "");
    try {
      set(i, "done", await s.run());
    } catch (e) {
      const failed = reason(e);
      set(i, "failed", failed);
      const left: string[] = [];
      for (let k = i; k >= 0; k--) {
        const undo = (steps[k] as Step).undo;
        if (undo === undefined) continue;
        try {
          const back = await undo();
          if (k < i && back) set(k, "undone", back);
          else if (back) set(k, "failed", `${failed}; ${back}`);
        } catch (e2) {
          left.push(`${(steps[k] as Step).text}: ${reason(e2)}`);
        }
      }
      return {
        ok: false,
        why: `${(steps[i] as Step).text}: ${failed}. ${
          left.length
            ? `Not everything could be put back: ${left.join("; ")}`
            : "Everything is as it was before."
        }`,
        steps: now,
      };
    }
  }
  return { ok: true, why: "", steps: now };
}
