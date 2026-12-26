// The fleetctl of the proof window of dev/p27-sh2-t1-services-window.ts (task P27.SS1.SH2.T1): `services ...` runs this
// checkout's own command on a made-up fleet (test/services-made-up-fleet.ts) whose machines are kept in a file between two
// calls; every other command is this checkout's fleetctl. SERVICES_STATE names that file, SERVICES_STEP_MS how long each
// program on a machine takes, so the page is seen while it waits.
//   bun dev/p27-sh2-t1-fleetctl.ts <fleetctl's words>
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runServicesCommand } from "../src/services-cli.ts";
import { syncList } from "../src/services-fleet.ts";
import { stamped, takePacket, writeList } from "../src/services-store.ts";
import { FakeFleet, type FakeMachine } from "../test/services-made-up-fleet.ts";

const words = process.argv.slice(2);
const state = process.env.SERVICES_STATE as string;
const pack = (_k: string, v: unknown) =>
  v instanceof Map ? { map: [...v] } : v instanceof Set ? { set: [...v] } : v;
const unpack = (_k: string, v: { map?: []; set?: [] } | null) =>
  Array.isArray(v?.map)
    ? new Map(v.map)
    : Array.isArray(v?.set)
      ? new Set(v.set)
      : v;

function save(fleet: FakeFleet): void {
  const tmp = `${state}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify([...fleet.all.values()], pack));
  renameSync(tmp, state);
}

const box = (image: string) => ({
  running: true,
  image,
  labels: {},
  restart: "unless-stopped",
  env: [],
  volumes: [],
});

/** mac runs everything; pc has a Docker that does not run; laptop is away; server can take a container. */
async function first(): Promise<FakeFleet> {
  const fleet = new FakeFleet("mac", "pc", "server", "laptop");
  const mac = fleet.at("mac");
  Object.assign(fleet.at("pc"), { os: "Windows", freeMemory: 9000 });
  fleet.at("pc").docker = { ...fleet.at("pc").docker, running: false };
  fleet.at("laptop").away =
    "it is away (unreachable); turn it on and connect it";
  const web = (name: string, what: string, port: number, image: string) => ({
    name,
    what,
    probe: { http: `http://127.0.0.1:${port}/` },
    keeper: `${name}: docker restart unless-stopped`,
    host: "mac",
    container: { name, image, ports: [`${port}:80`] },
  });
  const rows = [
    web("status-page", "the page that says what is up", 8091, "nginx:alpine"),
    web("short-links", "short addresses for long ones", 8092, "links:2"),
    {
      ...web("notes", "the notes, with their data", 8093, "notes:5"),
      container: {
        name: "notes",
        image: "notes:5",
        ports: ["8093:80"],
        volumes: [{ name: "notes-data", path: "/srv/data" }],
      },
    },
  ];
  for (const r of rows) mac.boxes.set(r.name, box(r.container.image));
  Object.assign(mac.boxes.get("notes") ?? {}, {
    volumes: ["notes-data"],
    mounts: { "/srv/data": "notes-data" },
  });
  mac.volumes.set(
    "notes-data",
    Object.fromEntries(
      Array.from({ length: 240 }, (_, i) => [
        `${i}.md`,
        "a note. ".repeat(900),
      ]),
    ),
  );
  // Two containers of one compose file, whose definition is read from them (task P27.SS1.SH2.T3).
  const part = (service: string, o: object) => ({
    ...box(`${service}:3`),
    labels: {
      "com.docker.compose.project": "photos",
      "com.docker.compose.service": service,
      "com.docker.compose.container-number": "1",
    },
    seen: {
      HostConfig: { NetworkMode: "photos_default" },
      NetworkSettings: { Networks: { photos_default: { Aliases: [service] } } },
    },
    ...o,
  });
  mac.networks.add("photos_default");
  for (const i of ["photos-db:3", "photos-web:3"]) mac.images.add(i);
  mac.volumes.set("photos_db", { "base/1": "rows ".repeat(9000) });
  mac.boxes.set(
    "photos-db",
    part("photos-db", {
      env: ["DB_PASSWORD=made-up"],
      volumes: ["photos_db"],
      mounts: { "/var/lib/db": "photos_db" },
    }),
  );
  mac.boxes.set("photos-web", part("photos-web", { env: ["MODE=quiet"] }));
  const group = [
    {
      name: "photos",
      what: "the photo album and its database",
      probe: { http: "http://127.0.0.1:8094/" },
      keeper: "docker restart unless-stopped",
      host: "mac",
      read_from: { compose: ["photos"] },
    },
    {
      name: "photos-admin",
      what: "the album's own settings page",
      probe: { http: "http://127.0.0.1:8095/" },
      keeper: "docker restart unless-stopped",
      host: "mac",
      with: "photos",
    },
    {
      name: "game-lobby",
      what: "a program that is no container",
      probe: { http: "http://127.0.0.1:8060/health" },
      host: "mac",
      start: ["/bin/sh", "~/lobby/start.sh"],
      requires: [
        { path: "~/lobby/start.sh", todo: "copy the folder ~/lobby there" },
        { program: "python3", todo: "install Python 3 there" },
      ],
    },
  ];
  writeList(mac.home, {
    services: [
      ...rows,
      ...group,
      {
        name: "models",
        what: "the local model server",
        probe: { http: "http://127.0.0.1:8000/" },
        host: "mac",
        may_run_on: ["mac"],
        locked: "local models run on the Mac first",
      },
      {
        name: "live-store",
        what: "the live store FleetView reads",
        probe: { docker: "fleet-live-store" },
        host: "mac",
        may_run_on: ["mac"],
        locked: "ADR 0012 (D6): the live store runs on the Mac in Docker",
      },
      {
        name: "fleet-watcher",
        what: "the fleet watcher (fleetctl watch)",
        probe: { http: "http://127.0.0.1:1/" },
        host: "every",
        may_run_on: ["every"],
      },
    ].map((s) => stamped(s, "mac")),
  });
  // Each machine's last check, as its watcher keeps it.
  const at = new Date().toISOString();
  const up = (name: string, saw: string) => ({ name, ok: true, saw });
  takePacket(mac.home, {
    checks: [
      {
        host: "mac",
        at,
        answers: [
          ...[...rows, ...group].map((r) => up(r.name, "HTTP 200")),
          up("models", "HTTP 200"),
          up("live-store", "running"),
          up("fleet-watcher", "running, pid 4242"),
        ],
      },
    ],
  });
  await syncList(mac.home, fleet);
  save(fleet);
  return fleet;
}

async function read(): Promise<FakeFleet> {
  if (!existsSync(state)) return first();
  const saved = JSON.parse(
    readFileSync(state, "utf8"),
    unpack,
  ) as FakeMachine[];
  const fleet = new FakeFleet(...saved.map((m) => m.name));
  for (const m of saved) Object.assign(fleet.at(m.name), m);
  return fleet;
}

if (words[0] !== "services") {
  const r = spawnSync(
    process.execPath,
    [join(import.meta.dir, "..", "src", "cli.ts"), ...words],
    { stdio: "inherit", windowsHide: true },
  );
  process.exit(r.status ?? 1);
}
if (words.includes("--background")) {
  spawn(
    process.execPath,
    [import.meta.path, ...words.filter((w) => w !== "--background")],
    { detached: true, stdio: "ignore", windowsHide: true },
  ).unref();
  await sleep(1500);
  console.log("started");
  process.exit(0);
}
const fleet = await read();
const slow = Number(process.env.SERVICES_STEP_MS ?? 0);
const run = fleet.run.bind(fleet);
fleet.run = async (machine, argv) => {
  await sleep(slow);
  const r = await run(machine, argv);
  save(fleet);
  return r;
};
const ask = fleet.fleetctl.bind(fleet);
fleet.fleetctl = async (machine, args, o) => {
  if (args[1] === "data") await sleep(slow);
  // One service never answers on its new machine, so the page is seen putting everything back.
  const mute =
    args[1] === "probe" && JSON.parse(o?.input ?? "{}").name === "short-links";
  const r = mute
    ? { code: 1, out: "", err: "no answer on port 8092" }
    : await ask(machine, args, o);
  save(fleet);
  return r;
};
process.exitCode = await runServicesCommand(words.slice(1), {
  out: (l) => console.log(l),
  err: (l) => console.error(l),
  fleetHome: fleet.at("mac").home,
  fleet,
  run: (argv) => ({
    code: 0,
    stdout: argv[0] === "curl" ? "200" : "running 0",
  }),
  probeWithinMs: 3000,
});
