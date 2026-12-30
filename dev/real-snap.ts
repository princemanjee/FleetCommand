// Task P30.SS2.SH2.T9, read only: what the live store holds, through the window's own client and its read-only user, into one file that only
// this user can read. Machines get stand-in names; anything about signing in is left out, and secret-shaped text is removed.
// Prints counts and sizes alone. bun dev/real-snap.ts <file>
// The file is private: keep it out of the repo and delete it when done. <file>.big names the project with the most Tasks (--slug).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import { SECRET_WINDOW } from "../src/livestore-health.ts";
import { readSecret } from "../src/secret-store.ts";
import { redactSecrets } from "../src/secrets-check.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
const lib: any = await import("../mods/fleet-view/livestore.js" as string);
const file = process.argv[2] as string;
const at = JSON.parse(
  await Bun.file(join(getFleetHome({}), "live-store", "join.json")).text(),
) as { machine: string; host: string; wsPort: number };
const pass = await readSecret(SECRET_WINDOW, {});
async function socket() {
  const ws = new WebSocket(`ws://${at.host}:${at.wsPort}`);
  const q: (Uint8Array | null)[] = [];
  let wake: (() => void) | null = null;
  const push = (v: Uint8Array | null) => {
    q.push(v);
    wake?.();
  };
  ws.binaryType = "arraybuffer";
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("the store could not be opened"));
  });
  ws.onmessage = (e: MessageEvent) =>
    push(
      typeof e.data === "string"
        ? new TextEncoder().encode(e.data)
        : new Uint8Array(e.data as ArrayBuffer),
    );
  ws.onclose = () => push(null);
  ws.onerror = () => push(null);
  return {
    read: async () => {
      while (!q.length)
        await new Promise<void>((r) => {
          wake = r;
        });
      wake = null;
      return q.shift() ?? null;
    },
    write: (t: string) => ws.send(t),
    close: () => ws.close(),
  };
}
const values = new lib.LiveValues();
const client = lib.createLiveClient({
  join: at,
  connect: socket,
  password: async () => ({ ok: true, value: pass }),
  values,
  cursors: new Map(),
  own: undefined,
  sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  answerMs: 20_000,
  pollLimitMs: 90_000,
  logTail: 20_000,
});
const got = await client.pollOne(null);
client.stop?.();
if (!got.ok)
  throw new Error(`not read: ${String(got.error?.message ?? got.error)}`);

const SIGN_IN =
  /secret|password|passwd|credential|login|signin|sign-in|oauth|cookie|session-key|api-?key|account/i;
const all: [string, string, unknown][] = [];
const machines = new Set<string>();
let left = 0;
for (const b of [
  "fleet",
  "agents",
  "decisions",
  "tasks",
  "spacedocks",
  "spend",
  "bugs",
  "assimilations",
  "log",
])
  for (const [k, v] of values.entries(b)) {
    machines.add(String(k).split(".")[0] as string);
    // The last part names the kind in these buckets; elsewhere it is an item's id.
    if (["fleet", "spend"].includes(b) && SIGN_IN.test(k)) left++;
    else all.push([b, k, v]);
  }
const drop = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(drop);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !SIGN_IN.test(k) || (left++, false))
      .map(([k, x]) => [k, drop(x)]),
  );
};
const names = [...machines]
  .filter((m) => m && m !== "_")
  .sort((a, b) => b.length - a.length);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const re = names.map(
  (m, i) =>
    [
      new RegExp(`(?<![\\w-])${esc(m)}(?![\\w-])`, "g"),
      `away${i + 1}`,
    ] as const,
);
let redacted = 0;
const clean = (s: string) => {
  const r = redactSecrets(s);
  if (r !== s) redacted++;
  return re.reduce((t, [a, b]) => t.replace(a, b), r);
};
const lines: string[] = [];
const sum: Record<string, { n: number; bytes: number }> = {};
const perProject: Record<string, number> = {};
let broken = 0;
for (const [b, k, v] of all) {
  const key = clean(k);
  const text = clean(JSON.stringify(drop(v)));
  try {
    JSON.parse(text);
  } catch {
    broken++; // the removal cut through the value: left out whole
    continue;
  }
  lines.push(`${JSON.stringify([b, key])}\t${text}`);
  const s = sum[b] ?? { n: 0, bytes: 0 };
  sum[b] = s;
  s.n++;
  s.bytes += text.length;
  if (b === "tasks") {
    const p = key.split(".").slice(0, 2).join(":");
    perProject[p] = (perProject[p] ?? 0) + 1;
  }
}
writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
const big = Object.entries(perProject).sort((a, b) => b[1] - a[1]);
writeFileSync(`${file}.big`, String(big[0]?.[0] ?? ""), { mode: 0o600 });
console.log(
  Object.entries(sum)
    .map(
      ([b, s]) => `${b}: ${s.n} values, ${(s.bytes / 1048576).toFixed(2)} MiB`,
    )
    .join("\n"),
);
console.log(
  `${names.length} machines renamed; ${big.length} project copies with tasks, the largest ${big[0]?.[1]}; ${left} sign-in fields or values left out; ${redacted} texts redacted; ${broken} left out whole`,
);
process.exit(0);
