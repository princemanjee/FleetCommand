// Task P30.SS2.SH4.T6: "none" is said only of what was read. Decisions said "Could not read the decisions" and right under it
// "Nothing waits on you"; the Mailbox said 0 and "All clear" while its rows were loading, the Dashboard "all clear" beside them.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const lib = await load("lib.js");
const decisions = await load("decisions.js");
const mailbox = await load("mailbox.js");
const spend = await load("spendview.js");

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
const theme = new Proxy({}, { get: () => "#888888" });
const G = (globalThis as Mod).__fvDec3;
let was: Mod;

beforeEach(() => {
  resetSharedStore();
  lib.resetReads();
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no answer" }));
  was = { ...G };
});
afterEach(() => {
  Object.assign(G, was, { error: was.error ?? null, okAt: was.okAt });
  setRecordElements(false);
});
afterAll(() => {
  mailbox.forgetMailbox();
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});

describe("Decisions after a read that failed", () => {
  it("the header says it is not known, never that nothing waits", () => {
    Object.assign(G, { raw: [], projects: [], at: Date.now(), error: "x" });
    G.ver++;
    expect(decisions.decisionsHeader()).toBe(
      "Not known: the decisions could not be read",
    );
    expect(decisions.mailboxHeader(0)).toBe(
      "Not known: the decisions could not be read",
    );
    expect(decisions.mailboxHeader(2)).toContain("2 need you");
    G.error = null;
    expect(decisions.decisionsHeader()).toBe("Nothing waiting");
  });

  it("a failed read is published as failed, so no badge counts it as none", async () => {
    Object.assign(G, { raw: [], projects: [], at: 0, busy: 0, error: null });
    G.ver++;
    await decisions.loadDecisions(true);
    expect(G.error).toBeTruthy();
    expect(sharedStore.get("mp.decisions")).toMatchObject({
      n: 0,
      failed: true,
    });
    sharedStore.set("mp.mailboxN", 0);
    expect(lib.needsYouNow()).toBeNull();
    sharedStore.set("mp.mailboxN", 2);
    expect(lib.needsYouNow()).toBe(2);
  });
});

describe("Mailbox", () => {
  const draw = () =>
    texts(
      mailbox.mailboxView({ navMark: (e: unknown) => e }, theme, {
        spawn: () => {},
        notify: () => {},
      }),
    ).join(" | ");
  it("before its first read it counts nothing and says nothing is clear", () => {
    setRecordElements(true);
    const said = draw();
    expect(said).toContain("Needs you | –");
    expect(said).toContain("All open | –");
    expect(said).not.toMatch(/Nothing here waits|All clear/);
  });
});

describe("Spend with a machine that has not reported", () => {
  it("names the machine; it does not say it is being read for good", () => {
    const st = { usageMissing: true, unreported: ["pc"], panel: null };
    expect(spend.spendTile(st).sub).toBe("no spend reported yet by PC");
    expect(spend.spendTile({ ...st, unreported: [] }).sub).toBe(
      "reading spend",
    );
  });
  it("names two Macs by their own names, once each", () => {
    expect(
      spend.spendTile({
        usageMissing: true,
        unreported: ["sample-mac", "mac-two"],
        panel: null,
      }).sub,
    ).toBe("no spend reported yet by sample-mac, mac-two");
    expect(
      spend.spendTile({
        usageMissing: true,
        unreported: ["sample-mac", "sample-mac"],
        panel: null,
      }).sub,
    ).toBe("no spend reported yet by Mac");
    expect(
      spend.spendTile({
        usageMissing: true,
        unreported: ["sample-mac", "pc"],
        panel: null,
      }).sub,
    ).toBe("no spend reported yet by Mac, PC");
  });
});

describe("the usage report", () => {
  it("is read once for all that is made of it, and a failed read keeps no figure", async () => {
    spend.forgetKeptMoney();
    let starts = 0;
    let code = 0;
    setExecHandler(async () => {
      starts++;
      return { code, stdout: JSON.stringify({ days: [] }), stderr: "no" };
    });
    const [a, b] = await Promise.all([
      spend.usageOf("local", 0),
      spend.usageOf("local", 60000),
    ]);
    expect(a).toEqual({ days: [] });
    expect(b).toBe(a);
    expect(await spend.usageOf("local", 60000)).toBe(a);
    expect(starts).toBe(1);
    spend.forgetKeptMoney();
    lib.resetReads();
    code = 1;
    expect(await spend.usageOf("local", 60000)).toBeNull();
    spend.forgetKeptMoney();
  });
});

describe("agents whose last live sign is old", () => {
  it("are counted neither as working nor as waiting", () => {
    const old = {
      works: false,
      say: "seen 3 h ago",
      state: "idle",
      live: null,
    };
    expect(lib.countOfShip({ ...old, word: "waiting" })).toBeNull();
    expect(
      lib.countOfShip({ ...old, say: null, word: "waiting", live: {} }),
    ).toBe("waiting");
  });
});
