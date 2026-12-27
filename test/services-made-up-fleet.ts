// A made-up fleet for the services tests (task P27.SS1.SH2.T1): each machine has a fleet home of its own and a stand-in
// Docker that keeps containers, volumes and images in memory. The lists really travel between the fleet homes.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import { boxesOf, type ServiceDef } from "../src/mac-services.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import type { DataDocker } from "../src/services-data.ts";
import type { Facts, FactsRequest } from "../src/services-facts.ts";
import { readServicesHere } from "../src/services-read.ts";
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
  /** What `docker inspect` says of it, for one whose definition is read. */
  seen?: { Config?: object; HostConfig?: object; NetworkSettings?: object };
  /** The machine's folders and files it only reads, by their path in the container. */
  readOnly?: string[];
  /** It ran once and ended with this. */
  ended?: number;
  /** Files it keeps outside its volumes: path -> content. */
  own?: Record<string, string>;
  /** All that `docker create` was given. */
  words?: string[];
  networks?: string[];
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
  networks = new Set<string>();
  /** What an image is, for `docker image inspect`. */
  imageInfo = new Map<string, object>();
  /** Images that a registry has; not there: every one. */
  registry: Set<string> | undefined;
  /** The values its secret store keeps. */
  kept = new Map<string, string>();
  paths = new Set<string>();
  env = new Set<string>();
  address: string | undefined;
  /** The containers in its list of machines. */
  joined = new Set<string>();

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
      paths: of(q.paths ?? [], (x) => this.paths.has(x)),
      env: of(q.env ?? [], (x) => this.env.has(x)),
      ...(this.address ? { address: this.address } : {}),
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
  // One file has the name "" and no folder around it.
  if (files[""] !== undefined)
    return Buffer.concat([
      entry(base, "0", Buffer.from(files[""])),
      Buffer.alloc(1024),
    ]);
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
    else if (!base) {
      base = name;
      files[""] = body;
    } else files[name.slice(base.length + 1)] = body;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return { base, files };
}

/** What is at a path of the real disk, as the files of a made-up volume. */
function onDisk(at: string): Record<string, string> {
  if (statSync(at).isFile()) return { "": readFileSync(at, "utf8") };
  return Object.fromEntries(
    readdirSync(at, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const full = join(e.parentPath, e.name);
        return [
          full.slice(at.length + 1).replaceAll("\\", "/"),
          readFileSync(full, "utf8"),
        ];
      }),
  );
}
/** `<source>:<path>[:<how>]`, where the source may be a path of Windows. */
const mountOf = (v: string) => {
  const [, from = "", to = "", how = ""] =
    /^((?:[A-Za-z]:)?[^:]+):([^:]+)(?::(.*))?$/.exec(v) ?? [];
  return { from, to, how };
};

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
    const op =
      args[1] === "data"
        ? ` ${JSON.parse(o.input ?? "{}").op}`
        : args[1] === "read" && o.input?.includes('"store":true')
          ? " store"
          : "";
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
      const http = def.probe.http ?? "";
      // Another machine is asked for a program of its own.
      for (const other of this.all.values())
        if (other.address && http.includes(`//${other.address}`))
          return other.answers ? ok("HTTP 200\n") : no("no answer");
      const boxes = boxesOf(def);
      const up =
        boxes.length > 0 &&
        boxes.every(
          (b) =>
            m.boxes.get(b.name)?.running || m.boxes.get(b.name)?.ended === 0,
        );
      return up && m.answers ? ok("HTTP 200\n") : no("no answer");
    }
    if (args[0] === "secret") {
      const all = [...this.all.values()].filter((x) => !x.away);
      for (const x of args[1] === "sync" ? all : [m])
        for (const y of all)
          for (const s of y.kept.keys())
            if (args[1] === "sync" || s === args[2]) x.secrets.add(s);
      return ok();
    }
    if (args[1] === "join" || args[1] === "leave") {
      for (const x of JSON.parse(o.input ?? "{}").machines)
        if (args[1] === "leave") m.joined.delete(x.name);
        else if (m.boxes.get(x.name)?.running) m.joined.add(x.name);
        else return no(`${x.name} does not answer on its SSH port`);
      return ok();
    }
    if (args[1] === "read") {
      const { services, store } = JSON.parse(o.input ?? "{}");
      const got = await readServicesHere(
        { services, store },
        {
          docker: async (a) => this.docker(m, a),
          keep: async (n, v) => {
            m.kept.set(n, v);
            m.secrets.add(n);
          },
          isFile: (p) => m.volumes.get(p)?.[""] !== undefined,
        },
      );
      return ok(JSON.stringify(got));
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
    const at = (container: string, path: string) => {
      const box = m.boxes.get(container);
      const from = box?.mounts?.[path] ?? "";
      const own = box?.own?.[path];
      if (own !== undefined) return { "": own };
      return (
        m.volumes.get(from) ?? (existsSync(from) ? onDisk(from) : undefined)
      );
    };
    return {
      run: async (a) => {
        const line = `${m.name}: docker ${a.join(" ")}`;
        this.calls.push(line);
        if (this.failing(line)) return no("it was made to fail");
        // An image's file holds its name, which is all that is known of it here.
        if (a[0] === "save") {
          if (!m.images.has(a[3] as string)) return no("No such image");
          const info = m.imageInfo.get(a[3] as string);
          writeFileSync(a[2] as string, JSON.stringify({ image: a[3], info }));
          return ok();
        }
        if (a[0] === "load") {
          const x = JSON.parse(readFileSync(a[2] as string, "utf8"));
          m.images.add(x.image);
          if (x.info) m.imageInfo.set(x.image, x.info);
          return ok();
        }
        return this.docker(m, a);
      },
      async extract(folder, archive) {
        const { base, files } = untar(readFileSync(archive));
        m.damage?.(files);
        for (const [name, body] of Object.entries(files)) {
          const to = join(folder, base, name);
          mkdirSync(join(to, ".."), { recursive: true });
          writeFileSync(to, body);
        }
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
        const path = posix.join(folder, base);
        const box = m.boxes.get(container) as Box;
        if (box.mounts?.[path] === undefined)
          box.own = { ...box.own, [path]: files[""] ?? "" };
        else Object.assign(at(container, path) ?? {}, files);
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
      case "network":
        if (a[1] === "connect") {
          if (!m.networks.has(a.at(-2) as string)) return no("no such network");
          box?.networks?.push(a.at(-2) as string);
          return box ? ok() : missing;
        }
        if (a[1] === "create") m.networks.add(name);
        else if (!m.networks.has(name)) return no("no such network");
        else if (a[1] === "rm") m.networks.delete(name);
        return ok();
      case "manifest":
        return m.registry === undefined || m.registry.has(name)
          ? ok("{}")
          : no("no such manifest");
      case "tag":
        if (!m.images.has(a[1] as string)) return no("No such image");
        m.images.add(name);
        m.imageInfo.set(name, m.imageInfo.get(a[1] as string) ?? {});
        return ok();
      case "ps": {
        if (a[1] === "--all") return ok([...m.boxes.keys()].join("\n"));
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
        if (a[2] !== "--format")
          return ok(
            JSON.stringify(a.slice(2).map((n) => this.inspected(m, n))),
          );
        if (a[3]?.startsWith("{{.State.Status}} {{.State.ExitCode}}"))
          return box
            ? ok(
                box.running
                  ? "running 0 healthy"
                  : `${box.ended === undefined ? "created" : "exited"} ${box.ended ?? 0} `,
              )
            : missing;
        if (a[3] === "{{json .Mounts}}")
          return box
            ? ok(
                JSON.stringify(
                  Object.entries(box.mounts ?? {}).map(([to, v]) => ({
                    Type: "volume",
                    Name: v,
                    Source: v,
                    Destination: to,
                    RW: !box.readOnly?.includes(to),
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
        if (a[2] !== "--format" && a.length > 3)
          return ok(
            JSON.stringify(a.slice(2).map((n) => m.imageInfo.get(n) ?? {})),
          );
        if (!m.images.has(name)) return no("No such image");
        if (a[2] !== "--format")
          return ok(JSON.stringify([m.imageInfo.get(name) ?? {}]));
        return ok(
          a[3] === "{{.Size}}"
            ? "3000000000"
            : m.imageInfo.has(name)
              ? "linux/arm64"
              : "",
        );
      case "pull":
        if (m.registry?.has(name) === false) return no("pull access denied");
        m.images.add(name);
        return ok();
      case "create": {
        const all = (flag: string) =>
          a.flatMap((x, i) => (x === flag ? [a[i + 1] as string] : []));
        const made = all("--name")[0] as string;
        if (m.boxes.has(made)) return no("the name is in use");
        const image = a.find((x) => m.images.has(x));
        if (image === undefined) return no("No such image");
        const mounts = all("--volume").map(mountOf);
        const volumes = mounts.map((v) => v.from);
        for (const v of volumes)
          if (!m.volumes.has(v) && !existsSync(v)) m.volumes.set(v, {});
        const networks = all("--network");
        if (networks.some((n) => !m.networks.has(n)))
          return no("network not found");
        m.boxes.set(made, {
          running: false,
          image,
          words: a,
          networks,
          readOnly: mounts.filter((v) => /ro/.test(v.how)).map((v) => v.to),
          labels: Object.fromEntries(
            all("--label").map((l) => l.split("=") as [string, string]),
          ),
          restart: all("--restart")[0] as string,
          env: all("--env"),
          mounts: Object.fromEntries(mounts.map((v) => [v.to, v.from])),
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
        // The words of one that runs once say so.
        if (box.words?.includes("once") || box.ended !== undefined)
          box.ended = 0;
        else box.running = true;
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

  private inspected(m: FakeMachine, name: string): object {
    const b = m.boxes.get(name) as Box;
    return {
      Name: `/${name}`,
      Image: b.image,
      State: {
        Status: b.running ? "running" : "exited",
        ExitCode: b.ended ?? 0,
      },
      NetworkSettings: {},
      ...b.seen,
      Config: {
        Image: b.image,
        Env: b.env,
        Labels: b.labels,
        ...b.seen?.Config,
      },
      HostConfig: {
        RestartPolicy: { Name: b.restart },
        ...b.seen?.HostConfig,
      },
      Mounts: Object.entries(b.mounts ?? {}).map(([to, from]) => ({
        Type: from.startsWith("/") ? "bind" : "volume",
        Name: from,
        Source: from,
        Destination: to,
        RW: !b.readOnly?.includes(to),
      })),
    };
  }
}
