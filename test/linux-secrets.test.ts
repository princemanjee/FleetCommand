// Gap G3 (task P2.SS1.SH1.T30): the Linux secret store. A stand-in Secret Service and a temporary
// value file, so the tests run the same on Windows, the Mac and Linux and never touch a real store.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chooseLinuxStore,
  fileValueStore,
  linuxSecretBackend,
  linuxStoreLine,
  secretServiceProblem,
  secretValuesFile,
  type ValueStore,
} from "../src/linux-secrets.ts";
import { dropSecret, readSecret, storeSecret } from "../src/secret-store.ts";
import {
  checkEssentials,
  type EssentialsProbe,
} from "../src/doctor-essentials.ts";
import type { SecretKey } from "../spikes/secret-store/secret-store.ts";

const base = realpathSync(
  mkdtempSync(join(tmpdir(), "fleetctl-linux-secrets-")),
);
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const fresh = (): string =>
  join(base, `case-${++n}`, "FleetCommand", "secret-values.json");
const key = (name: string): SecretKey => ({ service: "fleetctl", name });
const posix = process.platform !== "win32";

/** A Secret Service that answers, keeping values in memory. */
class FakeService implements ValueStore {
  values = new Map<string, string>();
  async set(k: SecretKey, v: string) {
    this.values.set(k.name, v);
  }
  async get(k: SecretKey) {
    return this.values.get(k.name) ?? null;
  }
  async remove(k: SecretKey) {
    return this.values.delete(k.name);
  }
}

/** The Secret Service of a headless machine: every call fails as libsecret does there. */
const deadService: ValueStore = {
  set: async () => {
    throw new Error("libsecret not available");
  },
  get: async () => {
    throw new Error("libsecret not available");
  },
  remove: async () => {
    throw new Error("libsecret not available");
  },
};

describe("the value file", () => {
  test("lives under XDG_DATA_HOME, else ~/.local/share", () => {
    expect(secretValuesFile({ XDG_DATA_HOME: "/data" }, "/home/u")).toBe(
      join("/data", "FleetCommand", "secret-values.json"),
    );
    expect(secretValuesFile({}, "/home/u")).toBe(
      join("/home/u", ".local", "share", "FleetCommand", "secret-values.json"),
    );
    // A relative XDG_DATA_HOME is ignored, as the XDG rules say.
    expect(secretValuesFile({ XDG_DATA_HOME: "rel" }, "/home/u")).toBe(
      join("/home/u", ".local", "share", "FleetCommand", "secret-values.json"),
    );
  });

  test("set, get, replace and remove; the plain value is never in the file", async () => {
    const file = fresh();
    const s = fileValueStore(file);
    const value = ["plain", "value", "9f3a"].join("-");
    expect(await s.get(key("a"))).toBeNull();
    expect(await s.remove(key("a"))).toBe(false);
    await s.set(key("a"), value);
    await s.set(key("b"), "ünïcødé ✓\nsecond line");
    expect(await s.get(key("a"))).toBe(value);
    expect(await s.get(key("b"))).toBe("ünïcødé ✓\nsecond line");
    expect(readFileSync(file, "utf8")).not.toContain(value);
    await s.set(key("a"), "again");
    expect(await s.get(key("a"))).toBe("again");
    expect(await s.remove(key("a"))).toBe(true);
    expect(await s.get(key("a"))).toBeNull();
    expect(await s.get(key("b"))).toBe("ünïcødé ✓\nsecond line");
    // No temporary file or lock is left behind.
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test.skipIf(!posix)(
    "is owner-only, and a wider file or folder is tightened",
    async () => {
      const file = fresh();
      const s = fileValueStore(file);
      await s.set(key("a"), "x1");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
      const { chmodSync } = await import("node:fs");
      chmodSync(file, 0o644);
      chmodSync(join(file, ".."), 0o755);
      expect(await s.get(key("a"))).toBe("x1");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      await s.set(key("b"), "x2");
      expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
    },
  );

  test("a damaged file is named, without repeating what it holds", async () => {
    const file = fresh();
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{ not json secret-text-77");
    const err = await fileValueStore(file)
      .get(key("a"))
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("cannot be read as JSON");
    expect((err as Error).message).not.toContain("secret-text-77");
  });

  test("a stale lock left by a dead process is taken over", async () => {
    const file = fresh();
    const s = fileValueStore(file);
    await s.set(key("a"), "x");
    mkdirSync(`${file}.lock`);
    const { utimesSync } = await import("node:fs");
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    await s.set(key("b"), "y");
    expect(await s.get(key("b"))).toBe("y");
  });
});

describe("which store a Linux machine uses", () => {
  test("a Secret Service that answers is kept", async () => {
    expect(
      await chooseLinuxStore({ env: {}, secretService: new FakeService() }),
    ).toEqual({
      kind: "secret-service",
    });
  });

  test("none answering means the value file, with the reason", async () => {
    const c = await chooseLinuxStore({ env: {}, secretService: deadService });
    expect(c).toEqual({
      kind: "file",
      reason: "no Secret Service: libsecret not available",
    });
    expect(linuxStoreLine(c, "/d/secret-values.json")).toBe(
      "secret store: ok, FleetCommand's value file /d/secret-values.json (owner-only; no Secret Service: libsecret not available)",
    );
    expect(linuxStoreLine({ kind: "secret-service" }, "/x")).toBe(
      "secret store: ok, the Secret Service (libsecret)",
    );
  });

  test("a Secret Service that never answers counts as none", async () => {
    const hang: ValueStore = {
      ...deadService,
      get: () => new Promise(() => {}),
    };
    expect(await secretServiceProblem(hang, 50)).toBe("no answer in 0.05 s");
  });

  test("FLEETCTL_SECRET_STORE forces either store", async () => {
    expect(
      await chooseLinuxStore({
        env: { FLEETCTL_SECRET_STORE: "file" },
        secretService: new FakeService(),
      }),
    ).toEqual({ kind: "file", reason: "FLEETCTL_SECRET_STORE=file" });
    expect(
      await chooseLinuxStore({
        env: { FLEETCTL_SECRET_STORE: "secret-service" },
        secretService: deadService,
      }),
    ).toEqual({ kind: "secret-service" });
  });
});

describe("the Linux value store", () => {
  test("headless: set, get and remove go to the value file", async () => {
    const file = fresh();
    const b = linuxSecretBackend({ env: {}, file, secretService: deadService });
    await b.set(key("tok"), "v-1");
    expect(await b.get(key("tok"))).toBe("v-1");
    expect(await fileValueStore(file).get(key("tok"))).toBe("v-1");
    expect(await b.remove(key("tok"))).toBe(true);
    expect(await b.get(key("tok"))).toBeNull();
    expect((await b.choice()).kind).toBe("file");
  });

  test("with a Secret Service: values go there, and the file's older copy goes", async () => {
    const file = fresh();
    await fileValueStore(file).set(key("tok"), "from-headless");
    const ss = new FakeService();
    const b = linuxSecretBackend({ env: {}, file, secretService: ss });
    // Saved while headless, still read once a Secret Service answers.
    expect(await b.get(key("tok"))).toBe("from-headless");
    await b.set(key("tok"), "v-2");
    expect(ss.values.get("tok")).toBe("v-2");
    expect(await fileValueStore(file).get(key("tok"))).toBeNull();
    expect(await b.get(key("tok"))).toBe("v-2");
    expect(await b.remove(key("tok"))).toBe(true);
    expect(ss.values.size).toBe(0);
    expect(await b.remove(key("tok"))).toBe(false);
  });

  test("the whole secret flow works on a headless machine, and the fleet home holds no value", async () => {
    const home = join(base, `home-${++n}`);
    const backend = linuxSecretBackend({
      env: {},
      file: fresh(),
      secretService: deadService,
    });
    const value = ["headless", "value", "41c7"].join("-");
    await storeSecret("probe-x", value, { fleetHome: home, backend });
    expect(await readSecret("probe-x", { fleetHome: home, backend })).toBe(
      value,
    );
    expect(readFileSync(join(home, "secrets.json"), "utf8")).not.toContain(
      value,
    );
    await dropSecret("probe-x", { fleetHome: home, backend });
    await expect(
      readSecret("probe-x", { fleetHome: home, backend }),
    ).rejects.toThrow("no secret");
  });
});

describe("doctor names the secret store", () => {
  test("one information line, never a failure", async () => {
    const p: EssentialsProbe = {
      core: async () => ({ running: true, line: "herdr-core 1 (core)" }),
      hcProgram: () => "/bin/hc",
      herdrApp: () => "/apps/herdr-app",
      which: (x) => `/bin/${x}`,
      version: (x) => (x === "git" ? "git version 2.47.1" : "0.1.0"),
      watcher: () => undefined,
      secretStore: async () =>
        linuxStoreLine(
          {
            kind: "file",
            reason: "no Secret Service: libsecret not available",
          },
          "/d/v.json",
        ),
    };
    const e = await checkEssentials(p);
    const line = e.lines.find((l) => l.name === "secret store");
    expect(line?.line).toContain("FleetCommand's value file /d/v.json");
    expect(e.fatal).toEqual([]);
  });
});
