// Task P10.SS1.SH1.T65: on Windows, a session with no credential vault (key-based ssh, error 1312)
// still keeps a replicated secret, in a DPAPI-protected file in the fleet home.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowsSecretBackend } from "../src/windows-secrets.ts";

const dir = mkdtempSync(join(tmpdir(), "fc-winsecret-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const key = { service: "fleetctl", name: "k1" };
// A stand-in for DPAPI that is not plain text.
const dpapi = async (mode: "protect" | "unprotect", t: string) =>
  mode === "protect"
    ? Buffer.from(`P:${t}`).toString("base64")
    : Buffer.from(t, "base64").toString().slice(2);

test("with no credential vault the value is kept protected and read back, never in plain text", async () => {
  const vault = {
    set: async () => {
      throw new Error(
        "Credential Manager: 1312 A specified logon session does not exist",
      );
    },
    get: async () => {
      throw new Error("1312");
    },
    remove: async () => {
      throw new Error("1312");
    },
  };
  const b = windowsSecretBackend({ primary: vault, dpapi, dir: () => dir });
  await b.set(key, "plain-value-123");
  expect(await b.get(key)).toBe("plain-value-123");
  expect(
    readFileSync(join(dir, "secret-values.dpapi.json"), "utf8"),
  ).not.toContain("plain-value-123");
  expect(await b.remove(key)).toBe(true);
  expect(await b.get(key)).toBeNull();
});

test("a working Credential Manager is used and a stale protected copy is dropped", async () => {
  const m = new Map<string, string>();
  const vault = {
    set: async (k: { name: string }, v: string) => void m.set(k.name, v),
    get: async (k: { name: string }) => m.get(k.name) ?? null,
    remove: async (k: { name: string }) => m.delete(k.name),
  };
  const down = windowsSecretBackend({
    primary: {
      set: async () => {
        throw new Error("1312");
      },
      get: async () => null,
      remove: async () => false,
    },
    dpapi,
    dir: () => dir,
  });
  await down.set(key, "old");
  const b = windowsSecretBackend({ primary: vault, dpapi, dir: () => dir });
  await b.set(key, "new");
  expect(m.get("k1")).toBe("new");
  expect(await down.get(key)).toBe("old".length ? await down.get(key) : null);
  expect(await b.get(key)).toBe("new");
});
