// A service's data on its way to another machine (task P27.SS1.SH2.T1). `fleetctl services data -` does one part of it on
// the machine it runs on; `copyData` and `sameData` lead the two machines through it. The data leaves the stopped old
// container as Docker's own archive (`docker cp`), travels in pieces and goes into volumes made for this move only.
//
// Nothing that was there before is written to or removed: a volume whose name is taken gets a new name, a folder with
// files in it is refused, and putting back removes only what this move noted as its own.
import { spawn } from "node:child_process";
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import { readDiskSpace } from "./disk-guard.ts";
import { type ContainerVolume, expandHome } from "./mac-services.ts";
import { pathWithDocker } from "./services-facts.ts";
import {
  LONGEST_MS,
  type Ran,
  runHere,
  type ServicesFleet,
  said,
} from "./services-fleet.ts";
import { TarReader, type TarSum } from "./tar-sum.ts";

/** What is known of a service's data before it is moved. */
export interface DataSeen {
  bytes: number;
  files: number;
  /** False: counting took too long; `bytes` is what was counted until then. */
  counted: boolean;
  /** Files the container keeps outside its volumes: they would not come along. */
  outside: string[];
  /** Files of the image that were changed inside the container. */
  changed: string[];
  /** Places of the machine the container uses that the list does not name. */
  unlisted: string[];
  /** Running containers that use the same volume or folder. */
  shared: string[];
  /** Volumes that are one file, not a folder. */
  single: string[];
  free_mb: number | null;
}

export type DataRequest =
  | { op: "look"; container: string; volumes: ContainerVolume[] }
  | { op: "make"; id: string; volumes: ContainerVolume[]; data: boolean }
  | { op: "unmake"; id: string }
  | { op: "pack"; id: string; container: string; volumes: ContainerVolume[] }
  | { op: "read"; id: string; part: number; at: number }
  | { op: "write"; id: string; part: number; at: number; data: string }
  | { op: "unpack"; id: string; container: string; volumes: ContainerVolume[] }
  | { op: "sum"; container: string; volumes: ContainerVolume[] }
  | { op: "clear"; id: string };

/** The Docker of one machine, as the data needs it. */
export interface DataDocker {
  run(args: string[]): Promise<Ran>;
  /** The archive of a path in a container, running or not. */
  read(container: string, path: string): AsyncIterable<Buffer>;
  /** Unpack an archive into a folder of a container. */
  write(container: string, folder: string, archive: string): Promise<void>;
}

const clean = (path: string) => posix.normalize(path).replace(/(.)\/$/, "$1");

const env = () => ({ ...process.env, PATH: pathWithDocker() });

export const realDocker: DataDocker = {
  run: (args) => runHere(["docker", ...args], { timeoutMs: 60_000 }),
  async *read(container, path) {
    const child = spawn("docker", ["cp", `${container}:${path}`, "-"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: env(),
    });
    let err = "";
    child.stderr.on("data", (c) => {
      err += c;
    });
    const code = new Promise<number>((res) => {
      child.on("error", (e) => {
        err ||= e.message;
        res(127);
      });
      child.on("close", (c) => res(c ?? 1));
    });
    try {
      for await (const c of child.stdout) yield c as Buffer;
      if ((await code) !== 0) throw new Error(err.trim() || "docker cp failed");
    } finally {
      child.kill();
    }
  },
  async write(container, folder, archive) {
    const child = spawn(
      "docker",
      ["cp", "--archive", "-", `${container}:${folder}`],
      { stdio: ["pipe", "ignore", "pipe"], windowsHide: true, env: env() },
    );
    let err = "";
    child.stderr.on("data", (c) => {
      err += c;
    });
    child.stdin.on("error", () => {});
    const from = createReadStream(archive);
    from.on("error", (e) => {
      err ||= e.message;
      child.kill();
    });
    from.pipe(child.stdin);
    const code = await new Promise<number>((res) => {
      child.on("error", (e) => {
        err ||= e.message;
        res(127);
      });
      child.on("close", (c) => res(c ?? 1));
    });
    if (code !== 0) throw new Error(err.trim() || "docker cp failed");
  },
};

export const isFolder = (name: string) => /^(?:[~/]|[A-Za-z]:[\\/])/.test(name);
export const kept = (vs: ContainerVolume[] = []) =>
  vs.filter((v) => v.data !== "fresh");

/** What a program leaves behind that it makes again by itself. */
const THROWAWAY =
  /^\/(?:tmp|run|dev|proc|sys|var\/(?:run|tmp|log|cache|lock))(?:\/|$)|\/(?:__pycache__|\.cache)(?:\/|$)|\.pyc$|^\/etc\/(?:hosts|hostname|resolv\.conf|mtab)$/;

/** The files `docker diff` lists: a folder that holds another one of them is left out. */
function leaves(paths: string[]): string[] {
  const parents = new Set(paths.map((p) => posix.dirname(p)));
  return paths.filter((p) => !parents.has(p));
}

/** The longest that counting may take: what is not counted by then is too much to move in one go. */
const COUNT_MS = 45_000;
/** One piece on its way; as text it stays under herdr-core's 8 MiB for an answer. */
export const PIECE = 4 * 1024 * 1024;

/** One part of moving data, on this machine. The answer is what is printed. */
export async function dataPart(
  q: DataRequest,
  fleetHome: string,
  docker: DataDocker = realDocker,
): Promise<unknown> {
  // The id names a folder: nothing but digits may come in.
  if ("id" in q && !/^\d{8,20}$/.test(q.id)) throw new Error("no such move");
  const dir = "id" in q ? join(fleetHome, "services", "data", q.id) : "";
  const part = (i: number) => join(dir, `${Number(i)}.tar`);
  const madeFile = join(dir, "made.json");
  const must = async (args: string[]): Promise<string> => {
    const r = await docker.run(args);
    if (r.code !== 0) throw new Error(said(r));
    return r.out.trim();
  };
  const sum = async (container: string, v: ContainerVolume) => {
    // A folder of the machine does not keep the container's owners and rights everywhere; a volume does.
    const t = new TarReader({ owners: !isFolder(v.name) });
    for await (const c of docker.read(container, v.path)) t.push(c);
    return t.end();
  };

  switch (q.op) {
    case "look":
      return look(q.container, q.volumes, docker, must);
    case "make": {
      const names: Record<string, string> = {};
      const made: {
        volumes: string[];
        folders: { at: string; was: boolean }[];
      } = { volumes: [], folders: [] };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const note = () => writeFileSync(madeFile, JSON.stringify(made));
      for (const v of q.volumes) {
        const data = q.data && v.data !== "fresh";
        if (isFolder(v.name)) {
          const at = expandHome(v.name);
          names[v.name] = at;
          if (!data) continue;
          const was = existsSync(at);
          if (was && readdirSync(at).length > 0)
            throw new Error(
              `the folder ${v.name} is there already and has files in it; move them away first`,
            );
          made.folders.push({ at, was });
          note();
          mkdirSync(at, { recursive: true });
        } else if (data) {
          const taken = await docker.run(["volume", "inspect", v.name]);
          if (taken.code !== 0 && !/no such volume/i.test(taken.err))
            throw new Error(said(taken));
          const name = taken.code === 0 ? `${v.name}-${q.id}` : v.name;
          made.volumes.push(name);
          note();
          await must([
            "volume",
            "create",
            "--label",
            `fleet.move=${q.id}`,
            name,
          ]);
          names[v.name] = name;
        }
      }
      note();
      return names;
    }
    case "unmake": {
      if (!existsSync(madeFile)) return [];
      const made = JSON.parse(readFileSync(madeFile, "utf8")) as {
        volumes: string[];
        folders: { at: string; was: boolean }[];
      };
      for (const name of made.volumes) {
        const r = await docker.run([
          "volume",
          "inspect",
          "--format",
          '{{index .Labels "fleet.move"}}',
          name,
        ]);
        // Without this move's own mark it is somebody else's.
        if (r.code === 0 && r.out.trim() === q.id)
          await must(["volume", "rm", name]);
      }
      for (const f of made.folders) {
        rmSync(f.at, { recursive: true, force: true });
        if (f.was) mkdirSync(f.at, { recursive: true });
      }
      rmSync(dir, { recursive: true, force: true });
      return [...made.volumes, ...made.folders.map((f) => f.at)];
    }
    case "pack": {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const out: (TarSum & { size: number })[] = [];
      for (const [i, v] of q.volumes.entries()) {
        const t = new TarReader({ owners: !isFolder(v.name) });
        const fd = openSync(part(i), "w", 0o600);
        let size = 0;
        try {
          for await (const c of docker.read(q.container, v.path)) {
            for (let at = 0; at < c.length; ) at += writeSync(fd, c, at);
            size += c.length;
            t.push(c);
          }
        } finally {
          closeSync(fd);
        }
        out.push({ ...t.end(), size });
      }
      return out;
    }
    case "read": {
      const fd = openSync(part(q.part), "r");
      try {
        const b = Buffer.alloc(PIECE);
        return b
          .subarray(0, readSync(fd, b, 0, PIECE, q.at))
          .toString("base64");
      } finally {
        closeSync(fd);
      }
    }
    case "write": {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const fd = openSync(part(q.part), q.at === 0 ? "w" : "r+", 0o600);
      try {
        const b = Buffer.from(q.data, "base64");
        for (let at = 0; at < b.length; )
          at += writeSync(fd, b, at, b.length - at, q.at + at);
        return b.length;
      } finally {
        closeSync(fd);
      }
    }
    case "unpack":
      for (const [i, v] of q.volumes.entries()) {
        // The archive's first entry is the folder itself, so it goes into the one above it.
        await docker.write(q.container, posix.dirname(clean(v.path)), part(i));
        rmSync(part(i), { force: true });
      }
      return q.volumes.length;
    case "sum": {
      const out: TarSum[] = [];
      for (const v of q.volumes) out.push(await sum(q.container, v));
      return out;
    }
    case "clear":
      rmSync(dir, { recursive: true, force: true });
      return true;
  }
}

async function look(
  container: string,
  volumes: ContainerVolume[],
  docker: DataDocker,
  must: (args: string[]) => Promise<string>,
): Promise<DataSeen> {
  interface Mount {
    Type: string;
    Name?: string;
    Source: string;
    Destination: string;
  }
  const mounts = JSON.parse(
    (await must([
      "container",
      "inspect",
      "--format",
      "{{json .Mounts}}",
      container,
    ])) || "[]",
  ) as Mount[];
  const paths = volumes.map((v) => clean(v.path));
  const listed = (p: string) =>
    paths.some((v) => p === v || p.startsWith(`${v}/`));
  const shared = new Set<string>();
  for (const m of mounts) {
    if (m.Type === "tmpfs") continue;
    const using = await must([
      "ps",
      "--filter",
      `volume=${m.Name ?? m.Source}`,
      "--format",
      "{{.Names}}",
    ]);
    for (const n of using.split(/\r?\n/))
      if (n && n !== container) shared.add(n);
  }
  const diff = (await must(["diff", container])).split(/\r?\n/);
  const of = (kind: string) =>
    leaves(diff.filter(Boolean).map((l) => l.slice(2)))
      .filter((p) => diff.includes(`${kind} ${p}`))
      .filter((p) => !listed(p) && !THROWAWAY.test(p));

  const until = Date.now() + COUNT_MS;
  let bytes = 0;
  let files = 0;
  let counted = true;
  const single: string[] = [];
  for (const v of kept(volumes)) {
    const t = new TarReader({ count: true });
    for await (const c of docker.read(container, v.path)) {
      t.push(c);
      if (Date.now() > until) {
        counted = false;
        break;
      }
    }
    bytes += t.size;
    if (!counted) break;
    files += t.end().files;
    if (t.first !== "5") single.push(v.path);
  }
  const disk = readDiskSpace(homedir());
  return {
    bytes,
    files,
    counted,
    outside: of("A"),
    changed: of("C"),
    unlisted: mounts
      .filter((m) => m.Type !== "tmpfs" && !listed(m.Destination))
      .map((m) => m.Destination),
    shared: [...shared],
    single,
    free_mb: disk === null ? null : Math.round(disk.freeBytes / 1024 ** 2),
  };
}

// ------------------------------------------------------------ both machines

/** Ask one machine for one part. */
export async function askData<T>(
  fleet: ServicesFleet,
  machine: string,
  q: DataRequest,
  timeoutMs = 60_000,
): Promise<T> {
  const r = await fleet.fleetctl(machine, ["services", "data", "-"], {
    timeoutMs,
    input: JSON.stringify(q),
  });
  if (r.code !== 0) throw new Error(`${machine}: ${said(r)}`);
  return JSON.parse(r.out) as T;
}

export const size = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : `${Math.ceil(bytes / 1024)} KB`;
export const count = (files: number) =>
  `${files} ${files === 1 ? "file" : "files"}`;

const few = (xs: string[]) =>
  xs.length > 3
    ? `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more`
    : xs.join(", ");

/** Why this data cannot be moved, or undefined when it can. */
export function whyNoCopy(
  d: DataSeen,
  from: string,
  to: string,
  free_mb: number | null,
  spare_mb: number,
): string | undefined {
  if (d.shared.length)
    return `its data on ${from} is also used by ${few(d.shared)}; containers that share data cannot be moved one by one`;
  if (d.unlisted.length)
    return `it also uses ${few(d.unlisted)} on ${from}, which the list does not name; add it to the container's volumes`;
  if (d.outside.length)
    return `it keeps files outside its volumes on ${from}, and they would be left behind: ${few(d.outside)}`;
  if (d.single.length)
    return `${few(d.single)} is one file and not a folder; FleetCommand moves folders and volumes only`;
  if (!d.counted)
    return `its data is more than ${size(d.bytes)}, too much to copy in one go`;
  const mb = d.bytes / 1024 ** 2;
  // On the way it is kept once as an archive on each machine, and once in its place on the new one.
  const short = (where: string, needs: number, free: number | null) =>
    free !== null && free < needs
      ? `too little space on ${where}: copying ${size(d.bytes)} needs ${size(needs * 1024 ** 2)} and ${size(free * 1024 ** 2)} is free there`
      : undefined;
  return (
    short(from, mb + 512, d.free_mb) ?? short(to, 2 * mb + spare_mb, free_mb)
  );
}

/** Copy the data of a stopped container into the new one, which has not run yet. Says what was packed. */
export async function copyData(
  fleet: ServicesFleet,
  o: {
    id: string;
    container: string;
    volumes: ContainerVolume[];
    from: string;
    to: string;
  },
): Promise<TarSum[]> {
  const { id, container, volumes, from, to } = o;
  const packed = await askData<(TarSum & { size: number })[]>(
    fleet,
    from,
    { op: "pack", id, container, volumes },
    LONGEST_MS,
  );
  for (const [part, p] of packed.entries()) {
    const read = (at: number) =>
      askData<string>(fleet, from, { op: "read", id, part, at }, 120_000);
    let next = read(0);
    for (let at = 0; at < p.size; ) {
      const data = await next;
      const got = Buffer.byteLength(data, "base64");
      if (got === 0) throw new Error(`${from}: the archive ended too early`);
      const after = at + got;
      // The next piece is fetched while this one is written.
      if (after < p.size) {
        next = read(after);
        next.catch(() => {});
      }
      await askData(fleet, to, { op: "write", id, part, at, data }, 120_000);
      at = after;
    }
  }
  await askData(
    fleet,
    to,
    { op: "unpack", id, container, volumes },
    LONGEST_MS,
  );
  return packed.map(({ files, bytes, sum }) => ({ files, bytes, sum }));
}

/** Read the copy back on the new machine and compare it with what left the old one. */
export async function sameData(
  fleet: ServicesFleet,
  o: { container: string; volumes: ContainerVolume[]; to: string },
  packed: TarSum[],
): Promise<string> {
  const there = await askData<TarSum[]>(
    fleet,
    o.to,
    { op: "sum", container: o.container, volumes: o.volumes },
    LONGEST_MS,
  );
  for (const [i, v] of o.volumes.entries()) {
    const [a, b] = [packed[i], there[i]];
    if (a?.files !== b?.files || a?.bytes !== b?.bytes)
      throw new Error(
        `${v.name} is not the same there: ${count(a?.files ?? 0)}, ${size(a?.bytes ?? 0)} left, ${count(b?.files ?? 0)}, ${size(b?.bytes ?? 0)} arrived`,
      );
    if (a?.sum !== b?.sum)
      throw new Error(`${v.name} is not the same there: a checksum differs`);
  }
  const all = (k: "files" | "bytes") => there.reduce((n, t) => n + t[k], 0);
  return `the same: ${count(all("files"))}, ${size(all("bytes"))}, every checksum`;
}

/** Throw a move's archives and notes away on one machine; the data itself stays where it is. */
export const clearCopy = (fleet: ServicesFleet, machine: string, id: string) =>
  askData(fleet, machine, { op: "clear", id });
