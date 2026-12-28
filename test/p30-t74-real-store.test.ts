// Task P30.SS1.SH1.T74: the kept link against a real nats-server, with the rights the live store gives a window. The stand-in
// (fake-live-store.ts) once sent a notice under the subject that was asked for; the real store sends it under the value's own,
// and no change came. Run with FLEET_LIVESTORE_TEST_DOCKER=1 where Docker is: a throwaway store on this computer only.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectNats,
  ensureBucket,
  ensureLogStream,
  kvPut,
  logAppend,
  type NatsConn,
} from "../src/livestore-nats.ts";
import { renderUsersConf } from "../src/livestore-users.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const port = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
async function socket(url: string) {
  const w = new WebSocket(url);
  w.binaryType = "arraybuffer";
  const got: Uint8Array[] = [];
  let wake = () => {};
  let closed = false;
  w.onmessage = (e) => {
    got.push(new Uint8Array(e.data as ArrayBuffer));
    wake();
  };
  w.onclose = () => {
    closed = true;
    wake();
  };
  await new Promise((yes, no) => {
    w.onopen = yes;
    w.onerror = no;
  });
  return {
    async read() {
      while (!got.length && !closed)
        await new Promise<void>((r) => {
          wake = r;
        });
      return got.shift() ?? null;
    },
    write: async (t: string) => {
      w.send(t);
    },
    close: () => w.close(),
  };
}

test.skipIf(process.env.FLEET_LIVESTORE_TEST_DOCKER !== "1")(
  "each change comes over one link, a burst too, with the rights a window has",
  async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const store = await import("../mods/fleet-view/livestore.js");
    const dir = mkdtempSync(join(tmpdir(), "t74-users-"));
    const hash = await Bun.password.hash("pw", {
      algorithm: "bcrypt",
      cost: 4,
    });
    writeFileSync(
      join(dir, "users.conf"),
      renderUsersConf([{ machine: "m", feedHash: hash, windowHash: hash }]),
    );
    const [tcp, ws] = [await port(), await port()];
    const name = `fleet-live-store-t74-${tcp}`;
    const conf = join(
      import.meta.dir,
      "..",
      "containers",
      "live-store",
      "nats.conf",
    );
    const run = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        name,
        "-p",
        `127.0.0.1:${tcp}:4222`,
        "-p",
        `127.0.0.1:${ws}:8080`,
        "-v",
        `${conf}:/etc/nats/nats.conf:ro`,
        "-v",
        `${dir}:/etc/nats/users:ro`,
        "nats:2.15.4-alpine",
        "--config",
        "/etc/nats/nats.conf",
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    let feed: NatsConn | undefined;
    let client: { stop(): void } | undefined;
    try {
      for (let i = 0; i < 100 && !feed; i++)
        feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
          user: "m-feed",
          pass: "pw",
        }).catch(() => sleep(100).then(() => undefined));
      const f = feed as NatsConn;
      for (const b of ["tasks", "spacedocks", "decisions"])
        await ensureBucket(f, b);
      await ensureLogStream(f);
      const task = (n: number, v: number) =>
        kvPut(f, "tasks", `m.A.T${n}`, JSON.stringify({ v }));
      for (let i = 0; i < 20; i++) await task(i, 0);
      await kvPut(f, "spacedocks", "m.A.summary", "{}");
      await kvPut(f, "spacedocks", "m.A.listing", "{}");
      const values = new store.LiveValues();
      const c = store.createLiveClient({
        join: { machine: "m", host: "127.0.0.1", wsPort: ws },
        connect: socket,
        password: async () => ({ ok: true, value: "pw" }),
        values,
        sleep,
        gapMs: 200,
      });
      client = c;
      const { ok } = await c.pollOne([
        { bucket: "spacedocks", filter: "*.*.listing" },
        { bucket: "spacedocks", filter: "*.*.summary" },
        { bucket: "tasks", filter: "m.A.*" },
        { bucket: "tasks", filter: "m.A.>" },
        { bucket: "decisions", name: "open", keys: ["m.A.D1", "m.A.D2"] },
        { bucket: "bugs", filter: ">" }, // a bucket nobody made yet
        { bucket: "log", filter: "*.A.>", last: 40 },
        { bucket: "log", filter: "m.A.>", last: 40 },
      ]);
      expect(ok).toBe(true);
      await sleep(600);
      const within = async (is: () => boolean) => {
        const from = Date.now();
        while (!is() && Date.now() - from < 3000) await sleep(5);
        expect(is()).toBe(true);
      };
      for (let v = 1; v <= 3; v++) {
        await task(3, v);
        await within(() => values.get("tasks", "m.A.T3")?.v === v);
      }
      await kvPut(f, "decisions", "m.A.D2", JSON.stringify({ open: true }));
      await within(() => values.has("decisions", "m.A.D2"));
      await logAppend(f, "m.A.l1", JSON.stringify({ text: "hello" }));
      await within(() => values.has("log", "m.A.l1"));
      await Promise.all(Array.from({ length: 1000 }, (_, i) => task(i, 9)));
      await within(() => {
        for (let i = 0; i < 1000; i++)
          if (values.get("tasks", `m.A.T${i}`)?.v !== 9) return false;
        return true;
      });
      expect(c.link()).toMatchObject({ on: true, links: 1, lost: 0 });
    } finally {
      client?.stop();
      feed?.close();
      spawnSync("docker", ["rm", "-f", name]);
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);
