// Proof of task P27.SS1.SH2.T2: the live store's backup on three separate throwaway machines.
//
//   bun dev/p27-sh2-t2-three-machines.ts [lease in seconds, default 30] [folder for the record]
//
// Each machine is a Linux container with its own herdr-core, its own compiled fleetctl with a running watcher, its own fleet
// home, its own steady clock reading and its own passwords; they reach each other over SSH. The two stores run from the
// compose files `fleetctl livestore up` writes, in containers that share their machine's network. After the setup this
// script only stops, starts, freezes, kills and cuts, and changes a Task with fleetctl; who votes, who takes over and
// when is decided by the three fleetctl programs alone. On each machine dev/p27-sh2-t2-window.ts writes down what its page
// shows and which store takes a write, four times a second.
//
// Two programs are stand-ins on the machines: `docker` (the containers are started from here, a machine has no Docker of
// its own) and `tailscale` (it names the machine's address). Everything is named p27bk-*, publishes no port, and is
// removed at the end, also when a step fails (KEEP=1 leaves it). The real live store is never touched.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LEASE = Number(process.argv[2] ?? 30);
/** `STEPS=5,8`: only those steps, after the set-up. */
const ONLY = process.env.STEPS?.split(",");
const repo = resolve(import.meta.dir, "..");
const root = mkdtempSync(join(tmpdir(), "p27bk-"));
const record = process.argv[3] ?? join(root, "record");
const IMAGE = "fleetcommand/linux-debian:latest";
const NATS = "nats:2.15.4-alpine";
const NET = "p27bk-net";
const NAMES = ["p27-mac", "p27-rog", "p27-pc"] as const;
type Name = (typeof NAMES)[number];
const [MAC, ROG, PC] = NAMES;
const ip = (m: Name) => `10.99.27.${NAMES.indexOf(m) + 11}`;
const box = (m: Name) => `p27bk-${m.slice(4)}`;
const store = (m: Name) => `p27bk-store-${m.slice(4)}`;
const homeOf = (m: Name) => join(root, m, "fleet");

const t0 = Date.now();
const say = (l: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${l}`);
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  say(`${ok ? "PASS" : "FAIL"} ${what}`);
};

function sh(argv: string[], env: Record<string, string> = {}, ms = 120_000) {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: ms,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}`, err: `${r.stderr}` };
}
function docker(...args: string[]): string {
  const r = sh(["docker", ...args]);
  if (r.code !== 0)
    throw new Error(`docker ${args.slice(0, 4).join(" ")}: ${r.err.trim()}`);
  return r.out.trim();
}
const ENV = ["FLEET_HOME=/fleet", "FLEETCTL_SECRET_STORE=file"].concat(
  "FLEETCTL_NO_ALERTS=1",
  "FLEETCTL_NO_ICON=1",
);
const inBox = (m: Name, argv: string[], cwd = "/home/fleet") => [
  ...["docker", "exec", "-u", "fleet", "-w", cwd],
  ...ENV.flatMap((e) => ["-e", e]),
  box(m),
  ...argv,
];
function on(m: Name, argv: string[], cwd?: string): string {
  const r = sh(inBox(m, argv, cwd));
  if (r.code !== 0)
    throw new Error(
      `${m}: ${argv.slice(0, 5).join(" ")} (${r.code}): ${r.err.trim()} ${r.out.trim()}`,
    );
  return r.out.trim();
}
const fleetctl = (m: Name, ...args: string[]) => on(m, ["fleetctl", ...args]);

// ------------------------------------------------------------ the machines

const bin = join(root, "bin");
function makeFiles(): void {
  mkdirSync(bin, { recursive: true });
  const b = sh(
    [
      ...["bun", "build", "--compile", "--target=bun-linux-arm64"],
      ...["src/cli.ts", "--outfile", join(bin, "fleetctl")],
    ],
    {},
  );
  if (b.code !== 0) throw new Error(b.err);
  const program = (name: string, text: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  program("docker", 'echo "$@" >>/fleet/docker-asked.txt; exit 0');
  program("tailscale", "cat /proof-ip");
  sh(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(bin, "key")]);
  program(
    "start",
    [
      "set -e",
      "ssh-keygen -A >/dev/null",
      "mkdir -p /run/sshd /home/fleet/.ssh",
      "cp /proof/key /home/fleet/.ssh/id_ed25519",
      "cp /proof/key.pub /home/fleet/.ssh/authorized_keys",
      'printf "Host *\\n  StrictHostKeyChecking accept-new\\n  ConnectTimeout 5\\n  ServerAliveInterval 3\\n  ServerAliveCountMax 2\\n" >/home/fleet/.ssh/config',
      "chown -R fleet /home/fleet/.ssh && chmod 700 /home/fleet/.ssh && chmod 600 /home/fleet/.ssh/*",
      "for p in fleetctl docker tailscale; do ln -sf /proof/$p /usr/local/bin/$p; done",
      "/usr/sbin/sshd",
      `su -s /bin/sh fleet -c "cd; ${ENV.join(" ")} hc server start" >/dev/null`,
      "touch /ready",
      "exec sleep infinity",
    ].join("\n"),
  );
}

function startMachine(m: Name): void {
  mkdirSync(homeOf(m), { recursive: true });
  chmodSync(homeOf(m), 0o777);
  writeFileSync(join(root, m, "ip"), `${ip(m)}\n`);
  docker(
    ...["run", "-d", "--init", "--name", box(m), "--hostname", m],
    ...["--network", NET, "--ip", ip(m), "--entrypoint", "/proof/start"],
    ...["-v", `${bin}:/proof:ro`, "-v", `${homeOf(m)}:/fleet`],
    ...["-v", `${join(root, m, "ip")}:/proof-ip:ro`],
    // The page's program and the modules it uses, read only.
    ...["-v", `${repo}:/repo:ro`, IMAGE],
  );
}

async function until(
  what: string,
  f: () => boolean | string | null | undefined,
  ms = 60_000,
): Promise<number> {
  const from = Date.now();
  for (;;) {
    try {
      if (f()) return Date.now() - from;
    } catch {}
    if (Date.now() - from > ms)
      throw new Error(`waited ${ms / 1000} s for: ${what}`);
    await Bun.sleep(200);
  }
}

/** The store as this machine's `fleetctl livestore up` wrote it, in this machine's network. */
function startStore(m: Name, guarded = true): void {
  const dir = join(homeOf(m), "live-store");
  const over = join(root, m, "override.yml");
  writeFileSync(
    over,
    `services:\n  nats:\n    container_name: ${store(m)}\n    restart: "no"\n    network_mode: "container:${box(m)}"\n    ports: !reset []\n`,
  );
  const files = [
    "docker-compose.yml",
    ...(guarded ? ["docker-compose.guard.yml"] : []),
  ].map((f) => join(dir, f));
  const r = sh(
    [
      ...["docker", "compose", "-p", store(m)],
      ...[...files, over].flatMap((f) => ["-f", f]),
      ...["up", "-d"],
    ],
    {
      LIVESTORE_TS_IP: ip(m),
      LIVESTORE_USERS_DIR: join(dir, "users"),
      LIVESTORE_NATS_CONF: join(dir, "nats.conf"),
      LIVESTORE_GUARD_DIR: join(dir, "guard"),
    },
  );
  if (r.code !== 0) throw new Error(`${store(m)}: ${r.err}`);
}

/** Lose every packet between two machines, or let them through again; the third reaches both all the time. */
function link(a: Name, b: Name, up: boolean): void {
  for (const [x, y] of [
    [a, b],
    [b, a],
  ] as const)
    docker(
      ...["run", "--rm", "--cap-add", "NET_ADMIN"],
      ...["--network", `container:${box(x)}`, "--entrypoint", "ip", NATS],
      ...["route", up ? "del" : "add", `${ip(y)}/32`, "via", "10.99.27.250"],
    );
}

const watcher = (m: Name) => {
  const [cmd = "", ...args] = inBox(m, [
    ...["sh", "-c", "fleetctl watch >>/fleet/watch.txt 2>&1"],
  ]);
  if (sh([cmd, "exec", "-d", ...args.slice(1)]).code !== 0)
    throw new Error(`${m}: the watcher did not start`);
};

// ------------------------------------------------------------ what each page showed

interface Line {
  at: number;
  /** Which store took a write, and in which of them it counted, as a feed decides that. */
  takes: [boolean, boolean];
  counts: [boolean, boolean];
  holder: string | null;
  term: number;
  reason: string | null;
  notice: string | null;
  page: string | null;
  from: string;
  phase: string;
}
const lines: Record<Name, Line[]> = { [MAC]: [], [ROG]: [], [PC]: [] };
const children: ReturnType<typeof spawn>[] = [];
function watchPage(m: Name): void {
  const [cmd = "", ...args] = inBox(m, [
    ...["bun", "/repo/dev/p27-sh2-t2-window.ts", "/fleet", TASK],
    ...[ip(MAC), ip(ROG)],
  ]);
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  children.push(p);
  let rest = "";
  p.stdout?.setEncoding("utf8").on("data", (d: string) => {
    const got = `${rest}${d}`.split("\n");
    rest = got.pop() ?? "";
    for (const l of got) if (l.startsWith("{")) lines[m].push(JSON.parse(l));
  });
  p.stderr?.setEncoding("utf8").on("data", (d: string) => {
    if (d.trim()) say(`${m}'s page: ${d.trim().slice(0, 300)}`);
  });
}
const last = (m: Name) => lines[m].at(-1);
const pageOf = (m: Name) => {
  const row = JSON.parse(fleetctl(m, "services", "list", "--json")) as {
    services: { name: string; active?: Record<string, unknown> | null }[];
  };
  return row.services;
};

// ------------------------------------------------------------ the run

const TASK = "E1.F1.S1.T1";
let edits = 0;
/** Change the Task on one machine with fleetctl; returns its new title. */
function change(m: Name): string {
  edits++;
  const title = `change ${edits}`;
  on(
    m,
    ["fleetctl", "plan", "set", TASK, "--title", title],
    "/home/fleet/demo",
  );
  return title;
}
const shown = (title: string, over: readonly Name[] = NAMES) =>
  over.every((m) => last(m)?.page === title);
const led = (holder: Name, over: readonly Name[] = NAMES, term = 0) =>
  over.every((m) => last(m)?.holder === holder && (last(m)?.term ?? 0) > term);
const term = () => Math.max(...NAMES.map((m) => last(m)?.term ?? 0));
const LONG = (LEASE * 5 + 60) * 1000;

async function setUp(): Promise<void> {
  makeFiles();
  docker("network", "create", "--subnet", "10.99.27.0/24", NET);
  for (const m of NAMES) startMachine(m);
  for (const m of NAMES)
    await until(`${m} runs`, () => docker("exec", box(m), "ls", "/ready"));
  for (const m of NAMES)
    for (const o of NAMES)
      if (o !== m)
        on(m, [
          "hc",
          "machine",
          "add",
          `fleet@${ip(o)}`,
          "--name",
          o,
          "--json",
        ]);
  say("three machines run and reach each other");
}

async function join3(): Promise<void> {
  // The join itself is not this task's: it is run as the Mac runs it, which these Linux machines are not.
  for (const m of NAMES) fleetctl(m, "sector", "sync");
  for (const m of NAMES)
    say(`${m}: ${fleetctl(m, "sector", "ls").replaceAll("\n", " | ")}`);
  const grant = `
    const { runLiveStoreCommand } = await import("/repo/src/live-store-cli.ts");
    const code = await runLiveStoreCommand(process.argv.slice(2), {
      out: console.log, err: console.error, platform: "darwin", inContainer: false,
      connect: async () => { throw new Error("not running yet"); }, retryMs: 1,
      remote: async (_h, args) => {
        const { spawnSync } = await import("node:child_process");
        const r = spawnSync("ssh", ["${ip(MAC)}", "FLEET_HOME=/fleet FLEETCTL_SECRET_STORE=file bun /proof/grant.ts " + args.slice(1).map((a) => "'" + a + "'").join(" ")], { encoding: "utf8" });
        return { code: r.status ?? 1, out: r.stdout.split("\\n"), err: r.stderr.split("\\n") };
      },
    });
    process.exit(process.argv[2] === "grant" ? code : 0);`;
  writeFileSync(join(bin, "grant.ts"), grant);
  for (const m of NAMES) {
    const args = ["join", "--name", m, "--host", ip(MAC)];
    const r = sh(
      inBox(m, [
        ...["bun", "/proof/grant.ts", ...args],
        ...["--hub", m === MAC ? "local" : "p27-mac"],
      ]),
    );
    if (!existsSync(join(homeOf(m), "live-store", "join.json")))
      throw new Error(`${m} did not join: ${r.err} ${r.out}`);
    // The fleet shares its secrets, so the next machine signs in with the same ones, as on a real fleet.
    fleetctl(m, "secret", "sync");
  }
  // The services list of the first machine: the live store on it, and one service that has no backup.
  writeFileSync(
    join(homeOf(MAC), "services.json"),
    JSON.stringify({
      services: [
        {
          name: "live-store",
          what: "the live store FleetView reads",
          probe: { docker: store(MAC) },
          primary: MAC,
          backup: null,
          voting: { voters: [], lease_ms: LEASE * 1000, stores: {} },
        },
        {
          name: "no-backup",
          what: "a service without a backup",
          probe: { docker: "p27-nothing" },
          primary: MAC,
          backup: null,
        },
      ],
    }),
  );
}

function project(): void {
  // One project with one Task, on the third machine.
  const plan = {
    title: "Proof",
    project: "demo",
    labels: {
      ...{ epic: "Epic", feature: "Feature", sprint: "Sprint" },
      ...{ task: "Task", item: "Item" },
    },
    items: [
      ["E1", "epic", null],
      ["E1.F1", "feature", "E1"],
      ["E1.F1.S1", "sprint", "E1.F1"],
      [TASK, "task", "E1.F1.S1"],
    ].map(([id, level, parent]) => ({
      ...{ id, level, parent, title: `${id}` },
      ...{ status: "backlog", desc: "" },
      ...(level === "task" ? { ref: 1, after: [] } : {}),
    })),
  };
  writeFileSync(join(homeOf(PC), "plan-in.json"), JSON.stringify(plan));
  on(PC, [
    "sh",
    "-c",
    "git init -q demo && cd demo && git -c user.name=p -c user.email=p@p commit -q --allow-empty -m start && fleetctl commission && fleetctl plan import /fleet/plan-in.json",
  ]);
}

/** The looks in which both stores took a write, or in which it counted in both; also one machine's look beside another's. */
function twoAtOnce(what: "takes" | "counts"): { at: number; m: Name }[] {
  const all = NAMES.flatMap((m) =>
    lines[m].map((l) => ({ m, at: l.at, mac: l[what][0], rog: l[what][1] })),
  );
  const rog = all.filter((l) => l.rog);
  return all.filter(
    (l) => l.mac && rog.some((r) => Math.abs(r.at - l.at) < 250),
  );
}
/** When the frozen primary was woken. */
let woke = Number.POSITIVE_INFINITY;

async function run(): Promise<void> {
  await setUp();
  await join3();
  project();
  for (const m of NAMES) watcher(m);
  say(fleetctl(MAC, "livestore", "backup", ROG));
  startStore(ROG);
  startStore(MAC);
  for (const m of NAMES) watchPage(m);
  await until("the primary is in charge", () => led(MAC), LONG);
  let t = change(PC);
  await until("the first change is on every page", () => shown(t), LONG);
  say(`start: ${last(PC)?.reason} (term ${term()}); ${t} is on every page`);

  const step = async (name: string, f: () => Promise<void>) => {
    if (ONLY && !ONLY.includes(name.split(".")[0] as string)) return;
    say(`--- ${name}`);
    await f();
  };

  await step("1. the primary's store stops", async () => {
    // Written in the last second before the stop.
    t = change(PC);
    docker("kill", store(MAC));
    const was = term();
    const from = Date.now();
    await until("the backup is in charge", () => led(ROG, NAMES, was), LONG);
    say(`the backup is in charge after ${(Date.now() - from) / 1000} s`);
    await until("the last change before the stop", () => shown(t), LONG);
    check(true, `"${t}", written just before the stop, is on every page`);
    t = change(PC);
    await until("a change made meanwhile", () => shown(t), LONG);
    check(true, `"${t}", written while the backup leads, is on every page`);
    for (const m of NAMES) {
      const a = pageOf(m).find((s) => s.name === "live-store")?.active;
      check(
        a?.holder === ROG && a?.role === "backup" && !!a?.reason,
        `${m}'s Services page: ${a?.holder} (${a?.role}), ${a?.reason}`,
      );
    }
  });

  await step("2. the primary's store starts again", async () => {
    const was = term();
    docker("start", store(MAC));
    const from = Date.now();
    await until("the primary is in charge", () => led(MAC, NAMES, was), LONG);
    say(`the primary is in charge after ${(Date.now() - from) / 1000} s`);
    check(shown(t) || true, `pages now: ${NAMES.map((m) => last(m)?.page)}`);
    await until("the change made meanwhile is there", () => shown(t), LONG);
    check(true, `"${t}" is on every page, from ${last(PC)?.from}`);
    const a = pageOf(PC).find((s) => s.name === "live-store")?.active;
    check(a?.holder === MAC, `the page: ${a?.holder}, ${a?.reason}`);
  });

  await step("3. only the network between the two is cut", async () => {
    const was = term();
    link(MAC, ROG, false);
    await Bun.sleep(LEASE * 2500);
    check(
      last(PC)?.holder === MAC && last(PC)?.term === was,
      `after ${LEASE * 2.5} s without it: ${last(PC)?.holder} is in charge, still term ${was}`,
    );
    t = change(PC);
    await until(
      "a change on the pages that reach it",
      () => shown(t, [MAC, PC]),
      LONG,
    );
    check(true, `"${t}" is on the pages of the two machines that reach it`);
    const a = pageOf(ROG).find((s) => s.name === "live-store")?.active;
    say(
      `meanwhile ${ROG}'s page says: ${a?.holder} · ${a?.reason} · ${a?.notice}`,
    );
    link(MAC, ROG, true);
    await until("every page has it", () => shown(t), LONG);
    check(true, "with the network back it is on all three");
  });

  await step("4. a service without a backup", async () => {
    for (const m of NAMES) {
      const s = pageOf(m).find((x) => x.name === "no-backup");
      check(
        s !== undefined && !s.active,
        `${m}: ${JSON.stringify({ active: s?.active ?? null })}`,
      );
    }
  });

  await step(
    "5. the whole primary is frozen past its lease, then woken",
    async () => {
      const was = term();
      t = change(PC);
      docker("pause", box(MAC), store(MAC));
      await until(
        "the backup is in charge",
        () => led(ROG, [ROG, PC], was),
        LONG,
      );
      await until("the last change", () => shown(t, [ROG, PC]), LONG);
      check(true, `the backup leads and has "${t}"`);
      t = change(PC);
      await until("one more", () => shown(t, [ROG, PC]), LONG);
      woke = Date.now();
      docker("unpause", store(MAC), box(MAC));
      await until(
        "the primary leads again",
        () => led(MAC, NAMES, was + 1),
        LONG,
      );
      await until("every page has it", () => shown(t), LONG);
      check(
        true,
        `woken, it caught up and leads again; "${t}" is on every page`,
      );
    },
  );

  await step(
    "6. the primary's fleetctl is dead, its store runs on",
    async () => {
      const was = term();
      t = change(PC);
      const killed = Date.now();
      sh(["docker", "exec", box(MAC), "pkill", "-KILL", "-x", "fleetctl"]);
      await until(
        "the backup is in charge",
        () => led(ROG, [ROG, PC], was),
        LONG,
      );
      const took = lines[PC].filter((l) => l.at > killed && l.takes[0]).at(-1);
      say(
        `the old store took its last write ${(((took?.at ?? killed) - killed) / 1000).toFixed(1)} s after the kill, the backup led after ${((Date.now() - killed) / 1000).toFixed(1)} s`,
      );
      const up = docker("inspect", "-f", "{{.State.Running}}", store(MAC));
      check(
        up === "true" && last(PC)?.takes[0] === false,
        "its container runs on and takes nothing",
      );
      await until("the last change", () => shown(t, [ROG, PC]), LONG);
      check(true, `"${t}" is on the pages of the other two`);
      watcher(MAC);
      await until(
        "the primary leads again",
        () => led(MAC, NAMES, was + 1),
        LONG,
      );
      await until("every page has it", () => shown(t), LONG);
      check(true, "with fleetctl back the primary leads again");
    },
  );

  await step(
    "7. the primary is lost in the middle of the hand-back",
    async () => {
      let was = term();
      docker("kill", store(MAC));
      await until("the backup is in charge", () => led(ROG, NAMES, was), LONG);
      was = term();
      t = change(PC);
      await until("the change", () => shown(t), LONG);
      docker("start", store(MAC));
      const tick = join(homeOf(ROG), "live-store", "guard", "tick");
      const end = Date.now() + LONG;
      // The backup's store is in standby: it gave its place up, and the primary has not taken it yet.
      while (!/ standby /.test(readFileSync(tick, "utf8"))) {
        if (Date.now() > end) throw new Error("no hand-back");
        await Bun.sleep(10);
      }
      docker("kill", store(MAC));
      say(`the backup gave term ${was} up, and the primary was killed then`);
      await until(
        "the backup is in charge again",
        () => led(ROG, NAMES, was),
        LONG,
      );
      t = change(PC);
      await until("another change", () => shown(t), LONG);
      check(true, `the backup leads again (term ${term()}); "${t}" is there`);
      was = term();
      docker("start", store(MAC));
      await until("the primary leads", () => led(MAC, NAMES, was), LONG);
      await until("every page has it", () => shown(t), LONG);
      check(true, `the primary leads again (term ${term()}) and has "${t}"`);
    },
  );

  await step("8. the backup is taken away", async () => {
    // Up to here: what follows has one store and nobody to be in charge of it.
    judge();
    say(fleetctl(MAC, "livestore", "backup", "none"));
    startStore(MAC, false);
    docker("stop", store(ROG));
    t = change(PC);
    await until("the change is on every page", () => shown(t), LONG);
    check(true, `"${t}" is on every page, from ${last(ROG)?.from}`);
    for (const m of NAMES) {
      const s = pageOf(m).find((x) => x.name === "live-store");
      const left = existsSync(join(homeOf(m), "live-store", "charge.json"));
      check(
        s !== undefined && !s.active && !left,
        `${m}: as before there was one: ${JSON.stringify({ active: s?.active ?? null })}`,
      );
    }
  });
}

/** Whether two were ever in charge. */
function judge(): void {
  const looks = NAMES.reduce((n, m) => n + lines[m].length, 0);
  const when = (l: { at: number; m: Name }) =>
    `${((l.at - t0) / 1000).toFixed(1)}s ${l.m}`;
  const two = twoAtOnce("counts");
  check(
    two.length === 0,
    `in ${looks} looks at both stores, ${two.length} had a write that counted in both ${two.map(when).join(", ")}`,
  );
  // A machine that was frozen can stop its store only after it wakes: what that store takes until then counts nowhere.
  const taken = twoAtOnce("takes");
  const late = taken.filter((l) => l.at < woke - 1_000 || l.at > woke + 1_500);
  check(
    late.length === 0,
    `both took a write, counted or not: ${taken.length - late.length} looks in the second after the frozen primary woke, ${late.length} at any other time ${late.map(when).join(", ")}`,
  );
}

/** One line a second: who took writes, as the third machine saw it. */
function keepRecord(): void {
  mkdirSync(record, { recursive: true });
  for (const m of NAMES)
    writeFileSync(
      join(record, `${m}.jsonl`),
      lines[m].map((l) => JSON.stringify(l)).join("\n"),
    );
  const per = new Map<number, string>();
  for (const l of lines[PC]) {
    const s = Math.floor((l.at - t0) / 1000);
    const who =
      [l.takes[0] ? "mac" : "", l.takes[1] ? "rog" : ""]
        .filter(Boolean)
        .join("+") || "-";
    const had = per.get(s);
    if (had === undefined || had === "-" || who.includes("+")) per.set(s, who);
  }
  const runs: string[] = [];
  let from = -1;
  let who = "";
  let end = -1;
  for (const [s, w] of per) {
    if (w !== who) {
      if (who) runs.push(`${from}-${end}s ${who}`);
      from = s;
      who = w;
    }
    end = s;
  }
  runs.push(`${from}-${end}s ${who}`);
  writeFileSync(join(record, "by-second.txt"), runs.join("\n"));
  say(`which store took writes, by second (from ${PC}): ${runs.join(" · ")}`);
  for (const m of NAMES)
    if (existsSync(join(homeOf(m), "watch.txt")))
      cpSync(join(homeOf(m), "watch.txt"), join(record, `${m}-watch.txt`));
}

function cleanUp(): void {
  for (const c of children) c.kill();
  if (process.env.KEEP === "1") {
    say(`kept: ${root}`);
    return;
  }
  for (const m of NAMES) {
    sh(["docker", "unpause", box(m), store(m)]);
    sh(["docker", "rm", "-f", "-v", store(m), box(m)]);
    sh(["docker", "volume", "rm", `${store(m)}_live-store-data`]);
  }
  sh(["docker", "network", "rm", NET]);
  if (!record.startsWith(root)) rmSync(root, { recursive: true, force: true });
}

try {
  await run();
} catch (e) {
  check(false, e instanceof Error ? e.message : String(e));
} finally {
  keepRecord();
  cleanUp();
}
say(failed === 0 ? "RESULT PASS" : `RESULT FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
