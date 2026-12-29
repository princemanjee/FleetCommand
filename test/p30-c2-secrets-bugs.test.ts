// Task P30.SS2.SH2.T2 (ticket C2): Bugs said "No bugs reported yet" and "0 reported" while fleetctl listed 29, because no
// program ever put a bug in the live store. The watcher's feed now puts each bug as `fleetctl bug list` gives it, and says that
// this machine's bugs were sent; the page names a machine whose bugs were not, and says "none" only after a read that worked.
//
// The store is one in this program's memory (test/fake-live-store.ts). The last test uses a real NATS server on a private port:
// `FLEET_LIVESTORE_TEST_DOCKER=1 bun test test/p30-c2-secrets-bugs.test.ts` starts a throwaway container, never the live store.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allBugs, bugsPath } from "../src/bugs.ts";
import {
  createFeed,
  type Feed,
  type FeedStore,
} from "../src/livestore-feed.ts";
import { type JoinRecord, writeJoin } from "../src/livestore-health.ts";
import { connectNats, type NatsConn } from "../src/livestore-nats.ts";
import {
  desiredState,
  type RebuildOptions,
  rebuild,
} from "../src/livestore-rebuild.ts";
import { emptyPlan } from "../src/plan-command.ts";
import { planPath, validatePlan } from "../src/plan-store.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";
import { FakeStore, forgetLive } from "./fake-live-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const lib = await load("lib.js");
const bugs = await load("bugsview.js");
const counts = await load("counts.js");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------------ made-up projects

interface Project {
  name: string;
  path: string;
}
function project(name: string): Project {
  const path = mkdtempSync(join(tmpdir(), "c2-bugs-"));
  dirs.push(path);
  mkdirSync(join(path, ".fleet", "ledger"), { recursive: true });
  return { name, path };
}
const day = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const bug = (id: string, task: string, more: object = {}) => ({
  id,
  project: "Demo",
  title: `Made-up bug ${id}`,
  happens: "It is wrong.",
  should: "It is right.",
  steps: "",
  severity: "low",
  screenshot: "",
  task,
  ship: task.split(".").slice(0, 3).join("."),
  created: `${day(200)}T00:00:00.000Z`,
  ...more,
});
let refs = 0;
const item = (id: string, status: string, completed?: string) => {
  const above = id.split(".").slice(0, -1);
  return {
    id,
    title: `Item ${id}`,
    desc: "",
    level: ["epic", "feature", "sprint", "task"][above.length],
    parent: above.length > 0 ? above.join(".") : null,
    ...(above.length === 3 ? { ref: ++refs, after: [] } : {}),
    status,
    ...(completed ? { completed } : {}),
    created: day(200),
  };
};
let stamp = 0;
function writeBugs(p: Project, list: unknown[]): void {
  writeFileSync(bugsPath(p.path), JSON.stringify({ bugs: list }));
}
/** A plan fleetctl takes, with every level above the Tasks. */
function writePlan(p: Project, tasks: ReturnType<typeof item>[]): void {
  const above = new Set(
    tasks.flatMap(({ id }) => {
      const at = id.split(".");
      return at.slice(1).map((_, i) => at.slice(0, i + 1).join("."));
    }),
  );
  const plan = {
    ...emptyPlan(p.name, `Demo ${++stamp}`),
    items: [...[...above].map((id) => item(id, "doing")), ...tasks],
  };
  expect(validatePlan(plan)).toEqual([]);
  writeFileSync(planPath(p.path), JSON.stringify(plan));
}
/** Closed long ago, waiting, and one whose Intake is done while its fix is worked on. */
const BUGS = [
  bug("B1", "P1.SS1.SH1.T1"),
  bug("B2", "P1.SS1.SH1.T2"),
  bug("B3", "P1.SS2.SH1.T1", { station: "P1.SS2" }),
];
const ITEMS = [
  item("P1.SS1.SH1.T1", "done", day(180)),
  item("P1.SS1.SH1.T2", "todo"),
  item("P1.SS2.SH1.T1", "done", day(2)),
  item("P1.SS2.SH2.T1", "doing"),
];
const states = (list: { id: string; state: string }[]) =>
  Object.fromEntries(list.map((b) => [b.id, b.state]));

// ------------------------------------------------------------------ a machine that feeds a store in memory

const heldIn = (store: FakeStore, bucket = "bugs") =>
  Object.fromEntries(
    store
      .stream(bucket)
      .msgs.filter((m) => !m.del)
      .map((m) => [
        m.subject.replace(/^\$KV\.[^.]+\./, ""),
        JSON.parse(m.data),
      ]),
  );
function machine(store: FakeStore, name: string, docks: Project[]) {
  const puts: string[] = [];
  const home = mkdtempSync(join(tmpdir(), "c2-home-"));
  dirs.push(home);
  const to: FeedStore = {
    get: async (b, k) => heldIn(store, b)[k] ?? null,
    values: async (b, m) =>
      new Map(
        Object.entries(heldIn(store, b)).filter(([k]) =>
          k.startsWith(`${m}.`),
        ) as [string, Record<string, unknown>][],
      ),
    put: async (b, k, v) => {
      if (b === "bugs") puts.push(k);
      store.put(b, k, v);
    },
    delete: async (b, k) => {
      if (b === "bugs") puts.push(`gone ${k}`);
      store.del(b, k);
    },
    append: async (k, line) => {
      store.log(k, line);
    },
    confirm: async () => {},
    close: () => {},
  };
  const start = () =>
    createFeed({
      fleetHome: home,
      to: {
        machine: name,
        dir: join(home, "live-store"),
        open: async () => to,
      },
      spacedocks: () => docks,
      berths: () => [],
    });
  let feed = start();
  return {
    /** What one pass sent of the bugs. */
    pass: async () => {
      puts.length = 0;
      await feed?.pass();
      expect(feed?.status().lastError).toBeUndefined();
      return [...puts].sort();
    },
    restart: () => {
      feed?.close();
      feed = start();
    },
  };
}

describe("the feed", () => {
  it("sends the bugs that are there already, with the states of `fleetctl bug list`, once", async () => {
    const store = new FakeStore();
    const p = project("Demo");
    writePlan(p, ITEMS);
    writeBugs(p, BUGS);
    const m = machine(store, "mac", [p]);
    expect(await m.pass()).toEqual([
      "mac.Demo.B1",
      "mac.Demo.B2",
      "mac.Demo.B3",
      "mac._.sent",
    ]);
    const { "mac._.sent": sent, ...held } = heldIn(store);
    expect(sent).toEqual({ unread: [] });
    expect(states(Object.values(held))).toEqual({
      B1: "closed",
      B2: "open",
      B3: "fixing",
    });
    const told = allBugs([p]);
    expect(told.length).toBe(3);
    for (const b of told)
      expect(held[`mac.Demo.${b.id}`]).toEqual(JSON.parse(JSON.stringify(b)));
    expect(await m.pass()).toEqual([]);
    m.restart();
    expect(await m.pass()).toEqual([]);
  });

  it("sends only the bug that changed: closed by its Task, edited, taken away", async () => {
    const store = new FakeStore();
    const p = project("Demo");
    writePlan(p, ITEMS);
    writeBugs(p, BUGS);
    const m = machine(store, "mac", [p]);
    await m.pass();
    const closed = ITEMS.map((i) =>
      i.id === "P1.SS1.SH1.T2"
        ? { ...i, status: "done", completed: day(0) }
        : i,
    );
    writePlan(p, closed);
    expect(await m.pass()).toEqual(["mac.Demo.B2"]);
    expect(heldIn(store)["mac.Demo.B2"]).toMatchObject({
      state: "closed",
      closed: day(0),
    });
    writeBugs(p, [{ ...BUGS[0], title: "Another title" }, ...BUGS.slice(1)]);
    expect(await m.pass()).toEqual(["mac.Demo.B1"]);
    writeBugs(p, [{ ...BUGS[0], title: "Another title" }, BUGS[2]]);
    expect(await m.pass()).toEqual(["gone mac.Demo.B2"]);
  });

  it("keeps what the store holds of a project whose bugs cannot be read, and names it", async () => {
    const store = new FakeStore();
    const p = project("Demo");
    writePlan(p, ITEMS);
    writeBugs(p, BUGS);
    const m = machine(store, "mac", [p]);
    await m.pass();
    writeFileSync(bugsPath(p.path), "{ not json");
    expect(await m.pass()).toEqual(["mac._.sent"]);
    expect(heldIn(store)["mac._.sent"]).toEqual({ unread: ["Demo"] });
    expect(Object.keys(heldIn(store)).length).toBe(4);
    writeBugs(p, BUGS);
    expect(await m.pass()).toEqual(["mac._.sent"]);
  });

  it("puts what a rebuild puts, so neither undoes the other", async () => {
    const store = new FakeStore();
    const p = project("Demo");
    writePlan(p, ITEMS);
    writeBugs(p, BUGS);
    await machine(store, "mac", [p]).pass();
    const want = Object.fromEntries(
      [...desiredState("mac", [p]).values]
        .filter(([id]) => id.startsWith("bugs/"))
        .map(([id, v]) => [id.slice(5), JSON.parse(JSON.stringify(v))]),
    );
    expect(want).toEqual(heldIn(store));
  });
});

// ------------------------------------------------------------------ the page

/** Every text a drawn tree holds. */
function texts(e: unknown, seen = new Set<unknown>()): string[] {
  if (typeof e === "string" || typeof e === "number") return [String(e)];
  if (!e || seen.has(e)) return [];
  seen.add(e);
  if (Array.isArray(e)) return e.flatMap((x) => texts(x, seen));
  const ops: RecordedOp[] = (e as RecordedElement).__ops ?? [];
  return ops
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([, a]) => texts(a[0], seen));
}
const cx = { notify: () => {}, spawn: () => {} };
const theme = { accent: "#3366cc", accent_foreground: "#ffffff" };
const page = () => texts(bugs.bugsView({}, theme, cx, () => {})).join(" | ");
const header = () => bugs.bugsHeader().sub;

describe("the Bugs page", () => {
  beforeAll(() => setRecordElements(true));
  afterAll(() => {
    setRecordElements(false);
    forgetLive(lib, sharedStore);
    lib.resetReads();
  });
  beforeEach(() => {
    resetSharedStore();
    forgetLive(lib, sharedStore);
    lib.resetReads();
    setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
  });
  /** The window holds what `store` holds, on machine "mac" with "pc" beside it. */
  const hold = (store: FakeStore) => {
    for (const m of ["mac", "pc"])
      lib.liveValues().set("fleet", `${m}._.machine`, { reachable: true });
    for (const [k, v] of Object.entries(heldIn(store)))
      lib.liveValues().set("bugs", k, v);
    lib.setLiveWho({ here: "mac" });
    lib.setLiveState({ phase: "live" });
  };

  it("lists every machine's bugs with the states and the number of `fleetctl bug list`", async () => {
    const store = new FakeStore();
    const p = project("Demo");
    const q = project("Other");
    writePlan(p, ITEMS);
    writeBugs(p, BUGS);
    writePlan(q, [item("P1.SS1.SH1.T1", "done", day(90))]);
    writeBugs(q, [bug("B1", "P1.SS1.SH1.T1", { project: "Other" })]);
    await machine(store, "mac", [p]).pass();
    await machine(store, "pc", [q]).pass();
    hold(store);
    await bugs.loadBugs();
    const told = [...allBugs([p]), ...allBugs([q])];
    // Open and being fixed are said apart, by the rule every page shares (counts.js).
    expect(header()).toBe(counts.bugsSummary(told));
    expect(header()).toBe("1 open, 1 being fixed · 4 reported");
    const said = page();
    expect(said).toMatch(/All projects \| 4/);
    expect(said).toMatch(/Open \| 1 \| Fixing \| 1 \| Closed \| 2/);
    expect(said).not.toContain("not sent");
  });

  it("names a machine that still runs the old feed, and never says none for it", async () => {
    const store = new FakeStore();
    await machine(store, "mac", [project("Demo")]).pass();
    hold(store);
    await bugs.loadBugs();
    expect(page()).toContain("The bugs of pc were not sent");
    expect(page()).not.toContain("No bugs reported yet");
    expect(page()).not.toMatch(/All projects \| 0/);
    expect(header()).toBe("not read");
  });

  it("says none once every machine sent its bugs and there are none", async () => {
    const store = new FakeStore();
    await machine(store, "mac", [project("Demo")]).pass();
    await machine(store, "pc", []).pass();
    hold(store);
    await bugs.loadBugs();
    expect(page()).toContain("No bugs reported yet");
    expect(header()).toBe("0 open · 0 reported");
  });

  it("says which project's bugs could not be read there", async () => {
    const store = new FakeStore();
    const p = project("Demo");
    writeFileSync(bugsPath(p.path), "{ not json");
    await machine(store, "mac", [p]).pass();
    await machine(store, "pc", []).pass();
    hold(store);
    await bugs.loadBugs();
    expect(page()).toMatch(/Could not read the bugs of .*Demo/);
    expect(page()).not.toContain("No bugs reported yet");
    expect(header()).toBe("not read");
  });

  it("says a machine that is not reachable could not be read", async () => {
    hold(new FakeStore());
    for (const m of ["mac", "pc"])
      lib.liveValues().set("fleet", `${m}._.machine`, { reachable: false });
    await bugs.loadBugs();
    expect(page()).toContain("not reachable");
    expect(page()).not.toContain("No bugs reported yet");
    expect(header()).toBe("not read");
  });

  it("says none where no store is joined and fleetctl answered none", async () => {
    setExecHandler(async (_c, args = []) =>
      args.map(String).includes("bug")
        ? { code: 0, stdout: '{"bugs":[]}', stderr: "" }
        : { code: 1, stdout: "", stderr: "no" },
    );
    await bugs.loadBugs();
    expect(page()).toContain("No bugs reported yet");
    expect(header()).toBe("0 open · 0 reported");
  });
});

// ------------------------------------------------------------------ a real server on a private port

const useDocker = process.env.FLEET_LIVESTORE_TEST_DOCKER === "1";
const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

test.skipIf(!useDocker)(
  "a real server: two machines send their bugs once, a change goes alone, and a rebuild finds nothing to change",
  async () => {
    const port = await freePort();
    const name = `fleet-live-store-bugs-test-${port}`;
    const started = spawnSync(
      "docker",
      ["run", "-d", "--name", name, "-p", `127.0.0.1:${port}:4222`].concat([
        "nats:2.15.4-alpine",
        "-js",
      ]),
      { encoding: "utf8" },
    );
    expect(started.stderr).toBe("");
    const open: { close(): void }[] = [];
    try {
      let probe: NatsConn | undefined;
      for (const end = Date.now() + 15_000; !probe && Date.now() < end; )
        try {
          probe = await connectNats(`nats://127.0.0.1:${port}`, {
            user: "probe",
            pass: "pw",
          });
        } catch {
          await Bun.sleep(50);
        }
      if (!probe) throw new Error("the server did not start");
      open.push(probe);
      const count = async () =>
        JSON.parse(
          (await probe.request("$JS.API.STREAM.INFO.KV_bugs", "")).data,
        ).state as { messages: number; last_seq: number };

      const p = project("Demo");
      const q = project("Other");
      writePlan(p, ITEMS);
      writeBugs(p, BUGS);
      const feeds: { feed: Feed; o: RebuildOptions }[] = [];
      for (const [m, docks] of [
        ["mac", [p]],
        ["pc", [q]],
      ] as const) {
        const home = mkdtempSync(join(tmpdir(), "c2-real-"));
        dirs.push(home);
        const kept = new Map<string, string>();
        const id = (k: unknown) => JSON.stringify(k);
        const backend = {
          set: async (k: unknown, v: string) => void kept.set(id(k), v),
          get: async (k: unknown) => kept.get(id(k)) ?? null,
          remove: async (k: unknown) => kept.delete(id(k)),
        } as unknown as SecretBackend;
        const secrets = {
          backend,
          fleetHome: home,
          platform: "linux" as const,
        };
        await storeSecret("livestore-feed", "pw", {
          ...secrets,
          kind: "password",
        });
        const j: JoinRecord = {
          machine: m,
          hub: "mac",
          host: "127.0.0.1",
          tcpPort: port,
          wsPort: 1,
          joinedAt: new Date().toISOString(),
        };
        writeJoin(home, j);
        const o = {
          fleetHome: home,
          secrets,
          spacedocks: () => [...docks],
          berths: () => [],
        };
        const feed = createFeed(o);
        if (!feed) throw new Error("no feed");
        open.push(feed);
        feeds.push({ feed, o });
      }
      const pass = async () => {
        for (const { feed } of feeds) {
          await feed.pass();
          expect(feed.status().lastError).toBeUndefined();
        }
        return count();
      };
      // Three bugs and two machines' word that theirs were sent.
      expect((await pass()).messages).toBe(5);
      const before = (await pass()).last_seq;
      expect((await pass()).last_seq).toBe(before);
      writeBugs(p, [{ ...BUGS[0], title: "Another title" }, ...BUGS.slice(1)]);
      expect((await pass()).last_seq).toBe(before + 1);
      const first = feeds[0];
      if (!first) throw new Error("no feed");
      await rebuild(first.o);
      expect((await count()).last_seq).toBe(before + 1);
      expect((await rebuild(first.o)).changed).toBe(0);
      expect(existsSync(bugsPath(p.path))).toBe(true);
    } finally {
      for (const x of open) x.close();
      spawnSync("docker", ["rm", "-f", name]);
    }
  },
  60_000,
);
