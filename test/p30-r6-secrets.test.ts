// Task P30.SS2.SH4.T6: with a live store joined, Tokens & Access said "0 secrets" and "No secrets yet" for ever, for the answer that
// stands in for the fleet's holds no secrets. The list is now read by itself, and the header and the page draw one list.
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
import { forgetLive } from "./fake-live-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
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
const secrets = await load("secrets.js");

const made = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    name: `made-up-${i}`,
    kind: "api-token",
    owned_by: "proof",
    shared_with: [],
    created_at: "2026-12-01T00:00:00Z",
  }));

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
const page = (over: object = {}) =>
  texts(
    secrets.secretsView(
      {
        uses: [],
        projects: [],
        width: 1400,
        confirm: null,
        navMark: (e: unknown) => e,
        ...over,
      },
      {},
    ),
  ).join(" | ");

let asked: string[][] = [];
let answer: () => Promise<{ code: number; stdout: string; stderr: string }>;
const says = (rows: unknown) => async () => ({
  code: 0,
  stdout: JSON.stringify(rows),
  stderr: "",
});

describe("the secrets on a machine joined to the live store", () => {
  beforeAll(() => setRecordElements(true));
  afterAll(() => {
    setRecordElements(false);
    forgetLive(lib, sharedStore);
    lib.forgetSecrets();
    lib.resetReads();
  });
  beforeEach(() => {
    resetSharedStore();
    lib.forgetSecrets();
    lib.resetReads();
    asked = [];
    setExecHandler(async (_c, args = []) => {
      const a = args.map(String);
      if (!a.includes("secret")) return { code: 1, stdout: "", stderr: "no" };
      asked.push(a);
      return answer();
    });
    lib.liveValues().set("fleet", "mac._.machine", { reachable: true });
    lib.setLiveWho({ here: "mac" });
    lib.setLiveState({ phase: "live" });
  });

  it("are read by `secret list`, and the header and the page give the same number", async () => {
    answer = says(made(33));
    expect((await lib.loadSecrets()).length).toBe(33);
    expect(asked[0]?.join(" ")).toContain("secret list");
    expect(secrets.secretsHeader()).toBe("33 secrets");
    const said = page();
    for (const s of made(33)) expect(said).toContain(s.name);
  });

  it("are never said to be none while the list is being read", async () => {
    let end = () => {};
    const wait = new Promise<void>((r) => {
      end = r;
    });
    answer = async () => {
      await wait;
      return says(made(1))();
    };
    expect(secrets.secretsHeader()).toBe("reading the list");
    const reading = lib.loadSecrets();
    expect(secrets.secretsHeader()).toBe("reading the list");
    expect(page()).toContain("Reading the list of secrets");
    expect(page()).not.toContain("No secrets yet");
    end();
    await reading;
    expect(secrets.secretsHeader()).toBe("1 secret");
  });

  it("say so when the read failed, and say none only when the list was read and is empty", async () => {
    answer = async () => ({ code: 1, stdout: "", stderr: "locked" });
    await lib.loadSecrets();
    expect(secrets.secretsHeader()).toBe("not read");
    expect(page()).toContain("could not be read");
    expect(page()).not.toContain("No secrets yet");
    lib.forgetSecrets();
    lib.resetReads();
    answer = says([]);
    await lib.loadSecrets();
    expect(secrets.secretsHeader()).toBe("0 secrets");
    expect(page()).toContain("No secrets yet");
  });

  it("are counted by the real toolbar, drawn", async () => {
    const bar = await load("toolbar.js");
    answer = says(made(33));
    await lib.loadSecrets();
    sharedStore.set("mp.center", "mp-view");
    sharedStore.set("mp.view", { kind: "secrets" });
    const h = Object.create(bar.Header.prototype);
    Object.assign(h, { projects: [], machines: [] });
    const cx = {
      notify: () => {},
      spawn: () => {},
      timer: { after: () => {} },
      focus_handle: () => null,
    };
    const said = texts(h.render(cx)).join(" | ");
    expect(said).toContain("Tokens & Access");
    expect(said).toContain("33 secrets");
  });

  it("have no column that is empty on every row", async () => {
    answer = says(made(2));
    await lib.loadSecrets();
    expect(page()).not.toContain("Where");
    expect(page()).not.toContain("Last used");
    expect(
      page({ uses: [{ secret: "made-up-0", by: "ty", ts: "2026-12-02" }] }),
    ).toContain("Last used");
  });
});
