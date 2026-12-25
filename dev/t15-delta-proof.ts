// Proof of the delta sync between this PC and the Mac (task P30.SS1.SH1.T15), the Task's three "try it" steps:
//
//   bun dev/t15-delta-proof.ts run <ssh host> <folder of this checkout on the Mac>
//
// Started on the PC over ssh, with no console, Windows' own ssh.exe prints its answer and never exits (bug B42): put Git's
// first, `set "PATH=C:\Program Files\Git\usr\bin;%PATH%"`.
//
// The master runs in Docker on the Mac under its own name, port and volume (`fleetctl delta up --name ... --port ...`), with
// throwaway fleet homes and passwords on both sides, so the fleet's own state is never touched. The PC's copy is fed as the
// watcher feeds it: from this machine's real ledgers and plans (read only) and from one throwaway project whose task is
// changed with `fleetctl task`. The PC reaches the master through a forwarder in this program, which "cuts it off".
// Everything it starts is stopped and removed at the end.
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createDeltaSource } from "../src/delta-fill.js";
import { copyDir, DeltaMachine } from "../src/delta-machine.ts";
import { sha256 } from "../src/delta-master.ts";
import { listSpacedocks } from "../src/fleet-home.ts";
import { createFeed } from "../src/livestore-feed.ts";

const NAME = "t15-delta-proof";
const PORT = 4319;
const say = (o: unknown) => console.log(JSON.stringify(o));

/** The far side: one machine's copy, told what to do by JSON lines and answering in JSON lines. */
async function machineSide(name: string, home: string, host: string) {
  const lines = createInterface({ input: process.stdin });
  let m: DeltaMachine | undefined;
  for await (const line of lines) {
    const c = JSON.parse(line);
    if (c.pw !== undefined) {
      m = new DeltaMachine({
        fleetHome: home,
        join: { machine: name, host, port: PORT, joinedAt: "" },
        password: async () => c.pw,
        retryMaxMs: 1000,
        onEvents: (ev, bytes) => {
          for (const e of ev)
            if (e.key.includes(".Proof."))
              say({ ev: e, bytes, inMessage: ev.length, at: Date.now() });
        },
      }).start();
    } else if (c.do === "put") {
      m?.put(c.type, c.key, c.set, { owner: c.owner === true });
      say({ done: c.do });
    } else if (c.do === "state") say({ state: m?.state() });
    else if (c.do === "check") {
      await m?.check();
      say({ checked: m?.state().lastCheck });
    } else if (c.do === "get")
      say({ got: m?.copy.fields(c.type, c.key) ?? null });
    else if (c.do === "digests") say({ digests: m?.copy.digests() });
    else if (c.do === "kept")
      say({
        kept: [...(m?.copy.entities.get("ownerinput")?.values() ?? [])].map(
          (e) => m?.copy.fields("ownerinput", e.key),
        ),
      });
    else if (c.do === "fill") {
      // What a window on this machine draws, from the copy's files alone.
      const got = new Map<string, unknown>();
      const from = performance.now();
      await createDeltaSource({
        values: { set: (b, k, v) => void got.set(`${b}/${k}`, v) },
        readText: async (n) =>
          existsSync(join(copyDir(home), n))
            ? readFileSync(join(copyDir(home), n), "utf8")
            : null,
      }).read();
      say({
        fill: {
          values: got.size,
          ms: Math.round(performance.now() - from),
          asked: got.get(c.key) ?? null,
        },
      });
    } else if (c.do === "stop") break;
  }
  await m?.stop();
  process.exit(0);
}

interface Far {
  tell(c: unknown): void;
  /** The next answer (or one that came already) `ok` takes. */
  want<T>(ok: (j: Record<string, unknown>) => boolean, ms?: number): Promise<T>;
  ask<T>(c: unknown, field: string, ms?: number): Promise<T>;
  stop(): Promise<void>;
}

function far(cmd: string[], pw: string): Far {
  const p = Bun.spawn(cmd, {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const got: Record<string, unknown>[] = [];
  const waits: (() => void)[] = [];
  (async () => {
    let buf = "";
    const dec = new TextDecoder();
    for await (const b of p.stdout) {
      buf += dec.decode(b as Uint8Array, { stream: true });
      const parts = buf.split("\n");
      buf = parts.pop() as string;
      for (const l of parts)
        if (l.startsWith("{"))
          got.push({ ...JSON.parse(l), heard: Date.now() });
      for (const w of waits.splice(0)) w();
    }
  })();
  const tell = (c: unknown) => {
    p.stdin.write(`${JSON.stringify(c)}\n`);
    p.stdin.flush();
  };
  const want: Far["want"] = async (ok, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const i = got.findIndex(ok);
      if (i >= 0) return got.splice(i, 1)[0] as never;
      if (Date.now() > end) throw new Error(`no answer in ${ms} ms: ${ok}`);
      await Promise.race([
        new Promise<void>((r) => waits.push(r)),
        Bun.sleep(100),
      ]);
    }
  };
  tell({ pw });
  return {
    tell,
    want,
    ask: async (c, field, ms) => {
      tell(c);
      return ((await want((j) => field in j, ms)) as Record<string, unknown>)[
        field
      ] as never;
    },
    stop: async () => {
      tell({ do: "stop" });
      await Promise.race([p.exited, Bun.sleep(5000)]);
      p.kill();
    },
  };
}

async function run(ssh: string, dir: string) {
  const root = mkdtempSync(join(tmpdir(), "t15-delta-"));
  const farHome = `${dir}/proof-home`;
  const sh = (script: string, ms = 60_000) => {
    const r = Bun.spawnSync(
      [
        "ssh",
        "-o",
        "BatchMode=yes",
        ssh,
        `export PATH=/usr/local/bin:/opt/homebrew/bin:$HOME/.bun/bin:$HOME/.docker/bin:$PATH; cd '${dir}' && export FLEET_HOME='${farHome}' && ${script}`,
      ],
      { stdout: "pipe", stderr: "pipe", timeout: ms, windowsHide: true },
    );
    const out = r.stdout.toString().trim();
    if (r.exitCode !== 0)
      throw new Error(`${script}: ${out} ${r.stderr.toString().trim()}`);
    return out;
  };
  const results: [string, boolean, string][] = [];
  const check = (what: string, ok: boolean, detail: string) => {
    results.push([what, ok, detail]);
    console.log(`${ok ? "PASS" : "FAIL"}  ${what}: ${detail}`);
  };
  const until = async (what: string, ok: () => boolean, ms = 60_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
      await Bun.sleep(10);
    }
  };
  let mac: Far | undefined;
  let box: Far | undefined;
  let pc: DeltaMachine | undefined;
  let feeding = true;
  let feedLoop: Promise<void> | undefined;
  const sockets = new Set<Socket>();
  let cut = false;
  const pws = {
    pc: randomBytes(18).toString("hex"),
    mac: randomBytes(18).toString("hex"),
    box: randomBytes(18).toString("hex"),
  };
  let host = "";
  const fwd = createServer((a) => {
    if (cut) {
      a.destroy();
      return;
    }
    const b = connect(PORT, host);
    for (const s of [a, b]) {
      sockets.add(s);
      s.on("error", () => {});
      s.on("close", () => {
        sockets.delete(s);
        a.destroy();
        b.destroy();
      });
    }
    a.pipe(b);
    b.pipe(a);
  });
  try {
    console.log(
      sh(`bun src/cli.ts delta up --name ${NAME} --port ${PORT}`, 120_000),
    );
    for (const [n, pw] of Object.entries(pws)) {
      const a = JSON.parse(
        sh(`bun src/cli.ts delta grant proof-${n} ${sha256(pw)}`)
          .split("\n")
          .at(-1) as string,
      ) as { host: string };
      host = a.host;
    }
    mac = far(
      [
        "ssh",
        "-o",
        "BatchMode=yes",
        ssh,
        `export PATH=$HOME/.bun/bin:/opt/homebrew/bin:$PATH; cd '${dir}' && bun dev/t15-delta-proof.ts machine proof-mac '${dir}/proof-mac' 127.0.0.1`,
      ],
      pws.mac,
    );
    await new Promise<void>((r) => fwd.listen(0, "127.0.0.1", r));
    const local = (fwd.address() as { port: number }).port;

    // The PC: this machine's real records and one throwaway project.
    const dock = join(root, "Proof");
    const home = join(root, "home");
    mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
    mkdirSync(home);
    const cli = (...args: string[]) => {
      const r = Bun.spawnSync(
        ["bun", join(import.meta.dir, "..", "src", "cli.ts"), ...args],
        {
          cwd: dock,
          env: { ...process.env, FLEET_HOME: home },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      if (r.exitCode !== 0)
        throw new Error(
          `fleetctl ${args.join(" ")}: ${r.stdout}${r.stderr}`.trim(),
        );
      return r.stdout.toString();
    };
    Bun.spawnSync(["git", "init", "-q"], { cwd: dock, windowsHide: true });
    cli("plan", "init");
    cli("plan", "add", "--level", "epic", "--title", "Proof epic");
    const plan = join(dock, ".fleet", "ledger", "plan.json");
    const first = (
      JSON.parse(readFileSync(plan, "utf8")) as { items: { id: string }[] }
    ).items[0]?.id as string;
    const key = `proof-pc.Proof.${first}`;
    const m = new DeltaMachine({
      fleetHome: home,
      join: {
        machine: "proof-pc",
        host: "127.0.0.1",
        port: local,
        joinedAt: "",
      },
      password: async () => pws.pc,
      retryMaxMs: 1000,
      log: (l) => console.log(`  pc: ${l}`),
    }).start();
    pc = m;
    const docks = listSpacedocks().filter((s) => s.exists);
    const feed = createFeed({
      fleetHome: home,
      spacedocks: () => [{ name: "Proof", path: dock }, ...docks],
      log: (l) => console.log(`  pc: ${l}`),
      to: {
        machine: "proof-pc",
        dir: join(home, "delta", "feed"),
        open: async () => m.feedStore(),
      },
    });
    const t0 = performance.now();
    let passes = 0;
    feedLoop = (async () => {
      while (feeding) {
        await feed?.pass();
        passes += 1;
        await Bun.sleep(500);
      }
    })();
    await until("the first fill", () => passes > 0);
    await until(
      "everything at the master",
      () => m.connected && m.copy.waiting.length === 0,
    );
    const s0 = m.state();
    console.log(
      `first fill: ${Object.values(s0.entities).reduce((a, b) => a + b, 0)} entities, ${(s0.bytesOut / 1e6).toFixed(1)} MB, once, in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
    );
    const sorted = (o: Record<string, unknown> | undefined) =>
      JSON.stringify(Object.entries(o ?? {}).sort());
    let equal = false;
    for (let i = 0; i < 40 && !equal; i++) {
      const theirs = await mac.ask<Record<string, unknown>>(
        { do: "digests" },
        "digests",
      );
      equal = sorted(theirs) === sorted(m.copy.digests());
      if (!equal) await Bun.sleep(250);
    }
    check(
      "the Mac's local copy equals the PC's",
      equal,
      equal ? "every type's digest is the same" : "they differ",
    );

    // 1) A task changed on the PC with fleetctl.
    const t1 = Date.now();
    cli("plan", "set", first, "--status", "doing");
    const wrote = Date.now();
    const got = await mac.want<{
      ev: { set: Record<string, unknown> };
      bytes: number;
      heard: number;
    }>(
      (j) =>
        (j.ev as { key?: string; set?: Record<string, unknown> })?.key ===
          key &&
        (j.ev as { set?: { status?: string } }).set?.status === "doing",
    );
    check(
      "1. a task changed on the PC is in the Mac's copy within 5 s, as bytes",
      got.heard - wrote < 5000 && got.bytes < 1000,
      `${got.heard - wrote} ms after the command ended (${got.heard - t1} ms with it), ${got.bytes} bytes: ${JSON.stringify(got.ev)}`,
    );
    const fill = await mac.ask<{
      values: number;
      ms: number;
      asked: { status?: string };
    }>({ do: "fill", key: `tasks/${key}` }, "fill");
    check(
      "1b. the window's fill on the Mac draws it from its own disk",
      fill.asked?.status === "doing",
      `${fill.values} values read in ${fill.ms} ms`,
    );

    // 2) Cut the PC off, change two things, reconnect.
    cut = true;
    for (const s of sockets) s.destroy();
    await until("cut off", () => !m.connected);
    cli("plan", "set", first, "--title", "Renamed while cut off");
    cli("plan", "add", "--level", "epic", "--title", "Made while cut off");
    await until(
      "both in the PC's own copy",
      () =>
        m.copy.fields("task", key)?.title === "Renamed while cut off" &&
        [...(m.copy.entities.get("task")?.values() ?? [])].some(
          (e) => e.f.get("title")?.v === "Made while cut off",
        ),
    );
    await Bun.sleep(1500);
    const before = await mac.ask<{ title?: string }>(
      { do: "get", type: "task", key },
      "got",
    );
    const waiting = m.copy.waiting.length;
    const back = Date.now();
    cut = false;
    const p1 = await mac.want<{ heard: number }>(
      (j) =>
        (j.ev as { set?: { title?: string } })?.set?.title ===
        "Renamed while cut off",
    );
    const p2 = await mac.want<{ heard: number }>(
      (j) =>
        (j.ev as { set?: { title?: string } })?.set?.title ===
        "Made while cut off",
    );
    await until(
      "nothing waits",
      () => m.connected && m.copy.waiting.length === 0,
    );
    check(
      "2. two changes made while the PC was cut off both arrive",
      before.title !== "Renamed while cut off" && waiting >= 2,
      `${waiting} changes waited; both on the Mac ${Math.max(p1.heard, p2.heard) - back} ms after the line was back`,
    );

    // 3) One field changed on both while apart. The owner's is the older one.
    cut = true;
    for (const s of sockets) s.destroy();
    await until("cut off", () => !m.connected);
    m.put("task", key, { desc: "The owner's words" }, { owner: true });
    await Bun.sleep(50);
    mac.tell({
      do: "put",
      type: "task",
      key,
      set: { desc: "The Mac's newer words" },
    });
    await mac.want((j) => j.done === "put");
    const apart = m.copy.fields("task", key)?.desc;
    cut = false;
    await until(
      "the newest on the PC",
      () => m.copy.fields("task", key)?.desc === "The Mac's newer words",
    );
    await until(
      "the flag on the PC",
      () => (m.copy.entities.get("ownerinput")?.size ?? 0) > 0,
    );
    const macHas = await mac.ask<{ desc?: string }>(
      { do: "get", type: "task", key },
      "got",
    );
    const kept = await mac.ask<{ text?: string; error?: string }[]>(
      { do: "kept" },
      "kept",
    );
    check(
      "3. the newest wins and the owner's words are kept and flagged",
      apart === "The owner's words" &&
        macHas.desc === "The Mac's newer words" &&
        kept.length === 1 &&
        kept[0]?.text === "The owner's words",
      `on both: "${macHas.desc}"; kept: "${kept[0]?.text}" (${kept[0]?.error})`,
    );

    // A container on the Mac reads through its host.
    box = far(
      [
        "ssh",
        "-o",
        "BatchMode=yes",
        ssh,
        `export PATH=/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$PATH; docker run --rm -i --name ${NAME}-box -v '${dir}':/app:ro -w /app oven/bun:1.4.2-alpine bun dev/t15-delta-proof.ts machine proof-box /tmp/home host.docker.internal`,
      ],
      pws.box,
    );
    const boxFrom = Date.now();
    let boxHas: { desc?: string } | null = null;
    // A first fill comes in the order things changed, so the task is there before its last change is.
    while (
      boxHas?.desc !== "The Mac's newer words" &&
      Date.now() - boxFrom < 30_000
    ) {
      boxHas = await box.ask({ do: "get", type: "task", key }, "got", 60_000);
      if (boxHas?.desc !== "The Mac's newer words") await Bun.sleep(100);
    }
    check(
      "a container on the Mac fills its copy from its host over Docker's network",
      boxHas?.desc === "The Mac's newer words",
      `host.docker.internal:${PORT}, ${Date.now() - boxFrom} ms with its start`,
    );

    // The whole check, on demand.
    const from = m.state();
    await m.check();
    const to = m.state();
    check(
      "the whole check finds the copies the same",
      to.lastCheck?.differed.length === 0,
      `${to.bytesOut - from.bytesOut} bytes out, ${to.bytesIn - from.bytesIn} in`,
    );
  } catch (e) {
    check("the run", false, String(e));
  } finally {
    feeding = false;
    await feedLoop?.catch(() => {});
    await box?.stop();
    await mac?.stop();
    await pc?.stop();
    for (const s of sockets) s.destroy();
    fwd.close();
    try {
      sh(
        `bun src/cli.ts delta down --name ${NAME} --port ${PORT}; docker volume rm ${NAME}_data; rm -rf proof-home proof-mac`,
      );
      console.log("cleaned up: container, volume and throwaway homes");
    } catch (e) {
      console.log(`clean-up: ${String(e)}`);
    }
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 250,
      });
    } catch {
      console.log(`still open, remove by hand: ${root}`);
    }
  }
  const bad = results.filter(([, ok]) => !ok).length;
  console.log(
    bad === 0
      ? `all ${results.length} passed`
      : `${bad} of ${results.length} failed`,
  );
  process.exit(bad === 0 ? 0 : 1);
}

const [mode, a = "", b = "", c = ""] = process.argv.slice(2);
if (mode === "machine") await machineSide(a, b, c);
else if (mode === "run" && a !== "" && b !== "") await run(a, b);
else {
  console.log("Usage: bun dev/t15-delta-proof.ts run <ssh host> <folder>");
  process.exit(2);
}
