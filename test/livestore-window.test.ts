// The window's live client (task P26.SS3.SH1.T1): mods/fleet-view/livestore.js.
// The protocol, the back-off, the plain sentences and the last.json saves are tested here without a server. The real
// thing runs against a throwaway nats-server in Docker (the shipped nats.conf, a temp users folder), off by default:
//   FLEET_LIVESTORE_TEST_DOCKER=1 bun test test/livestore-window.test.ts
// It never touches the live store on the Mac.
import { afterAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JS module of the FleetView mod
import * as live from "../mods/fleet-view/livestore.js";
import { liveSave, renameOver } from "../src/screen-helpers.ts";

const {
  createLiveClient,
  createSaver,
  LiveValues,
  liveTmpName,
  NatsParser,
  joinNow,
  parseJoin,
  pendingOf,
  plainError,
  proofWindowRefusal,
  startLive,
  utf8Decode,
  utf8Encode,
} = live;

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
const sleep = (ms: number) =>
  new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

interface Sock {
  read(): Promise<string | Uint8Array>;
  write(d: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** Bun's WebSocket shaped like the mod runtime's `websocket` module: read() / write() / close(). */
function bunSocket(url: string): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const q: (string | Uint8Array)[] = [];
    const waiters: {
      resolve: (v: string | Uint8Array) => void;
      reject: (e: Error) => void;
    }[] = [];
    let opened = false;
    let closed: Error | null = null;
    const end = (e: Error) => {
      closed ??= e;
      for (const w of waiters.splice(0)) w.reject(closed);
    };
    const sock: Sock = {
      read: () =>
        q.length
          ? Promise.resolve(q.shift() as string | Uint8Array)
          : closed
            ? Promise.reject(closed)
            : new Promise((res, rej) =>
                waiters.push({ resolve: res, reject: rej }),
              ),
      write: async (d) => {
        if (closed) throw closed;
        ws.send(d);
      },
      close: async () => {
        ws.close();
        end(new Error("closed"));
      },
    };
    ws.onopen = () => {
      opened = true;
      resolve(sock);
    };
    ws.onmessage = (e) => {
      const d =
        typeof e.data === "string"
          ? e.data
          : new Uint8Array(e.data as ArrayBuffer);
      const w = waiters.shift();
      if (w) w.resolve(d);
      else q.push(d);
    };
    ws.onerror = () => {
      if (!opened) reject(new Error(`could not connect to ${url}`));
      end(new Error("socket error"));
    };
    ws.onclose = () => {
      if (!opened) reject(new Error(`could not connect to ${url}`));
      end(new Error("closed"));
    };
  });
}

describe("the protocol", () => {
  test("operations split and joined across frames, with UTF-8 payloads counted in bytes", () => {
    const p = new NatsParser();
    const payload = JSON.stringify({ title: "Décision ✓ 🚀" });
    const bytes = utf8Encode(payload).length;
    const hdr = "NATS/1.0\r\nKV-Operation: DEL\r\n\r\n";
    const text =
      `INFO {"server_id":"x"}\r\nPING\r\n+OK\r\n` +
      `MSG $KV.decisions.mac.fc.D1 7 $JS.ACK.KV_decisions.c.1.5.5.123.0 ${bytes}\r\n${payload}\r\n` +
      `HMSG $KV.tasks.mac.fc.T1 8 ${hdr.length} ${hdr.length}\r\n${hdr}\r\n` +
      `-ERR 'Authorization Violation'\r\n`;
    const all = utf8Encode(text);
    const ops = [];
    // one byte at a time: every cut a WebSocket frame could make
    for (let i = 0; i < all.length; i++)
      ops.push(...p.push(all.subarray(i, i + 1)));
    expect(ops.map((o) => o.op)).toEqual([
      "INFO",
      "PING",
      "OK",
      "MSG",
      "MSG",
      "ERR",
    ]);
    expect(ops[3]).toMatchObject({
      subject: "$KV.decisions.mac.fc.D1",
      sid: "7",
      data: payload,
    });
    expect(pendingOf(ops[3].reply)).toBe(0);
    expect(ops[4].headers).toEqual(["KV-Operation: DEL"]);
    expect(ops[4].reply).toBeNull();
    expect(ops[5].text).toBe("Authorization Violation");
    // and all at once
    expect(new NatsParser().push(text).length).toBe(6);
  });

  // Supervisor's message 15: the client kept every value's raw text beside its parsed value only to tell a change, a
  // second copy of all 16 MB. A signature of the text tells it in a few bytes.
  test("a value's signature tells a change without keeping its text", () => {
    const a = JSON.stringify({ id: "T1", status: "todo", title: "é€😀" });
    expect(live.textSig(a)).toBe(live.textSig(`${a}`));
    expect(live.textSig(a)).not.toBe(live.textSig(a.replace("todo", "done")));
    expect(live.textSig("ab")).not.toBe(live.textSig("ba"));
    expect(live.textSig("")).not.toBe(live.textSig(" "));
    const sigs = new Set<string>();
    for (let i = 0; i < 20000; i++) sigs.add(live.textSig(`{"n":${i}}`));
    expect(sigs.size).toBe(20000);
    expect(live.textSig("x".repeat(100000)).length).toBeLessThan(40);
  });
  test("UTF-8 round trip by hand (the mod runtime has no TextDecoder)", () => {
    const s = "plain ascii, ünïcödé, 漢字, emoji 🚀🛰️";
    expect(utf8Decode(utf8Encode(s))).toBe(s);
    expect(Buffer.from(utf8Encode(s)).toString("utf8")).toBe(s);
  });

  test("pending count from both reply subject forms", () => {
    expect(pendingOf("$JS.ACK.KV_x.c.3.10.3.1700000000.42")).toBe(42);
    expect(pendingOf("$JS.ACK.dom.acc.KV_x.c.3.10.3.1700000000.7.tok")).toBe(7);
    expect(pendingOf("_INBOX.x")).toBeNull();
  });
});

describe("starting, polling, sentences", () => {
  test("a poll every 5 minutes, and within seconds again after one that failed (task P10.SS1.SH1.T231)", () => {
    expect(live.POLL_EVERY_MS).toBe(300000); // the owner: every 5 minutes, plus on click (task P30.SS1.SH1.T13)
    expect(live.POLL_DOWN_MS).toBeLessThanOrEqual(10000);
    expect(live.POLL_LIMIT_MS).toBeLessThanOrEqual(120000);
  });

  test("a proof window (temporary Herdr home) never signs in to a real store; a store on this computer is fine", async () => {
    const real = { machine: "macos", host: "100.66.11.52", wsPort: 8080 };
    for (const home of [
      "/var/folders/p8/x/T/fh-t231-a-1",
      "/private/tmp/fh-1",
      "C:\\Users\\princ\\AppData\\Local\\Temp\\fhaud-9Ys2BD",
    ])
      expect(proofWindowRefusal(home, real)).toContain("proof window");
    expect(proofWindowRefusal("/Users/me/.config/herdr-app", real)).toBeNull();
    expect(
      proofWindowRefusal("C:\\Users\\princ\\.config\\herdr-app", real),
    ).toBeNull();
    expect(
      proofWindowRefusal("/private/tmp/fh-1", { ...real, host: "127.0.0.1" }),
    ).toBeNull();
    let connects = 0;
    const states: { phase: string; error: string | null }[] = [];
    const c = await startLive({
      readJoin: async () => JSON.stringify(real),
      appHome: "/private/tmp/fh-1",
      connect: async () => {
        connects++;
        throw new Error("no");
      },
      password: async () => ({ ok: true, value: "x" }),
      values: new LiveValues(),
      sleep,
      onState: (s: { phase: string; error: string | null }) => states.push(s),
    });
    expect(c).toBeNull();
    expect(connects).toBe(0);
    expect(states[0]?.phase).toBe("off");
  });

  test("a machine with no store joined starts no live connection", async () => {
    let connects = 0;
    let passwords = 0;
    const states: unknown[] = [];
    for (const text of [null, "", "{", JSON.stringify({ host: "x" })]) {
      const c = await startLive({
        readJoin: async () => text,
        connect: async () => {
          connects++;
          throw new Error("no");
        },
        password: async () => {
          passwords++;
          return { ok: true, value: "x" };
        },
        values: new LiveValues(),
        sleep,
        onState: (s: unknown) => states.push(s),
      });
      expect(c).toBeNull();
    }
    expect(connects).toBe(0);
    expect(passwords).toBe(0);
    expect(states.every((s) => (s as { phase: string }).phase === "off")).toBe(
      true,
    );
    expect(
      parseJoin(
        JSON.stringify({ machine: "macos", host: "100.1.2.3", wsPort: 8080 }),
      ),
    ).toEqual({ machine: "macos", host: "100.1.2.3", wsPort: 8080 });
  });

  test("an unreachable store: one plain sentence, asked again every POLL_DOWN_MS, never the password; the values stay", async () => {
    const pass = "s3cret-Pw-123";
    const waits: number[] = [];
    const states: { phase: string; error: string | null }[] = [];
    const values = new LiveValues();
    values.set("tasks", "pc.FC.T1", { id: "T1" });
    let c: ReturnType<typeof createLiveClient> | null = null;
    c = createLiveClient({
      join: { machine: "pc", host: "100.9.9.9", wsPort: 8080 },
      connect: async () => {
        throw new Error(`connect ECONNREFUSED pass=${pass}`);
      },
      password: async () => ({ ok: true, value: pass }),
      values,
      downMs: 7000,
      // Only the wait between polls ends; the time limits never do (the refusal comes first).
      sleep: (ms: number) => {
        if (ms !== 7000) return new Promise(() => {});
        waits.push(ms);
        if (waits.length >= 3) c?.stop();
        return Promise.resolve();
      },
      onState: (s: { phase: string; error: string | null }) => states.push(s),
    });
    await c.run();
    expect(waits).toEqual([7000, 7000, 7000]);
    const errs = states.filter((s) => s.phase === "down").map((s) => s.error);
    expect(errs[0]).toBe(
      "The live store at 100.9.9.9:8080 cannot be reached; asking again shortly.",
    );
    for (const e of errs) expect(e).not.toContain(pass);
    expect(values.get("tasks", "pc.FC.T1")).toEqual({ id: "T1" });
  });

  test("the sentences never hold the password", () => {
    const pass = "hunter2-very-secret";
    const e = new Error(`bad thing ${pass}`);
    expect(plainError(e, { host: "h:1", user: "u", pass })).not.toContain(pass);
    expect(
      plainError(new Error("WebSocket closed by peer"), { host: "h:1" }),
    ).toBe(
      "The live store at h:1 closed the connection; asking again shortly.",
    );
    const np = Object.assign(new Error("x"), { noPassword: true });
    expect(plainError(np, {})).toBe(
      "This machine has no live store password; run fleetctl livestore join.",
    );
  });
});

describe("live/last.json", () => {
  test("never read half-written: 1000 saves while a reader polls", async () => {
    const home = tmp("ls-last-");
    mkdirSync(join(home, "live"));
    const path = join(home, "live", "last.json");
    writeFileSync(path, JSON.stringify({ n: -1 }));
    // The reader is its own process, polling as fast as it can.
    const reader = spawn(
      process.execPath,
      [
        "-e",
        // A read that fails to open or read (Windows: the file is being renamed over that moment) is tried again and
        // counted apart; only text that was read but does not parse, or goes backwards, is a half-written file.
        `const fs=require("fs");let reads=0,bad=0,retried=0,last=-1;const t0=Date.now();
         while(last<999&&Date.now()-t0<50000){let t;try{t=fs.readFileSync(${JSON.stringify(path)},"utf8")}catch(e){retried++;continue}
         try{const j=JSON.parse(t);reads++;if(j.n<last)bad++;last=j.n}catch(e){bad++}}
         process.stdout.write(JSON.stringify({reads,bad,retried,last}))`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    reader.stdout.on("data", (d) => {
      out += d;
    });
    await sleep(200);
    const big = "x".repeat(200_000);
    // Written in pieces, as a slow writer would: written in place like this, the reader sees half files (608 of
    // 14319 reads on the Mac, 20 Dec). The window's way, a new file then `fleetctl screen live-save` (liveSave),
    // must show it none.
    const inPieces = (p: string, text: string) => {
      const fd = openSync(p, "w");
      for (let i = 0; i < text.length; i += 50_000)
        writeSync(fd, text.slice(i, i + 50_000));
      closeSync(fd);
    };
    for (let n = 0; n < 1000; n++) {
      const t = join(home, liveTmpName());
      inPieces(t, JSON.stringify({ n, big }));
      liveSave(t, home);
    }
    await new Promise((r) => reader.on("close", r));
    const r = JSON.parse(out);
    expect(r.bad).toBe(0);
    expect(r.reads).toBeGreaterThan(100);
    expect(r.last).toBe(999);
    expect(readdirSync(join(home, "live"))).toEqual(["last.json"]);
    expect(readdirSync(home).filter((f) => f.endsWith(".tmp"))).toEqual([]); // no new file left
  }, 60_000);

  test("a rename refused because a reader holds the file (Windows) is tried again, briefly", () => {
    let calls = 0;
    const busy = (code: string, times: number) => () => {
      if (++calls <= times) throw Object.assign(new Error(code), { code });
    };
    renameOver("a", "b", busy("EPERM", 3));
    expect(calls).toBe(4);
    calls = 0;
    renameOver("a", "b", busy("EBUSY", 1));
    expect(calls).toBe(2);
    // another error is not tried again
    calls = 0;
    expect(() => renameOver("a", "b", busy("ENOENT", 5))).toThrow("ENOENT");
    expect(calls).toBe(1);
    // and a file held for good gives up after the limit: each try waits longer than the one before (1, 2, 4 ... 50 ms), so
    // 100 ms hold at most 8 tries, and fewer on a slow machine; the default limit would hold over 40
    calls = 0;
    expect(() => renameOver("a", "b", busy("EACCES", 1e9), 100)).toThrow(
      "EACCES",
    );
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThanOrEqual(10);
  });

  test("fleetctl screen live-save takes only the window's own new file in the fleet home", () => {
    const home = tmp("ls-save-");
    // a first save makes the folder
    writeFileSync(join(home, "live-last.a1.tmp"), "one");
    liveSave(join(home, "live-last.a1.tmp"), home);
    expect(readFileSync(join(home, "live", "last.json"), "utf8")).toBe("one");
    // anything else is refused and left alone
    writeFileSync(join(home, "settings.json"), "{}");
    expect(() => liveSave(join(home, "settings.json"), home)).toThrow();
    mkdirSync(join(home, "x"));
    writeFileSync(join(home, "x", "live-last.b2.tmp"), "two");
    expect(() => liveSave(join(home, "x", "live-last.b2.tmp"), home)).toThrow();
    expect(readFileSync(join(home, "live", "last.json"), "utf8")).toBe("one");
    // a leftover of a save that never finished goes once it is a minute old
    writeFileSync(join(home, "live-last.old.tmp"), "old");
    writeFileSync(join(home, "live-last.c3.tmp"), "three");
    liveSave(join(home, "live-last.c3.tmp"), home, Date.now() + 120_000);
    expect(existsSync(join(home, "live-last.old.tmp"))).toBe(false);
    expect(readFileSync(join(home, "live", "last.json"), "utf8")).toBe("three");
    expect(liveTmpName()).toMatch(/^live-last\.[a-z0-9]+-[a-z0-9]+\.tmp$/);
  });

  // Task P10.SS1.SH1.T231: the window's file calls refuse more than 1 MiB, and the real values are 16 MB: nothing was
  // ever saved, so a restarted window drew blank pages.
  const MIB = 1024 * 1024;
  async function saveLikeTheWindow(home: string, text: string, now?: number) {
    const files = live.savedFiles(text, live.liveTmpName());
    for (const f of files) {
      // herdr.writeTextFile's own limit
      expect(Buffer.byteLength(f.text)).toBeLessThanOrEqual(MIB);
      writeFileSync(join(home, f.name), f.text);
    }
    liveSave(join(home, files.at(-1).name), home, now);
  }
  const readLikeTheWindow = (home: string): Promise<string | null> =>
    live.readSaved(async (name: string) => {
      const p = join(home, "live", name);
      if (!existsSync(p)) return null;
      const text = readFileSync(p, "utf8");
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MIB);
      return text;
    });

  test("values far over 1 MiB are saved in parts and read back exactly", async () => {
    const home = tmp("ls-parts-");
    // Three-byte and surrogate-pair characters, so a cut in the wrong place shows.
    const big = JSON.stringify({ v: "é€😀x".repeat(700_000) });
    await saveLikeTheWindow(home, big);
    expect(await readLikeTheWindow(home)).toBe(big);
    expect(readdirSync(home).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    // A later save replaces it; the parts of saves long gone are removed.
    const next = JSON.stringify({ v: "y".repeat(2_000_000) });
    await saveLikeTheWindow(home, next, Date.now() + 120_000);
    expect(await readLikeTheWindow(home)).toBe(next);
    await saveLikeTheWindow(home, "{}", Date.now() + 240_000);
    expect(await readLikeTheWindow(home)).toBe("{}");
    expect(readdirSync(join(home, "live"))).toEqual(["last.json"]);
  });

  test("a saved copy with a part missing reads as none, never as half", async () => {
    const home = tmp("ls-miss-");
    await saveLikeTheWindow(home, "z".repeat(1_000_000));
    const part = readdirSync(join(home, "live")).find((f) =>
      f.startsWith("part."),
    ) as string;
    rmSync(join(home, "live", part));
    expect(await readLikeTheWindow(home)).toBeNull();
  });

  test("saved at most every 5 s, and the last change is always saved", async () => {
    let t = 0;
    const saves: number[] = [];
    const sleeps: (() => void)[] = [];
    const s = createSaver({
      save: async () => {
        saves.push(t);
      },
      now: () => t,
      sleep: () => new Promise<void>((r) => sleeps.push(r)),
    });
    s.changed(); // first change: at once
    await sleep(0);
    expect(saves).toEqual([0]);
    for (const at of [100, 2000, 4900]) {
      t = at;
      s.changed();
    }
    await sleep(0);
    expect(saves).toEqual([0]); // held
    expect(sleeps.length).toBe(1); // one save kept for later
    t = 5000;
    sleeps[0]?.();
    await sleep(0);
    expect(saves).toEqual([0, 5000]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Against a real nats-server.
const useDocker = process.env.FLEET_LIVESTORE_TEST_DOCKER === "1";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

async function waitFor(f: () => boolean, ms: number): Promise<number> {
  const t0 = performance.now();
  while (!f()) {
    if (performance.now() - t0 > ms) throw new Error(`not within ${ms} ms`);
    await sleep(2);
  }
  return performance.now() - t0;
}

describe.skipIf(!useDocker)("against a temporary nats-server", () => {
  test("every key read in pages, changes arrive with the next poll, a failed poll keeps the values and the next one reads them again; a wrong password says one sentence", async () => {
    const { renderUsersConf } = await import("../src/livestore-users.ts");
    const { connectNats, ensureBucket, kvPut, kvDelete } = await import(
      "../src/livestore-nats.ts"
    );
    const root = join(import.meta.dir, "..", "containers", "live-store");
    const tcp = await freePort();
    const wsp = await freePort();
    const name = `fleet-live-store-window-test-${tcp}`;
    const users = tmp("ls-users-");
    const feedPw = "feed-pw-test-1";
    const windowPw = "window-pw-test-1";
    const hash = (p: string) =>
      Bun.password.hash(p, { algorithm: "bcrypt", cost: 4 });
    writeFileSync(
      join(users, "users.conf"),
      renderUsersConf([
        {
          machine: "testmac",
          feedHash: await hash(feedPw),
          windowHash: await hash(windowPw),
        },
      ]),
    );
    const start = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        name,
        "-p",
        `127.0.0.1:${tcp}:4222`,
        "-p",
        `127.0.0.1:${wsp}:8080`,
        "-v",
        `${join(root, "nats.conf")}:/etc/nats/nats.conf:ro`,
        "-v",
        `${users}:/etc/nats/users:ro`,
        "nats:2.15.4-alpine",
        "--config",
        "/etc/nats/nats.conf",
      ],
      { encoding: "utf8" },
    );
    expect(start.status).toBe(0);
    const clients: { stop(): void }[] = [];
    try {
      // The feed fills three buckets (a fourth, `bugs`, is made later) and the log.
      let feed: Awaited<ReturnType<typeof connectNats>> | undefined;
      for (let i = 0; i < 50 && !feed; i++) {
        try {
          feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
            user: "testmac-feed",
            pass: feedPw,
          });
        } catch {
          await sleep(200);
        }
      }
      if (!feed) throw new Error("the test server did not start");
      const f = feed;
      for (const b of ["fleet", "decisions", "tasks"]) await ensureBucket(f, b);
      const want = new Map<string, string>();
      for (let i = 0; i < 300; i++) {
        const k = `testmac.fc.P1.SS1.SH1.T${i}`;
        const v = JSON.stringify({ id: k, title: `Task ${i} ✓`, n: i });
        await kvPut(f, "tasks", k, v);
        want.set(`tasks/${k}`, v);
      }
      for (let i = 0; i < 40; i++) {
        const k = `testmac.fc.P1.SS1.SH1.T${i}.D1`;
        const v = JSON.stringify({ id: k, held: true });
        await kvPut(f, "decisions", k, v);
        // a key written twice: the window holds the last value only
        await kvPut(f, "decisions", k, JSON.stringify({ id: k, held: false }));
        want.set(`decisions/${k}`, JSON.stringify({ id: k, held: false }));
      }
      await kvPut(f, "fleet", "testmac._.machine", JSON.stringify({ v: 1 }));
      want.set("fleet/testmac._.machine", JSON.stringify({ v: 1 }));

      // The window connects through a socket the test can cut.
      const values = new LiveValues();
      const states: { phase: string; error: string | null }[] = [];
      let sock: Sock | null = null;
      const fileHome = tmp("ls-home-");
      mkdirSync(join(fileHome, "live"));
      const lastPath = join(fileHome, "live", "last.json");
      const client = await startLive({
        readJoin: async () =>
          JSON.stringify({
            machine: "testmac",
            host: "127.0.0.1",
            wsPort: wsp,
          }),
        connect: async (url: string) => {
          sock = await bunSocket(url);
          return sock;
        },
        password: async () => ({ ok: true, value: windowPw }),
        values,
        sleep,
        onState: (s: { phase: string; error: string | null }) => states.push(s),
        saveFile: async (text: string) => {
          const t = join(fileHome, liveTmpName());
          writeFileSync(t, text);
          liveSave(t, fileHome);
        },
        saveEvery: 200,
        everyMs: 60_000,
        downMs: 500,
        pageBatch: 50,
      });
      if (!client) throw new Error("no client");
      clients.push(client);
      const held = () => {
        const m = new Map<string, string>();
        for (const b of ["fleet", "decisions", "tasks"])
          for (const [k, v] of values.entries(b))
            m.set(`${b}/${k}`, JSON.stringify(v));
        return m;
      };
      await waitFor(() => client.state().phase === "live", 10_000);
      // every key read
      expect(held()).toEqual(want);

      // Task P10.SS1.SH1.T231: puts, a delete and a bucket made later arrive with the next poll (a click: pollNow)
      for (let i = 0; i < 20; i++) {
        const k = `testmac.fc.P2.T${i}`;
        await kvPut(f, "tasks", k, JSON.stringify({ i }));
        want.set(`tasks/${k}`, JSON.stringify({ i }));
      }
      await kvDelete(f, "tasks", "testmac.fc.P2.T0");
      want.delete("tasks/testmac.fc.P2.T0");
      await ensureBucket(f, "bugs");
      await kvPut(f, "bugs", "testmac.fc.B1", JSON.stringify({ id: "B1" }));
      const polled = client.state().reads;
      client.pollNow();
      await waitFor(() => client.state().reads === polled + 1, 5000);
      expect(held()).toEqual(want);
      expect(values.has("bugs", "testmac.fc.B1")).toBe(true);

      // last.json holds the values
      await waitFor(() => {
        try {
          return (
            JSON.parse(readFileSync(lastPath, "utf8")).buckets.bugs?.[
              "testmac.fc.B1"
            ] !== undefined
          );
        } catch {
          return false;
        }
      }, 3000);

      // a key changes and one goes between polls: the next poll brings both
      const reads = client.state().reads;
      void sock;
      await kvPut(
        f,
        "tasks",
        "testmac.fc.P1.SS1.SH1.T5",
        JSON.stringify({ changed: true }),
      );
      want.set(
        "tasks/testmac.fc.P1.SS1.SH1.T5",
        JSON.stringify({ changed: true }),
      );
      await kvDelete(f, "tasks", "testmac.fc.P1.SS1.SH1.T6");
      want.delete("tasks/testmac.fc.P1.SS1.SH1.T6");
      client.pollNow();
      await waitFor(
        () =>
          client.state().phase === "live" && client.state().reads === reads + 1,
        5000,
      );
      const after = held();
      expect(after).toEqual(want);

      // the store goes away: the next poll fails and every value stays; it comes back: read again within seconds
      spawnSync("docker", ["stop", "-t", "1", name]);
      client.pollNow();
      await waitFor(() => client.state().phase === "down", 15_000);
      expect(held()).toEqual(want);
      expect(client.state().error).toContain("127.0.0.1");
      spawnSync("docker", ["start", name]);
      await waitFor(() => client.state().reads === reads + 2, 20_000);
      expect(held()).toEqual(want);
      const downs = states.filter((s) => s.phase === "down");
      for (const s of downs) expect(String(s.error)).not.toContain(windowPw);

      // a wrong password: one plain sentence, never the password
      const bad = "wrong-pw-xyz-987";
      const badStates: { phase: string; error: string | null }[] = [];
      const wrong = await startLive({
        readJoin: async () =>
          JSON.stringify({
            machine: "testmac",
            host: "127.0.0.1",
            wsPort: wsp,
          }),
        connect: bunSocket,
        password: async () => ({ ok: true, value: bad }),
        values: new LiveValues(),
        sleep,
        onState: (s: { phase: string; error: string | null }) =>
          badStates.push(s),
      });
      if (wrong) clients.push(wrong);
      await waitFor(() => badStates.some((s) => s.phase === "down"), 5000);
      const sentence = badStates.find((s) => s.phase === "down")?.error;
      expect(sentence).toBe(
        "The live store at 127.0.0.1:" +
          wsp +
          " refused this window's sign-in (testmac-window); run fleetctl livestore join again.",
      );
      expect(sentence).not.toContain(bad);
      f.close();
    } finally {
      for (const c of clients) c.stop();
      spawnSync("docker", ["rm", "-f", name]);
    }
  }, 120_000);
});

// Task P27.SS1.SH2.T2: a store with a backup.
describe("the store in charge is another machine's", () => {
  const JOIN = JSON.stringify({ machine: "pc", host: "mac", wsPort: 1 });
  const charge = (host: string, term: number) =>
    JSON.stringify({ holder: host, term, host, wsPort: 2 });

  test("the address and the term come from charge.json; without one, or a damaged one, the join's own", () => {
    expect(joinNow(JOIN, charge("rog", 2))).toEqual({
      ...{ machine: "pc", host: "rog", wsPort: 2, term: 2 },
    });
    for (const none of [null, "", '{"host":"ro', charge("rog", 0)])
      expect(joinNow(JOIN, none)).toEqual(parseJoin(JOIN));
    expect(joinNow(null, charge("rog", 2))).toBeNull();
  });

  /** A server that lets nobody in (standby), or answers with the term its store has. */
  const server = (term: number | null) => () => {
    const enc = new TextEncoder();
    const out = [enc.encode('INFO {"headers":true}\r\n')];
    let wake: (() => void) | undefined;
    let over = false;
    const say = (t: string) => {
      out.push(enc.encode(t));
      wake?.();
    };
    return {
      read: async () => {
        while (out.length === 0 && !over)
          await new Promise<void>((r) => {
            wake = r;
          });
        return out.shift() ?? null;
      },
      write: async (t: string) => {
        if (t.startsWith("CONNECT") && term === null)
          return say("-ERR 'Authorization Violation'\r\n");
        if (t === "PING\r\n") return say("PONG\r\n");
        const m = /^PUB (\S+STREAM\.MSG\.GET\.KV_charge) (\S+) /.exec(t);
        if (m === null) return;
        const d = JSON.stringify({
          message: { data: btoa(JSON.stringify({ term })) },
        });
        say(`MSG ${m[2]} 1 ${d.length}\r\n${d}\r\n`);
      },
      close: () => {
        over = true;
        wake?.();
      },
    };
  };
  const client = (terms: Record<string, number | null>, now: () => string) => {
    const asked: string[] = [];
    const states: { phase: string; error: string | null }[] = [];
    const c = createLiveClient({
      join: joinNow(JOIN, now()),
      values: new LiveValues(),
      connect: async (url: string) => {
        asked.push(url);
        return server(terms[url] ?? null)();
      },
      password: async () => ({ ok: true, value: "pw" }),
      sleep: (ms: number) => Bun.sleep(Math.min(ms, 20)),
      rejoin: async () => joinNow(JOIN, now()),
      onState: (s: { phase: string; error: string | null }) => states.push(s),
    });
    return { c, asked, states };
  };

  test("a store that went to standby is no wrong password: the window goes to the other one, and stays up", async () => {
    let now = charge("mac", 1);
    const { c, asked, states } = client({ "ws://rog:2": 2 }, () => now);
    now = charge("rog", 2);
    expect((await c.pollOne([])).ok).toBe(false);
    expect(states.some((s) => s.phase === "down")).toBe(false);
    expect(states.map((s) => s.error).join()).not.toContain("join again");
    expect((await c.pollOne([])).ok).toBe(true);
    expect(asked).toEqual(["ws://mac:2", "ws://rog:2"]);
    expect(await c.follow()).toBe(false); // it is there already
    c.stop();
  });

  test("a store of an older term is not read", async () => {
    const { c } = client({ "ws://mac:2": 1 }, () => charge("mac", 3));
    const r = await c.pollOne([]);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not in charge any more");
    c.stop();
  });
});
