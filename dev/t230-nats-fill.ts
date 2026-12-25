// Task P10.SS1.SH1.T230 proof (inbox 11): fill a throwaway NATS with a copied plan, for the proof in the real window.
//
//   bun dev/t230-nats-fill.ts <machine> --plans <file@name@path,...> [--keep-seconds 240]
//
// The throwaway is a nats container on the Mac (its own, no volume shared with the live store), published on the
// Mac's loopback only and reached through an ssh tunnel to this PC's 127.0.0.1:14222 (TCP) and 127.0.0.1:18080
// (WebSocket). --port names another throwaway, 14222 to 14229; any other port is refused, so it cannot reach the live
// store. It writes the keys the watcher
// writes (src/livestore-keys.ts: the listing, the plan and this machine's presence), then keeps the presence fresh every
// 5 s for --keep-seconds, as the watcher does. Nothing is read from the live store.
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  dockPassChanges,
  type KeyChange,
  planChanges,
} from "../src/livestore-keys.ts";
import {
  connectNats,
  ensureBucket,
  kvDelete,
  kvPut,
} from "../src/livestore-nats.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { getVersion } from "../src/version.ts";

const args = process.argv.slice(2);
const machine = args[0];
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};
// --port: another throwaway beside a first one (task P30.SS1.SH1.T60); only 14222 to 14229, never the live store's.
const port = Number(flag("port") ?? 14222);
if (!(port >= 14222 && port <= 14229))
  throw new Error(
    "--port is 14222 to 14229: this script never writes the live store",
  );
const URL_ = `nats://127.0.0.1:${port}`;
const keepSeconds = Number(flag("keep-seconds") ?? 240);
const plans = (flag("plans") ?? "")
  .split(",")
  .filter((s) => s.length > 0)
  .map((s) => {
    const [file, name, path] = s.split("@");
    return {
      file: resolve(file as string),
      name: name as string,
      path: path as string,
    };
  });
if (machine === undefined || machine.startsWith("--") || plans.length === 0) {
  console.error(
    "usage: bun dev/t230-nats-fill.ts <machine> --plans <file@name@path,...> [--keep-seconds 240]",
  );
  process.exit(2);
}

// The watcher's way: when the store goes away its writes wait, and when it is back they go on (a new connection).
let c = await connectNats(URL_, { user: "", pass: "" });
const made = new Set<string>();
const bucket = async (b: string): Promise<void> => {
  if (made.has(b)) return;
  await ensureBucket(c, b);
  made.add(b);
};
const reconnect = async (): Promise<void> => {
  for (;;) {
    try {
      try {
        c.close();
      } catch {}
      c = await connectNats(URL_, { user: "", pass: "" });
      made.clear();
      console.log(`reconnected to ${URL_}`);
      return;
    } catch {
      await sleep(1000);
    }
  }
};
const apply = async (changes: KeyChange[]): Promise<number> => {
  let n = 0;
  for (const ch of changes) {
    if (ch.op === "append") continue; // the Ship's Log is not in a plan
    await bucket(ch.bucket);
    if (ch.op === "put")
      await kvPut(c, ch.bucket, ch.key, JSON.stringify(ch.value));
    else await kvDelete(c, ch.bucket, ch.key);
    n++;
  }
  return n;
};
const keep = async (changes: KeyChange[]): Promise<void> => {
  try {
    await apply(changes);
  } catch (e) {
    console.log(
      `store did not take a write (${String((e as Error)?.message ?? e).split("\n")[0]}); waiting`,
    );
    await reconnect();
  }
};
const presence = (): KeyChange => ({
  bucket: "fleet",
  key: `${machine}._.machine`,
  op: "put",
  value: {
    reachable: true,
    version: getVersion(),
    os: "windows",
    watcher: { lastPassAt: new Date().toISOString() },
  },
});

try {
  for (const p of plans) {
    const plan = JSON.parse(readFileSync(p.file, "utf8"));
    const w = { machine, spacedock: p.name };
    const dock = await apply(
      dockPassChanges(w, {
        name: p.name,
        path: p.path,
        portable: `~/${p.name}`,
        remote: "",
        // As the watcher: a listing without it says the project has no plan file.
        planAt: statSync(p.file).mtimeMs,
      }),
    );
    const changes = planChanges(w, null, plan);
    const items = await apply(changes);
    // The summary the watcher puts after the plan; --no-summary leaves it out, as a watcher older than it does.
    if (!args.includes("--no-summary")) {
      const summaries = new Summaries();
      for (const ch of changes)
        if (ch.op === "put") summaries.note(ch.bucket, ch.key, ch.value);
      await apply(summaries.changes());
    }
    console.log(
      `  ${p.name}: ${dock} listing, ${items} plan keys (${plan.items?.length ?? 0} items)`,
    );
  }
  console.log(
    `filled ${URL_} as ${machine}; keeping presence for ${keepSeconds} s`,
  );
  const until = Date.now() + keepSeconds * 1000;
  while (Date.now() < until) {
    await keep([presence()]);
    await sleep(5000);
  }
} finally {
  c.close();
}
