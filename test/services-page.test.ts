// Machines > Services: choosing a service's primary and backup (task P27.SS1.SH2.T1). fleetctl's answers come from a
// made-up fleet: mac runs the service, pc has no Docker, laptop is away, server can run it. What the page draws is read
// back, and its own buttons are pressed.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import { syncList } from "../src/services-fleet.ts";
import { stamped, writeList } from "../src/services-store.ts";
import {
  keepModState,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";
import { FakeFleet } from "./services-made-up-fleet.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

let sv: Any;
let fleet: FakeFleet;
let asked: string[] = [];
let restore: () => void;

beforeAll(async () => {
  sv = await import(pathToFileURL(joinPath(p, modDir, "servicesview.js")).href);
  restore = keepModState();
});
afterAll(() => {
  setRecordElements(false);
  restore();
});

const g = globalThis as Any;
beforeEach(async () => {
  Object.assign(g.__fvServices, { at: 0, loading: 0, rows: [], err: "" });
  Object.assign(g.__fvServiceChoices, { at: 0, loading: 0, by: {}, err: "" });
  g.__fvServiceEdit.open = null;
  g.__fvReads?.cache.clear();
  asked = [];
  fleet = new FakeFleet("mac", "pc", "laptop", "server");
  fleet.at("pc").docker = { ...fleet.at("pc").docker, installed: false };
  fleet.at("laptop").away = "it is away; turn it on and connect it";
  const mac = fleet.at("mac");
  mac.images.add("nginx:alpine");
  mac.boxes.set("web", {
    running: true,
    image: "nginx:alpine",
    labels: {},
    restart: "always",
    env: [],
    volumes: [],
  });
  const web = {
    name: "web",
    what: "a page",
    probe: { http: "http://127.0.0.1:8099/" },
    host: "mac",
    container: { name: "web", image: "nginx:alpine", ports: ["8099:80"] },
  };
  const { container: _c, ...plain } = web;
  writeList(mac.home, {
    services: [
      stamped(web, "mac"),
      stamped(
        { ...plain, name: "store", may_run_on: ["mac"], locked: "a rule" },
        "mac",
      ),
      stamped({ ...plain, name: "watcher", host: "every" }, "mac"),
    ],
  });
  await syncList(mac.home, fleet);
  setExecHandler(async (_c, args = []) => {
    const at = args.indexOf("services");
    if (at < 0) return { code: 1, stdout: "", stderr: "not here" };
    const words = args.slice(at).filter((a) => a !== "--background");
    asked.push(words.join(" "));
    const out: string[] = [];
    const err: string[] = [];
    const code = await runServicesCommand(words.slice(1), {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome: mac.home,
      fleet,
      sleep: async () => {},
      probeWithinMs: 0,
    });
    // `--background` only says that it was started.
    return args.includes("--background")
      ? { code: 0, stdout: "started", stderr: "" }
      : { code, stdout: out.join("\n"), stderr: err.join("\n") };
  });
});

const t = new Proxy({}, { get: () => "#123456" });
const cx: Any = {
  notify() {},
  spawn: (f: (c: Any) => Promise<unknown>) => void f(cx),
  timer: { after: (ms: number, f: () => void) => setTimeout(f, ms) },
};

/** Every element of a drawn tree, in the order it is read. */
function walk(x: Any, out: Any[] = []): Any[] {
  if (Array.isArray(x)) for (const y of x) walk(y, out);
  else if (typeof x === "string") out.push(x);
  else if (x?.__ops) {
    out.push(x);
    for (const [op, args] of x.__ops)
      if (op === "child" || op === "children") walk(args[0], out);
  }
  return out;
}
const draw = () => {
  setRecordElements(true);
  try {
    return walk(sv.servicesOverview({}, t, cx));
  } finally {
    setRecordElements(false);
  }
};
const text = () =>
  draw()
    .filter((x) => typeof x === "string")
    .join("\n");
const op = (el: Any, name: string) =>
  el.__ops?.find(([n]: [string]) => n === name)?.[1];
const find = (id: string) => draw().find((el) => op(el, "id")?.[0] === id);
const press = (id: string) => {
  const click = find(id) && op(find(id), "on_click");
  if (!click) throw new Error(`nothing to press at ${id}`);
  click[0]({}, cx);
};
const until = async (has: string) => {
  for (let i = 0; i < 200; i++) {
    if (text().includes(has)) return text();
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`never drew "${has}":\n${text()}`);
};

describe("the Services page", () => {
  it("shows each service's primary, backup and where else it can run", async () => {
    draw();
    const page = await until("server");
    expect(page).toContain("Can also run on");
    expect(page).toContain("a rule"); // the lock's reason, under its row
    expect(page).toContain("every machine");
    expect(find("mp-sv-a-web")).toBeDefined();
    expect(find("mp-sv-a-watcher")).toBeUndefined();
  });

  it("reads again at once when another machine took the live store over", async () => {
    const lists = () =>
      asked.filter((a) => a.startsWith("services list")).length;
    const lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    const was = lib.liveState();
    try {
      lib.setLiveState({ phase: "live", term: 1 });
      draw();
      await until("server");
      const before = lists();
      draw();
      expect(lists()).toBe(before); // what was read a moment ago is kept
      lib.setLiveState({ phase: "live", term: 2 });
      draw();
      for (let i = 0; i < 100 && lists() === before; i++) await Bun.sleep(10);
      expect(lists()).toBe(before + 1);
    } finally {
      lib.setLiveState(was);
    }
  });

  it("greys a machine that cannot run it, with its reason, and it cannot be picked", async () => {
    draw();
    await until("server");
    press("mp-sv-a-web");
    const page = await until("Primary: it runs here");
    expect(page).toContain("mac (this machine) · now");
    expect(page).toContain("Docker is not installed there; install Docker");
    expect(page).toContain("it is away; turn it on and connect it");
    const can = (m: string) =>
      op(find(`mp-sv-e-web-1-${m}`), "on_click") !== undefined;
    expect(["mac", "pc", "laptop", "server"].map(can)).toEqual([
      true,
      false,
      false,
      true,
    ]);
    // Nothing is chosen yet, so there is nothing to save.
    expect(find("mp-sv-e-web-steps")).toBeUndefined();
  });

  it("shows the steps before anything is done, then each step with its result", async () => {
    draw();
    await until("server");
    press("mp-sv-a-web");
    await until("Primary: it runs here");
    press("mp-sv-e-web-1-server");
    press("mp-sv-e-web-steps");
    const steps = await until("Nothing is changed yet");
    expect(steps).toContain("7. Stop the old one on mac");
    expect(fleet.at("server").boxes.size).toBe(0);
    press("mp-sv-e-web-save");
    const done = await until("Done.");
    expect(done).toContain("5. Wait until it answers on server · HTTP 200");
    expect(done).toContain("stopped; it and its data stay there");
    expect(fleet.at("server").boxes.get("web")?.running).toBe(true);
    expect(asked).toContain("services set web --primary server");
  });

  it("a step that fails is shown with what was put back and why", async () => {
    fleet.at("server").answers = false;
    draw();
    await until("server");
    press("mp-sv-a-web");
    await until("Primary: it runs here");
    press("mp-sv-e-web-1-server");
    press("mp-sv-e-web-steps");
    await until("Nothing is changed yet");
    press("mp-sv-e-web-save");
    const page = await until("Not done.");
    expect(page).toContain("put back: the new one is stopped");
    expect(page).toContain("Everything is as it was before.");
    expect(fleet.at("mac").boxes.get("web")?.running).toBe(true);
  });

  it("a machine that cannot any more is refused when the steps are asked for", async () => {
    draw();
    await until("server");
    press("mp-sv-a-web");
    await until("Primary: it runs here");
    press("mp-sv-e-web-1-server");
    fleet.at("server").freeMemory = 10;
    press("mp-sv-e-web-steps");
    expect(await until("too little memory")).not.toContain(
      "Nothing is changed",
    );
    expect(find("mp-sv-e-web-save")).toBeUndefined();
  });
});

describe("what is picked", () => {
  const choice = {
    name: "web",
    primary: "mac",
    backup: "server",
    choices: ["mac", "server", "pc"].map((machine) => ({
      machine,
      ok: machine !== "pc",
      why: machine === "pc" ? "no Docker" : "",
    })),
  };
  it("the backup chosen as the primary changes places with it", () => {
    const d = sv.withPrimary(sv.draftOf(choice), "server");
    expect(d).toEqual({ primary: "server", backup: "mac" });
    expect(sv.setArgs(choice, d)).toEqual([
      "services",
      "set",
      "web",
      "--primary",
      "server",
      "--backup",
      "mac",
    ]);
    expect(sv.setArgs(choice, { primary: "mac", backup: null })).toEqual([
      "services",
      "set",
      "web",
      "--backup",
      "none",
    ]);
  });
  it("the primary cannot be its own backup, and no backup is always a choice", () => {
    const { backup } = sv.pickList(choice, sv.draftOf(choice));
    expect(backup.map((o: Any) => [o.machine, o.ok, o.why])).toEqual([
      [null, true, ""],
      ["mac", false, "it is the primary"],
      ["server", true, ""],
      ["pc", false, "no Docker"],
    ]);
  });
  it("names where else it can run, or that it can nowhere", () => {
    expect(sv.alsoOn(choice)).toBe("server");
    const none = {
      ...choice,
      choices: choice.choices.filter((c) => c.machine !== "server"),
    };
    expect(sv.alsoOn(none)).toBe("no other now");
    expect(sv.sameReason(none)).toBe("no Docker");
    // Never "no other now" alone: the row says why, by machine when the reasons differ.
    expect(sv.whyNoOther(none)).toEqual(["no Docker"]);
    const two = (a: string, b: string, c: string) => ({
      name: "lobby",
      primary: "mac",
      choices: [
        { machine: "mac", ok: true, why: "" },
        { machine: "pc", ok: false, why: a },
        { machine: "server", ok: false, why: b },
        { machine: "laptop", ok: false, why: c },
      ],
    });
    expect(sv.whyNoOther(two("install it", "install it", "away"))).toEqual([
      "pc, server: install it",
      "laptop: away",
    ]);
    expect(sv.whyNoOther(choice)).toEqual([]);
    expect(sv.alsoOn({ ...choice, primary: "every" })).toBe("every machine");
  });
  it("never says there is no other machine when the fleet has another machine", () => {
    const solo = {
      name: "web",
      primary: "sample-mac",
      choices: [{ machine: "sample-mac", ok: true, why: "" }],
    };
    const two = [
      { value: "local", label: "sample-mac", local: true, all: false },
      { value: "sample-pc", label: "sample-pc", local: false, all: false },
      { value: "all", label: "All fleets", local: false, all: true },
    ];
    expect(sv.alsoOn(solo, two)).toBe("no other now");
    expect(sv.alsoOn(solo, [two[0], two[2]])).toBe("there is no other machine");
    expect(sv.alsoOn(solo)).toBe("there is no other machine");
  });
  it("shows who is in charge and why, two-machine notice, and one machine name everywhere", () => {
    expect(sv.canonicalHost("macos", "mac-studio")).toBe("mac-studio");
    expect(sv.canonicalHost("rog", "mac-studio")).toBe("rog");
    const rows = sv.serviceRows(
      {
        this_host: "mac-studio",
        services: [
          {
            name: "livestore",
            what: "live store",
            host: "macos",
            backup: "rog",
            state: "up",
            saw: "answering",
            active: {
              holder: "rog",
              role: "backup",
              term: 3,
              reason: "mac-studio stopped answering; 2 of 3 agreed",
              notice: null,
            },
          },
          {
            name: "solo",
            what: "no backup",
            host: "macos",
            backup: null,
            state: "up",
            saw: "answering",
          },
        ],
      },
      "mac-studio",
    );
    expect(rows[0].host).toBe("mac-studio");
    expect(rows[0].backup).toBe("rog");
    expect(rows[0].active.holder).toBe("rog");
    expect(sv.activeLine(rows[0])).toBe(
      "rog (backup) in charge · mac-studio stopped answering; 2 of 3 agreed",
    );
    // A service without a backup stays unchanged with no warning.
    expect(rows[1].host).toBe("mac-studio");
    expect(rows[1].active).toBeNull();
    expect(sv.activeLine(rows[1])).toBe("");
    // Two-machine notice is surfaced.
    expect(
      sv.activeLine({
        active: {
          holder: "mac-studio",
          role: "primary",
          term: 0,
          reason: "mac-studio (primary) in charge",
          notice: "a takeover needs a third machine",
        },
      }),
    ).toContain("a takeover needs a third machine");
  });
  it("names this machine instead of raw macos in no-check text", () => {
    const withName = sv.serviceRows(
      {
        this_host: "sample-mac",
        services: [
          {
            name: "omniroute",
            what: "router",
            host: "macos",
            backup: null,
            state: "unknown",
            saw: "no check from macos yet",
          },
          {
            name: "ok-svc",
            what: "ok",
            host: "macos",
            backup: null,
            state: "up",
            saw: "answering",
          },
        ],
      },
      null,
    );
    expect(withName[0].host).toBe("sample-mac");
    expect(withName[0].saw).toBe("no check from sample-mac yet");
    expect(withName[1].saw).toBe("answering");
    const withArg = sv.serviceRows(
      {
        this_host: "macos",
        services: [
          {
            name: "omniroute",
            what: "router",
            host: "macos",
            backup: null,
            state: "unknown",
            saw: "no check from macos yet",
          },
        ],
      },
      "sample-mac",
    );
    expect(withArg[0].saw).toBe("no check from sample-mac yet");
    const unknown = sv.serviceRows({
      this_host: "macos",
      services: [
        {
          name: "omniroute",
          what: "router",
          host: "macos",
          backup: null,
          state: "unknown",
          saw: "no check from macos yet",
        },
      ],
    });
    expect(unknown[0].saw).toBe("no check from macos yet");
  });
});
