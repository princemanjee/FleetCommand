import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { systemToolView } from "../spikes/secret-store/roundtrip.ts";
import type { SecretKey } from "../spikes/secret-store/secret-store.ts";
import { main } from "../src/cli.ts";
import { secretsKeychain } from "../src/mac-secrets.ts";
import {
  dropSecret,
  listSecrets,
  osSecretBackend,
  readSecret,
  readSecretRegistry,
  runSecretCommand,
  SECRET_SERVICE,
  type SecretBackend,
  SecretError,
  secretKey,
  shareSecret,
  storeSecret,
} from "../src/secret-store.ts";
import { runSecretCli } from "../src/secret-sync.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-secret-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

// Every secret's metadata lands in a temporary fleet home, so the tests never
// touch a real one.
process.env.FLEET_HOME = join(base, "fleet-home");
const fleetHome = process.env.FLEET_HOME as string;

/** A value store that writes nothing: for the tests. */
class FakeBackend implements SecretBackend {
  values = new Map<string, string>();

  private k(key: SecretKey): string {
    return `${key.service}/${key.name}`;
  }

  async set(key: SecretKey, value: string): Promise<void> {
    this.values.set(this.k(key), value);
  }

  async get(key: SecretKey): Promise<string | null> {
    return this.values.get(this.k(key)) ?? null;
  }

  async remove(key: SecretKey): Promise<boolean> {
    return this.values.delete(this.k(key));
  }
}

/** A secret name and value that cannot be mistaken for anything else. */
function once(prefix: string): { name: string; value: string } {
  return {
    name: `${prefix}-${randomBytes(4).toString("hex")}`,
    value: `value-${randomBytes(8).toString("hex")}`,
  };
}

/** The contents of every file in the temporary fleet home, joined. */
function fleetHomeText(): string {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(readFileSync(full, "utf8"));
    }
  };
  if (existsSync(fleetHome)) walk(fleetHome);
  return out.join("\n");
}

interface Run {
  code: number;
  out: string[];
  err: string[];
}

async function fleetctl(...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["secret", ...args],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

/**
 * `fleetctl secret ...` as main() runs it, but on `backend`. A command that reads or removes a
 * value goes through here: on the operating system's own store it would wait on the Mac's
 * keychain, where a busy `security` takes 30 s a call (task P10.SS1.SH1.T115).
 */
async function fleetctlOn(
  backend: SecretBackend,
  ...args: string[]
): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSecretCli(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: homedir(),
    backend,
    noSync: true,
  });
  return { code, out, err };
}

describe("secret store, core (fake value store)", () => {
  test("the check: set then get round trips, and the value is nowhere in the fleet home", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("round-trip");
    const r = await storeSecret(name, value, {
      backend,
      kind: "token",
      agent: "commander-42",
    });
    expect(r.created).toBe(true);
    expect(await readSecret(name, { backend })).toBe(value);
    expect(fleetHomeText()).not.toContain(value);
    const rec = readSecretRegistry(fleetHome).find((x) => x.name === name);
    expect(rec).toBeDefined();
    expect(rec?.kind).toBe("token");
    expect(rec?.owned_by).toBe("commander-42");
    expect(rec?.shared_with).toEqual([]);
    expect(rec?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("the value is stored under the fleet's service, one entry per secret", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("service");
    await storeSecret(name, value, { backend });
    expect(backend.values.get(`${SECRET_SERVICE}/${name}`)).toBe(value);
    expect(backend.values.size).toBe(1);
  });

  test("re-setting replaces the value, updates kind and agent, and keeps the sharing", async () => {
    const backend = new FakeBackend();
    const { name } = once("replace");
    await storeSecret(name, "old", { backend, agent: "a1" });
    await shareSecret(name, "b2");
    const r = await storeSecret(name, "new", {
      backend,
      kind: "key",
      agent: "a2",
    });
    expect(r.created).toBe(false);
    expect(await readSecret(name, { backend })).toBe("new");
    const rec = readSecretRegistry(fleetHome).find((x) => x.name === name);
    expect(rec?.kind).toBe("key");
    expect(rec?.owned_by).toBe("a2");
    expect(rec?.shared_with).toEqual(["b2"]);
  });

  test("list holds the metadata only, in name order", async () => {
    const backend = new FakeBackend();
    const a = once("alpha");
    const b = once("beta");
    const c = once("gamma");
    await storeSecret(b.name, b.value, { backend });
    await storeSecret(c.name, c.value, { backend });
    await storeSecret(a.name, a.value, { backend });
    const ours = listSecrets().filter((r) =>
      [a.name, b.name, c.name].includes(r.name),
    );
    expect(ours.map((r) => r.name)).toEqual([a.name, b.name, c.name]);
    const text = JSON.stringify(ours);
    expect(text).not.toContain(a.value);
    expect(text).not.toContain(b.value);
    expect(text).not.toContain(c.value);
  });

  test("remove takes the value and the metadata, a second remove is an error", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("remove");
    await storeSecret(name, value, { backend });
    await dropSecret(name, { backend });
    expect(backend.values.size).toBe(0);
    expect(
      readSecretRegistry(fleetHome).find((x) => x.name === name),
    ).toBeUndefined();
    await expect(dropSecret(name, { backend })).rejects.toBeInstanceOf(
      SecretError,
    );
  });

  test("remove of a value with no metadata cleans it up, a name in neither is an error", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("orphan");
    await backend.set(secretKey(name), value);
    await dropSecret(name, { backend });
    expect(backend.values.size).toBe(0);
    await expect(dropSecret(name, { backend })).rejects.toThrow("no secret");
  });

  test("share records the agent, a repeat shares nothing new", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("share");
    await storeSecret(name, value, { backend });
    expect((await shareSecret(name, "a1")).shared).toBe(true);
    expect((await shareSecret(name, "a2")).shared).toBe(true);
    expect((await shareSecret(name, "a1")).shared).toBe(false);
    const rec = readSecretRegistry(fleetHome).find((x) => x.name === name);
    expect(rec?.shared_with).toEqual(["a1", "a2"]);
  });

  test("share of a name without a secret is an error", async () => {
    const { name } = once("no-secret");
    await expect(shareSecret(name, "a1")).rejects.toBeInstanceOf(SecretError);
  });

  test("get of a name the fleet does not know is an error", async () => {
    const backend = new FakeBackend();
    const { name } = once("unknown");
    await expect(readSecret(name, { backend })).rejects.toThrow("no secret");
  });

  test("a bad name, kind or agent is refused and nothing is written", async () => {
    const backend = new FakeBackend();
    await expect(storeSecret("", "x", { backend })).rejects.toBeInstanceOf(
      SecretError,
    );
    await expect(storeSecret("a/b", "x", { backend })).rejects.toBeInstanceOf(
      SecretError,
    );
    await expect(
      storeSecret("n".repeat(65), "x", { backend }),
    ).rejects.toBeInstanceOf(SecretError);
    await expect(
      storeSecret("ok", "x", { backend, kind: "a b" }),
    ).rejects.toBeInstanceOf(SecretError);
    await expect(
      storeSecret("ok", "x", { backend, agent: "a b" }),
    ).rejects.toBeInstanceOf(SecretError);
    await expect(storeSecret("ok", "   ", { backend })).rejects.toThrow(
      "the value is empty",
    );
    expect(backend.values.size).toBe(0);
    expect(readSecretRegistry(fleetHome).some((x) => x.name === "ok")).toBe(
      false,
    );
  });
});

describe("fleetctl secret (command line)", () => {
  test("a wrong verb or argument count exits non-zero with the usage", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ["secret"],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err).toHaveLength(13);
    expect(await main(["secret", "nudge", "42"])).toBe(1);
    expect(await main(["secret", "set", "n"])).toBe(1);
    expect(await main(["secret", "set", "n", "v", "extra"])).toBe(1);
    expect(await main(["secret", "get", "n", "x"])).toBe(1);
    expect(await main(["secret", "remove"])).toBe(1);
    expect(await main(["secret", "share", "n"])).toBe(1);
    expect(await main(["secret", "set", "n", "v", "--bogus"])).toBe(1);
    expect(await main(["secret", "get", "n", "--json"])).toBe(1);
  });

  test("list prints the metadata, never the value", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("list");
    await storeSecret(name, value, {
      backend,
      kind: "token",
      agent: "cmd-1",
    });
    await shareSecret(name, "cmd-2");
    let r = await fleetctl("list");
    expect(r.code).toBe(0);
    const line = r.out.find((l) => l.includes(name)) as string;
    expect(line).toBe(
      `${name.padEnd(20)} ${"token".padEnd(10)} cmd-1  shared: cmd-2`,
    );
    expect(r.out.join("\n")).not.toContain(value);
    r = await fleetctl("list", "--json");
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.out.join("\n")) as Array<
      Record<string, unknown>
    >;
    const rec = parsed.find((x) => x.name === name);
    expect(rec).toEqual({
      name,
      kind: "token",
      owned_by: "cmd-1",
      shared_with: ["cmd-2"],
      created_at: expect.any(String),
      set_ms: expect.any(Number),
      shared_ms: expect.any(Number),
    });
    expect(JSON.stringify(parsed)).not.toContain(value);
  });

  test("get of a secret whose value the store does not hold exits non-zero", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("cli-get");
    await storeSecret(name, value, { backend });
    // The value is only in `backend`, so the command line, on a store that does
    // not hold it, must report it missing without printing it.
    const empty = new FakeBackend();
    const r = await fleetctlOn(empty, "get", name);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain(`the value for ${name} is missing`);
    expect(r.err[0]).not.toContain(value);
    const unknown = `never-${randomBytes(2).toString("hex")}`;
    expect((await fleetctlOn(empty, "get", unknown)).err[0]).toContain(
      "no secret",
    );
    await dropSecret(name, { backend });
  });

  test("share records the agent, a repeat says it is already shared", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("cli-share");
    await storeSecret(name, value, { backend });
    let r = await fleetctl("share", name, "--with", "cmd-2");
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`shared ${name} with cmd-2`]);
    r = await fleetctl("share", name, "--with", "cmd-2");
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`already shared ${name} with cmd-2`]);
    r = await fleetctl("share", name);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("fleetctl secret share <name>");
    const unknown = `never-${randomBytes(2).toString("hex")}`;
    r = await fleetctl("share", unknown, "--with", "cmd-2");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("no secret");
    await dropSecret(name, { backend });
  });

  test("unshare takes the agent out, a repeat says it was not shared (t156)", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("cli-unshare");
    await storeSecret(name, value, { backend });
    await fleetctl("share", name, "--with", "cmd-3");
    let r = await fleetctl("unshare", name, "--with", "cmd-3");
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`unshared ${name} from cmd-3`]);
    r = await fleetctl("unshare", name, "--with", "cmd-3");
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`${name} was not shared with cmd-3`]);
    r = await fleetctl("unshare", name);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("fleetctl secret unshare <name>");
    await dropSecret(name, { backend });
  });

  test("sharing has a spacedock scope: the record names the spacedocks, letting go of the last takes the agents it gave (t164)", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("cli-spacedock");
    await storeSecret(name, value, { backend });
    let r = await fleetctl(
      "share",
      name,
      "--spacedock",
      "alpha",
      "--with",
      "cmd-1",
    );
    expect(r.out).toEqual([`shared ${name} with cmd-1 and spacedock alpha`]);
    await fleetctl("share", name, "--spacedock", "beta", "--with", "cmd-1");
    const rec = () => listSecrets({ backend }).find((x) => x.name === name);
    expect(rec()?.shared_spacedocks).toEqual(["alpha", "beta"]);
    r = await fleetctl("unshare", name, "--spacedock", "alpha");
    expect(r.out).toEqual([`unshared ${name} from spacedock alpha`]);
    expect(rec()?.shared_spacedocks).toEqual(["beta"]);
    expect(rec()?.shared_with).toEqual(["cmd-1"]);
    await fleetctl("unshare", name, "--spacedock", "beta");
    expect(rec()?.shared_spacedocks).toEqual([]);
    expect(rec()?.shared_with).toEqual([]);
    r = await fleetctl("unshare", name, "--spacedock", "beta");
    expect(r.out).toEqual([`${name} was not shared with spacedock beta`]);
    await dropSecret(name, { backend });
  });

  test("remove takes the metadata, a second remove exits non-zero", async () => {
    const backend = new FakeBackend();
    const { name, value } = once("cli-remove");
    await storeSecret(name, value, { backend });
    let r = await fleetctlOn(backend, "remove", name);
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`removed ${name}`]);
    expect(backend.values.size).toBe(0);
    expect(
      readSecretRegistry(fleetHome).find((x) => x.name === name),
    ).toBeUndefined();
    r = await fleetctlOn(backend, "remove", name);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("no secret");
  });

  test("set with a bad name, kind, agent or empty value exits non-zero and writes nothing", async () => {
    const r1 = await fleetctl("set", "a/b", "v");
    expect(r1.code).toBe(1);
    expect(r1.err[0]).toContain("invalid secret name");
    const r2 = await fleetctl("set", "ok-name", "");
    expect(r2.code).toBe(1);
    expect(r2.err[0]).toContain("the value is empty");
    const r3 = await fleetctl("set", "ok-name", "v", "--kind", "a b");
    expect(r3.code).toBe(1);
    expect(r3.err[0]).toContain("invalid kind");
    const r4 = await fleetctl("set", "ok-name", "v", "--agent", "a b");
    expect(r4.code).toBe(1);
    expect(r4.err[0]).toContain("invalid agent name");
    // Every one of these fails before the value store is touched.
    expect(
      readSecretRegistry(fleetHome).some((x) => x.name === "ok-name"),
    ).toBe(false);
  });
});

describe("the operating system's own store (opt-in)", () => {
  // The one test that touches the real store: set FLEETCTL_REAL_SECRET_STORE to
  // run it. It uses a random throwaway name and deletes the entry afterwards.
  const useReal =
    (process.env.FLEETCTL_REAL_SECRET_STORE ?? "") !== "" &&
    (process.platform === "win32" || process.platform === "darwin");

  test.skipIf(!useReal)(
    "set, get, list, share and remove round trip through the real store",
    async () => {
      const { name, value } = once("throwaway");
      try {
        let r = await fleetctl(
          "set",
          name,
          value,
          "--kind",
          "token",
          "--agent",
          "test",
        );
        expect(r.code).toBe(0);
        expect(r.out).toEqual([`set ${name}`]);
        expect(
          // On a Mac the value is in FleetCommand's own keychain file (B20).
          systemToolView(
            process.platform,
            secretKey(name),
            process.platform === "darwin" ? secretsKeychain() : undefined,
          ).output,
        ).toContain(name);
        // Re-setting replaces the value.
        r = await fleetctl("set", name, `${value}-replaced`, "--agent", "test");
        expect(r.code).toBe(0);
        expect(r.out).toEqual([`set ${name}`]);
        r = await fleetctl("get", name);
        expect(r.code).toBe(0);
        expect(r.out).toEqual([`${value}-replaced`]);
        r = await fleetctl("list");
        expect(r.code).toBe(0);
        expect(r.out.join("\n")).toContain(name);
        expect(r.out.join("\n")).not.toContain(value);
        r = await fleetctl("share", name, "--with", "other-agent");
        expect(r.code).toBe(0);
        expect(r.out).toEqual([`shared ${name} with other-agent`]);
        r = await fleetctl("remove", name);
        expect(r.code).toBe(0);
        expect(r.out).toEqual([`removed ${name}`]);
        expect(await osSecretBackend.get(secretKey(name))).toBeNull();
        expect(fleetHomeText()).not.toContain(value);
      } finally {
        await dropSecret(name).catch(() => {});
      }
    },
  );
});

describe("value size limit (B11)", () => {
  test("a value over the Windows store limit is refused cleanly", async () => {
    const values = new Map<string, string>();
    const backend = {
      set: async (k: { name: string }, v: string) => void values.set(k.name, v),
      get: async (k: { name: string }) => values.get(k.name) ?? null,
      remove: async (k: { name: string }) => values.delete(k.name),
    };
    const home = mkdtempSync(join(tmpdir(), "fc-big-"));
    const o = {
      out: () => {},
      err: (l: string) => void errs.push(l),
      home,
      platform: "win32" as const,
      backend,
    };
    const errs: string[] = [];
    const code = await runSecretCommand(["set", "big", "a".repeat(3000)], o);
    expect(code).toBe(1);
    expect(errs.join("\n")).toContain(
      "fleetctl secret set: the value is longer than the OS store allows (2560 bytes)",
    );
    expect(values.size).toBe(0);
    expect(await runSecretCommand(["set", "ok", "a".repeat(2400)], o)).toBe(0);
  });

  test("a backend error becomes a clean message", async () => {
    const backend = {
      set: async () => {
        throw new Error("stub failed");
      },
      get: async () => null,
      remove: async () => false,
    };
    const errs: string[] = [];
    const home = mkdtempSync(join(tmpdir(), "fc-big-"));
    const code = await runSecretCommand(["set", "x", "v"], {
      out: () => {},
      err: (l) => void errs.push(l),
      home,
      backend,
    });
    expect(code).toBe(1);
    expect(errs.join("")).toContain("stub failed");
  });
});

describe("secret set --value-file (t156: the screens have no standard input)", () => {
  test("reads the value from the file, deletes the file, and refuses a missing one", async () => {
    const values = new Map<string, string>();
    const backend = {
      set: async (k: { name: string }, v: string) => void values.set(k.name, v),
      get: async (k: { name: string }) => values.get(k.name) ?? null,
      remove: async (k: { name: string }) => values.delete(k.name),
    };
    const home = mkdtempSync(join(tmpdir(), "fc-vf-"));
    const errs: string[] = [];
    const outs: string[] = [];
    const o = {
      out: (l: string) => void outs.push(l),
      err: (l: string) => void errs.push(l),
      home,
      platform: process.platform as "win32" | "darwin" | "linux",
      backend,
    };
    const file = join(home, "v.tmp");
    writeFileSync(file, "s3cret-value\n");
    expect(await runSecretCommand(["set", "vf", "--value-file", file], o)).toBe(
      0,
    );
    expect(values.get("vf") ?? [...values.values()][0]).toBe("s3cret-value");
    expect(existsSync(file)).toBe(false);
    expect(outs).toContain("set vf");
    expect(
      await runSecretCommand(["set", "vf2", "--value-file", file], o),
    ).toBe(1);
    expect(errs.join("\n")).toContain("cannot read --value-file");
    rmSync(home, { recursive: true, force: true });
  });
});
