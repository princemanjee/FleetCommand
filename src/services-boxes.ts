// The containers of one service on one machine, as the steps of a move handle them (tasks P27.SS1.SH2.T1 and T3): one
// container, or a group that shares networks and volumes. A group starts in the order its containers wait for each other
// and stops the other way round. Each call that changes something has one that puts it back, also after half of it.
import type { ContainerDef, ServiceDef } from "./mac-services.ts";
import { askData, isFolder, sendImage } from "./services-data.ts";
import { type ContainerSeen, definitionId, ours } from "./services-facts.ts";
import { type Ran, type ServicesFleet, said } from "./services-fleet.ts";

export interface BoxContext {
  fleet: ServicesFleet;
  sleep?: (ms: number) => Promise<void>;
}

/** The volume keeps its data where it is and is used there: a read-only one on the machine its path belongs to. */
export type InPlace = (v: { read_only?: boolean; place?: string }) => boolean;

export interface CreateOptions {
  /** The machine's own name for a volume or folder, where it differs from the definition's. */
  names?: Record<string, string>;
  /** Its volumes get a copy of the data: Docker must not put the image's own files in them first. */
  copied?: boolean;
  /** The address behind `host-gateway` when what it reaches there runs on another machine. */
  gateway?: string;
  platform?: string;
}

/** A health check as Docker's command line takes it: one line for the container's shell. */
function healthArgs(h: ContainerDef["health"]): string[] {
  if (h === undefined) return [];
  const [kind, ...words] = h.test;
  if (kind === "NONE") return ["--no-healthcheck"];
  const line =
    kind === "CMD"
      ? words.map((w) => `'${w.replaceAll("'", "'\\''")}'`).join(" ")
      : words.join(" ");
  const time = (flag: string, ms?: number) => (ms ? [flag, `${ms}ms`] : []);
  return [
    ...(line ? ["--health-cmd", line] : []),
    ...time("--health-interval", h.interval_ms),
    ...time("--health-timeout", h.timeout_ms),
    ...time("--health-start-period", h.start_ms),
    ...(h.retries ? ["--health-retries", String(h.retries)] : []),
  ];
}

/** The arguments that make this container, not started. A secret is named only: Docker reads it from its environment. */
export function createArgs(
  service: string,
  c: ContainerDef,
  o: CreateOptions = {},
): string[] {
  const pairs = (flag: string, xs: string[] = []) =>
    xs.flatMap((x) => [flag, x]);
  const [net] = c.networks ?? [];
  const platform = c.platform ?? o.platform;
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
        const own =
          o.copied && v.data !== "fresh" && !v.place && !isFolder(v.name);
        const how = [v.read_only ? "ro" : "", own ? "nocopy" : ""];
        const words = how.filter(Boolean).join(",");
        return `${o.names?.[v.name] ?? v.name}:${v.path}${words && `:${words}`}`;
      }),
    ),
    ...pairs(
      "--env",
      Object.entries(c.env ?? {}).map(([k, v]) => `${k}=${v}`),
    ),
    ...pairs("--env", Object.keys(c.secrets ?? {})),
    ...pairs(
      "--add-host",
      (c.extra_hosts ?? []).map((h) =>
        o.gateway ? h.replace(/host-gateway$/, o.gateway) : h,
      ),
    ),
    ...(platform ? ["--platform", platform] : []),
    ...(net ? ["--network", net.name] : []),
    ...pairs("--network-alias", net?.aliases),
    ...(c.user === undefined ? [] : ["--user", c.user]),
    ...(c.workdir ? ["--workdir", c.workdir] : []),
    ...(c.hostname ? ["--hostname", c.hostname] : []),
    ...(c.cpus ? ["--cpus", String(c.cpus)] : []),
    ...(c.stop_s === undefined ? [] : ["--stop-timeout", String(c.stop_s)]),
    ...(c.memory_mb ? ["--memory", `${c.memory_mb}m`] : []),
    ...(c.shm_mb ? ["--shm-size", `${c.shm_mb}m`] : []),
    ...pairs("--cap-add", c.cap_add),
    ...pairs("--cap-drop", c.cap_drop),
    ...(c.init ? ["--init"] : []),
    ...healthArgs(c.health),
    // Docker takes one word here; the others go before the arguments.
    ...(c.entrypoint ? ["--entrypoint", c.entrypoint[0] ?? ""] : []),
    c.image,
    ...(c.entrypoint?.slice(1) ?? []),
    ...(c.args ?? []),
  ];
}

/** What the containers of a group share on one machine. */
interface Shared {
  names: Record<string, string>;
  /** Networks this move made. */
  networks: string[];
  platforms: Map<string, string>;
}

/** One container on one machine. */
class Container {
  private made = false;
  private roomFor: string | undefined;
  private renamed: string | undefined;
  private started = false;
  private stopped: string | undefined;
  private rule = "no";

  constructor(
    private readonly g: Group,
    readonly box: ContainerDef,
    private readonly shared: Shared,
    /** What is behind the move's number for this one; empty for a service of one container. */
    private readonly nth: string,
  ) {}

  private docker(args: string[], timeoutMs = 60_000): Promise<Ran> {
    return this.g.docker(args, timeoutMs);
  }
  private must(args: string[], timeoutMs?: number): Promise<Ran> {
    return this.g.must(args, timeoutMs);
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

  async create(): Promise<string> {
    const { g, box, shared } = this;
    const was = await this.seen();
    if (was !== undefined) {
      if (!ours(g.def, was, box))
        throw new Error(
          `a container called ${was.name} that FleetCommand did not make is there`,
        );
      // One made by hand from the same image, stopped by an earlier move, is used as it is.
      if (
        g.o.move === undefined &&
        (was.service === "" || was.definition === definitionId(box))
      )
        return "it is there already";
      if (was.state === "running")
        throw new Error(`an older ${was.name} is running there`);
      const old = `${was.name}-old-${Date.now()}`;
      await this.must(["rename", was.name, old]);
      this.renamed = old;
    }
    // What another container of the group uses too is there already.
    const volumes = (box.volumes ?? []).filter((v) => {
      if (g.o.inPlace?.(v)) shared.names[v.name] = v.name;
      return shared.names[v.name] === undefined;
    });
    // A folder's path is the machine's own (`~` is its home), so that machine is asked.
    if (
      volumes.length > 0 &&
      (g.o.move !== undefined ||
        volumes.some((v) => v.place || v.name.startsWith("~")))
    ) {
      this.roomFor = `${g.o.move ?? Date.now()}${this.nth}`;
      Object.assign(
        shared.names,
        await askData<Record<string, string>>(g.c.fleet, g.machine, {
          op: "make",
          id: this.roomFor,
          volumes,
          data: g.o.move !== undefined,
        }),
      );
    }
    const platform = shared.platforms.get(box.image);
    const args = createArgs(g.def.name, box, {
      names: shared.names,
      copied: g.o.move !== undefined,
      ...(g.o.gateway ? { gateway: g.o.gateway } : {}),
      ...(platform ? { platform } : {}),
    });
    const secrets = Object.entries(box.secrets ?? {}).flatMap(([k, name]) => [
      "--secret",
      `${name}=${k}`,
    ]);
    const r = secrets.length
      ? await g.c.fleet.fleetctl(
          g.machine,
          ["run", ...secrets, "--", ...args],
          { timeoutMs: 60_000 },
        )
      : await this.docker(args.slice(1));
    if (r.code !== 0) throw new Error(said(r));
    this.made = true;
    for (const n of (box.networks ?? []).slice(1))
      await this.must([
        ...["network", "connect"],
        ...(n.aliases ?? []).flatMap((a) => ["--alias", a]),
        n.name,
        box.name,
      ]);
    return this.renamed ? `made; the older one is ${this.renamed} now` : "made";
  }

  async uncreate(): Promise<string> {
    const did: string[] = [];
    if (this.made) {
      await this.must(["rm", this.box.name]); // without --volumes: no volume goes with it
      this.made = false;
      did.push("the new container is removed");
    }
    if (this.renamed) {
      await this.must(["rename", this.renamed, this.box.name]);
      this.renamed = undefined;
      did.push("the older one has its name back");
    }
    return did.join("; ");
  }

  /** After every container of the group is gone: a volume that one still has cannot be removed. */
  async unmake(): Promise<string> {
    if (this.roomFor === undefined) return "";
    const gone = await askData<string[]>(this.g.c.fleet, this.g.machine, {
      op: "unmake",
      id: this.roomFor,
    });
    this.roomFor = undefined;
    return gone.length ? "the copy of its data there is removed" : "";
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
    // `restarting` is one that ends and is started again and again.
    if (was.state !== "running" && was.state !== "restarting")
      return "it does not run";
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

export interface GroupOptions {
  /** The move whose copy of the data these get; they then start with volumes of their own. */
  move?: string;
  inPlace?: InPlace;
  gateway?: string;
  /** Images no registry has: brought from this machine. `ids`: the ones without a name there. */
  send?: { from: string; images: Set<string>; ids: Record<string, string> };
}

/** How long a container of a group may take until the next one can start. */
const READY_MS = 180_000;

export class Group {
  readonly boxes: Container[];
  private readonly shared: Shared = {
    names: {},
    networks: [],
    platforms: new Map(),
  };

  constructor(
    readonly c: BoxContext,
    readonly def: ServiceDef,
    readonly machine: string,
    defs: ContainerDef[],
    readonly o: GroupOptions = {},
  ) {
    this.boxes = defs.map(
      (b, i) =>
        new Container(
          this,
          b,
          this.shared,
          defs.length > 1 ? String(i).padStart(2, "0") : "",
        ),
    );
  }

  docker(args: string[], timeoutMs = 60_000): Promise<Ran> {
    return this.c.fleet.run(this.machine, ["docker", ...args], { timeoutMs });
  }
  async must(args: string[], timeoutMs?: number): Promise<Ran> {
    const r = await this.docker(args, timeoutMs);
    if (r.code !== 0) throw new Error(said(r));
    return r;
  }

  /** What came of each, every sentence once. */
  private async each(
    boxes: Container[],
    f: (b: Container) => Promise<string>,
  ): Promise<string> {
    const did = new Set<string>();
    for (const b of boxes)
      try {
        did.add(await f(b));
      } catch (e) {
        if (this.boxes.length === 1) throw e;
        throw new Error(
          `${b.box.name}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    return [...did].filter(Boolean).join("; ");
  }

  /** The same for putting back: one that fails keeps none of the others from it. */
  private async back(
    boxes: Container[],
    f: (b: Container) => Promise<string>,
  ): Promise<string> {
    const did = new Set<string>();
    const left: string[] = [];
    for (const b of boxes)
      try {
        did.add(await f(b));
      } catch (e) {
        left.push(e instanceof Error ? e.message : String(e));
      }
    if (left.length) throw new Error([...new Set(left)].join("; "));
    return [...did].filter(Boolean).join("; ");
  }
  private get turned(): Container[] {
    return [...this.boxes].reverse();
  }

  async pull(): Promise<string> {
    const images = [...new Set(this.boxes.map((b) => b.box.image))];
    const did = new Set<string>();
    for (const [i, image] of images.entries()) {
      did.add(await this.image(image, i));
      if (!this.o.send?.images.has(image)) continue;
      // It may be for another processor; Docker starts it anyway, but wants to be told.
      const at = await this.docker([
        ...["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}"],
        image,
      ]);
      if (at.code === 0 && at.out.trim())
        this.shared.platforms.set(image, at.out.trim());
    }
    return [...did].join("; ");
  }

  private async image(image: string, nth: number): Promise<string> {
    const had = await this.docker(["image", "inspect", image]);
    if (had.code === 0) return "it is there already";
    const { send } = this.o;
    if (send?.images.has(image)) {
      const id = send.ids[image];
      if (id) {
        const r = await this.c.fleet.run(
          send.from,
          ["docker", "tag", id, image],
          { timeoutMs: 60_000 },
        );
        if (r.code !== 0) throw new Error(`${send.from}: ${said(r)}`);
      }
      const much = await sendImage(this.c.fleet, {
        id: `${Date.now()}${String(nth).padStart(2, "0")}`,
        image,
        from: send.from,
        to: this.machine,
      });
      return `copied from ${send.from} (${much})`;
    }
    const r = await this.docker(["pull", "--quiet", image], 600_000);
    if (r.code === 124)
      throw new Error(
        "it took longer than 10 minutes; what came is kept, so try again",
      );
    if (r.code !== 0) throw new Error(said(r));
    return "it is there now";
  }

  async create(): Promise<string> {
    const wanted = new Set(
      this.boxes.flatMap((b) => (b.box.networks ?? []).map((n) => n.name)),
    );
    for (const n of wanted) {
      if (n === "host" || n === "none") continue;
      if ((await this.docker(["network", "inspect", n])).code === 0) continue;
      await this.must(["network", "create", n]);
      this.shared.networks.push(n);
    }
    return this.each(this.boxes, (b) => b.create());
  }

  async uncreate(): Promise<string> {
    const did = [
      await this.back(this.turned, (b) => b.uncreate()),
      await this.back(this.turned, (b) => b.unmake()),
    ];
    while (this.shared.networks.length)
      await this.must(["network", "rm", this.shared.networks.pop() as string]);
    return did.filter(Boolean).join("; ");
  }

  /** Wait until another container of the group is so far that `b` can start. */
  private async ready(b: Container): Promise<void> {
    const sleep =
      this.c.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    for (const a of b.box.after ?? []) {
      const until = Date.now() + READY_MS;
      for (;;) {
        const r = await this.must([
          "container",
          "inspect",
          "--format",
          "{{.State.Status}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
          a.name,
        ]);
        const [state, code, health] = r.out.trim().split(/\s+/);
        if (a.until === "done" ? state === "exited" : state === "running") {
          if (a.until === "started" || (a.until === "done" && code === "0"))
            break;
          if (a.until === "healthy" && (health ?? "healthy") === "healthy")
            break;
        }
        if (a.until === "done" && state === "exited")
          throw new Error(`${a.name}, which it waits for, ended with ${code}`);
        if (Date.now() > until)
          throw new Error(
            `${a.name}, which it waits for, was not ready within ${READY_MS / 60_000} minutes (${[state, health].filter(Boolean).join(", ")})`,
          );
        await sleep(1000);
      }
    }
  }

  start(): Promise<string> {
    return this.each(this.boxes, async (b) => {
      await this.ready(b);
      return b.start();
    });
  }
  unstart = () => this.back(this.turned, (b) => b.unstart());
  stop = () => this.each(this.turned, (b) => b.stop());
  unstop = () => this.back(this.boxes, (b) => b.unstop());

  /** The ones of its containers that are not there. */
  async lacking(): Promise<string[]> {
    const seen = await Promise.all(this.boxes.map((b) => b.seen()));
    return this.boxes
      .filter((_b, i) => seen[i] === undefined)
      .map((b) => b.box.name);
  }
}
