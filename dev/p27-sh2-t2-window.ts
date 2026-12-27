// Runs on one throwaway machine of dev/p27-sh2-t2-three-machines.ts: what that machine's page shows and which store takes a
// write, about four times a second, one JSON line each. It is told nothing: the address and the term come from the files
// fleetctl keeps, the values through the same client a FleetView window has (mods/fleet-view/livestore.js).
//   bun p27-sh2-t2-window.ts <fleet home> <task id> <address of the primary> <address of the backup>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LEASE_KEY,
  type Lease,
  LeaseFence,
  readChargeKey,
  readStoreTerm,
} from "../src/livestore-backup.ts";
import { connectNats, kvPut, type NatsConn } from "../src/livestore-nats.ts";

const page = join(import.meta.dir, "../mods/fleet-view/livestore.js");
const { createLiveClient, joinNow, LiveValues } = await import(page);

const [home = "", task = "", ...stores] = process.argv.slice(2);
const secret = (name: string) =>
  spawnSync("fleetctl", ["secret", "get", name], {
    encoding: "utf8",
  }).stdout.trim();
const text = (f: string) => {
  try {
    return readFileSync(join(home, "live-store", f), "utf8");
  } catch {
    return null;
  }
};
const now = () => joinNow(text("join.json"), text("charge.json"));
const first = now();
if (first === null) throw new Error("this machine did not join the store");

// ------------------------------------------------------------ the page
const values = new LiveValues();
const pass = secret("livestore-window");
const client = createLiveClient({
  join: first,
  values,
  password: async () => ({ ok: true, value: pass }),
  sleep: (ms: number) => Bun.sleep(ms),
  rejoin: async () => now(),
  everyMs: 1_000,
  downMs: 500,
  connect: async (url: string) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const got: Uint8Array[] = [];
    let wake: (() => void) | undefined;
    let over = false;
    const news = () => {
      wake?.();
      wake = undefined;
    };
    ws.onmessage = (e) => {
      got.push(new Uint8Array(e.data as ArrayBuffer));
      news();
    };
    ws.onclose = () => {
      over = true;
      news();
    };
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = () => rej(new Error("cannot reach it"));
      setTimeout(() => rej(new Error("no answer")), 2_000);
    });
    return {
      read: async () => {
        while (got.length === 0 && !over)
          await new Promise<void>((res) => {
            wake = res;
          });
        return got.shift() ?? null;
      },
      write: async (t: string) => void ws.send(t),
      close: () => ws.close(),
    };
  },
});
void client.run();
void (async () => {
  for (;;) {
    await Bun.sleep(1_000); // the window looks every 12 s; here every second, so the lines below say when it could know
    if (await client.follow()) client.pollNow();
  }
})();

// ------------------------------------------------------------ which store takes a write
const feed = secret("livestore-feed");
const conns: (NatsConn | undefined)[] = stores.map(() => undefined);
/** What a feed asks before it counts what it sent (src/livestore-feed.ts). */
const fences: (LeaseFence | undefined)[] = stores.map(() => undefined);
const counted: boolean[] = stores.map(() => false);
/** Over a connection that stays open, as a feed's does, so a store that wakes up is caught still taking writes. */
async function takes(i: number): Promise<boolean> {
  try {
    if (conns[i] === undefined || conns[i]?.closed) {
      fences[i] = undefined;
      conns[i] = await connectNats(
        `nats://${stores[i]}:4222`,
        { user: `${first?.machine}-feed`, pass: feed },
        900,
      );
    }
    const c = conns[i] as NatsConn;
    await Promise.race([
      kvPut(c, "fleet", `${first?.machine}._.proof`, String(Date.now())),
      Bun.sleep(900).then(() => Promise.reject(new Error("late"))),
    ]);
    if (fences[i] === undefined) {
      const t = await readStoreTerm(c);
      if (t !== null)
        fences[i] = new LeaseFence(
          () => readChargeKey<Lease>(c, LEASE_KEY),
          t.setup.leaseMs,
          t.term,
        );
    }
    counted[i] =
      (await fences[i]?.check().then(
        () => true,
        () => false,
      )) ?? false;
    return true;
  } catch {
    conns[i]?.close();
    conns[i] = undefined;
    return false;
  }
}
for (;;) {
  const at = Date.now();
  counted.fill(false);
  const taken = await Promise.all(stores.map((_, i) => takes(i)));
  const c = JSON.parse(text("charge.json") ?? "null");
  let title: string | null = null;
  for (const [k, v] of values.entries("tasks"))
    if (String(k).endsWith(`.${task}`))
      title = (v as { title?: string })?.title ?? null;
  console.log(
    JSON.stringify({
      at,
      takes: taken,
      counts: counted,
      holder: c?.holder ?? null,
      term: c?.term ?? 0,
      reason: c?.reason ?? null,
      notice: c?.notice ?? null,
      page: title,
      from: client.state().host,
      phase: client.state().phase,
    }),
  );
  await Bun.sleep(Math.max(0, 250 - (Date.now() - at)));
}
