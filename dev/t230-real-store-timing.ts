// Task P10.SS1.SH1.T230, read only: times the Plan reads of one project against the REAL live store, from this program
// (outside the owner's window). It only reads: the store's direct gets and stream info, never a put or a delete, and it
// keeps everything in memory. It uses the window's own client (mods/fleet-view/livestore.js) over a websocket, signed in
// as the machine's window user with the window's password from `fleetctl secret` (read, never created, never printed).
//
// Run: bun dev/t230-real-store-timing.ts <outdir> <project> [machine]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import { SECRET_WINDOW } from "../src/livestore-health.ts";
import { readSecret } from "../src/secret-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const reads: any = await import("../mods/fleet-view/pagereads.js");

const [outArg, project = "FleetCommand", machine = "prince-desktop"] =
  process.argv.slice(2);
if (!outArg)
  throw new Error(
    "usage: bun dev/t230-real-store-timing.ts <outdir> <project> [machine]",
  );
const out = resolve(outArg);
mkdirSync(out, { recursive: true });

const join_ = JSON.parse(
  (await Bun.file(
    join(getFleetHome({}), "live-store", "join.json"),
  ).text()) as string,
) as { machine: string; host: string; wsPort: number };
const url = `ws://${join_.host}:${join_.wsPort}`;
const user = `${machine}-window`;
const pass = await readSecret(SECRET_WINDOW, {});

// The window's socket shape (read / write / close) over Bun's websocket.
async function socket(u: string) {
  const ws = new WebSocket(u);
  const enc = new TextEncoder();
  const q: (Uint8Array | null)[] = [];
  let wake: (() => void) | null = null;
  const push = (v: Uint8Array | null) => {
    q.push(v);
    wake?.();
  };
  ws.binaryType = "arraybuffer";
  ws.onmessage = (ev: MessageEvent) =>
    push(
      typeof ev.data === "string"
        ? enc.encode(ev.data)
        : new Uint8Array(ev.data as ArrayBuffer),
    );
  ws.onclose = () => push(null);
  ws.onerror = () => push(null);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error(`could not open ${u}`));
  });
  return {
    read: async () => {
      while (!q.length)
        await new Promise<void>((r) => {
          wake = r;
        });
      wake = null;
      return q.shift() ?? null;
    },
    write: (text: string) => ws.send(text),
    close: () => ws.close(),
  };
}

const values = new store.LiveValues();
const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 100) / 100;
const base = `${machine}.${project}`;
let firstPlanetsSec: number | null = null;
let planets = 0;
const errors: string[] = [];
const client = store.createLiveClient({
  join: { machine: join_.machine, host: join_.host, wsPort: join_.wsPort },
  connect: async () => socket(url),
  password: async () => ({ ok: true, value: pass }),
  values,
  cursors: new Map(),
  own: undefined,
  pageBatch: 400,
  sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  answerMs: 10_000,
  pollLimitMs: 600_000,
  onBatch: () => {
    if (firstPlanetsSec === null) {
      const n = values
        .keys("tasks")
        .filter(
          (k: string) =>
            k.startsWith(`${base}.`) &&
            values.get("tasks", k)?.level === "epic",
        ).length;
      if (n > 0) {
        planets = n;
        firstPlanetsSec = sec();
      }
    }
  },
});

// The window's first reads (the listings and summaries), then the plan: Planets first, then their items.
const c = { project, machine };
const list = [
  { bucket: "spacedocks", filter: "*.*.listing" },
  { bucket: "spacedocks", filter: "*.*.summary" },
];
const first = await client.pollOne(list);
if (!first.ok) errors.push(`listing: ${first.err ?? "failed"}`);
const plan = await client.pollOne(reads.planReadsOf(c, values));
if (!plan.ok) errors.push(`plan: ${plan.err ?? "failed"}`);
const fullSec = sec();
const taskKeys = values
  .keys("tasks")
  .filter((k: string) => k.startsWith(`${base}.`));
planets = taskKeys.filter(
  (k: string) => values.get("tasks", k)?.level === "epic",
).length;
const result = {
  store: join_.host,
  user,
  project,
  machine,
  firstPlanetsSec,
  fullSec: plan.ok ? fullSec : null,
  planets,
  tasks: taskKeys.length,
  errors,
};
writeFileSync(
  join(out, `${project}-real-store.json`),
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
client.close?.();
process.exit(0);
