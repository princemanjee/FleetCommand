// Bug B20 (task P10.SS1.SH1.T24): on a Mac the secret values live in FleetCommand's own keychain
// file, which FleetCommand unlocks itself, so a secret saves and reads from FleetView's core and
// over SSH, where the login keychain answers "User interaction is not allowed" (-25308).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  type LegacySecretStore,
  macSecretBackend,
  parsePasswordLine,
  type SecretRunResult,
  secretsKeychain,
} from "../src/mac-secrets.ts";
import {
  osSecretBackendFor,
  runSecretCommand,
  secretKey,
} from "../src/secret-store.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-macsecret-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const KEYCHAIN = "/keys/Application Support/FleetCommand/secrets.keychain-db";
const INTERACTION = "User interaction is not allowed. (code: -25308)";

/** A stand-in for `security` that keeps one keychain file's items and records each call. */
function fakeSecurity(opts: { exists?: boolean; refuses?: boolean } = {}) {
  const calls: { cmd: string; args: string[]; input?: string }[] = [];
  const items = new Map<string, string>();
  const comments = new Map<string, string>();
  let exists = opts.exists ?? true;
  let unlocked = false;
  const ok = (stdout = "", stderr = ""): SecretRunResult => ({
    status: 0,
    stdout,
    stderr,
  });
  const fail = (status: number, stderr: string): SecretRunResult => ({
    status,
    stdout: "",
    stderr,
  });
  const run = (
    cmd: string,
    args: string[],
    input?: string,
  ): SecretRunResult => {
    calls.push({ cmd, args, input });
    if (cmd !== "security") return ok();
    const verb = args[0];
    if (verb === "unlock-keychain") {
      if (!exists)
        return fail(50, "security: SecKeychainUnlock: no such keychain");
      unlocked = true;
      return ok();
    }
    if (verb === "create-keychain") {
      exists = true;
      return ok();
    }
    if (verb === "set-keychain-settings") return ok();
    if (!unlocked) return fail(36, `security: ${INTERACTION}`);
    const at = (flag: string) => args[args.indexOf(flag) + 1] as string;
    if (verb === "-i") {
      for (const line of (input ?? "").split("\n").filter((l) => l !== "")) {
        // A line holds 4096 characters; security reads the rest as another command.
        if (line.length > 4096 || opts.refuses === true) continue;
        const m =
          /^add-generic-password -U -s "([^"]+)" -a "([^"]+)"(?: -j "([^"]+)")? -X ([0-9a-f]+) "([^"]+)"$/.exec(
            line,
          );
        if (m === null || m[5] !== KEYCHAIN) continue;
        const id = `${m[1]}/${m[2]}`;
        items.set(id, Buffer.from(m[4] as string, "hex").toString("utf8"));
        if (m[3] !== undefined) comments.set(id, m[3]);
      }
      return ok();
    }
    const id = `${at("-s")}/${at("-a")}`;
    if (args[args.length - 1] !== KEYCHAIN) return fail(2, "wrong keychain");
    if (!items.has(id))
      return fail(
        44,
        "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.",
      );
    if (verb === "find-generic-password") {
      const v = items.get(id) as string;
      const plain = /^[\x20-\x7e]*$/.test(v) && !/["\\]/.test(v);
      return ok(
        `keychain: "${KEYCHAIN}"\n    "icmt"<blob>=${comments.has(id) ? `"${comments.get(id)}"` : "<NULL>"}\n`,
        plain
          ? `password: "${v}"\n`
          : `password: 0x${Buffer.from(v, "utf8").toString("hex").toUpperCase()}  "x"\n`,
      );
    }
    if (verb === "delete-generic-password") {
      items.delete(id);
      return ok("password has been deleted.\n");
    }
    return fail(2, "unknown");
  };
  return { run, calls, items, isUnlocked: () => unlocked };
}

/** The login keychain as an SSH session or FleetView's core sees it: closed. */
const closedLogin: LegacySecretStore = {
  get: async () => {
    throw new Error(INTERACTION);
  },
  remove: async () => {
    throw new Error(INTERACTION);
  },
};

function openLogin(values: Record<string, string>) {
  const kept = new Map(Object.entries(values));
  const store: LegacySecretStore = {
    get: async (k) => kept.get(k.name) ?? null,
    remove: async (k) => kept.delete(k.name),
  };
  return { store, kept };
}

describe("the Mac keeps secret values in FleetCommand's own keychain (B20)", () => {
  test("the Mac's value store is the keychain file, not the login keychain", () => {
    // Before the fix both platforms used Bun.secrets (the login keychain on a Mac), which has no
    // values to bring across.
    expect(osSecretBackendFor("darwin").migrate).toBeDefined();
    expect(osSecretBackendFor("win32").migrate).toBeUndefined();
    expect(secretsKeychain(`${sep}home${sep}o`)).toBe(
      [
        "",
        "home",
        "o",
        "Library",
        "Application Support",
        "FleetCommand",
        "secrets.keychain-db",
      ].join(sep),
    );
  });

  test("a secret saves and reads where the login keychain is closed", async () => {
    const mac = fakeSecurity();
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: closedLogin,
    });
    const key = secretKey("deploy-token");
    await backend.set(key, "s3cret-value");
    expect(await backend.get(key)).toBe("s3cret-value");
    expect(await backend.remove(key)).toBe(true);
    expect(await backend.remove(key)).toBe(false);
  });

  test("the keychain is unlocked before use and the value is never an argument", async () => {
    const mac = fakeSecurity();
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: null,
    });
    await backend.set(secretKey("tok"), "s3cret-value");
    expect(mac.calls[0]?.args).toEqual(["unlock-keychain", "-p", "", KEYCHAIN]);
    for (const c of mac.calls)
      expect(c.args.join(" ")).not.toContain("s3cret-value");
    const add = mac.calls.find((c) => c.args[0] === "-i");
    expect(add?.input).toContain(Buffer.from("s3cret-value").toString("hex"));
    expect(add?.input).not.toContain("s3cret-value");
  });

  test("the first use makes the keychain for the owner alone", async () => {
    const mac = fakeSecurity({ exists: false });
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: null,
    });
    await backend.set(secretKey("tok"), "v");
    const said = mac.calls.map((c) => [c.cmd, ...c.args].join(" "));
    expect(said).toContain(`security create-keychain -p  ${KEYCHAIN}`);
    expect(said).toContain(`security set-keychain-settings ${KEYCHAIN}`);
    expect(said).toContain(`chmod 600 ${KEYCHAIN}`);
    expect(mac.isUnlocked()).toBe(true);
    expect(await backend.get(secretKey("tok"))).toBe("v");
  });

  test("any text comes back as it went in", async () => {
    const mac = fakeSecurity();
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: null,
    });
    for (const v of [
      "plain",
      'q"uote \\ slash',
      "café\nline two",
      "deadbeef",
    ]) {
      await backend.set(secretKey("tok"), v);
      expect(await backend.get(secretKey("tok"))).toBe(v);
    }
    expect(parsePasswordLine('password: "plain"\n')).toBe("plain");
    expect(parsePasswordLine('password: 0x636166C3A9  "caf\\303\\251"\n')).toBe(
      "café",
    );
    expect(parsePasswordLine("keychain: x\n")).toBeUndefined();
  });

  test("a long value is kept whole, in parts that each fit one line", async () => {
    const mac = fakeSecurity();
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: null,
    });
    const key = secretKey("tok");
    // 9000 characters: as one `security -i` line it would be cut at 4096 (proved on the Mac).
    const long = "k€y-".repeat(2250);
    await backend.set(key, long);
    for (const c of mac.calls)
      for (const line of (c.input ?? "").split("\n"))
        expect(line.length).toBeLessThan(4096);
    expect(mac.items.size).toBeGreaterThan(1);
    expect(await backend.get(key)).toBe(long);
    // A shorter value afterwards leaves no part of the long one behind.
    await backend.set(key, "short");
    expect(await backend.get(key)).toBe("short");
    expect([...mac.items.keys()]).toEqual(["fleetctl/tok"]);
    await backend.set(key, long);
    expect(await backend.remove(key)).toBe(true);
    expect(mac.items.size).toBe(0);
  });

  test("a value the keychain did not keep is refused, with nothing of the value said", async () => {
    const mac = fakeSecurity({ refuses: true });
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: null,
    });
    const value = "s3cret-value";
    let said = "";
    try {
      await backend.set(secretKey("tok"), value);
    } catch (e) {
      said = String(e);
    }
    expect(said).toContain("did not keep tok");
    expect(said).not.toContain(value);
    expect(said).not.toContain(Buffer.from(value).toString("hex"));
  });

  test("a value left in the login keychain is moved across on first read", async () => {
    const mac = fakeSecurity();
    const login = openLogin({ "starfleet-admin": "old-value" });
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: login.store,
    });
    expect(await backend.get(secretKey("starfleet-admin"))).toBe("old-value");
    expect(mac.items.get("fleetctl/starfleet-admin")).toBe("old-value");
    expect(login.kept.has("starfleet-admin")).toBe(false);
    expect(await backend.get(secretKey("never-set"))).toBeNull();
  });

  test("a value the login keychain will not give is named, with what to do", async () => {
    const mac = fakeSecurity();
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      run: mac.run,
      legacy: closedLogin,
    });
    await expect(backend.get(secretKey("starfleet-admin"))).rejects.toThrow(
      /starfleet-admin is still in the login keychain.*fleetctl secret migrate/,
    );
  });
});

describe("fleetctl secret migrate (B20)", () => {
  const home = join(base, "home");

  async function fleetctl(
    backend: ReturnType<typeof macSecretBackend>,
    ...args: string[]
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSecretCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home,
      backend,
    });
    return { code, out, err };
  }

  test("moves what it can and names what it cannot, never a value", async () => {
    const before = process.env.FLEET_HOME;
    process.env.FLEET_HOME = join(base, "fleet-home");
    try {
      const mac = fakeSecurity();
      const login = openLogin({ "old-one": "old-value-1" });
      const store: LegacySecretStore = {
        get: async (k) => {
          if (k.name === "locked-one") throw new Error(INTERACTION);
          return login.store.get(k);
        },
        remove: login.store.remove,
      };
      const backend = macSecretBackend({
        keychain: KEYCHAIN,
        run: mac.run,
        legacy: store,
      });
      // Three secrets the fleet home knows: one already saved in the new keychain, one still
      // in the login keychain, one the login keychain will not give.
      await fleetctl(backend, "set", "new-one", "new-value-1");
      // Recorded in the fleet home without a value in the new keychain.
      const quiet = {
        ...backend,
        set: async () => {},
      };
      await fleetctl(quiet, "set", "old-one", "x");
      await fleetctl(quiet, "set", "locked-one", "x");

      const r = await fleetctl(backend, "migrate");
      expect(r.code).toBe(1);
      expect(r.out).toEqual([
        "new-one: already in FleetCommand's keychain",
        "old-one: moved from the login keychain",
      ]);
      expect(r.err.length).toBe(1);
      expect(r.err[0]).toContain(
        "locked-one: not moved: locked-one is still in the login keychain",
      );
      expect([...r.out, ...r.err].join("\n")).not.toContain("value-1");
      expect((await fleetctl(backend, "get", "old-one")).out).toEqual([
        "old-value-1",
      ]);

      // A read of the one that could not be moved fails cleanly, naming it.
      const g = await fleetctl(backend, "get", "locked-one");
      expect(g.code).toBe(1);
      expect(g.err[0]).toContain(
        "fleetctl secret get: the OS store would not give the value: locked-one is still in the login keychain",
      );
    } finally {
      if (before === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = before;
    }
  });
});

// Task P10.SS1.SH1.T117: a stuck macOS security dialog makes `security` hang; a get or set fails
// at once with what is blocking instead of falling through to create-keychain.
describe("a Mac whose security service does not answer", () => {
  const stalled = (): SecretRunResult => ({
    status: null,
    stdout: "",
    stderr: "",
    timedOut: true,
  });

  test("a timed-out unlock throws the stalled message and never creates a keychain", async () => {
    const calls: string[] = [];
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      legacy: null,
      run: (cmd, args) => {
        calls.push(`${cmd} ${args[0]}`);
        return cmd === "security"
          ? stalled()
          : { status: 0, stdout: "", stderr: "" };
      },
    });
    const key = secretKey("demo");
    for (const op of [
      () => backend.get(key),
      () => backend.set(key, "v"),
      () => backend.remove(key),
    ])
      await expect(op()).rejects.toThrow(/security dialog.*at the Mac/s);
    expect(calls.some((c) => c.includes("create-keychain"))).toBe(false);
    expect(calls.some((c) => c.startsWith("mkdir"))).toBe(false);
  });

  test("a stall after the unlock (the read, the write) also fails fast", async () => {
    const fake = fakeSecurity();
    let stall = false;
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      legacy: null,
      run: (cmd, args, input) =>
        stall && args[0] !== "unlock-keychain"
          ? stalled()
          : fake.run(cmd, args, input),
    });
    stall = true;
    await expect(backend.get(secretKey("demo"))).rejects.toThrow(
      /did not answer within/,
    );
    await expect(backend.set(secretKey("demo"), "v")).rejects.toThrow(
      /did not answer within/,
    );
  });

  test("an unlock that fails for another reason still makes the keychain", async () => {
    const fake = fakeSecurity({ exists: false });
    const backend = macSecretBackend({
      keychain: KEYCHAIN,
      legacy: null,
      run: fake.run,
    });
    await backend.set(secretKey("demo"), "v");
    expect(await backend.get(secretKey("demo"))).toBe("v");
  });
});
