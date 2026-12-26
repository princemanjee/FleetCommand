import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptStoreTerm,
  activeLiveStoreFromDisk,
  backupListenAddress,
  copyKvDelta,
  copyKvSnapshot,
  readBackupCursor,
  readStoreTerm,
  reconcileStartupRole,
  writeBackupCursor,
  writeStoreTerm,
} from "../src/livestore-backup.ts";
import {
  connectNats,
  ensureBucket,
  kvDelete,
  kvGet,
  kvLastSeq,
  kvPut,
  type NatsConn,
} from "../src/livestore-nats.ts";

const NATS_IMAGE = "nats:2.15.4-alpine";
const BUCKET = "fleet_test";
const AUTH = { user: "", pass: "" };

function dockerAvailable(): boolean {
  const r = spawnSync("docker", ["info"], { stdio: "ignore", timeout: 5_000 });
  return r.status === 0;
}

function hasNatsImage(): boolean {
  const r = spawnSync("docker", ["image", "inspect", NATS_IMAGE], {
    stdio: "ignore",
    timeout: 5_000,
  });
  return r.status === 0;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("could not allocate port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForNats(url: string, ms = 10_000): Promise<NatsConn> {
  const deadline = Date.now() + ms;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      return await connectNats(url, AUTH, 1_000);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error(
    `throwaway NATS at ${url} did not answer: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

describe("livestore-backup pure checks", () => {
  test("backupListenAddress allows Tailscale IP and refuses wildcards/loopback", () => {
    expect(backupListenAddress("100.64.1.25", 8080)).toBe("100.64.1.25:8080");
    expect(() => backupListenAddress("0.0.0.0", 8080)).toThrow(
      /Tailscale address/,
    );
    expect(() => backupListenAddress("::", 8080)).toThrow(/Tailscale address/);
    expect(() => backupListenAddress("", 8080)).toThrow(/Tailscale address/);
    expect(() => backupListenAddress("127.0.0.1", 8080)).toThrow(
      /Tailscale address/,
    );
    expect(
      backupListenAddress("127.0.0.1", 4222, { allowLoopback: true }),
    ).toBe("127.0.0.1:4222");
  });

  test("acceptStoreTerm refuses a store with a lower term", () => {
    expect(
      acceptStoreTerm({ term: 1, holder: "mac", since_ms: 0, reason: "old" }, 2)
        .ok,
    ).toBe(false);
    expect(acceptStoreTerm(null, 1).ok).toBe(false);
    expect(
      acceptStoreTerm({ term: 2, holder: "rog", since_ms: 0, reason: "new" }, 2)
        .ok,
    ).toBe(true);
    expect(
      acceptStoreTerm(
        { term: 3, holder: "mac", since_ms: 0, reason: "newer" },
        2,
      ).ok,
    ).toBe(true);
  });

  test("reconcileStartupRole keeps a restarted primary in standby while backup holds a higher term", () => {
    const active = {
      holder: "rog",
      term: 2,
      since_ms: 100,
      reason: "mac was down",
    };
    expect(
      reconcileStartupRole(
        { term: 1, holder: "mac", since_ms: 1, reason: "old" },
        "mac",
        active,
      ),
    ).toBe("standby");
    expect(
      reconcileStartupRole(
        { term: 2, holder: "rog", since_ms: 100, reason: "rog" },
        "rog",
        active,
      ),
    ).toBe("active");
    expect(
      reconcileStartupRole(
        { term: 1, holder: "mac", since_ms: 1, reason: "old" },
        "mac",
        { holder: "mac", term: 2, since_ms: 200, reason: "newer term" },
      ),
    ).toBe("standby");
  });

  test("activeLiveStoreFromDisk reads services.json directly with no subprocess", () => {
    const home = mkdtempSync(join(tmpdir(), "fleet-disk-store-"));
    try {
      writeFileSync(
        join(home, "services.json"),
        JSON.stringify({
          machines: {
            mac: { host: "mac.local", sector: "macos" },
            rog: { host: "rog", sector: "windows" },
          },
          services: [
            {
              name: "livestore",
              what: "live store",
              probe: { docker: "fleet-live-store" },
              primary: "macos",
              backup: "rog",
              active: {
                holder: "rog",
                term: 4,
                since_ms: 1234,
                reason: "mac stopped answering; 2 of 3 agreed",
              },
            },
          ],
        }),
      );
      const got = activeLiveStoreFromDisk(home, {
        hosts: { mac: "100.64.0.1", rog: "100.64.0.2" },
      });
      expect(got).toEqual({
        holder: "rog",
        role: "backup",
        term: 4,
        reason: "mac stopped answering; 2 of 3 agreed",
        backup: "rog",
        host: "100.64.0.2",
        tcpPort: null,
        wsPort: null,
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

const canRunDocker = dockerAvailable() && hasNatsImage();

(canRunDocker ? describe : describe.skip)(
  "throwaway NATS containers: running copy, takeover, term fencing, and hand-back",
  () => {
    const suffix = `${process.pid}-${Date.now()}`;
    const primaryName = `fleet-test-ls-primary-${suffix}`;
    const backupName = `fleet-test-ls-backup-${suffix}`;
    let primaryPort = 0;
    let backupPort = 0;

    beforeAll(async () => {
      primaryPort = await freePort();
      backupPort = await freePort();
      const start = (name: string, port: number) => {
        const r = spawnSync(
          "docker",
          [
            "run",
            "-d",
            "--rm",
            "--name",
            name,
            "-p",
            `127.0.0.1:${port}:4222`,
            NATS_IMAGE,
            "-js",
            "-p",
            "4222",
          ],
          { encoding: "utf8", timeout: 15_000 },
        );
        if (r.status !== 0) {
          throw new Error(`failed to start ${name}: ${r.stderr}`);
        }
      };
      start(primaryName, primaryPort);
      start(backupName, backupPort);
    }, 30_000);

    afterAll(() => {
      spawnSync("docker", ["rm", "-f", primaryName, backupName], {
        stdio: "ignore",
        timeout: 15_000,
      });
    }, 20_000);

    test("full failover, backup-cursor replay, stale-primary term fencing, and quiesced hand-back", async () => {
      const pUrl = `nats://127.0.0.1:${primaryPort}`;
      const bUrl = `nats://127.0.0.1:${backupPort}`;
      let pConn = await waitForNats(pUrl);
      const bConn = await waitForNats(bUrl);

      try {
        await ensureBucket(pConn, BUCKET);
        await ensureBucket(bConn, BUCKET);

        // 1. Primary holds term 1 and initial data + pc replay cursor "pos-1".
        await writeStoreTerm(
          pConn,
          { term: 1, holder: "mac", since_ms: 100, reason: "initial primary" },
          BUCKET,
        );
        await kvPut(pConn, BUCKET, "pc.task.1", "v1");
        await kvPut(pConn, BUCKET, "pc.task.old", "delete-me");
        await writeBackupCursor(pConn, "pc", "pos-1", BUCKET);

        // Running copy replicates primary -> backup BEFORE failure (excluding _.term).
        const snap = await copyKvSnapshot(pConn, bConn, BUCKET);
        expect(snap.copied).toBe(3);
        expect(await readStoreTerm(bConn, BUCKET)).toBeNull();
        expect(await readBackupCursor(bConn, "pc", BUCKET)).toBe("pos-1");

        // 2. Primary accepts task.2 and pc's own cursor advances to pos-2, NOT YET copied to backup.
        await kvPut(pConn, BUCKET, "pc.task.2", "accepted-before-crash");
        await writeBackupCursor(pConn, "pc", "pos-2", BUCKET);
        // Simulate primary container stopping (stop, then later restart still carrying term 1).
        spawnSync("docker", ["stop", primaryName], { timeout: 10_000 });
        pConn.close();

        // 3. Backup takes over at term 2.
        await writeStoreTerm(
          bConn,
          {
            term: 2,
            holder: "rog",
            since_ms: 200,
            reason: "mac stopped answering; 2 of 3 agreed",
          },
          BUCKET,
        );
        // pc MUST replay from the BACKUP's cursor ("pos-1"), never its own primary cursor ("pos-2").
        expect(await readBackupCursor(bConn, "pc", BUCKET)).toBe("pos-1");
        // Replay missed task.2, then take a new change task.3 and delete task.old on the backup.
        await kvPut(bConn, BUCKET, "pc.task.2", "replayed-from-pos-1");
        await kvPut(bConn, BUCKET, "pc.task.3", "written-on-backup");
        await kvDelete(bConn, BUCKET, "pc.task.old");
        await writeBackupCursor(bConn, "pc", "pos-3", BUCKET);

        // 4. Primary comes back online (with a fresh container holding old term 1).
        // First recreate stopped primary with term 1 so we prove stale-term fencing.
        const restart = spawnSync(
          "docker",
          [
            "run",
            "-d",
            "--rm",
            "--name",
            primaryName,
            "-p",
            `127.0.0.1:${primaryPort}:4222`,
            NATS_IMAGE,
            "-js",
            "-p",
            "4222",
          ],
          { encoding: "utf8", timeout: 15_000 },
        );
        expect(restart.status).toBe(0);
        pConn = await waitForNats(pUrl);
        await ensureBucket(pConn, BUCKET);
        await writeStoreTerm(
          pConn,
          { term: 1, holder: "mac", since_ms: 100, reason: "stale restart" },
          BUCKET,
        );

        // Readers/writers knowing term 2 MUST reject restarted primary carrying term 1.
        const staleTerm = await readStoreTerm(pConn, BUCKET);
        expect(acceptStoreTerm(staleTerm, 2).ok).toBe(false);
        expect(
          reconcileStartupRole(staleTerm, "mac", {
            holder: "rog",
            term: 2,
            since_ms: 200,
            reason: "rog active",
          }),
        ).toBe("standby");

        // 5. Catch-up from backup -> primary (initial snapshot, then delta for a write made during catch-up).
        const catchUp = await copyKvSnapshot(bConn, pConn, BUCKET);
        expect(catchUp.watermarkSeq).toBeGreaterThan(0);

        // Write made on backup right before quiesce.
        await kvPut(bConn, BUCKET, "pc.task.4", "written-during-catchup");
        const delta = await copyKvDelta(
          bConn,
          pConn,
          catchUp.watermarkSeq,
          BUCKET,
        );
        expect(delta.copied).toBe(1);
        expect(delta.watermarkSeq).toBe(await kvLastSeq(bConn, BUCKET));

        // 6. Hand-back complete: primary promotes to term 3.
        await writeStoreTerm(
          pConn,
          {
            term: 3,
            holder: "mac",
            since_ms: 300,
            reason: "mac synced and took back control from rog",
          },
          BUCKET,
        );
        expect(acceptStoreTerm(await readStoreTerm(pConn, BUCKET), 3).ok).toBe(
          true,
        );
        expect((await kvGet(pConn, BUCKET, "pc.task.1"))?.value).toBe("v1");
        expect((await kvGet(pConn, BUCKET, "pc.task.2"))?.value).toBe(
          "replayed-from-pos-1",
        );
        expect((await kvGet(pConn, BUCKET, "pc.task.3"))?.value).toBe(
          "written-on-backup",
        );
        expect((await kvGet(pConn, BUCKET, "pc.task.4"))?.value).toBe(
          "written-during-catchup",
        );
        expect(await kvGet(pConn, BUCKET, "pc.task.old")).toBeNull();
        expect(await readBackupCursor(pConn, "pc", BUCKET)).toBe("pos-3");
      } finally {
        pConn.close();
        bConn.close();
      }
    }, 45_000);
  },
);
