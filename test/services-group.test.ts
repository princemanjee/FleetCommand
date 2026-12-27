// Services that are a group of containers (task P27.SS1.SH2.T3): their definition is read from what runs, they move as
// one with their data, their secrets go to the secret store only, and a step that fails puts all of it back. The
// machines and their Docker are made up; the archives between them are real.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { ServiceDef } from "../src/mac-services.ts";
import { servicesPath } from "../src/mac-services.ts";
import { hostOf } from "../src/services.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import { syncList } from "../src/services-fleet.ts";
import {
  type Change,
  choices,
  planChange,
  runSteps,
} from "../src/services-setup.ts";
import { readList, stamped, writeList } from "../src/services-store.ts";
import { type Box, FakeFleet } from "./services-made-up-fleet.ts";

// Put together here, so that no text of this file looks like a real one.
const PASSWORD = ["pass", "of", "the", "db", "9"].join("-");
const URL_WITH = `postgres://notes:${PASSWORD}@db:5432/notes`;

const box = (
  project: string,
  service: string,
  o: Partial<Box> & { after?: string; ports?: object } = {},
): Box => ({
  running: true,
  image: `${service}:1`,
  labels: {
    "com.docker.compose.project": project,
    "com.docker.compose.service": service,
    "com.docker.compose.container-number": "1",
    ...(o.after ? { "com.docker.compose.depends_on": o.after } : {}),
  },
  restart: "unless-stopped",
  env: [],
  volumes: Object.values(o.mounts ?? {}),
  seen: {
    HostConfig: {
      NetworkMode: `${project}_default`,
      ...(o.ports ? { PortBindings: o.ports } : {}),
    },
    NetworkSettings: {
      Networks: {
        [`${project}_default`]: { Aliases: [`${project}-${service}`, service] },
      },
    },
  },
  ...o,
});

const base: ServiceDef[] = [
  {
    name: "notes",
    what: "the notes",
    probe: { http: "http://127.0.0.1:8093/" },
    host: "mac",
    read_from: { compose: ["notes"] },
  },
  {
    name: "notes-admin",
    what: "their admin page",
    probe: { http: "http://127.0.0.1:8094/" },
    host: "mac",
    with: "notes",
  },
];

/** mac runs a database, a server that waits for it and a step that runs once, in one compose project. */
async function setup(services = base) {
  const fleet = new FakeFleet("mac", "pc", "laptop");
  const [mac, pc] = [fleet.at("mac"), fleet.at("pc")];
  mac.address = "100.64.0.1";
  mac.networks.add("notes_default");
  for (const i of ["db:1", "web:1", "init:1"]) mac.images.add(i);
  mac.imageInfo.set("web:1", {
    Os: "linux",
    Architecture: "arm64",
    Config: { Env: ["PATH=/bin", "TOKEN_OF_IMAGE=x"], Cmd: ["serve"] },
  });
  mac.volumes.set("notes_db", { "base/1": "rows", PG_VERSION: "15" });
  mac.volumes.set("/work/notes/web.yml", { "": "route: a" });
  mac.volumes.set("/work/notes/page", { "index.html": "hello" });
  mac.boxes.set(
    "notes-db",
    box("notes", "db", {
      env: [`POSTGRES_PASSWORD=${PASSWORD}`, "PGPORT=5432"],
      mounts: { "/var/lib/db": "notes_db" },
      diff: ["C /etc", "A /etc/root.key"],
      own: { "/etc/root.key": "made at the first start" },
    }),
  );
  const web = box("notes", "web", {
    env: ["PATH=/bin", "TOKEN_OF_IMAGE=x", `DB_URI=${URL_WITH}`, "MODE=quiet"],
    after: "db:service_healthy:false,init:service_completed_successfully:false",
    mounts: {
      "/etc/web.yml": "/work/notes/web.yml",
      "/srv": "/work/notes/page",
    },
    readOnly: ["/etc/web.yml", "/srv"],
    ports: { "8000/tcp": [{ HostIp: "", HostPort: "8093" }] },
  });
  web.seen = { ...web.seen, Config: { Cmd: ["serve"] } };
  mac.boxes.set("notes-web", web);
  const init = box("notes", "init", {
    running: false,
    ended: 0,
    restart: "no",
    env: [`PASSWORD=${PASSWORD}`],
    mounts: { "/data": "notes_db" },
  });
  init.seen = { ...init.seen, Config: { Cmd: ["once"] } };
  mac.boxes.set("notes-init", init);
  // One started by hand from an image that compose built carries the project's label, and is not part of it.
  const stray = box("notes", "web", { image: "web:1" });
  delete stray.labels["com.docker.compose.container-number"];
  mac.boxes.set("stray", stray);
  writeList(mac.home, { services: services.map((s) => stamped(s, "mac")) });
  await syncList(mac.home, fleet);
  const c = {
    fleetHome: mac.home,
    fleet,
    sleep: async () => {},
    probeWithinMs: 0,
  };
  const plan = (change: Change, name = "notes") => planChange(c, name, change);
  return { fleet, mac, pc, c, plan };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const rows = (home: string) =>
  readList(home)?.services.map((s) => [s.name, hostOf(s, home)]);

describe("a group of containers", () => {
  it("shows its steps, what comes along and what moves with it, and changes nothing by that", async () => {
    const { plan, fleet, pc } = await setup();
    const p = await plan({ primary: "pc" });
    expect(p.refused).toBeUndefined();
    expect(p.together).toEqual(["notes", "notes-admin"]);
    expect(p.steps.map((s) => s.text)).toEqual([
      "Look again whether pc can run it",
      "Keep its 2 secret settings (passwords, keys) in the secret store of mac, pc",
      "Get its 3 images on pc",
      "Make its 3 containers on pc",
      "Stop the old one on mac (3 containers)",
      "Copy its data from mac to pc (1 KB in 5 files)",
      "Compare the copy with the old data: files, sizes and checksums",
      "Start them on pc, one after the other",
      "Wait until notes, notes-admin answer on pc",
      "Tell every machine: notes, notes-admin run on pc, without a backup",
    ]);
    const notes = p.notes.join("\n");
    expect(notes).toContain("notes, notes-admin move together: they are one.");
    expect(notes).toContain("(notes_db, web.yml, page)");
    expect(notes).toContain("what is changed on mac later does not reach it");
    expect(notes).toContain("(/etc/root.key); they come along");
    expect(fleet.calls.join("\n")).not.toMatch(
      /docker (stop|create|pull|tag|network create)|read - store/,
    );
    expect(pc.boxes.size).toBe(0);
  });

  it("moves as one with its data, in the order its containers wait for each other", async () => {
    const { plan, fleet, mac, pc } = await setup();
    const r = await runSteps((await plan({ primary: "pc" })).steps);
    expect([r.ok, r.why]).toEqual([true, ""]);
    expect([...pc.boxes.keys()].sort()).toEqual([
      "notes-db",
      "notes-init",
      "notes-web",
    ]);
    const started = fleet.calls
      .filter((x) => x.startsWith("pc: docker start"))
      .map((x) => x.split(" ").at(-1));
    expect(started.at(-1)).toBe("notes-web");
    expect(started).toHaveLength(3);
    // The volume two of them use is one there too, and came once.
    expect(pc.volumes.get("notes_db")).toEqual({
      "base/1": "rows",
      PG_VERSION: "15",
    });
    expect(pc.boxes.get("notes-init")?.mounts).toEqual({ "/data": "notes_db" });
    expect(pc.boxes.get("notes-db")?.own).toEqual({
      "/etc/root.key": "made at the first start",
    });
    // The files of mac's folders are in pc's fleet home, read only.
    const web = pc.boxes.get("notes-web") as Box;
    const at = (path: string) => web.mounts?.[path] as string;
    expect(at("/etc/web.yml").startsWith(pc.home)).toBe(true);
    expect(readFileSync(at("/etc/web.yml"), "utf8")).toBe("route: a");
    expect(readFileSync(`${at("/srv")}/index.html`, "utf8")).toBe("hello");
    expect(web.readOnly).toEqual(["/etc/web.yml", "/srv"]);
    expect(web.networks).toEqual(["notes_default"]);
    expect(web.words).toContain("--network-alias");
    // The old ones stay with their data, stopped.
    for (const n of ["notes-db", "notes-web"])
      expect(mac.boxes.get(n)).toMatchObject({ running: false, restart: "no" });
    expect(mac.boxes.get("stray")?.running).toBe(true);
    expect(mac.volumes.get("notes_db")).toBeDefined();
    for (const m of fleet.all.values())
      expect(rows(m.home)).toEqual([
        ["notes", "pc"],
        ["notes-admin", "pc"],
      ]);
  });

  it("a secret is in the store and in the container only: in no list, step, note or command", async () => {
    const { plan, fleet, mac, pc } = await setup();
    const p = await plan({ primary: "pc" });
    const r = await runSteps(p.steps);
    expect(r.ok).toBe(true);
    const seen = [
      JSON.stringify([p.notes, r.steps]),
      fleet.calls.join("\n"),
      readFileSync(servicesPath(mac.home), "utf8"),
      readFileSync(servicesPath(pc.home), "utf8"),
    ].join("\n");
    expect(seen).not.toContain(PASSWORD);
    // The same value in two containers is one secret; the image's own settings are not the container's.
    expect(Object.fromEntries(mac.kept)).toEqual({
      "notes.POSTGRES_PASSWORD": PASSWORD,
      "notes.DB_URI": URL_WITH,
    });
    expect(pc.secrets.has("notes.DB_URI")).toBe(true);
    const def = readList(pc.home)?.services[0]?.containers;
    expect(def?.find((b) => b.name === "notes-web")).toMatchObject({
      env: { MODE: "quiet" },
      secrets: { DB_URI: "notes.DB_URI" },
    });
    expect(def?.find((b) => b.name === "notes-init")?.secrets).toEqual({
      PASSWORD: "notes.POSTGRES_PASSWORD",
    });
  });

  it("goes back: the folders of the first machine are used where they are, its volume is a new one", async () => {
    const { plan, mac, pc } = await setup();
    await runSteps((await plan({ primary: "pc" })).steps);
    pc.volumes.set("notes_db", { "base/1": "more rows", PG_VERSION: "15" });
    const p = await plan({ primary: "mac" });
    expect(p.refused).toBeUndefined();
    const r = await runSteps(p.steps);
    expect([r.ok, r.why]).toEqual([true, ""]);
    expect(mac.boxes.get("notes-web")?.mounts).toEqual({
      "/etc/web.yml": "/work/notes/web.yml",
      "/srv": "/work/notes/page",
    });
    const used = mac.boxes.get("notes-db")?.volumes[0] as string;
    expect(used).toMatch(/^notes_db-\d+$/);
    expect(mac.volumes.get(used)?.["base/1"]).toBe("more rows");
    expect(mac.volumes.get("notes_db")?.["base/1"]).toBe("rows");
    expect(mac.boxes.get("notes-init")?.volumes).toEqual([used]);
    expect(rows(mac.home)).toEqual([
      ["notes", "mac"],
      ["notes-admin", "mac"],
    ]);
  });

  it("any step that fails puts every container, volume, network and list back", async () => {
    const fails: [string, string][] = [
      ["mac: fleetctl services read - store", "Keep its 2 secret"],
      ["pc: docker pull --quiet web:1", "Get its 3 images"],
      ["pc: docker network create", "Make its 3 containers"],
      ["pc: fleetctl run", "Make its 3 containers"],
      ["mac: docker stop notes-db", "Stop the old one"],
      ["mac: fleetctl services data - pack", "Copy its data"],
      ["pc: fleetctl services data - unpack", "Copy its data"],
      ["pc: fleetctl services data - sum", "Compare the copy"],
      ["pc: docker start notes-web", "Start them on pc"],
      ["pc: fleetctl services probe", "Wait until notes"],
      ["laptop: fleetctl services merge", ""],
      ["pc: fleetctl services merge", "Tell every machine"],
    ];
    for (const [words, step] of fails) {
      const { plan, fleet, mac, pc } = await setup();
      const p = await plan({ primary: "pc" });
      fleet.fail = { words };
      const r = await runSteps(p.steps);
      // A machine that has nothing to do with it learns of it later: no reason to fail.
      if (!step) {
        expect([words, r.ok]).toEqual([words, true]);
        continue;
      }
      expect([words, r.ok]).toEqual([words, false]);
      expect(r.why).toContain(step);
      expect(r.why).toContain("Everything is as it was before");
      for (const n of ["notes-db", "notes-web"])
        expect(mac.boxes.get(n)).toMatchObject({
          running: true,
          restart: "unless-stopped",
        });
      expect([...pc.boxes.keys()]).toEqual([]);
      expect([...pc.volumes.keys()]).toEqual([]);
      expect([...pc.networks]).toEqual([]);
      expect(rows(mac.home)).toEqual([
        ["notes", "mac"],
        ["notes-admin", "mac"],
      ]);
      const now = readList(mac.home)?.services[0];
      expect(now?.containers).toBeUndefined();
    }
  });

  it("is refused with what to do when it changed between the steps shown and Save", async () => {
    const { plan, mac } = await setup();
    const p = await plan({ primary: "pc" });
    mac.boxes.get("notes-web")?.env.push("EXTRA=1");
    const r = await runSteps(p.steps);
    expect(r.why).toContain("it was changed on mac meanwhile; choose again");
  });

  it("choosing one part moves the whole, and every part has the same choices", async () => {
    const { plan, c } = await setup();
    expect((await plan({ primary: "pc" }, "notes-admin")).together).toEqual([
      "notes",
      "notes-admin",
    ]);
    const v = await choices(c);
    expect(v.services.map((s) => [s.name, s.together])).toEqual([
      ["notes", ["notes-admin"]],
      ["notes-admin", ["notes"]],
    ]);
    for (const s of v.services)
      expect(s.choices.map((x) => x.ok)).toEqual([true, true, true]);
  });

  it("says what to do when its definition cannot be read or cannot be made elsewhere", async () => {
    const why = async (f: (t: Setup) => void) => {
      const t = await setup();
      f(t);
      return (await choices(t.c)).services[0]?.choices[1]?.why;
    };
    expect(await why((t) => t.mac.boxes.clear())).toBe(
      "how it is made could not be read on mac: there are no containers of notes there; start them there first",
    );
    expect(
      await why((t) => {
        (t.mac.boxes.get("notes-db") as Box).seen = {
          HostConfig: { Privileged: true },
        };
      }),
    ).toContain("notes-db uses all rights on its machine (privileged)");
    const inWords = await why((t) => {
      (t.mac.boxes.get("notes-db") as Box).seen = {
        Config: { Cmd: ["serve", `--password=${PASSWORD}`] },
      };
    });
    expect(inWords).toContain("seems to hold a password or key; put that in a");
    expect(inWords).not.toContain(PASSWORD);
    expect(await why((t) => t.pc.busy.add(8093))).toContain(
      "port 8093 is used by something else there; stop that program",
    );
  });
});

describe("an image that no registry has", () => {
  it("is copied from the machine that runs it, before anything is stopped", async () => {
    const t = await setup();
    const sha = `sha256:${"ab12".repeat(16)}`;
    t.mac.images.add(sha);
    t.mac.imageInfo.set(sha, { Os: "linux", Architecture: "arm64" });
    (t.mac.boxes.get("notes-web") as Box).image = sha;
    const p = await t.plan({ primary: "pc" });
    expect(p.notes.join("\n")).toContain(
      "1 of its images is in no registry, so it is copied from mac first, while it still runs there: at most 2.8 GB, about 12 minutes.",
    );
    const r = await runSteps(p.steps);
    expect([r.ok, r.why]).toEqual([true, ""]);
    const web = t.pc.boxes.get("notes-web") as Box;
    expect(web.image).toBe("fleetcommand/from-notes-web:ab12ab12ab12");
    expect(web.words).toContain("linux/arm64");
    const at = (w: string) => t.fleet.calls.findIndex((x) => x.includes(w));
    expect(at("data - load")).toBeLessThan(at("mac: docker stop"));
    // Back on mac its stopped old one is known by the image's number.
    const back = await t.plan({ primary: "mac" });
    expect(back.refused).toBeUndefined();
  });
});

describe("what a container reaches on its machine", () => {
  const site: ServiceDef[] = [
    {
      name: "site",
      what: "the site",
      probe: { http: "http://127.0.0.1:8093/" },
      host: "mac",
      read_from: { compose: ["notes"] },
      uses: ["lobby"],
      after_move: "Send port 443 to the new machine.",
    },
    {
      name: "lobby",
      what: "a program",
      probe: { http: "http://127.0.0.1:8060/health" },
      host: "mac",
      start: ["lobby"],
    },
  ];
  const withHost = async () => {
    const t = await setup(site);
    const web = t.mac.boxes.get("notes-web") as Box;
    web.seen = {
      ...web.seen,
      HostConfig: {
        ...web.seen?.HostConfig,
        ExtraHosts: ["host.docker.internal:host-gateway"],
      },
    };
    return t;
  };

  it("it goes on reaching there, at the machine's address", async () => {
    const t = await withHost();
    const p = await t.plan({ primary: "pc" }, "site");
    expect(p.notes.join("\n")).toContain("lobby stay on mac; it reaches");
    expect(p.notes).toContain("Send port 443 to the new machine.");
    expect((await runSteps(p.steps)).ok).toBe(true);
    expect(t.pc.boxes.get("notes-web")?.words).toContain(
      "host.docker.internal:100.64.0.1",
    );
  });

  it("is refused, with what to do, when that does not answer the new machine", async () => {
    const t = await withHost();
    t.mac.answers = false;
    const p = await t.plan({ primary: "pc" }, "site");
    expect(p.refused).toContain("does not answer pc at 100.64.0.1:8060; let");
    expect(p.refused).toContain("or move lobby to pc first");
  });
});

describe("containers that are machines of the fleet", () => {
  it("leave the old machine's list and join the new one's; a failure joins them again", async () => {
    const linux: ServiceDef[] = [
      {
        name: "lin",
        what: "a Linux machine",
        probe: { machine: "notes-web" },
        host: "mac",
        read_from: { compose: ["notes"] },
        fleet_user: "fleet",
      },
    ];
    const start = async () => {
      const t = await setup(linux);
      const web = t.mac.boxes.get("notes-web") as Box;
      web.seen = {
        ...web.seen,
        HostConfig: {
          ...web.seen?.HostConfig,
          PortBindings: { "22/tcp": [{ HostPort: "2221" }] },
        },
      };
      t.mac.joined.add("notes-web");
      return t;
    };
    const t = await start();
    const p = await t.plan({ primary: "pc" }, "lin");
    const texts = p.steps.map((s) => s.text);
    expect(texts).toContain("Take notes-web out of the machines of mac");
    expect(texts).toContain("Add notes-web to the machines of pc");
    expect((await runSteps(p.steps)).ok).toBe(true);
    expect([[...t.mac.joined], [...t.pc.joined]]).toEqual([[], ["notes-web"]]);

    const u = await start();
    const q = await u.plan({ primary: "pc" }, "lin");
    u.fleet.fail = { words: "pc: fleetctl services probe" };
    const r = await runSteps(q.steps);
    expect(r.why).toContain("Everything is as it was before");
    expect([[...u.mac.joined], [...u.pc.joined]]).toEqual([["notes-web"], []]);
  });
});

describe("fleetctl services set for a group", () => {
  it("--dry-run --json names what moves together, and set ends with all of them", async () => {
    const t = await setup();
    const cli = async (...args: string[]) => {
      const out: string[] = [];
      const code = await runServicesCommand(args, {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        ...t.c,
      });
      return { code, text: out.join("\n") };
    };
    const dry = await cli(
      ...["set", "notes-admin", "--primary", "pc", "--dry-run", "--json"],
    );
    expect(JSON.parse(dry.text).together).toEqual(["notes", "notes-admin"]);
    const did = await cli("move", "notes", "--to", "pc");
    expect(did.code).toBe(0);
    expect(did.text).toContain("notes, notes-admin run on pc");
  });
});
