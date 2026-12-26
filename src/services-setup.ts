// Choosing the machines for a service and setting it up there (task P27.SS1.SH2.T1).
//
// `choices` says for every service which machines can run it, and why the others cannot. `planChange` turns a choice
// into steps, which are shown before anything is done; `runSteps` does them one after the other and, when one fails, puts
// the ones before it back in the opposite order and says why.
//
// The order for a container: look again, get the image, make it, start it, wait until it answers, tell every machine,
// and only then stop the old one. A container whose data must be kept is stopped before its data is copied, so nothing
// is written meanwhile; the new one starts with the copy when every checksum is the same (services-data.ts). The old
// container and its data stay where they were, stopped. No volume and no data that was there before is ever deleted.
// A secret's value reaches Docker in its environment only (`fleetctl run --secret`): it is on no command line, in no
// step's text and in no file.
import {
  type ContainerDef,
  EVERY,
  type ServiceDef,
  type ServicesFile,
} from "./mac-services.ts";
import { hostOf, noteAnswer } from "./services.ts";
import {
  askData,
  clearCopy,
  copyData,
  count,
  type DataSeen,
  isFolder,
  kept as keptOf,
  sameData,
  size,
  whyNoCopy,
} from "./services-data.ts";
import {
  type ContainerSeen,
  definitionId,
  type Facts,
  factsRequest,
  ours,
  whyNot,
} from "./services-facts.ts";
import {
  type FleetMachine,
  machineNamed,
  type Ran,
  type ServicesFleet,
  said,
  syncList,
} from "./services-fleet.ts";
import { moveService } from "./services-move.ts";
import { fleetNameOf, readList, stamped, writeList } from "./services-store.ts";
import type { TarSum } from "./tar-sum.ts";

export interface SetupContext {
  fleetHome: string;
  fleet: ServicesFleet;
  sleep?: (ms: number) => Promise<void>;
  /** How long the new one has to answer (default 90 s). */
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
    if (v.docker && v.programs) return v;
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
}
export interface ChoicesView {
  here: string;
  machines: { name: string; here: boolean; away: string | null }[];
  services: ChoiceRow[];
}

/** Every service with every machine: whether it can run it there, else the reason. */
export async function choices(c: SetupContext): Promise<ChoicesView> {
  const list = readList(c.fleetHome) ?? { services: [] };
  const answers = new Map(
    await Promise.all(
      c.fleet.machines.map(
        async (m) =>
          [m.name, await askFacts(c.fleet, m, list.services)] as const,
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
      const primary = primaryOf(s, list, c.fleetHome);
      return {
        name: s.name,
        primary,
        backup: s.backup ?? null,
        choices: c.fleet.machines.map((m) => {
          const why =
            m.name === primary
              ? undefined
              : whyNot(s, m.name, answers.get(m.name) as Answer);
          return { machine: m.name, ok: why === undefined, why: why ?? "" };
        }),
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

/** The arguments that make this container, not started. A secret is named only: Docker reads it from its environment. */
export function createArgs(
  service: string,
  c: ContainerDef,
  /** The machine's own name for a volume or folder, where it differs from the definition's. */
  names: Record<string, string> = {},
  /** Its volumes get a copy of the data: Docker must not put the image's own files in them first. */
  copied = false,
): string[] {
  const pairs = (flag: string, xs: string[] = []) =>
    xs.flatMap((x) => [flag, x]);
  return [
    "docker",
    "create",
    "--name",
    c.name,
    // Only the one that runs may come back by itself with Docker; `start` sets the list's own rule.
    "--restart",
    "no",
    ...pairs("--label", [
      `fleet.service=${service}`,
      `fleet.definition=${definitionId(c)}`,
    ]),
    ...pairs("--publish", c.ports),
    ...pairs(
      "--volume",
      (c.volumes ?? []).map((v) => {
        const own = copied && v.data !== "fresh" && !isFolder(v.name);
        return `${names[v.name] ?? v.name}:${v.path}${own ? ":nocopy" : ""}`;
      }),
    ),
    ...pairs(
      "--env",
      Object.entries(c.env ?? {}).map(([k, v]) => `${k}=${v}`),
    ),
    ...pairs("--env", Object.keys(c.secrets ?? {})),
    ...pairs("--add-host", c.extra_hosts),
    c.image,
    ...(c.args ?? []),
  ];
}

/** One container on one machine, as the steps handle it. */
class Container {
  private made = false;
  private roomFor: string | undefined;
  private renamed: string | undefined;
  private started = false;
  private stopped: string | undefined;

  constructor(
    private readonly c: SetupContext,
    private readonly def: ServiceDef,
    readonly machine: string,
    /** The move whose copy of the data this one gets; it then starts with volumes of its own. */
    private readonly move?: string,
  ) {}

  private get box(): ContainerDef {
    return this.def.container as ContainerDef;
  }

  private docker(args: string[], timeoutMs = 60_000): Promise<Ran> {
    return this.c.fleet.run(this.machine, ["docker", ...args], { timeoutMs });
  }

  private async must(args: string[], timeoutMs?: number): Promise<Ran> {
    const r = await this.docker(args, timeoutMs);
    if (r.code !== 0) throw new Error(said(r));
    return r;
  }

  /** The container of this name that is there now. */
  async seen(): Promise<ContainerSeen | undefined> {
    const r = await this.docker([
      "container",
      "inspect",
      "--format",
      '{{.State.Status}}\t{{.Config.Image}}\t{{index .Config.Labels "fleet.service"}}\t{{index .Config.Labels "fleet.definition"}}\t{{.HostConfig.RestartPolicy.Name}}',
      this.box.name,
    ]);
    if (r.code !== 0) {
      if (/no such container/i.test(r.err)) return undefined;
      throw new Error(said(r));
    }
    const [state = "", image = "", service = "", definition = "", rule = ""] =
      r.out.trim().split("\t");
    this.rule = rule || "no";
    return { name: this.box.name, state, image, service, definition };
  }
  private rule = "no";

  async pull(): Promise<string> {
    const had = await this.docker(["image", "inspect", this.box.image]);
    if (had.code === 0) return "it is there already";
    const r = await this.docker(["pull", "--quiet", this.box.image], 600_000);
    if (r.code === 124)
      throw new Error(
        "it took longer than 10 minutes; what came is kept, so try again",
      );
    if (r.code !== 0) throw new Error(said(r));
    return "it is there now";
  }

  async create(): Promise<string> {
    const was = await this.seen();
    if (was !== undefined) {
      if (!ours(this.def, was))
        throw new Error(
          `a container called ${was.name} that FleetCommand did not make is there`,
        );
      // One made by hand from the same image, stopped by an earlier move, is used as it is.
      if (
        this.move === undefined &&
        (was.service === "" || was.definition === definitionId(this.box))
      )
        return "it is there already";
      if (was.state === "running")
        throw new Error(`an older ${was.name} is running there`);
      const old = `${was.name}-old-${Date.now()}`;
      await this.must(["rename", was.name, old]);
      this.renamed = old;
    }
    const volumes = this.box.volumes ?? [];
    let names: Record<string, string> = {};
    // A folder's path is the machine's own (`~` is its home), so that machine is asked.
    if (
      this.move !== undefined ||
      volumes.some((v) => v.name.startsWith("~"))
    ) {
      this.roomFor = this.move ?? String(Date.now());
      names = await askData(this.c.fleet, this.machine, {
        op: "make",
        id: this.roomFor,
        volumes,
        data: this.move !== undefined,
      });
    }
    const args = createArgs(
      this.def.name,
      this.box,
      names,
      this.move !== undefined,
    );
    const secrets = Object.entries(this.box.secrets ?? {}).flatMap(
      ([k, name]) => ["--secret", `${name}=${k}`],
    );
    const r = secrets.length
      ? await this.c.fleet.fleetctl(
          this.machine,
          ["run", ...secrets, "--", ...args],
          { timeoutMs: 60_000 },
        )
      : await this.docker(args.slice(1));
    if (r.code !== 0) throw new Error(said(r));
    this.made = true;
    return this.renamed ? `made; the older one is ${this.renamed} now` : "made";
  }

  async uncreate(): Promise<string> {
    const did: string[] = [];
    if (this.made) {
      await this.must(["rm", this.box.name]); // without --volumes: no volume goes with it
      this.made = false;
      did.push("the new container is removed");
    }
    if (this.roomFor !== undefined) {
      const gone = await askData<string[]>(this.c.fleet, this.machine, {
        op: "unmake",
        id: this.roomFor,
      });
      this.roomFor = undefined;
      if (gone.length) did.push("the copy of its data there is removed");
    }
    if (this.renamed) {
      await this.must(["rename", this.renamed, this.box.name]);
      this.renamed = undefined;
      did.push("the older one has its name back");
    }
    return did.join("; ");
  }

  async start(): Promise<string> {
    if ((await this.seen())?.state === "running") return "it runs already";
    this.started = true;
    await this.must([
      "update",
      "--restart",
      this.box.restart ?? "unless-stopped",
      this.box.name,
    ]);
    await this.must(["start", this.box.name]);
    return "started";
  }

  async unstart(): Promise<string> {
    if (!this.started) return "";
    await this.must(["update", "--restart", "no", this.box.name]);
    await this.must(["stop", this.box.name], 90_000);
    this.started = false;
    return "the new one is stopped";
  }

  async stop(): Promise<string> {
    const was = await this.seen();
    if (was === undefined) return "there is none";
    if (was.state !== "running") return "it does not run";
    this.stopped = this.rule;
    // `always` would bring it back at Docker's next start, beside the new one.
    await this.must(["update", "--restart", "no", this.box.name]);
    await this.must(["stop", this.box.name], 90_000);
    return "stopped; it and its data stay there";
  }

  async unstop(): Promise<string> {
    if (this.stopped === undefined) return "";
    await this.must(["update", "--restart", this.stopped, this.box.name]);
    await this.must(["start", this.box.name]);
    this.stopped = undefined;
    return "the old one runs again";
  }
}

/** Ask the new one until it answers. */
async function untilAnswers(
  c: SetupContext,
  def: ServiceDef,
  machine: string,
): Promise<string> {
  const sleep = c.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const within = c.probeWithinMs ?? 90_000;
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

/** Write one service's machines into the list and tell every machine; `must`: the ones that have to know. */
async function point(
  c: SetupContext,
  name: string,
  to: { host: string | null; backup: string | null },
  must: string[],
): Promise<string> {
  const f = readList(c.fleetHome);
  if (f === undefined) throw new Error("the services list is gone");
  writeList(c.fleetHome, {
    ...f,
    services: f.services.map((s) => {
      if (s.name !== name) return s;
      const { host: _h, primary: _p, backup: _b, ...rest } = s;
      return stamped(
        {
          ...rest,
          ...(to.host === null ? { primary: null } : { host: to.host }),
          ...(to.backup === null ? {} : { backup: to.backup }),
        },
        c.fleet.here,
      );
    }),
  });
  const missed = await syncList(c.fleetHome, c.fleet);
  const bad = missed.filter((m) => must.includes(m.name));
  if (bad.length)
    throw new Error(bad.map((m) => `${m.name}: ${m.why}`).join("; "));
  return missed.length
    ? `done; ${missed.map((m) => m.name).join(", ")} will learn it at the next contact`
    : "every machine knows it";
}

/** A move's own number, in names of volumes and folders. */
const moveId = () => new Date().toISOString().replace(/\D/g, "").slice(0, 17);

/** What a choice means, step by step. Nothing is changed here. */
export async function planChange(
  c: SetupContext,
  name: string,
  change: Change,
): Promise<Plan> {
  const list = readList(c.fleetHome);
  const def = list?.services.find((s) => s.name === name);
  const none = (refused: string): Plan => ({
    service: name,
    from: null,
    to: null,
    backup: null,
    refused,
    notes: [],
    steps: [],
  });
  if (list === undefined || def === undefined)
    return none(`no service named ${name} in the list`);
  const from = primaryOf(def, list, c.fleetHome);
  const wasBackup = def.backup ?? null;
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
  const check = async (n: string): Promise<string | undefined> => {
    const why = whyNot(def, n, await askFacts(c.fleet, machine(n), [def]));
    return why && `${n} cannot run ${name}: ${why}`;
  };
  const whys = await Promise.all(fresh.map(check));
  const why = whys.find((w) => w !== undefined);
  if (why !== undefined) return refuse(why);

  for (const n of fresh)
    plan.steps.push({
      text: `Look again whether ${n} can run it`,
      run: async () => {
        const w = await check(n);
        if (w) throw new Error(w);
        return "it can";
      },
    });
  const kept = keptOf(def.container?.volumes);
  const move = moves && from !== null && kept.length ? moveId() : undefined;
  /** What the new one answered. */
  let saw: string | undefined;
  const tell: Step = {
    text: `Tell every machine: ${name} runs on ${to}${backup ? `, its backup is ${backup}` : ", without a backup"}`,
    run: async () => {
      // The list says it is up at once, not only after the new machine's next check.
      if (saw !== undefined)
        noteAnswer(c.fleetHome, to, { name, ok: true, saw });
      const told = await point(c, name, { host: to, backup }, [
        to,
        ...(from ? [from] : []),
        ...(backup ? [backup] : []),
      ]);
      // From here on the copy is the service's data: the notes for taking it back go.
      if (move !== undefined)
        await clearCopy(c.fleet, to, move).catch(() => {});
      return told;
    },
    undo: async () => {
      await point(c, name, { host: from, backup: wasBackup }, []);
      return `every machine is told: ${from ? `it runs on ${from}` : "it is set up nowhere"}`;
    },
  };
  if (def.container === undefined) {
    if (moves) {
      const step = moveProgram(c, name, to, from);
      plan.steps.push({
        ...step,
        run: async () => {
          saw = await step.run();
          return saw;
        },
      });
    }
    plan.steps.push(tell);
    return plan;
  }

  const image = def.container.image;
  const boxes = new Map(
    fresh.map((n) => [
      n,
      new Container(c, def, n, n === to ? move : undefined),
    ]),
  );
  const box = (n: string) => boxes.get(n) as Container;
  for (const n of fresh)
    plan.steps.push({
      text: `Get its image on ${n} (${image})`,
      run: () => box(n).pull(),
    });
  // The backup first: nothing that runs is touched until everything that can fail beforehand is done.
  for (const n of [...fresh].reverse())
    plan.steps.push({
      text:
        n === backup
          ? `Make its container on ${n}, ready but not started`
          : `Make its container on ${n}`,
      run: () => box(n).create(),
      undo: () => box(n).uncreate(),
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
  const old = from === null ? undefined : new Container(c, def, from);
  const copy: Step[] = [];
  if (old !== undefined && from !== null && move !== undefined) {
    const box = def.container.name;
    let seen: DataSeen;
    try {
      if ((await old.seen()) === undefined)
        return refuse(
          `there is no container ${box} on ${from}, so its data cannot be found`,
        );
      seen = await askData<DataSeen>(
        c.fleet,
        from,
        { op: "look", container: box, volumes: def.container.volumes ?? [] },
        120_000,
      );
    } catch (e) {
      return refuse(
        `its data could not be looked at: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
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
    plan.notes.push(
      `${name} is away while its data is copied from ${from} to ${to}: ${much} (${kept.map((v) => v.name).join(", ")}).`,
      `The old one and its data stay on ${from}, stopped.`,
    );
    if (seen.changed.length)
      plan.notes.push(
        `${count(seen.changed.length)} of its image ${seen.changed.length === 1 ? "was" : "were"} changed inside the old one (${seen.changed.slice(0, 3).join(", ")}); the new one starts with the image's own.`,
      );
    const o = { id: move, container: box, volumes: kept, from, to };
    let packed: TarSum[] = [];
    copy.push(
      {
        text: `Stop the old one on ${from}`,
        run: () => old.stop(),
        undo: () => old.unstop(),
      },
      {
        text: `Copy its data from ${from} to ${to} (${much})`,
        run: async () => {
          try {
            packed = await copyData(c.fleet, o);
          } finally {
            await clearCopy(c.fleet, from, move).catch(() => {});
          }
          return "copied";
        },
      },
      {
        text: "Compare the copy with the old data: files, sizes and checksums",
        run: () => sameData(c.fleet, o, packed),
      },
    );
  }
  const news = box(to);
  for (const v of def.container.volumes ?? [])
    if (from !== null && v.data === "fresh")
      plan.notes.push(
        `${v.name} starts empty on ${to}; the one on ${from} stays as it is.`,
      );
  plan.steps.push(
    ...copy,
    {
      text: `Start it on ${to}`,
      run: () => news.start(),
      undo: () => news.unstart(),
    },
    {
      text: `Wait until it answers on ${to}`,
      run: async () => {
        saw = await untilAnswers(c, def, to);
        return saw;
      },
    },
    tell,
  );
  if (old !== undefined && move === undefined) {
    plan.steps.push({
      text: `Stop the old one on ${from}`,
      run: () => old.stop(),
      undo: () => old.unstop(),
    });
  }
  return plan;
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

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
      const failed = why(e);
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
          left.push(`${(steps[k] as Step).text}: ${why(e2)}`);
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
