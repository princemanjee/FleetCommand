// A made-up fleet for the services tests (task P27.SS1.SH2.T1): each machine has a fleet home of its own and a stand-in
// Docker that keeps containers, volumes and images in memory. The lists really travel between the fleet homes.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import type { ServiceDef } from "../src/mac-services.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import type { DataDocker } from "../src/services-data.ts";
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
  /** The volume or folder at each path in the container. */
  mounts?: Record<string, string>;
  volumes: string[];
  /** What `docker diff` says of it. */
  diff?: string[];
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
  /** Volume -> the move that made it. */
  marks = new Map<string, string>();
  /** Changes an archive on its way in, to damage it. */
  damage: ((files: Record<string, string>) => void) | undefined;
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

/** A small tar writer: one folder with files. A long name goes in a PAX header, as Docker writes it. */
export function tarOf(base: string, files: Record<string, string>): Buffer {
  const entry = (name: string, type: string, body: Buffer): Buffer => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write("0000644\0", 100);
    h.write("0001750\0", 108);
    h.write("0001750\0", 116);
    h.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    h.write("00000000000\0", 136);
    h.write("        ", 148);
    h.write(type, 156);
    h.write("ustar\x0000", 257);
    const sum = h.reduce((n, x) => n + x, 0);
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
    return Buffer.concat([h, body, pad]);
  };
  const long = (name: string) => {
    const body = ` path=${name}\n`;
    let n = body.length;
    while (String(n).length + body.length !== n)
      n = String(n).length + body.length;
    return entry("pax", "x", Buffer.from(`${n}${body}`));
  };
  return Buffer.concat([
    entry(`${base}/`, "5", Buffer.alloc(0)),
    ...Object.entries(files).flatMap(([name, body]) => {
      const path = `${base}/${name}`;
      return [
        ...(path.length > 100 ? [long(path)] : []),
        entry(path, "0", Buffer.from(body)),
      ];
    }),
    Buffer.alloc(1024),
  ]);
}

function untar(b: Buffer): { base: string; files: Record<string, string> } {
  const files: Record<string, string> = {};
  let base = "";
  let long = "";
  for (let at = 0; b[at]; ) {
    const h = b.subarray(at, at + 512);
    const size = Number.parseInt(h.toString("latin1", 124, 135), 8);
    const body = b.toString("utf8", at + 512, at + 512 + size);
    const type = String.fromCharCode(h[156] as number);
    const name = long || h.toString("utf8", 0, 100).replace(/\0.*$/s, "");
    long = "";
    if (type === "x") long = body.slice(body.indexOf("=") + 1, -1);
    else if (type === "5") base = name.slice(0, -1);
    else files[name.slice(base.length + 1)] = body;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return { base, files };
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
    const op = args[1] === "data" ? ` ${JSON.parse(o.input ?? "{}").op}` : "";
    const line = `${machine}: fleetctl ${args.join(" ")}${op}`;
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
    if (args[1] !== "merge" && args[1] !== "data") return ok();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runServicesCommand(args.slice(1), {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome: m.home,
      docker: this.dataDocker(m),
      readStdin: () => o.input ?? "",
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  /** Archives go in and out of the made-up volumes as real tar files. */
  private dataDocker(m: FakeMachine): DataDocker {
    const at = (container: string, path: string) =>
      m.volumes.get(m.boxes.get(container)?.mounts?.[path] ?? "");
    return {
      run: async (a) => {
        const line = `${m.name}: docker ${a.join(" ")}`;
        this.calls.push(line);
        if (this.failing(line)) return no("it was made to fail");
        return this.docker(m, a);
      },
      async *read(container, path) {
        const files = at(container, path);
        if (files === undefined) throw new Error("Could not find the file");
        const whole = tarOf(posix.basename(path), files);
        for (let i = 0; i < whole.length; i += 700)
          yield whole.subarray(i, i + 700);
      },
      async write(container, folder, archive) {
        const { base, files } = untar(readFileSync(archive));
        m.damage?.(files);
        Object.assign(at(container, posix.join(folder, base)) ?? {}, files);
      },
    };
  }

  private docker(m: FakeMachine, a: string[]): Ran {
    const name = a.at(-1) as string;
    const box = m.boxes.get(name);
    const missing = no(`Error: No such container: ${name}`);
    switch (a[0]) {
      case "diff":
        return box ? ok((box.diff ?? []).join("\n")) : missing;
      case "ps": {
        const volume = (a[2] as string).slice("volume=".length);
        return ok(
          [...m.boxes]
            .filter(([, b]) => b.running && b.volumes.includes(volume))
            .map(([n]) => n)
            .join("\n"),
        );
      }
      case "volume":
        if (a[1] === "create") {
          m.volumes.set(name, {});
          m.marks.set(name, (a[3] as string).slice("fleet.move=".length));
          return ok(name);
        }
        if (!m.volumes.has(name)) return no("Error: no such volume");
        if (a[1] === "rm") m.volumes.delete(name);
        return ok(m.marks.get(name));
      case "container":
        if (a[3] === "{{json .Mounts}}")
          return box
            ? ok(
                JSON.stringify(
                  Object.entries(box.mounts ?? {}).map(([to, v]) => ({
                    Type: "volume",
                    Name: v,
                    Source: v,
                    Destination: to,
                  })),
                ),
              )
            : missing;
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
          mounts: Object.fromEntries(
            all("--volume").map((v) => {
              const [from = "", to = ""] = v.split(":");
              return [to, from];
            }),
          ),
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
