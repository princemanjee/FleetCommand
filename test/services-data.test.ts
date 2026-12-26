// Moving a service whose data must come along (task P27.SS1.SH2.T1): what is refused, the pause, the copy and its
// comparison, and that a failure takes back only what the move made. The machines and their Docker are made up; the
// archives between them are real.
import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServiceDef } from "../src/mac-services.ts";
import { type DataDocker, dataPart, PIECE } from "../src/services-data.ts";
import { syncList } from "../src/services-fleet.ts";
import { type Change, planChange, runSteps } from "../src/services-setup.ts";
import { readList, stamped, writeList } from "../src/services-store.ts";
import { TarReader } from "../src/tar-sum.ts";
import { FakeFleet, tarOf } from "./services-made-up-fleet.ts";

const notes: ServiceDef = {
  name: "notes",
  what: "the notes",
  probe: { http: "http://127.0.0.1:8093/" },
  host: "mac",
  container: {
    name: "notes",
    image: "notes:5",
    volumes: [{ name: "notes-data", path: "/srv/data" }],
  },
};
const LONG = `${"deep/".repeat(30)}é.txt`;
const DATA = { "a.txt": "one", "b.txt": "", [LONG]: "far down" };

async function fleetWith(def = notes) {
  const fleet = new FakeFleet("mac", "pc");
  const [mac, pc] = [fleet.at("mac"), fleet.at("pc")];
  writeList(mac.home, { services: [stamped(def, "mac")] });
  mac.volumes.set("notes-data", { ...DATA });
  mac.boxes.set("notes", {
    running: true,
    image: "notes:5",
    labels: {},
    restart: "always",
    env: [],
    volumes: ["notes-data"],
    mounts: { "/srv/data": "notes-data" },
  });
  await syncList(mac.home, fleet);
  const c = {
    fleetHome: mac.home,
    fleet,
    sleep: async () => {},
    probeWithinMs: 0,
  };
  const plan = (change: Change) => planChange(c, "notes", change);
  return { fleet, mac, pc, c, plan };
}
const left = (home: string) => {
  const dir = join(home, "services", "data");
  return existsSync(dir) ? readdirSync(dir) : [];
};

describe("moving a service with its data", () => {
  it("says before anything is done that it is away meanwhile, and how much is copied", async () => {
    const { plan, fleet } = await fleetWith();
    const p = await plan({ primary: "pc" });
    expect(p.refused).toBeUndefined();
    expect(p.notes[0]).toBe(
      "notes is away while its data is copied from mac to pc: 1 KB in 3 files (notes-data).",
    );
    expect(p.notes[1]).toBe("The old one and its data stay on mac, stopped.");
    expect(p.steps.map((s) => s.text)).toEqual([
      "Look again whether pc can run it",
      "Get its image on pc (notes:5)",
      "Make its container on pc",
      "Stop the old one on mac",
      "Copy its data from mac to pc (1 KB in 3 files)",
      "Compare the copy with the old data: files, sizes and checksums",
      "Start it on pc",
      "Wait until it answers on pc",
      "Tell every machine: notes runs on pc, without a backup",
    ]);
    expect(fleet.calls.join("\n")).not.toMatch(/docker (stop|create|pull)/);
  });

  it("the new one starts with the same data; the old one and its data stay, stopped", async () => {
    const { plan, mac, pc, fleet } = await fleetWith();
    const r = await runSteps((await plan({ primary: "pc" })).steps);
    expect([r.ok, r.why]).toEqual([true, ""]);
    expect(r.steps[5]?.result).toBe("the same: 3 files, 1 KB, every checksum");
    expect(pc.volumes.get("notes-data")).toEqual(DATA);
    expect(mac.volumes.get("notes-data")).toEqual(DATA);
    expect(mac.boxes.get("notes")).toMatchObject({
      running: false,
      restart: "no",
    });
    expect(pc.boxes.get("notes")?.running).toBe(true);
    expect(readList(pc.home)?.services[0]?.host).toBe("pc");
    // The image's own files may not fill the volume first, and no archive is left behind.
    expect(fleet.calls.join("\n")).toContain("notes-data:/srv/data:nocopy");
    expect([left(mac.home), left(pc.home)]).toEqual([[], []]);
  });

  it("goes back into a volume of its own: the first one keeps what it had", async () => {
    const { plan, mac, pc } = await fleetWith();
    await runSteps((await plan({ primary: "pc" })).steps);
    const now = { ...DATA, "new.txt": "written on pc" };
    pc.volumes.set("notes-data", now);
    const r = await runSteps((await plan({ primary: "mac" })).steps);
    expect([r.ok, r.why]).toEqual([true, ""]);
    expect(mac.volumes.get("notes-data")).toEqual(DATA);
    const used = mac.boxes.get("notes")?.volumes[0] as string;
    expect(used).toMatch(/^notes-data-\d{17}$/);
    expect(mac.volumes.get(used)).toEqual(now);
    expect([...mac.boxes.keys()].some((n) => /^notes-old-/.test(n))).toBe(true);
  });

  it("a step that fails starts the old one again and removes only what the move made", async () => {
    const fails: [string, string][] = [
      ["pc: docker pull", "Get its image"],
      ["pc: docker volume create", "Make its container"],
      ["pc: docker create", "Make its container"],
      ["mac: docker stop", "Stop the old one"],
      ["mac: fleetctl services data - pack", "Copy its data"],
      ["mac: fleetctl services data - read", "Copy its data"],
      ["pc: fleetctl services data - write", "Copy its data"],
      ["pc: fleetctl services data - unpack", "Copy its data"],
      ["pc: fleetctl services data - sum", "Compare the copy"],
      ["pc: docker start", "Start it on pc"],
      ["pc: fleetctl services probe", "Wait until it answers"],
      ["pc: fleetctl services merge", "Tell every machine"],
    ];
    for (const [words, step] of fails) {
      const { plan, fleet, mac, pc } = await fleetWith();
      // Somebody else's volume of the same name on the new machine is never touched.
      pc.volumes.set("notes-data", { "theirs.txt": "x" });
      const p = await plan({ primary: "pc" });
      fleet.fail = { words };
      const r = await runSteps(p.steps);
      expect([words, r.ok]).toEqual([words, false]);
      expect(r.why).toContain(step);
      expect(r.why).toContain("Everything is as it was before");
      expect(mac.boxes.get("notes")).toMatchObject({
        running: true,
        restart: "always",
      });
      expect(mac.volumes.get("notes-data")).toEqual(DATA);
      expect([...pc.boxes.keys()]).toEqual([]);
      expect([...pc.volumes]).toEqual([["notes-data", { "theirs.txt": "x" }]]);
      expect([left(mac.home), left(pc.home)]).toEqual([[], []]);
      expect(readList(mac.home)?.services[0]?.host).toBe("mac");
    }
  });

  it("a copy that differs is not used", async () => {
    for (const [damage, says] of [
      [
        (f: Record<string, string>) => delete f["b.txt"],
        "3 files, 1 KB left, 2 files, 1 KB arrived",
      ],
      [
        (f: Record<string, string>) => {
          f["a.txt"] = "two";
        },
        "a checksum differs",
      ],
    ] as const) {
      const { plan, mac, pc } = await fleetWith();
      pc.damage = damage;
      const r = await runSteps((await plan({ primary: "pc" })).steps);
      expect(r.why).toContain(says);
      expect(mac.boxes.get("notes")?.running).toBe(true);
      expect([...pc.volumes.keys()]).toEqual([]);
    }
  });

  it("refuses what cannot be moved safely, with the reason", async () => {
    const why = async (
      set: (f: Awaited<ReturnType<typeof fleetWith>>) => void,
    ) => {
      const f = await fleetWith();
      set(f);
      const p = await f.plan({ primary: "pc" });
      expect(p.steps).toEqual([]);
      return p.refused;
    };
    const box = (f: Awaited<ReturnType<typeof fleetWith>>) =>
      f.mac.boxes.get("notes") as NonNullable<
        ReturnType<typeof f.mac.boxes.get>
      >;
    expect(
      await why((f) => f.mac.boxes.set("db", { ...box(f), mounts: {} })),
    ).toContain("is also used by db; containers that share data");
    expect(
      await why((f) => {
        box(f).mounts = { "/srv/data": "notes-data", "/etc/more": "more" };
      }),
    ).toContain("it also uses /etc/more on mac, which the list does not name");
    expect(
      await why((f) => {
        const many = Array.from({ length: 61 }, (_x, i) => `/opt/${i}.db`);
        box(f).diff = many.map((p) => `A ${p}`);
        box(f).own = Object.fromEntries(many.map((p) => [p, "x"]));
      }),
    ).toContain("places outside its volumes on mac");
    expect(
      await why((f) => {
        f.pc.freeDisk = 2048;
      }),
    ).toContain("too little space on pc: copying 1 KB needs");
    expect(await why((f) => f.mac.boxes.clear())).toBe(
      "there is no container notes on mac, so its data cannot be found",
    );
  });

  it("files kept outside the volumes come along; caches and what a volume holds do not count", async () => {
    const { plan, mac, pc } = await fleetWith();
    Object.assign(mac.boxes.get("notes") as object, {
      diff: [
        "C /opt",
        "A /opt/root.key",
        "A /tmp/x",
        "A /opt/__pycache__",
        "A /opt/__pycache__/m.pyc",
        "A /srv/data/seen.txt",
      ],
      own: { "/opt/root.key": "the key" },
    });
    const p = await plan({ primary: "pc" });
    expect(p.notes.join("\n")).toContain(
      "It also keeps files outside its volumes (/opt/root.key); they come along.",
    );
    const r = await runSteps(p.steps);
    expect([r.ok, r.why]).toEqual([true, ""]);
    expect(pc.boxes.get("notes")?.own).toEqual({ "/opt/root.key": "the key" });
  });

  it("says which files of the image were changed: they start as the image has them", async () => {
    const { plan, mac } = await fleetWith();
    (mac.boxes.get("notes") as { diff?: string[] }).diff = [
      "C /etc",
      "C /etc/notes.conf",
    ];
    const p = await plan({ primary: "pc" });
    expect(p.refused).toBeUndefined();
    expect(p.notes[2]).toBe(
      "1 file of its image was changed inside the old one (/etc/notes.conf); the new one starts with the image's own.",
    );
  });
});

describe("one part on one machine", () => {
  const home = () => mkdtempSync(join(tmpdir(), "svc-data-"));
  const id = "20260101000000000";
  const none: DataDocker = {
    run: async () => ({ code: 0, out: "", err: "" }),
    read: async function* () {},
    write: async () => {},
    extract: async () => {},
  };

  it("a folder with files is refused and left alone; one it made is removed again", async () => {
    const h = home();
    const mine = join(h, "mine");
    const fresh = join(h, "fresh");
    mkdirSync(mine);
    writeFileSync(join(mine, "x"), "1");
    const make = (name: string) =>
      dataPart(
        { op: "make", id, data: true, volumes: [{ name, path: "/d" }] },
        h,
        none,
      );
    await expect(make(mine)).rejects.toThrow("has files in it");
    await dataPart({ op: "unmake", id }, h, none);
    expect(readFileSync(join(mine, "x"), "utf8")).toBe("1");
    await make(fresh);
    writeFileSync(join(fresh, "y"), "2");
    await dataPart({ op: "unmake", id }, h, none);
    expect(existsSync(fresh)).toBe(false);
  });

  it("an id that is no number is refused: it names a folder", async () => {
    await expect(
      dataPart({ op: "clear", id: "../.." }, home(), none),
    ).rejects.toThrow("no such move");
  });

  it("data larger than one piece arrives whole", async () => {
    const [a, b] = [home(), home()];
    const big = tarOf("d", { big: "0123456789abcdef".repeat(PIECE / 8) });
    const docker = {
      ...none,
      read: async function* () {
        yield big;
      },
    };
    const volumes = [{ name: "v", path: "/d" }];
    const [p] = (await dataPart(
      { op: "pack", id, container: "c", volumes },
      a,
      docker,
    )) as { size: number }[];
    expect(p?.size).toBe(big.length);
    for (let at = 0; at < big.length; at += PIECE) {
      const data = (await dataPart(
        { op: "read", id, part: 0, at },
        a,
      )) as string;
      await dataPart({ op: "write", id, part: 0, at, data }, b);
    }
    const there = readFileSync(join(b, "services", "data", id, "0.tar"));
    expect(there.equals(big)).toBe(true);
  });
});

describe("the sum of an archive", () => {
  const sum = (b: Buffer, piece = b.length) => {
    const t = new TarReader();
    for (let i = 0; i < b.length; i += piece) t.push(b.subarray(i, i + piece));
    return t.end();
  };
  it("is the same in any pieces and any order, and long names count whole", () => {
    const whole = sum(tarOf("d", DATA));
    expect(whole).toMatchObject({ files: 3, bytes: 11 });
    expect(sum(tarOf("d", DATA), 7)).toEqual(whole);
    const turned = Object.fromEntries(Object.entries(DATA).reverse());
    expect(sum(tarOf("d", turned))).toEqual(whole);
    const other = { "a.txt": "one", "b.txt": "", [`${LONG}x`]: "far down" };
    expect(sum(tarOf("d", other)).sum).not.toBe(whole.sum);
  });
  it("an archive that stops early or is damaged is an error", () => {
    const b = tarOf("d", DATA);
    expect(() => sum(b.subarray(0, 1200))).toThrow("ended too early");
    const bad = Buffer.from(b);
    bad[0] = 0x41;
    expect(() => sum(bad)).toThrow("damaged");
  });
});
