// Task P30.SS1.SH1.T44: the watcher of any checkout on the copy `dev/t44-watcher-load.ts` made; only that script starts
// it, inside its sandbox. The stand-in store asks for no login, so the password given here is a made-up one.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [src, port] = process.argv.slice(2) as [string, string];
const fleetHome = process.env.FLEET_HOME as string;
const { runWatcher } = await import(join(src, "src", "watcher.ts"));
const { storeSecret } = await import(join(src, "src", "secret-store.ts"));
const { connectNats } = await import(join(src, "src", "livestore-nats.ts"));

mkdirSync(join(fleetHome, "live-store"), { recursive: true });
writeFileSync(
  join(fleetHome, "live-store", "join.json"),
  JSON.stringify({
    machine: "macos",
    hub: "local",
    host: "127.0.0.1",
    tcpPort: Number(port),
    wsPort: 1,
    joinedAt: new Date().toISOString(),
  }),
);
const backend = {
  get: async () => "stand-in",
  set: async () => {},
  delete: async () => true,
};
await storeSecret("livestore-feed", "stand-in", { fleetHome, backend });
const stop = new AbortController();
for (const s of ["SIGTERM", "SIGINT"] as const)
  process.on(s, () => stop.abort());
let passes = 0;
let last = Date.now();
await runWatcher({
  fleetHome,
  signal: stop.signal,
  liveFeed: {
    secrets: { fleetHome, backend },
    connect: (url: string) => connectNats(url, { user: "", pass: "" }),
  },
  log: (l: string) => console.log(`${new Date().toISOString()} ${l}`),
  onPass: () => {
    passes += 1;
    const now = Date.now();
    if (now - last > 2_000)
      console.log(
        `${new Date().toISOString()} pass ${passes} took ${now - last} ms`,
      );
    last = now;
  },
});
process.exit(0);
