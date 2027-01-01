// The stand-in live store of dev/p32-t17-idle-window.ts: a made-up project that never changes, and `--machines` machines
// that each put their heartbeat every 5 s, as their watchers' feeds do (src/livestore-feed.ts). It runs inside the
// proof's own container and nothing outside reaches it.
// With `--values <folder>` (task P32.SS1.SH2.T23) it holds a copy of real values instead and changes them as they changed,
// with every time of the hour before the copy, and later, moved to now: else each machine would be long silent.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planChanges } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { FakeStore } from "../test/fake-live-store.ts";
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
      const out: Uint8Array[] = [];
      void (async () => {
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          // As the real store: what is ready goes out in one message. One for each value kept a large plan from ever being read.
          out.push(b);
          if (out.length === 1)
            setTimeout(() => ws.send(Buffer.concat(out.splice(0))), 1);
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

const beating = (i: number) => {
  beat(i);
  setTimeout(() => setInterval(() => beat(i), EVERY), (EVERY / MACHINES) * i);
};

function madeUp() {
  const sums = new Summaries(() => Date.now());
  const DOCK = "Harbour";
  put(`spacedocks/far1.${DOCK}.listing`, { name: DOCK, path: "/far/Harbour" });
  let was: ReturnType<typeof madeUpPlan> | null = null;
  const putPlan = (plan: ReturnType<typeof madeUpPlan>) => {
    for (const c of planChanges(
      { machine: "far1", spacedock: DOCK },
      was,
      plan,
    ))
      if (c.op === "put") {
        put(`${c.bucket}/${c.key}`, c.value);
        sums.note(c.bucket, c.key, c.value);
      }
    for (const c of sums.changes())
      if (c.op === "put") put(`${c.bucket}/${c.key}`, c.value);
    was = plan;
  };
  putPlan(madeUpPlan(DOCK, 300));
  // `--flip` of the trial: at this signal the first Task of the plan goes to the next state, for the look by eye.
  let turn = 0;
  process.on("SIGUSR1", () => {
    const next = structuredClone(was) as ReturnType<typeof madeUpPlan>;
    const task = next.items.find((x) => x.level === "task");
    if (!task) return;
    task.status = turn++ % 2 ? "review" : "blocked";
    task.title = `Changed at ${new Date().toISOString().slice(11, 19)}`;
    putPlan(next);
  });
  for (let i = 0; i < MACHINES; i++) beating(i);
}

function real(folder: string) {
  const base = JSON.parse(readFileSync(join(folder, "base.json"), "utf8")) as [
    string,
    [string, { watcher?: { lastPassAt?: string } }][],
  ][];
  let copied = 0;
  for (const [b, l] of base)
    if (b === "fleet")
      for (const [, v] of l)
        copied = Math.max(
          copied,
          Date.parse(v?.watcher?.lastPassAt ?? "") || 0,
        );
  const moved = Date.now() - copied;
  const late = (t: number) => t > copied - 3_600_000 && t < copied + 86_400_000;
  const now = (v: unknown) =>
    JSON.parse(
      JSON.stringify(v)
        .replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, (all, t: string) =>
          late(Date.parse(t))
            ? `"${new Date(Date.parse(t) + moved).toISOString()}"`
            : all,
        )
        .replace(/\b1\d{12}\b/g, (t) =>
          late(Number(t)) ? String(Number(t) + moved) : t,
        ),
    );
  for (const [b, l] of base) {
    // Each key is there once, so none is looked for: `put` would, among all the others.
    if (b === "log") for (const [k, v] of l) store.log(k, now(v));
    else {
      const s = store.stream(b);
      for (const [k, v] of l)
        s.msgs.push({
          seq: ++s.last,
          subject: `$KV.${b}.${k}`,
          data: JSON.stringify(now(v)),
          del: false,
        });
    }
  }
  const lines = readFileSync(join(folder, "events.jsonl"), "utf8").trim();
  for (const line of lines.split("\n")) {
    const [at, b, k, ...v] = JSON.parse(line) as [
      number,
      string,
      string,
      ...unknown[],
    ];
    setTimeout(() => {
      if (b === "log") store.log(k, now(v[0]));
      else store.put(b, k, now(v[0] ?? null), v.length === 0);
    }, at);
  }
  beating(0); // this window's own machine, which the copy does not have
}

const folder = process.argv.indexOf("--values");
if (folder > 0) real(String(process.argv[folder + 1]));
else madeUp();
