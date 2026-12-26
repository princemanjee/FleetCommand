// A made-up fleet for the services tests (task P27.SS1.SH2.T1): each machine has a fleet home of its own and a stand-in
// Docker that keeps containers, volumes and images in memory. The lists really travel between the fleet homes.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import type { ServiceDef } from "../src/mac-services.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import type { Facts, FactsRequest } from "../src/services-facts.ts";
import type {
  FleetMachine,
  Ran,
  RunOptions,
  ServicesFleet,
} from "../src/services-fleet.ts";

export interface Box {
  running: boolean;
  image: string;
  labels: Record<string, string>;
  restart: string;
  env: string[];
  volumes: string[];
}

export class FakeMachine {
  readonly home = mkdtempSync(join(tmpdir(), "svc-fleet-"));
  docker = { installed: true, running: true, os: "linux", memory_mb: 16_000 };
  freeMemory = 8000;
  freeDisk = 100_000;
  os = "macOS";
  away: string | undefined;
  boxes = new Map<string, Box>();
  images = new Set<string>();
  /** Volume -> what is in it. */
  volumes = new Map<string, Record<string, string>>();
  busy = new Set<number>();
  secrets = new Set<string>();
  programs = new Set<string>();
  /** Whether a container that runs here answers its probe. */
  answers = true;

  constructor(readonly name: string) {
    writeFleetSettings(this.home, {
      ...defaultFleetSettings("darwin"),
      sector: `sector-${name}`,
    });
  }

  facts(q: FactsRequest): Facts {
    const of = <T extends string | number>(xs: T[], has: (x: T) => boolean) =>
      Object.fromEntries(xs.map((x) => [String(x), has(x)]));
    return {
      host: `${this.name}-host`,
      sector: `sector-${this.name}`,
      os: this.os,
      free_memory_mb: this.freeMemory,
      free_disk_mb: this.freeDisk,
      docker: this.docker,
      containers: [...this.boxes]
        .filter(([n]) => q.containers.includes(n))
        .map(([name, b]) => ({
          name,
          state: b.running ? "running" : "exited",
          image: b.image,
          service: b.labels["fleet.service"] ?? "",
          definition: b.labels["fleet.definition"] ?? "",
        })),
      programs: of(q.programs, (p) => this.programs.has(p)),
      ports: of(q.ports, (p) => this.busy.has(p)),
      secrets: of(q.secrets, (s) => this.secrets.has(s)),
    };
  }
}

const ok = (out = ""): Ran => ({ code: 0, out, err: "" });
const no = (err: string): Ran => ({ code: 1, out: "", err });

export class FakeFleet implements ServicesFleet {
  readonly here: string;
  readonly all: Map<string, FakeMachine>;
  /** Every program run, as `<machine>: <words>`. */
  readonly calls: string[] = [];
  /** A program whose words hold this fails, on its first run or on each one. */
  fail: { words: string; always?: boolean } | undefined;

  constructor(...names: string[]) {
    this.all = new Map(names.map((n) => [n, new FakeMachine(n)]));
    this.here = names[0] as string;
  }
  get machines(): FleetMachine[] {
    return [...this.all.values()].map((m) => ({
      name: m.name,
      here: m.name === this.here,
      ...(m.away ? { away: m.away } : {}),
    }));
  }
  at(name: string): FakeMachine {
    return this.all.get(name) as FakeMachine;
  }
  close(): void {}

  private failing(line: string): boolean {
    if (!this.fail || !line.includes(this.fail.words)) return false;
    if (!this.fail.always) this.fail = undefined;
    return true;
  }

  async run(machine: string, argv: string[]): Promise<Ran> {
    const line = `${machine}: ${argv.join(" ")}`;
    this.calls.push(line);
    if (this.failing(line)) return no("it was made to fail");
    return this.docker(this.at(machine), argv.slice(1));
  }

  async fleetctl(
    machine: string,
    args: string[],
    o: RunOptions = {},
  ): Promise<Ran> {
    const line = `${machine}: fleetctl ${args.join(" ")}`;
    this.calls.push(line);
    const m = this.at(machine);
    if (m.away) return no(m.away);
    if (this.failing(line)) return no("it was made to fail");
    if (args[0] === "run")
      return this.docker(m, args.slice(args.indexOf("--") + 2));
    if (args[1] === "facts")
      return ok(JSON.stringify(m.facts(JSON.parse(o.input ?? "{}"))));
    if (args[1] === "probe") {
      const def = JSON.parse(o.input ?? "{}") as ServiceDef;
      const up = m.boxes.get(def.container?.name ?? "")?.running;
      return up && m.answers ? ok("HTTP 200\n") : no("no answer");
    }
    if (args[1] !== "merge") return ok();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runServicesCommand(args.slice(1), {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome: m.home,
      readStdin: () => o.input ?? "",
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  private docker(m: FakeMachine, a: string[]): Ran {
    const name = a.at(-1) as string;
    const box = m.boxes.get(name);
    const missing = no(`Error: No such container: ${name}`);
    switch (a[0]) {
      case "container":
        return box
          ? ok(
              [
                box.running ? "running" : "exited",
                box.image,
                box.labels["fleet.service"] ?? "",
                box.labels["fleet.definition"] ?? "",
                box.restart,
              ].join("\t"),
            )
          : missing;
      case "image":
        return m.images.has(name) ? ok() : no("No such image");
      case "pull":
        m.images.add(name);
        return ok();
      case "create": {
        const all = (flag: string) =>
          a.flatMap((x, i) => (x === flag ? [a[i + 1] as string] : []));
        const made = all("--name")[0] as string;
        if (m.boxes.has(made)) return no("the name is in use");
        const volumes = all("--volume").map((v) => v.split(":")[0] as string);
        for (const v of volumes) if (!m.volumes.has(v)) m.volumes.set(v, {});
        m.boxes.set(made, {
          running: false,
          image: name,
          labels: Object.fromEntries(
            all("--label").map((l) => l.split("=") as [string, string]),
          ),
          restart: all("--restart")[0] as string,
          env: all("--env"),
          volumes,
        });
        return ok();
      }
      case "update":
        if (!box) return missing;
        box.restart = a[2] as string;
        return ok();
      case "start":
        if (!box) return missing;
        box.running = true;
        return ok();
      case "stop":
        if (!box) return missing;
        box.running = false;
        return ok();
      case "rm":
        m.boxes.delete(name);
        return ok();
      case "rename":
        m.boxes.set(name, m.boxes.get(a[1] as string) as Box);
        m.boxes.delete(a[1] as string);
        return ok();
    }
    return no(`the stand-in Docker does not know ${a[0]}`);
  }
}
