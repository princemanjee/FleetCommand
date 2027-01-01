// The stand-in live store of dev/p32-t17-idle-window.ts: a made-up project that never changes, and `--machines` machines
// that each put their heartbeat every 5 s, as their watchers' feeds do (src/livestore-feed.ts). It runs inside the
// proof's own container and nothing outside reaches it.
import { FakeStore } from "../test/fake-live-store.ts";
import { planChanges } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { madeUpPlan } from "./made-up-fleet.ts";

const flag = (n: string, d: number) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const MACHINES = flag("machines", 10);
const PORT = flag("port", 18080);
const EVERY = 5000;
const store = new FakeStore();

Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: PORT,
  fetch: (req, srv) =>
    srv.upgrade(req, { data: { s: store.connect() } })
      ? undefined
      : new Response("a store for a proof", { status: 400 }),
  websocket: {
    idleTimeout: 0,
    open(ws) {
      void (async () => {
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          ws.send(b);
        }
      })();
    },
    message: (ws, m) =>
      void ws.data.s.write(
        typeof m === "string" ? m : new TextDecoder().decode(m),
      ),
    close: (ws) => ws.data.s.close(),
  },
});

const put = (id: string, v: unknown) => {
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
const name = (i: number) => (i === 0 ? "here" : `far${i}`);
const startedAt = new Date().toISOString();
const beat = (i: number) =>
  put(`fleet/${name(i)}._.machine`, {
    reachable: true,
    version: "0.0.0",
    os: "linux",
    watcher: { pid: 100 + i, startedAt, lastPassAt: new Date().toISOString() },
    stats: {
      cpu: Math.random() * 100,
      ram: Math.random() * 100,
      disk: 50,
    },
    feed: { lagMs: Math.round(Math.random() * 50) },
  });

const sums = new Summaries(() => Date.now());
const DOCK = "Harbour";
put(`spacedocks/far1.${DOCK}.listing`, { name: DOCK, path: "/far/Harbour" });
for (const c of planChanges(
  { machine: "far1", spacedock: DOCK },
  null,
  madeUpPlan(DOCK, 300),
))
  if (c.op === "put") {
    put(`${c.bucket}/${c.key}`, c.value);
    sums.note(c.bucket, c.key, c.value);
  }
for (const c of sums.changes())
  if (c.op === "put") put(`${c.bucket}/${c.key}`, c.value);

for (let i = 0; i < MACHINES; i++) {
  beat(i);
  setTimeout(() => setInterval(() => beat(i), EVERY), (EVERY / MACHINES) * i);
}
