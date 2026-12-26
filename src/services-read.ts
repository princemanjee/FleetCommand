// A service's definition, read from the containers that run it (task P27.SS1.SH2.T3), so nobody types one.
// `fleetctl services read -` runs on the machine that has the containers. It gives back image, ports, volumes, folders,
// networks, restart rule and the settings that differ from the image's own.
//
// A setting that looks like a secret leaves the container only for that machine's secret store: the answer has the name
// it is kept under, never the value. When in doubt a setting is a secret. A start command or health check that holds one
// cannot be handled that way, so it is refused, without showing it.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { posix } from "node:path";
import type {
  ContainerDef,
  ContainerHealth,
  ContainerVolume,
  ReadFrom,
  StartsAfter,
} from "./mac-services.ts";
import type { Ran } from "./services-fleet.ts";

export interface ReadRequest {
  services: { name: string; from: ReadFrom }[];
  /** Put the secrets in the store too. Without it nothing is written anywhere. */
  store: boolean;
}

export interface ReadService {
  name: string;
  containers: ContainerDef[];
  /** The names its secret settings are kept under. */
  secrets: string[];
  /** FleetCommand made every one of them, so the list's own definition is the right one. */
  ours: boolean;
  /** Images without a name: the name each one gets, and the image itself. */
  unnamed: Record<string, string>;
  /** Why it cannot be read; what else is here then does not count. */
  problem?: string;
}

export interface ReadDeps {
  docker(args: string[]): Promise<Ran>;
  /** Keep a value in this machine's secret store. */
  keep(name: string, value: string): Promise<void>;
  isFile?(path: string): boolean;
}

interface Inspected {
  Name: string;
  Image: string;
  State?: { Status?: string; ExitCode?: number };
  Config: {
    Image: string;
    Env?: string[] | null;
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
    User?: string;
    Hostname?: string;
    Labels?: Record<string, string> | null;
    Healthcheck?: Health | null;
    WorkingDir?: string;
    StopTimeout?: number | null;
  };
  HostConfig: {
    RestartPolicy?: { Name?: string };
    PortBindings?: Record<
      string,
      { HostIp?: string; HostPort?: string }[] | null
    > | null;
    NetworkMode?: string;
    ExtraHosts?: string[] | null;
    CapAdd?: string[] | null;
    CapDrop?: string[] | null;
    Memory?: number;
    ShmSize?: number;
    Init?: boolean | null;
    Privileged?: boolean;
    Devices?: unknown[] | null;
    DeviceRequests?: unknown[] | null;
    SecurityOpt?: string[] | null;
    Tmpfs?: Record<string, string> | null;
    PidMode?: string;
    NanoCpus?: number;
    Ulimits?: unknown[] | null;
    Sysctls?: Record<string, string> | null;
    ReadonlyRootfs?: boolean;
    Dns?: string[] | null;
    GroupAdd?: string[] | null;
    VolumesFrom?: string[] | null;
  };
  Mounts?: {
    Type: string;
    Name?: string;
    Source: string;
    Destination: string;
    RW: boolean;
  }[];
  NetworkSettings?: {
    Networks?: Record<string, { Aliases?: string[] | null }> | null;
  };
}
interface Health {
  Test?: string[];
  Interval?: number;
  Timeout?: number;
  StartPeriod?: number;
  Retries?: number;
}
interface ImageSeen {
  Id: string;
  Os?: string;
  Architecture?: string;
  Config?: Inspected["Config"] | null;
}

// ------------------------------------------------------------ what is a secret

const SECRET_NAME =
  /PASS|PWD|SECRET|TOKEN|KEY|CRED|PRIVATE|AUTH|JWT|SALT|DSN|COOKIE|SIGNATURE/i;

/** Whether a text holds something that may be a secret: a sign-in in an address, or a long random word. */
export function holdsSecret(text: string): boolean {
  if (/:\/\/[^/\s@]*:[^/\s@]+@/.test(text)) return true;
  if (/-----BEGIN|\beyJ[\w-]{8,}/.test(text)) return true;
  // `--password=x`, `requirepass x`, `Authorization: Bearer x`; a setting's own `$NAME` is no value.
  if (
    /(?:pass(?:word|wd)?|secret|token|api[-_]?key|bearer)["']?(?:\s*[=:]\s*|\s+)["']?(?![$"'\s])\S/i.test(
      text,
    )
  )
    return true;
  return text
    .split(/[^A-Za-z0-9_+=-]+/)
    .some((w) => w.length >= 20 && /\d/.test(w) && /[A-Za-z]/.test(w));
}

/** Whether a container's setting goes to the secret store. */
export const isSecret = (name: string, value: string): boolean =>
  value.trim() !== "" &&
  (SECRET_NAME.test(name) || /[\r\n]/.test(value) || holdsSecret(value));

/** The names the secret settings of one service are kept under: one per value, the same at every reading. */
function secretNames(
  service: string,
  found: { box: string; key: string; value: string }[],
): Map<string, string> {
  const byValue = new Map<string, string>();
  const taken = new Set<string>();
  for (const { box, key, value } of found) {
    if (byValue.has(value)) continue;
    let name = `${service}.${key}`;
    if (taken.has(name)) name = `${service}.${box}.${key}`;
    if (name.length > 64)
      name = `${name.slice(0, 55)}.${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
    taken.add(name);
    byValue.set(value, name);
  }
  return byValue;
}

// ------------------------------------------------------------ one container

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const list = (x: string[] | null | undefined) => x ?? [];

/** A folder of the machine as the machine itself names it: Docker Desktop shows its own way to it. */
export function ownPath(source: string): string {
  const windows =
    /^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([a-z])\/(.*)$/.exec(source);
  if (windows)
    return `${(windows[1] as string).toUpperCase()}:\\${(windows[2] as string).replaceAll("/", "\\")}`;
  return source.replace(/^\/host_mnt(?=\/)/, "");
}

const LABEL = "com.docker.compose.";
/** What a container calls the machine it runs on. */
const HOST_NAME = "host.docker.internal";

function portsOf(c: Inspected): string[] {
  return Object.entries(c.HostConfig.PortBindings ?? {}).flatMap(([to, at]) => {
    const [port = "", kind = "tcp"] = to.split("/");
    return (at ?? []).map((b) => {
      const ip = b.HostIp ?? "";
      const address =
        ip === "" || ip === "0.0.0.0" || ip === "::"
          ? ""
          : `${ip.includes(":") ? `[${ip}]` : ip}:`;
      return `${address}${b.HostPort}:${port}${kind === "tcp" ? "" : `/${kind}`}`;
    });
  });
}

const ms = (nano: number | undefined) =>
  nano ? Math.round(nano / 1e6) : undefined;
function healthOf(h: Health): ContainerHealth {
  const [interval_ms, timeout_ms, start_ms] = [
    ms(h.Interval),
    ms(h.Timeout),
    ms(h.StartPeriod),
  ];
  return {
    test: list(h.Test),
    ...(interval_ms ? { interval_ms } : {}),
    ...(timeout_ms ? { timeout_ms } : {}),
    ...(start_ms ? { start_ms } : {}),
    ...(h.Retries ? { retries: h.Retries } : {}),
  };
}

/** What this container uses that a definition cannot say, in words; undefined: nothing. */
function beyond(c: Inspected): string | undefined {
  const h = c.HostConfig;
  const mode = h.NetworkMode ?? "";
  const what = [
    h.Privileged && "all rights on its machine (privileged)",
    (h.Devices?.length || h.DeviceRequests?.length) &&
      "a device of its machine",
    mode.startsWith("container:") && "another container's network",
    h.PidMode && "another's processes",
    h.VolumesFrom?.length && "another container's volumes",
    h.SecurityOpt?.length && "security options",
    Object.keys(h.Tmpfs ?? {}).length && "a folder in memory (tmpfs)",
    h.Ulimits?.length && "limits of its own (ulimits)",
    Object.keys(h.Sysctls ?? {}).length && "kernel settings (sysctls)",
    h.ReadonlyRootfs && "a read-only file system",
    h.Dns?.length && "name servers of its own (dns)",
    h.GroupAdd?.length && "extra groups",
  ].filter(Boolean);
  if (what.length)
    return `${c.Name.slice(1)} uses ${what.join(" and ")}, which FleetCommand does not set up elsewhere; start it by hand on the other machine`;
  const words = [
    ...list(c.Config.Cmd),
    ...list(c.Config.Entrypoint),
    ...list(c.Config.Healthcheck?.Test),
  ];
  if (words.some(holdsSecret) || holdsSecret(words.join(" ")))
    return `the start command or health check of ${c.Name.slice(1)} seems to hold a password or key; put that in a setting (environment) of the container, start it again and look here again`;
  return undefined;
}

function volumesOf(
  c: Inspected,
  repo: Record<string, string>,
  isFile: (path: string) => boolean,
): ContainerVolume[] {
  return (c.Mounts ?? [])
    .filter((m) => m.Type === "volume" || m.Type === "bind")
    .map((m): ContainerVolume => {
      const path = m.Destination;
      const ro = m.RW ? {} : { read_only: true };
      if (repo[path]) return { name: repo[path], path, place: "repo", ...ro };
      if (m.Type === "volume") return { name: m.Name as string, path, ...ro };
      const name = ownPath(m.Source);
      return {
        name,
        path,
        place: "fleet",
        ...ro,
        ...(isFile(name) ? { file: true } : {}),
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

function boxOf(
  c: Inspected,
  image: ImageSeen,
  known: Map<string, string>,
  from: ReadFrom,
  byService: Map<string, string>,
  isFile: (path: string) => boolean,
  settings: [string, string][],
): ContainerDef {
  const name = c.Name.slice(1);
  const own = image.Config;
  const h = c.HostConfig;
  const labels = c.Config.Labels ?? {};
  const env: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const [k, v] of settings) {
    const kept = isSecret(k, v) ? known.get(v) : undefined;
    if (kept) secrets[k] = kept;
    else env[k] = v;
  }
  const entry = !same(c.Config.Entrypoint, own?.Entrypoint);
  const args = entry || !same(c.Config.Cmd, own?.Cmd) ? list(c.Config.Cmd) : [];
  const after = (labels[`${LABEL}depends_on`] ?? "")
    .split(",")
    .flatMap((d): StartsAfter[] => {
      const [service = "", how = ""] = d.split(":");
      const box = byService.get(`${labels[`${LABEL}project`]}/${service}`);
      if (!box) return [];
      return [
        {
          name: box,
          until:
            how === "service_healthy"
              ? "healthy"
              : how === "service_completed_successfully"
                ? "done"
                : "started",
        },
      ];
    });
  const id = c.Image.replace(/^sha256:/, "").slice(0, 12);
  const mode = h.NetworkMode ?? "";
  const networks =
    mode === "none" || mode === "host"
      ? [{ name: mode }]
      : Object.entries(c.NetworkSettings?.Networks ?? {})
          .filter(([n]) => n !== "bridge")
          .map(([n, at]) => {
            // Docker adds the container's name and its number by itself.
            const aliases = list(at.Aliases).filter(
              (a) => a !== name && !/^[0-9a-f]{12}$/.test(a),
            );
            return { name: n, ...(aliases.length ? { aliases } : {}) };
          });
  const some = <T>(key: string, x: T[]) => (x.length ? { [key]: x } : {});
  const mb = (n: number | undefined) => Math.round((n ?? 0) / 1024 ** 2);
  const rule = h.RestartPolicy?.Name || "no";
  const once =
    rule === "no" && c.State?.Status === "exited" && c.State.ExitCode === 0;
  const health = c.Config.Healthcheck;
  const hosts = [...list(h.ExtraHosts)];
  // Docker Desktop knows the name by itself. Said here, it can lead to another machine after a move.
  if (
    settings.some(([, v]) => v.includes(HOST_NAME)) &&
    !hosts.some((x) => x.startsWith(`${HOST_NAME}:`))
  )
    hosts.push(`${HOST_NAME}:host-gateway`);
  const host = c.Config.Hostname ?? "";
  return {
    name,
    image: /^sha256:/.test(c.Config.Image)
      ? `fleetcommand/from-${name.toLowerCase()}:${id}`
      : c.Config.Image,
    ...some("ports", portsOf(c)),
    ...some("volumes", volumesOf(c, from.repo ?? {}, isFile)),
    ...(Object.keys(env).length ? { env } : {}),
    ...(Object.keys(secrets).length ? { secrets } : {}),
    ...(entry ? { entrypoint: list(c.Config.Entrypoint) } : {}),
    ...some("args", args),
    ...some("extra_hosts", hosts),
    restart: rule,
    ...((c.Config.User ?? "") !== (own?.User ?? "")
      ? { user: c.Config.User ?? "" }
      : {}),
    ...((c.Config.WorkingDir ?? "") !== (own?.WorkingDir ?? "")
      ? { workdir: c.Config.WorkingDir || "/" }
      : {}),
    ...(h.NanoCpus ? { cpus: h.NanoCpus / 1e9 } : {}),
    ...(typeof c.Config.StopTimeout === "number"
      ? { stop_s: c.Config.StopTimeout }
      : {}),
    // Without one Docker takes the container's number.
    ...(host && !/^[0-9a-f]{12}$/.test(host) ? { hostname: host } : {}),
    ...(h.Memory ? { memory_mb: mb(h.Memory) } : {}),
    ...(h.ShmSize && mb(h.ShmSize) !== 64 ? { shm_mb: mb(h.ShmSize) } : {}),
    ...some("cap_add", list(h.CapAdd)),
    ...some("cap_drop", list(h.CapDrop)),
    ...(h.Init ? { init: true } : {}),
    ...some("networks", networks),
    ...(health && !same(health, own?.Healthcheck)
      ? { health: healthOf(health) }
      : {}),
    ...some("after", after),
    ...(once ? { once: true } : {}),
  };
}

/** The containers so that each comes after the ones it waits for. */
export function inOrder(boxes: ContainerDef[]): ContainerDef[] {
  const out: ContainerDef[] = [];
  const left = [...boxes];
  while (left.length) {
    const ready = left.findIndex(
      (b) =>
        !(b.after ?? []).some((a) =>
          left.some((x) => x !== b && x.name === a.name),
        ),
    );
    out.push(...left.splice(Math.max(ready, 0), 1));
  }
  return out;
}

// ------------------------------------------------------------ the services asked for

const fileHere = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Whether `c` belongs to one of the compose projects. An image built by compose carries the project's label too. */
const inProject = (c: Inspected, projects: string[]) => {
  const l = c.Config.Labels ?? {};
  return (
    projects.includes(l[`${LABEL}project`] ?? "") &&
    l[`${LABEL}container-number`] !== undefined &&
    l[`${LABEL}oneoff`] !== "True"
  );
};

/** Read the definitions of these services from this machine's containers. */
export async function readServicesHere(
  q: ReadRequest,
  d: ReadDeps,
): Promise<ReadService[]> {
  const json = async (args: string[]) => {
    const r = await d.docker(args);
    // What Docker prints of a container holds its settings: never a word of it in an error.
    if (r.code !== 0)
      throw new Error(
        "Docker does not answer there, or a container went away meanwhile; start Docker there and try again",
      );
    return r.out;
  };
  const ids = (await json(["ps", "--all", "--quiet", "--no-trunc"]))
    .split(/\s+/)
    .filter(Boolean);
  const all = ids.length
    ? (JSON.parse(await json(["container", "inspect", ...ids])) as Inspected[])
    : [];
  // An earlier move left these behind, stopped; compose's own label is still on them.
  const now = all.filter((c) => !/-old-\d{13}$/.test(c.Name));
  const picked = q.services.map((s) => {
    const made = now.filter(
      (c) => c.Config.Labels?.["fleet.service"] === s.name,
    );
    return {
      ...s,
      ours: made.length > 0,
      boxes: made.length
        ? made
        : now.filter(
            (c) =>
              inProject(c, s.from.compose ?? []) ||
              (s.from.containers ?? []).includes(c.Name.slice(1)),
          ),
    };
  });
  const images = new Map<string, ImageSeen>();
  const wanted = [
    ...new Set(picked.flatMap((s) => s.boxes.map((c) => c.Image))),
  ];
  if (wanted.length)
    for (const [i, x] of (
      JSON.parse(await json(["image", "inspect", ...wanted])) as ImageSeen[]
    ).entries())
      images.set(wanted[i] as string, x);

  const out: ReadService[] = [];
  for (const { name, from, boxes, ours } of picked) {
    const none = (problem: string): ReadService => ({
      name,
      containers: [],
      secrets: [],
      ours: false,
      unnamed: {},
      problem,
    });
    const lacking = ours
      ? []
      : [
          ...(from.compose ?? []).filter(
            (p) =>
              !boxes.some((c) => c.Config.Labels?.[`${LABEL}project`] === p),
          ),
          ...(from.containers ?? []).filter(
            (n) => !boxes.some((c) => c.Name === `/${n}`),
          ),
        ];
    if (lacking.length) {
      out.push(
        none(
          `there are no containers of ${lacking.join(", ")} there; start them there first`,
        ),
      );
      continue;
    }
    const why = boxes.map(beyond).find((x) => x !== undefined);
    if (why) {
      out.push(none(why));
      continue;
    }
    const settings = new Map(
      boxes.map((c) => {
        const own = new Set(images.get(c.Image)?.Config?.Env ?? []);
        return [
          c,
          list(c.Config.Env)
            .filter((e) => !own.has(e))
            .map((e): [string, string] => {
              const at = e.indexOf("=");
              return at < 0 ? [e, ""] : [e.slice(0, at), e.slice(at + 1)];
            })
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        ] as const;
      }),
    );
    const byName = [...boxes].sort((a, b) => (a.Name < b.Name ? -1 : 1));
    const found = byName.flatMap((c) =>
      (settings.get(c) ?? [])
        .filter(([k, v]) => isSecret(k, v))
        .map(([key, value]) => ({
          box: c.Name.slice(1).replace(new RegExp(`^${name}-`), ""),
          key,
          value,
        })),
    );
    const known = secretNames(name, found);
    if (q.store) for (const [value, n] of known) await d.keep(n, value);
    const byService = new Map(
      boxes.map((c) => {
        const l = c.Config.Labels ?? {};
        return [
          `${l[`${LABEL}project`]}/${l[`${LABEL}service`]}`,
          c.Name.slice(1),
        ];
      }),
    );
    const containers = inOrder(
      byName.map((c) =>
        boxOf(
          c,
          images.get(c.Image) as ImageSeen,
          known,
          from,
          byService,
          d.isFile ?? fileHere,
          settings.get(c) ?? [],
        ),
      ),
    );
    out.push({
      name,
      containers,
      secrets: [...known.values()],
      ours,
      unnamed: Object.fromEntries(
        boxes
          .filter((c) => /^sha256:/.test(c.Config.Image))
          .map((c) => [
            (containers.find((x) => x.name === c.Name.slice(1)) as ContainerDef)
              .image,
            c.Image,
          ]),
      ),
    });
  }
  return out;
}

/** The last part of a path of any machine. */
export const lastPart = (path: string) =>
  posix.basename(path.replaceAll("\\", "/"));
