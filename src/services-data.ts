// A service's data on its way to another machine (task P27.SS1.SH2.T1). `fleetctl services data -` does one part of it on
// the machine it runs on; `copyData` and `sameData` lead the two machines through it. The data leaves the stopped old
// container as Docker's own archive (`docker cp`), travels in pieces and goes into volumes made for this move only.
//
// An image that no registry has goes the same way (`sendImage`), as `docker save` writes it. Files a container keeps
// outside its volumes come along too, into the new container (task P27.SS1.SH2.T3).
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
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix } from "node:path";
import { readDiskSpace } from "./disk-guard.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { FLEET_MAIN_REF, syncFleetMain } from "./fleet-main-ref.ts";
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
  /** What the container keeps outside its volumes, each file or the whole folder it added: it comes along too. */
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

/** A volume whose data travels, or (`inside`) a file or folder of the container itself. */
export type Carried = ContainerVolume & { inside?: true };

export type DataRequest =
  | {
      op: "look";
      container: string;
      volumes: ContainerVolume[];
      /** Paths that are known too, but whose data does not travel. */
      also?: string[];
      /** The containers that move with it. */
      with?: string[];
    }
  | { op: "make"; id: string; volumes: ContainerVolume[]; data: boolean }
  | { op: "unmake"; id: string }
  | { op: "pack"; id: string; container: string; volumes: Carried[] }
  | { op: "save"; id: string; image: string }
  | { op: "load"; id: string }
  | { op: "read"; id: string; part: number; at: number }
  | { op: "write"; id: string; part: number; at: number; data: string }
  | { op: "unpack"; id: string; container: string; volumes: Carried[] }
  | { op: "sum"; container: string; volumes: Carried[] }
  | { op: "clear"; id: string };

/** The Docker of one machine, as the data needs it. */
export interface DataDocker {
  run(args: string[], timeoutMs?: number): Promise<Ran>;
  /** The archive of a path in a container, running or not. */
  read(container: string, path: string): AsyncIterable<Buffer>;
  /** Unpack an archive into a folder of a container. */
  write(container: string, folder: string, archive: string): Promise<void>;
  /** Unpack an archive into a folder of the machine. */
  extract(folder: string, archive: string): Promise<void>;
}

const clean = (path: string) => posix.normalize(path).replace(/(.)\/$/, "$1");

const env = () => ({ ...process.env, PATH: pathWithDocker() });

export const realDocker: DataDocker = {
  run: (args, timeoutMs = 60_000) =>
    runHere(["docker", ...args], { timeoutMs }),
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
  async extract(folder, archive) {
    // Windows' own: another `tar` on the PATH takes `C:` for the name of a machine.
    const tar =
      process.platform === "win32"
        ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
        : "tar";
    const r = await runHere([tar, "-xf", archive, "-C", folder], {
      timeoutMs: LONGEST_MS,
    });
    if (r.code !== 0) throw new Error(said(r));
  },
};

export const isFolder = (name: string) => /^(?:[~/]|[A-Za-z]:[\\/])/.test(name);
export const kept = (vs: ContainerVolume[] = []) =>
  vs.filter((v) => v.data !== "fresh");

/** What a program leaves behind that it makes again by itself. */
const THROWAWAY =
  /^\/(?:tmp|run|dev|proc|sys|var\/(?:run|tmp|log|cache|lock))(?:\/|$)|\/(?:__pycache__|\.cache)(?:\/|$)|\.pyc$|^\/etc\/(?:hosts|hostname|resolv\.conf|mtab)$/;

/** What was added, each once: a folder that is new itself stands for all in it, unless a volume is mounted below it. */
function added(paths: string[], volumes: string[]): string[] {
  const whole = new Set(
    paths.filter((p) => !volumes.some((v) => v.startsWith(`${p}/`))),
  );
  return [...whole].filter((p) => {
    for (let up = posix.dirname(p); up !== "/"; up = posix.dirname(up))
      if (whole.has(up)) return false;
    return true;
  });
}

/** The files `docker diff` lists: a folder that holds another one of them is left out. */
function leaves(paths: string[]): string[] {
  const parents = new Set(paths.map((p) => posix.dirname(p)));
  return paths.filter((p) => !parents.has(p));
}

/** The longest that counting may take: what is not counted by then is too much to move in one go. */
const COUNT_MS = 80_000;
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
  // A folder of the machine does not keep the container's owners and rights everywhere; a volume does.
  const reader = (v: Carried) =>
    new TarReader({ owners: v.inside === true || !isFolder(v.name) });
  const sum = async (container: string, v: Carried) => {
    const t = reader(v);
    for await (const c of docker.read(container, v.path)) t.push(c);
    return t.end();
  };

  switch (q.op) {
    case "look":
      return look(q, docker, must);
    case "make": {
      const names: Record<string, string> = {};
      const made: {
        volumes: string[];
        folders: { at: string; was: boolean }[];
        places: Record<string, string>;
      } = { volumes: [], folders: [], places: {} };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const note = () => writeFileSync(madeFile, JSON.stringify(made));
      for (const [i, v] of q.volumes.entries()) {
        const data = q.data && v.data !== "fresh";
        if (v.place === "repo") names[v.name] = repoGit(v.name, fleetHome);
        else if (v.place === "fleet") {
          // Its path is another machine's. A folder of this move's own holds it, under the name the archive has.
          const all = join(fleetHome, "services", "files", q.id);
          if (!made.folders.some((f) => f.at === all)) {
            made.folders.push({ at: all, was: false });
            note();
          }
          const at = join(all, String(i), posix.basename(clean(v.path)));
          mkdirSync(v.file ? dirname(at) : at, {
            recursive: true,
            mode: 0o700,
          });
          // Docker makes a folder of what is not there, so the file is there before its content.
          if (v.file) writeFileSync(at, "");
          names[v.name] = at;
          made.places[v.path] = at;
        } else if (isFolder(v.name)) {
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
    case "save": {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const r = await docker.run(
        ["save", "--output", part(0), q.image],
        LONGEST_MS,
      );
      if (r.code !== 0) throw new Error(said(r));
      return statSync(part(0)).size;
    }
    case "load": {
      const r = await docker.run(["load", "--input", part(0)], LONGEST_MS);
      if (r.code !== 0) throw new Error(said(r));
      rmSync(dir, { recursive: true, force: true });
      return true;
    }
    case "pack": {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const out: (TarSum & { size: number })[] = [];
      for (const [i, v] of q.volumes.entries()) {
        const t = reader(v);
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
    case "unpack": {
      const places = existsSync(madeFile)
        ? ((JSON.parse(readFileSync(madeFile, "utf8")).places ?? {}) as Record<
            string,
            string
          >)
        : {};
      for (const [i, v] of q.volumes.entries()) {
        // The archive's first entry is the folder itself, so it goes into the one above it.
        const place = v.inside ? undefined : places[v.path];
        if (place) await docker.extract(dirname(place), part(i));
        else
          await docker.write(
            q.container,
            posix.dirname(clean(v.path)),
            part(i),
          );
        rmSync(part(i), { force: true });
      }
      return q.volumes.length;
    }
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

/** This machine's own git folder of a spacedock, with the ref its Linux containers install in it. */
function repoGit(name: string, fleetHome: string): string {
  const sd = listSpacedocks({ fleetHome }).find(
    (s) => s.name === name && s.exists,
  );
  const git = sd && join(sd.path, ".git");
  if (!git || !existsSync(join(git, "HEAD")))
    throw new Error(
      `the project ${name} is not a spacedock there; add it there: fleetctl spacedock add <its folder>`,
    );
  if (
    name === "FleetCommand" &&
    !existsSync(join(git, ...FLEET_MAIN_REF.split("/")))
  )
    syncFleetMain((sd as { path: string }).path);
  return git;
}

async function look(
  q: Extract<DataRequest, { op: "look" }>,
  docker: DataDocker,
  must: (args: string[]) => Promise<string>,
): Promise<DataSeen> {
  const { container, volumes } = q;
  interface Mount {
    Type: string;
    RW?: boolean;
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
  const paths = [...volumes.map((v) => v.path), ...(q.also ?? [])].map(clean);
  const listed = (p: string) =>
    paths.some((v) => p === v || p.startsWith(`${v}/`));
  const shared = new Set<string>();
  for (const m of mounts) {
    // Nobody writes to what is read only, so others may use it as well.
    if (m.Type === "tmpfs" || m.RW === false) continue;
    const using = await must([
      "ps",
      "--filter",
      `volume=${m.Name ?? m.Source}`,
      "--format",
      "{{.Names}}",
    ]);
    for (const n of using.split(/\r?\n/))
      if (n && n !== container && !q.with?.includes(n)) shared.add(n);
  }
  const diff = (await must(["diff", container])).split(/\r?\n/).filter(Boolean);
  const its = (p: string) => !listed(p) && !THROWAWAY.test(p);
  const of = (kind: string) =>
    diff.filter((l) => l.startsWith(`${kind} `)).map((l) => l.slice(2));
  const changed = new Set(of("C"));
  const outside = added(of("A").filter(its), paths);

  const until = Date.now() + COUNT_MS;
  let bytes = 0;
  let files = 0;
  let counted = true;
  const single: string[] = [];
  for (const v of [
    ...kept(volumes),
    ...outside.map((path): Carried => ({ name: path, path, inside: true })),
  ] as Carried[]) {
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
    if (t.first !== "5" && !v.inside && !v.place) single.push(v.path);
  }
  const disk = readDiskSpace(homedir());
  return {
    bytes,
    files,
    counted,
    outside,
    changed: leaves(diff.map((l) => l.slice(2)))
      .filter((p) => changed.has(p))
      .filter(its),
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

/** More places than this are no few files a program keeps beside its data. */
const MOST_OUTSIDE = 60;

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
  if (d.outside.length > MOST_OUTSIDE)
    return `it keeps files in ${d.outside.length} places outside its volumes on ${from} (${few(d.outside)}), too many to take along; give it a volume for them`;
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

/** One archive from one machine to the other, in pieces. */
async function sendPart(
  fleet: ServicesFleet,
  o: { id: string; from: string; to: string },
  part: number,
  size: number,
): Promise<void> {
  const { id, from, to } = o;
  const read = (at: number) =>
    askData<string>(fleet, from, { op: "read", id, part, at }, 120_000);
  let next = read(0);
  for (let at = 0; at < size; ) {
    const data = await next;
    const got = Buffer.byteLength(data, "base64");
    if (got === 0) throw new Error(`${from}: the archive ended too early`);
    const after = at + got;
    // The next piece is fetched while this one is written.
    if (after < size) {
      next = read(after);
      next.catch(() => {});
    }
    await askData(fleet, to, { op: "write", id, part, at, data }, 120_000);
    at = after;
  }
}

/** Bring an image that no registry has to another machine. Docker checks every piece of it when it takes it in. */
export async function sendImage(
  fleet: ServicesFleet,
  o: { id: string; image: string; from: string; to: string },
): Promise<string> {
  const { id, image, from, to } = o;
  try {
    const bytes = await askData<number>(
      fleet,
      from,
      { op: "save", id, image },
      LONGEST_MS,
    );
    await sendPart(fleet, o, 0, bytes);
    await askData(fleet, to, { op: "load", id }, LONGEST_MS);
    return size(bytes);
  } finally {
    for (const m of [from, to]) await clearCopy(fleet, m, id).catch(() => {});
  }
}

/** Copy the data of a stopped container into the new one, which has not run yet. Says what was packed. */
export async function copyData(
  fleet: ServicesFleet,
  o: {
    id: string;
    container: string;
    volumes: Carried[];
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
  for (const [part, p] of packed.entries())
    await sendPart(fleet, o, part, p.size);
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
  o: { container: string; volumes: Carried[]; to: string },
  packed: TarSum[],
): Promise<{ files: number; bytes: number }> {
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
  return { files: all("files"), bytes: all("bytes") };
}

/** Throw a move's archives and notes away on one machine; the data itself stays where it is. */
export const clearCopy = (fleet: ServicesFleet, machine: string, id: string) =>
  askData(fleet, machine, { op: "clear", id });
