// How long after a ledger or plan write does a window's connection have the change? (task P10.SS1.SH1.T225)
//
//   bun .scratch/live-store/proof/P10.SS1.SH1.T225/measure.ts [--pc <ssh host>] [--ledger <a real project's .fleet/ledger>]
//
// Run on the Mac. A throwaway NATS container on 127.0.0.1 with random ports (never the live store), a fleet home and a
// project of its own in the temporary folder, and this branch's watcher (`runWatcher`) whose loop is made to block its
// thread for 1.5 s in every 2 s, as git does in a real one. --ledger copies a real ledger and plan in, for their size.
//
// A follower on the Mac and one on the PC (its port brought over by `ssh -R`) hold a WebSocket to the store, as a window's
// client does, subscribed to every key. Each answers with a message the moment a change arrives. The time is from just
// before the write to that answer being back on the Mac: one clock, and for the PC it includes the way back.
// Five ledger records, then five plan changes, 1.7 s apart so they fall at different points of the block. It removes what it made.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..", "..");
const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? undefined : process.argv[i + 1];
};
const pc = arg("--pc");
const real = arg("--ledger");

/** The follower, as one line of plain JavaScript that Bun runs on either machine. */
const follower = (port: number, who: string) =>
  `const w=new WebSocket("ws://127.0.0.1:${port}");w.binaryType="arraybuffer";let b=Buffer.alloc(0);` +
  `w.onopen=()=>w.send("CONNECT {\\"verbose\\":false}\\r\\nSUB $KV.> 1\\r\\nSUB log.> 2\\r\\nPUB up.${who} 0\\r\\n\\r\\n");` +
  `w.onclose=()=>process.exit(0);` +
  `w.onmessage=(e)=>{b=Buffer.concat([b,Buffer.from(e.data)]);for(;;){const n=b.indexOf("\\r\\n");if(n<0)return;` +
  `const l=b.subarray(0,n).toString();if(l==="PING"){w.send("PONG\\r\\n");b=b.subarray(n+2);continue}` +
  `if(!/^H?MSG /.test(l)){b=b.subarray(n+2);continue}const p=l.split(" ");const z=Number(p.at(-1));if(b.length<n+4+z)return;` +
  `const t=b.subarray(n+2,n+2+z).toString();b=b.subarray(n+4+z);const m=t.match(/MARK-[a-z]+-[0-9]+/g);` +
  `for(const k of new Set(m??[]))w.send("PUB got.${who}."+p[1].split(".")[1]+"."+k+" 0\\r\\n\\r\\n")}}`;

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const dir = mkdtempSync(join(tmpdir(), "t225-"));
const name = `fleet-t225-proof-${process.pid}`;
const kids: ReturnType<typeof spawn>[] = [];
const stop = new AbortController();
let done: Promise<unknown> = Promise.resolve();
try {
  const [tcp, ws] = [await freePort(), await freePort()];
  writeFileSync(
    join(dir, "nats.conf"),
    `port: 4222\nmax_payload: 64MB\njetstream { store_dir: "/data" }\nwebsocket { port: 8080, no_tls: true }\n`,
  );
  const up = spawnSync(
    "docker",
    ["run", "-d", "--name", name, "-p", `127.0.0.1:${tcp}:4222`, "-p", `127.0.0.1:${ws}:8080`, "-v", `${dir}/nats.conf:/n.conf:ro`, "nats:2.15.4-alpine", "-c", "/n.conf"],
    { encoding: "utf8" },
  );
  if (up.status !== 0) throw new Error(up.stderr);

  const home = join(dir, "home");
  const repo = join(dir, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo });
  process.env.FLEET_HOME = home;
  const { commission } = await import(`${root}/src/commission.ts`);
  const { writeJoin } = await import(`${root}/src/livestore-health.ts`);
  const { appendEvent } = await import(`${root}/src/ledger.ts`);
  const { connectNats } = await import(`${root}/src/livestore-nats.ts`);
  const { runWatcher } = await import(`${root}/src/watcher.ts`);
  commission(repo);
  const ledger = join(repo, ".fleet", "ledger");
  if (real !== undefined)
    for (const f of ["events.jsonl", "plan.json"])
      copyFileSync(join(real, f), join(ledger, f));

  // What the followers answer, timed here.
  const seen = new Map<string, number>();
  for (let i = 0; ; i++) {
    try {
      (await connectNats(`nats://127.0.0.1:${tcp}`, { user: "x", pass: "x" })).close();
      break;
    } catch (e) {
      if (i > 100) throw e;
      await Bun.sleep(100);
    }
  }
  const ear = new Worker(
    URL.createObjectURL(
      new Blob([
        `const {connect}=require("node:net");let b="";const s=connect({host:"127.0.0.1",port:${tcp}});` +
          `s.write('CONNECT {"verbose":false}\\r\\nSUB got.> 1\\r\\nSUB up.> 2\\r\\n');` +
          `s.on("data",(d)=>{const at=Date.now();b+=d;const l=b.split("\\r\\n");b=l.pop();` +
          `for(const x of l){if(x==="PING")s.write("PONG\\r\\n");if(x.startsWith("MSG "))postMessage([x.split(" ")[1],at])}})`,
      ]),
    ),
  );
  ear.onerror = (e) => console.log(`listener: ${e.message}`);
  ear.onmessage = (e: MessageEvent) => {
    const [k, at] = e.data as [string, number];
    if (!seen.has(k)) seen.set(k, at);
  };
  await Bun.sleep(500);
  const who = ["mac", ...(pc === undefined ? [] : ["pc"])];
  kids.push(spawn("bun", ["-e", follower(ws, "mac")], { stdio: "inherit" }));
  if (pc !== undefined) {
    const there = 20000 + Math.floor(Math.random() * 20000);
    // The program goes over as base64, so no shell on the way reads it.
    const code = Buffer.from(follower(there, "pc")).toString("base64");
    kids.push(
      spawn(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-R", `127.0.0.1:${there}:127.0.0.1:${ws}`, pc, `bun -e "eval(atob('${code}'))"`],
        { stdio: ["ignore", "inherit", "inherit"] },
      ),
    );
  }
  const wait = async (ok: () => boolean, ms: number, what: string) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
      await Bun.sleep(5);
    }
  };
  await wait(() => who.every((w) => seen.has(`up.${w}`)), 20_000, "the followers");

  writeJoin(home, { machine: "macos", hub: "mac", host: "127.0.0.1", tcpPort: tcp, wsPort: ws, joinedAt: new Date().toISOString() });
  let lastBlock = Date.now();
  let blocked = 0;
  done = runWatcher({
    fleetHome: home,
    signal: stop.signal,
    connect: null,
    feedPassword: "throwaway",
    verifyMs: null,
    monitorMs: null,
    providerMs: null,
    routeMs: null,
    memoryMs: null,
    budgetCheckMs: null,
    berthPushMs: null,
    homePullMs: null,
    fleetMainMs: null,
    liveStoreMs: null,
    directorMs: null,
    log: (l: string) => /live store|feeds/.test(l) && console.log(`  watch: ${l}`),
    onPass: () => {
      if (Date.now() - lastBlock < 2000) return;
      Bun.sleepSync(1500);
      blocked += 1;
      lastBlock = Date.now();
    },
  });

  // The writes are made by another program, as in the fleet: this thread is the one that blocks.
  const plan = join(ledger, "plan.json");
  const writer = async (kind: "ledger" | "plan", n: number) => {
    const mark = `MARK-${kind}-${n}`;
    const code =
      kind === "ledger"
        ? `const {appendEvent}=await import(${JSON.stringify(`${root}/src/ledger.ts`)});const t=Date.now();` +
          `await appendEvent(${JSON.stringify(repo)},{kind:"ship.report",actor:"cmd-P1.SS1.SH1.T${n}",data:{state:"working",line:"${mark}"}});console.log(t)`
        : `const fs=require("fs");const f=${JSON.stringify(plan)};const p=JSON.parse(fs.readFileSync(f,"utf8"));` +
          `(p.items.find(i=>i.level==="task")??p.items[0]).title="${mark}";fs.writeFileSync(f+".x",JSON.stringify(p,null,2));const t=Date.now();fs.renameSync(f+".x",f);console.log(t)`;
    const p = Bun.spawn(["bun", "-e", code], { env: { ...process.env, FLEET_HOME: home }, stdout: "pipe", stderr: "inherit" });
    return { mark, t0: Number((await new Response(p.stdout).text()).trim()) };
  };
  if (real === undefined)
    writeFileSync(plan, JSON.stringify({ version: 1, items: [{ id: "P1", level: "epic", title: "one" }] }));
  // The whole ledger and plan go first; the count starts once a first mark is through.
  const first = await writer("ledger", 0);
  await wait(() => who.every((w) => seen.has(`got.${w}.agents.${first.mark}`)), 20_000, "the first record");
  await Bun.sleep(3000);

  let bad = 0;
  for (const kind of ["ledger", "plan"] as const) {
    const bucket = kind === "ledger" ? "agents" : "tasks";
    for (let n = 1; n <= 5; n++) {
      const { mark, t0 } = await writer(kind, n);
      const key = (w: string) => `got.${w}.${bucket}.${mark}`;
      await wait(() => who.every((w) => seen.has(key(w))), 15_000, mark);
      const took = who.map((w) => (seen.get(key(w)) as number) - t0);
      if (took.some((t) => !(t < 1000))) bad += 1;
      console.log(`${kind} write ${n}: ${who.map((w, i) => `${w} ${took[i]} ms`).join(", ")}`);
      await Bun.sleep(1700);
    }
  }
  console.log(`the watcher's thread was blocked for 1.5 s ${blocked} times; writes at 1 s or more: ${bad} of 10`);
  if (real !== undefined)
    console.log(`ledger ${(readFileSync(join(ledger, "events.jsonl")).length / 1e6).toFixed(2)} MB, plan ${(readFileSync(plan).length / 1e6).toFixed(2)} MB`);
  process.exitCode = bad === 0 ? 0 : 1;
  ear.terminate();
} finally {
  stop.abort();
  await done.catch(() => {});
  for (const k of kids) k.kill();
  spawnSync("docker", ["rm", "-f", name]);
  rmSync(dir, { recursive: true, force: true });
}
process.exit();
