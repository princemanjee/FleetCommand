// Task P30.SS1.SH1.T44: how much memory and processor the watcher takes on a real machine's data, measured on a copy.
//
//   bun dev/t44-watcher-load.ts copy <folder>
//   bun dev/t44-watcher-load.ts run <folder> [--src <checkout>] [--minutes 5] [--out <file>] [--profile]
//
// Mac only. `copy` clones (APFS, no extra disk) this Mac's fleet home, each registered project's `.git` and `.fleet` with
// its isolated copies, and the agents' transcripts into <folder>. It leaves out every secret: the secret lists, the
// keychain files, the live store's and the delta sync's join files, and any `.env`.
//
// `run` starts the watcher of a checkout on that copy, inside a macOS sandbox that may write only below <folder>, reach
// only this machine's own stand-ins (a NATS of its own in Docker, a stand-in herdr-core that plays back the terminals
// of the copy's last snapshot) and signal only what it started. So it can never touch the real fleet home, the live
// store, the real core or a remote. It prints the watcher's memory and processor share; --profile also writes a CPU
// profile below <folder>/prof.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getFleetHome, listSpacedocks } from "../src/fleet-home.ts";

const NATS_IMAGE = "nats:2.15.4-alpine";
const [cmd, folder, ...rest] = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = rest.indexOf(`--${name}`);
  return i < 0 ? undefined : rest[i + 1];
};
if (
  process.platform !== "darwin" ||
  folder === undefined ||
  (cmd !== "copy" && cmd !== "run")
) {
  console.error(
    "usage (Mac only): bun dev/t44-watcher-load.ts copy <folder> | run <folder> [--src <checkout>] [--minutes 5] [--out <file>] [--profile]",
  );
  process.exit(2);
}

/** `cp -Rc`: a clone, so it takes no disk until something changes. */
function clone(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(dirname(to), { recursive: true });
  const r = spawnSync("cp", ["-Rc", from, to], { encoding: "utf8" });
  if (r.status !== 0)
    console.error(`cp ${from}: ${r.stderr.split("\n").slice(0, 3).join("; ")}`);
}

const LEFT_OUT =
  /^(secrets.*|.*keychain-db.*|live-store|delta|docker-restore|.*\.bak.*|insignia|starfleet-ca-bundle\.pem|mac-services\.json|services|\..*)$/;

function makeCopy(to: string): void {
  if (existsSync(to)) throw new Error(`${to} is already there`);
  mkdirSync(to, { recursive: true });
  const base = realpathSync(to);
  const home = homedir();
  const fleetHome = getFleetHome();
  const swaps: [string, string][] = [];
  for (const s of listSpacedocks({ fleetHome })) {
    if (!existsSync(join(s.path, ".git"))) continue;
    const dest = join(base, "repos", s.path.split("/").pop() as string);
    swaps.push([s.path, dest]);
    mkdirSync(dest, { recursive: true });
    for (const n of readdirSync(s.path))
      if (n === ".git" || n === ".fleet" || n.startsWith(".fleet-"))
        clone(join(s.path, n), join(dest, n));
    // Each isolated copy's git files name their folder in full: they must name the copy, never the real one.
    const trees = join(dest, ".git", "worktrees");
    for (const w of existsSync(trees) ? readdirSync(trees) : []) {
      const file = join(trees, w, "gitdir");
      const at = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
      const inside = at.toLowerCase().startsWith(`${s.path.toLowerCase()}/`);
      const now = join(dest, at.slice(s.path.length + 1));
      if (!inside || !existsSync(now)) {
        rmSync(join(trees, w), { recursive: true, force: true });
        continue;
      }
      writeFileSync(file, `${now}\n`);
      writeFileSync(now, `gitdir: ${join(trees, w)}\n`);
    }
    spawnSync("git", ["-C", dest, "checkout", "-f", "HEAD", "--", "."]);
    console.log(`copied ${s.name}`);
  }
  for (const n of readdirSync(fleetHome))
    if (!LEFT_OUT.test(n)) clone(join(fleetHome, n), join(base, "fleet", n));
  for (const n of ["watch.pid", "wake"])
    rmSync(join(base, "fleet", "watcher", n), { recursive: true, force: true });
  const root = dirname(swaps[0]?.[0] ?? home);
  swaps.push([root, join(base, "repos")]);
  for (const n of [
    "spacedocks.json",
    "settings.json",
    "strays.json",
    "watcher/position.json",
  ]) {
    const file = join(base, "fleet", n);
    if (!existsSync(file)) continue;
    let text = readFileSync(file, "utf8");
    for (const [a, b] of swaps) text = text.replaceAll(a, b);
    writeFileSync(file, text);
  }
  for (const n of [
    ".claude/projects",
    ".codex/sessions",
    ".gemini/antigravity-cli/brain",
    ".gemini/tmp",
  ])
    clone(join(home, n), join(base, "home", n));
  spawnSync("find", [
    base,
    "-name",
    ".env*",
    "-not",
    "-path",
    "*/node_modules/*",
    "-type",
    "f",
    "-delete",
  ]);
  mkdirSync(join(base, "tmp"), { recursive: true });
  console.log(`copy ready: ${base}`);
}

/** The terminals of the copy's last snapshot, and a change every 5 s, as a stand-in for herdr-core on its own socket. */
function standInCore(base: string, socket: string): () => void {
  let terminals: Record<string, unknown>[] = [];
  const events = join(base, "fleet", "watcher", "core-events.jsonl");
  const lines = existsSync(events)
    ? readFileSync(events, "utf8").split("\n")
    : [];
  for (let i = lines.length - 1; i >= 0 && terminals.length === 0; i--)
    if (lines[i]?.includes('"type":"snapshot"'))
      terminals = JSON.parse(lines[i] as string).item.terminals;
  // Kept beside the copy, so a run after the events file was cut still has them.
  const kept = join(base, "terminals.json");
  if (terminals.length > 0) writeFileSync(kept, JSON.stringify(terminals));
  else if (existsSync(kept)) terminals = JSON.parse(readFileSync(kept, "utf8"));
  console.log(`stand-in core: ${terminals.length} terminals`);
  const screen = Array.from(
    { length: 200 },
    (_, i) => `line ${i} of a stand-in screen`,
  ).join("\n");
  let seq = 1;
  rmSync(socket, { force: true });
  const server = createServer((c) => {
    let buf = "";
    let timer: ReturnType<typeof setInterval> | undefined;
    const say = (v: object) => {
      if (!c.destroyed)
        c.write(`${JSON.stringify({ jsonrpc: "2.0", ...v })}\n`);
    };
    c.on("error", () => {});
    c.on("close", () => clearInterval(timer));
    c.on("data", (d) => {
      buf += d.toString("utf8");
      for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
        const m = JSON.parse(buf.slice(0, nl)) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        buf = buf.slice(nl + 1);
        const labels = (m.params?.labels ?? {}) as Record<string, string>;
        const list = terminals.filter((t) =>
          Object.entries(labels).every(
            ([k, v]) => (t.labels as Record<string, string>)?.[k] === v,
          ),
        );
        if (m.method === "hello")
          say({
            id: m.id,
            result: { generation: Number(m.params?.generation) },
          });
        else if (m.method === "terminal.list")
          say({ id: m.id, result: { terminals: list } });
        else if (m.method === "terminal.read")
          say({ id: m.id, result: { text: screen, rows: 50, cols: 200 } });
        else if (m.method === "machine.list")
          say({ id: m.id, result: { machines: [] } });
        else if (m.method === "events.subscribe") {
          say({ id: m.id, result: { seq, terminals } });
          timer = setInterval(() => {
            const t = terminals[seq % terminals.length];
            say({ method: "heartbeat", params: {} });
            if (t !== undefined)
              say({
                method: "event",
                params: {
                  seq: ++seq,
                  terminal: t.address,
                  type: "status",
                  data: { status: t.status, reported: true, records: {} },
                },
              });
          }, 5_000);
        } else
          say({
            id: m.id,
            error: { code: -32601, message: `stand-in: no ${m.method}` },
          });
      }
    });
  });
  server.listen(socket);
  return () => server.close();
}

function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => res(port));
    });
  });
}

function sandbox(base: string, port: number): string {
  const q = JSON.stringify;
  return `(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath ${q(base)}) (subpath "/dev"))
(deny file-read* (subpath ${q(getFleetHome())}) (subpath ${q(join(homedir(), "Library", "Keychains"))}) (literal ${q(join(homedir(), ".claude", ".credentials.json"))}))
(deny network*)
(allow network-outbound (remote ip "localhost:${port}") (remote unix-socket (subpath ${q(base)})))
(deny signal)
(allow signal (target same-sandbox))
(deny process-exec (literal "/usr/bin/security") (literal "/bin/launchctl") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/codesign"))
`;
}

/** Tries, inside the sandbox, what must not work; throws when any of it does. Nothing is started on the copy before. */
function proveSandbox(base: string, rules: string): void {
  const outside = join(dirname(base), `t44-outside-${process.pid}`);
  const real = getFleetHome();
  const tries: [string, string[], boolean][] = [
    ["write in the copy", ["/usr/bin/touch", join(base, "tmp", "ok")], true],
    ["write outside the copy", ["/usr/bin/touch", outside], false],
    ["read the real fleet home", ["/bin/ls", real], false],
    [
      "reach the live store",
      ["/usr/bin/nc", "-z", "-G", "2", "127.0.0.1", "4222"],
      false,
    ],
    [
      "reach the network",
      ["/usr/bin/nc", "-z", "-G", "2", "1.1.1.1", "443"],
      false,
    ],
    ["signal another process", ["/bin/kill", "-0", String(process.pid)], false],
    ["read the keychain", ["/usr/bin/security", "list-keychains"], false],
  ];
  for (const [what, argv, want] of tries) {
    const r = spawnSync("sandbox-exec", ["-f", rules, ...argv]);
    if ((r.status === 0) !== want)
      throw new Error(`the sandbox does not hold: "${what}" gave ${r.status}`);
  }
  rmSync(outside, { force: true });
  console.log(`sandbox holds: ${tries.length} tries as they should be`);
}

interface Row {
  s: number;
  rssMb: number;
  cpuS: number;
}

/** [resident MB, processor seconds] of a process, from ps. */
function usage(pid: number): [number, number] | undefined {
  const r = spawnSync("ps", ["-o", "rss=,time=", "-p", String(pid)], {
    encoding: "utf8",
  });
  const m = /(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)/.exec(r.stdout);
  if (m === null) return undefined;
  return [
    Number(m[1]) / 1024,
    Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]),
  ];
}

async function run(at: string): Promise<void> {
  const base = realpathSync(at);
  const src = resolve(opt("src") ?? join(import.meta.dir, ".."));
  const minutes = Number(opt("minutes") ?? 5);
  const profile = rest.includes("--profile");
  const port = await freePort();
  // The store's data is kept in a volume per copy, so a second run finds what the first put, as on the real machine.
  const volume = `fc-t44-${Bun.hash(base).toString(36)}`;
  const name = `${volume}-${process.pid}`;
  const started = spawnSync(
    "docker",
    [
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "-p",
      `127.0.0.1:${port}:4222`,
      "-v",
      `${volume}:/data`,
      NATS_IMAGE,
      "-js",
      "-sd",
      "/data",
    ],
    { encoding: "utf8" },
  );
  if (started.status !== 0) throw new Error(`docker: ${started.stderr}`);
  const socket = join(base, "core.sock");
  const closeCore = standInCore(base, socket);
  const rules = join(base, "sandbox.sb");
  writeFileSync(rules, sandbox(base, port));
  proveSandbox(base, rules);
  const log = opt("out") ?? join(base, `run-${Date.now()}.log`);
  writeFileSync(log, "");
  const child = spawn(
    "sandbox-exec",
    [
      "-f",
      rules,
      process.execPath,
      ...(profile ? ["--cpu-prof", "--cpu-prof-dir", join(base, "prof")] : []),
      join(import.meta.dir, "t44-watch-entry.ts"),
      src,
      String(port),
    ],
    {
      cwd: base,
      env: {
        PATH: process.env.PATH,
        LANG: process.env.LANG,
        USER: process.env.USER,
        HOME: join(base, "home"),
        TMPDIR: join(base, "tmp"),
        FLEET_HOME: join(base, "fleet"),
        HC_SOCKET: socket,
        FLEETCTL_NO_ICON: "1",
        FLEETCTL_NO_ALERTS: "1",
        FLEETCTL_NO_ROSTER_SYNC: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.on("data", (d) => appendFileSync(log, d));
  child.stderr.on("data", (d) => appendFileSync(log, d));
  const pid = child.pid as number; // sandbox-exec becomes the program it starts
  let gone = false;
  child.once("exit", () => {
    gone = true;
  });
  const rows: Row[] = [];
  const t0 = Date.now();
  while (Date.now() - t0 < minutes * 60_000 && !gone) {
    await new Promise((r) => setTimeout(r, 500));
    const u = usage(pid);
    if (u !== undefined)
      rows.push({ s: (Date.now() - t0) / 1000, rssMb: u[0], cpuS: u[1] });
  }
  const early = gone ? (child.exitCode ?? child.signalCode) : null;
  if (early === null) {
    const ended = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    await ended;
    clearTimeout(timer);
  }
  closeCore();
  spawnSync("docker", ["rm", "-f", name]);
  writeFileSync(`${log}.rows.json`, JSON.stringify(rows));
  const last = rows.at(-1);
  if (last === undefined) throw new Error(`no sample; see ${log}`);
  const share = (from: number, to: number): string => {
    const a = rows.find((r) => r.s >= from);
    const b = rows.filter((r) => r.s <= to).at(-1);
    if (a === undefined || b === undefined || b.s - a.s < 5) return "-";
    return `${((100 * (b.cpuS - a.cpuS)) / (b.s - a.s)).toFixed(1)} %`;
  };
  const top = (part: Row[]) =>
    Math.round(Math.max(...part.map((r) => r.rssMb)));
  console.log(`source ${src}`);
  if (early !== null) console.log(`the watcher ended early (exit ${early})`);
  for (let m = 0; m < Math.ceil(last.s / 60); m++) {
    const part = rows.filter((r) => r.s >= m * 60 && r.s < (m + 1) * 60);
    if (part.length > 0)
      console.log(
        `minute ${m + 1}: peak ${top(part)} MB, processor ${share(m * 60, (m + 1) * 60)} of a core`,
      );
  }
  console.log(
    `whole run (${Math.round(last.s)} s): peak ${top(rows)} MB, ${last.cpuS.toFixed(1)} s of processor`,
  );
  console.log(`after the first minute: ${share(60, last.s)} of a core`);
  console.log(`log: ${log}`);
}

if (cmd === "copy") makeCopy(resolve(folder));
else await run(resolve(folder));
process.exit(0);
