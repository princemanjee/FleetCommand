// Task P30.SS2.SH1.T17: a test fleet never writes to the machine's real password store. On 28 Dec 2026 the made-up
// password of a whole-app check reached the real store, and a sync spread it with the record left as it was. No test
// here reaches a real store: the system's store is a stand-in wrapped in the product's own guard.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretKey } from "../spikes/secret-store/secret-store.ts";
import {
  dropSecret,
  guardSystemStore,
  isTestFleet,
  readSecret,
  readSecretRegistry,
  type SecretBackend,
  storeSecret,
  TEST_FLEET_REFUSAL,
  writeSecretRegistry,
} from "../src/secret-store.ts";
import {
  collectPayload,
  mergePayload,
  parsePayload,
  replicateLines,
} from "../src/secret-sync.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-secret-guard-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function store() {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const backend: SecretBackend = {
    async set(key: SecretKey, value: string) {
      writes.push(`set ${key.name}`);
      values.set(key.name, value);
    },
    async get(key: SecretKey) {
      return values.get(key.name) ?? null;
    },
    async remove(key: SecretKey) {
      writes.push(`remove ${key.name}`);
      return values.delete(key.name);
    },
    async migrate(key: SecretKey) {
      writes.push(`migrate ${key.name}`);
      return "moved" as const;
    },
  };
  return { values, writes, backend };
}

const key = { service: "fleetctl", name: "probe" };
const realHome = join("/", "opt", "a-real-fleet-home");

describe("the system's store", () => {
  test("a fleet home in a temporary folder is a test fleet, and so is a set check file", () => {
    expect(isTestFleet(join(tmp, "fleet"), {})).toBe(true);
    expect(isTestFleet(realHome, {})).toBe(false);
    expect(
      isTestFleet(realHome, { FLEET_WINDOW_CHECK_SECRETS: "values.json" }),
    ).toBe(true);
  });

  for (const [why, home, env] of [
    ["a fleet home in a temporary folder", join(tmp, "f"), {}],
    [
      "the check's file variable set",
      realHome,
      { FLEET_WINDOW_CHECK_SECRETS: "v.json" },
    ],
  ] as const)
    test(`with ${why}, no write, change, removal or move reaches it`, async () => {
      const s = store();
      s.values.set("probe", "kept");
      const g = guardSystemStore(s.backend, { home: () => home, env });
      for (const act of [
        () => g.set(key, "new"),
        () => g.remove(key),
        () => (g.migrate as NonNullable<SecretBackend["migrate"]>)(key),
      ])
        await expect(act()).rejects.toThrow(TEST_FLEET_REFUSAL);
      expect(await g.get(key)).toBe("kept");
      expect(s.writes).toEqual([]);
    });

  test("in a real fleet it is written, read and removed", async () => {
    const s = store();
    const g = guardSystemStore(s.backend, { home: () => realHome, env: {} });
    await g.set(key, "v");
    expect(await g.get(key)).toBe("v");
    expect(await g.remove(key)).toBe(true);
  });

  test("a command whose fleet home is temporary fails with the one sentence, though the process's is not", async () => {
    const s = store();
    const backend = guardSystemStore(s.backend, {
      home: () => realHome,
      env: {},
    });
    const o = { backend, fleetHome: join(tmp, "own") };
    await expect(storeSecret("probe", "x", o)).rejects.toThrow(
      new Error(TEST_FLEET_REFUSAL),
    );
    await expect(dropSecret("probe", o)).rejects.toThrow(TEST_FLEET_REFUSAL);
    expect(readSecretRegistry(o.fleetHome)).toEqual([]);
    expect(s.writes).toEqual([]);
  });
});

/** A machine whose store stands for a real one. */
async function machine(tag: string, value: string, setMs = 1000) {
  const s = store();
  const o = {
    backend: s.backend,
    fleetHome: join(tmp, tag),
    clock: () => setMs,
  };
  await storeSecret("window-pw", value, o);
  return { ...s, o };
}

describe("sync", () => {
  test("takes neither a value nor a removal from a test fleet", async () => {
    const mine = await machine("mine", "good");
    const theirs = await machine("theirs", "zz-made-up", 2000);
    const payload = parsePayload({
      ...(await collectPayload(theirs.o)),
      removed: { "window-pw": 3000 },
      test: true,
    });
    const out = await mergePayload(payload, mine.o);
    expect(out.changed).toEqual([]);
    expect(await readSecret("window-pw", mine.o)).toBe("good");
  });

  test("two test fleets still share between themselves", async () => {
    const home = join(tmp, "check-b");
    const record = {
      name: "gone",
      kind: "token",
      owned_by: "fleet",
      shared_with: [],
      created_at: new Date(0).toISOString(),
      set_ms: 1,
    };
    writeSecretRegistry(home, [record]);
    // With no value to store, the product's own store is never touched by this merge.
    const out = await mergePayload(
      {
        entries: [{ record: { ...record, shared_ms: 5 } }],
        removed: {},
        test: true,
      },
      { fleetHome: home },
    );
    expect(out.changed).toEqual(["gone"]);
  });

  test("a fleet with the product's own store says it is a test fleet", async () => {
    const home = join(tmp, "product");
    writeSecretRegistry(home, []);
    expect((await collectPayload({ fleetHome: home })).test).toBe(true);
  });

  test("a value that changed without its record is named, and neither machine's replaces the other", async () => {
    const mine = await machine("a", "good");
    const theirs = await machine("b", "zz-made-up");
    const out = await mergePayload(await collectPayload(theirs.o), mine.o);
    expect(out.unrecorded).toEqual(["window-pw"]);
    expect(out.changed).toEqual([]);
    expect(mine.values.get("window-pw")).toBe("good");
    const said = replicateLines({
      shared: [],
      unreached: [],
      conflicts: [],
      changed: [],
      unrecorded: ["window-pw on rog"],
    }).join("\n");
    expect(said).toContain("window-pw on rog");
    expect(said).toContain("without its record");
    expect(said).not.toContain("made-up");
  });
});
