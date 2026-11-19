import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { systemToolView } from "../spikes/secret-store/roundtrip.ts";
import {
  getSecret,
  removeSecret,
  setSecret,
} from "../spikes/secret-store/secret-store.ts";

const supported = process.platform === "win32" || process.platform === "darwin";

test.skipIf(!supported)(
  "set, get, system tool, replace, remove round trip",
  async () => {
    const key = {
      service: "fleetctl-test",
      name: `throwaway-${randomBytes(4).toString("hex")}`,
    };
    try {
      expect(await getSecret(key)).toBeNull();
      await setSecret(key, "first");
      expect(await getSecret(key)).toBe("first");
      expect(systemToolView(process.platform, key).output).toContain(key.name);
      await setSecret(key, "second");
      expect(await getSecret(key)).toBe("second");
      expect(await removeSecret(key)).toBe(true);
      expect(await getSecret(key)).toBeNull();
      expect(await removeSecret(key)).toBe(false);
    } finally {
      await removeSecret(key);
    }
  },
);
