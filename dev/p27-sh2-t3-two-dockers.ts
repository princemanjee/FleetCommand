// Task P27.SS1.SH2.T3 proof: a group of containers from one compose file moves between two real Docker engines and back,
// and a move that fails puts everything back. The group is like the real ones: a database with a volume and a key
// outside it, a page of an image no registry has with a file of the machine, waiting for the database and finding it by
// name, and a step that runs once. Runs on the machine agents use Docker on; the second engine is a throwaway Docker
// inside a container. Every name starts with p27-grp; what it made is removed, also when it fails. Its secret is made up
// and stays in this program: the machine's own secret store is never asked.
//   bun dev/p27-sh2-t3-two-dockers.ts            about a minute
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServiceDef } from "../src/mac-services.ts";
import type { Facts } from "../src/services-facts.ts";
import { type Ran, type RunOptions, runHere } from "../src/services-fleet.ts";
import { readServicesHere } from "../src/services-read.ts";
import {
  choices,
  planChange,
  runSteps,
  type SetupContext,
} from "../src/services-setup.ts";
import { readList, stamped, writeList } from "../src/services-store.ts";

const PORT = "18976";
const root = realpathSync(mkdtempSync(join(tmpdir(), "p27-grp-")));
const homes = { one: join(root, "one"), two: join(root, "two") };
const cli = join(import.meta.dir, "..", "src", "cli.ts");
type Name = keyof typeof homes;
const secret = ["made", "up", "word", "7"].join("-");
const store = new Map<string, string>();
/** Every program run, to look for the secret in. */
const told: string[] = [];

const on = (m: string, argv: string[], o?: RunOptions) => {
  told.push(argv.join(" "), o?.input ?? "");
  return runHere(
    [
      "env",
      `FLEET_HOME=${homes[m as Name]}`,
      ...(m === "two" ? [`DOCKER_HOST=tcp://127.0.0.1:${PORT}`] : []),
      ...argv,
    ],
    o,
  );
};
const ok = (out = ""): Ran => ({ code: 0, out, err: "" });
let failAt = "";
const fleet: SetupContext["fleet"] = {
  here: "one",
  machines: [
    { name: "one", here: true },
    { name: "two", here: false },
  ],
  run: on,
  fleetctl: async (m, args, o) => {
    if (failAt && args.join(" ").includes(failAt))
      return { code: 1, out: "", err: "it was made to fail" };
    if (args[0] === "secret") return ok();
    if (args[0] === "run") {
      // `fleetctl run --secret <name>=<setting> -- <program>`, with this program's own store.
      const at = args.indexOf("--");
      const env = args.slice(1, at).flatMap((w) => {
        const [name = "", key = ""] = w.split("=");
        return key ? [`${key}=${store.get(name)}`] : [];
      });
      told.push(args.join(" "));
      return runHere(
        [
          "env",
          ...env,
          ...(m === "two" ? [`DOCKER_HOST=tcp://127.0.0.1:${PORT}`] : []),
          ...args.slice(at + 1),
        ],
        o,
      );
    }
    if (args[1] === "read") {
      const got = await readServicesHere(JSON.parse(o?.input ?? "{}"), {
        docker: (a) => on(m, ["docker", ...a]),
        keep: async (n, v) => void store.set(n, v),
      });
      return ok(JSON.stringify(got));
    }
    const r = await on(m, [process.execPath, cli, ...args], o);
    if (args[1] !== "facts") return r;
    const f = JSON.parse(r.out) as Facts;
    for (const n of Object.keys(f.secrets)) f.secrets[n] = store.has(n);
    // The two engines are on one machine, so what the first one publishes is taken for the second.
    return ok(JSON.stringify({ ...f, ports: {} }));
  },
  close: () => {},
};
const c: SetupContext = { fleetHome: homes.one, fleet, probeWithinMs: 20_000 };
const docker = async (m: Name, ...args: string[]) => {
  const r = await on(m, ["docker", ...args], { timeoutMs: 300_000 });
  if (r.code !== 0)
    throw new Error(
      `${m}: docker ${args[0]}: ${r.err.trim().split("\n").slice(-4).join("; ")}`,
    );
  return r.out.trim();
};
const same = (what: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b))
    throw new Error(
      `${what} differs:\n${JSON.stringify(a)}\n---\n${JSON.stringify(b)}`,
    );
  console.log(`ok: ${what}`);
};
async function change(to: Name): Promise<boolean> {
  const p = await planChange(c, "p27-grp-page", { primary: to });
  if (p.refused) throw new Error(p.refused);
  for (const n of p.notes) console.log(`  note: ${n}`);
  const t0 = Date.now();
  const r = await runSteps(p.steps);
  for (const s of r.steps)
    console.log(`  ${s.state.padEnd(7)} ${s.text}: ${s.result}`);
  console.log(
    `  ${r.ok ? "moved" : r.why} (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
  );
  told.push(JSON.stringify([p.notes, r]));
  return r.ok;
}

const work = join(root, "work");
mkdirSync(work, { recursive: true });
writeFileSync(join(work, "page.txt"), "a file of the first machine\n");
writeFileSync(
  join(work, "Dockerfile"),
  `FROM alpine:latest\nENV KIND=built-here\nLABEL made=${Date.now()}\n`,
);
writeFileSync(
  join(work, "compose.yaml"),
  `name: p27-grp
services:
  init:
    image: alpine:latest
    command: ["sh", "-c", "test -f /data/first || { date > /data/first; chown -R 1000:33 /data; }"]
    volumes: ["data:/data"]
    restart: "no"
  db:
    image: alpine:latest
    entrypoint: ["sh", "-c"]
    command: ["test -f /etc/root.key || head -c 32 /dev/urandom > /etc/root.key; mkdir -p /data /www; cat /etc/root.key | sha256sum > /www/key; exec nc -lk -p 5432 -e cat /www/key"]
    environment: { DB_PASSWORD: "${secret}", MODE: "quiet" }
    volumes: ["data:/data"]
    depends_on: { init: { condition: service_completed_successfully } }
    init: true
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "5432"], interval: 1s, retries: 20 }
    restart: unless-stopped
  page:
    build: .
    image: p27-grp-image
    command: ["sh", "-c", "nc db 5432 < /dev/null > /tmp/key && exec sleep 100000"]
    environment: { DB_URI: "http://u:${secret}@db:5432/" }
    volumes: ["./page.txt:/etc/page.txt:ro"]
    depends_on: { db: { condition: service_healthy } }
    healthcheck: { test: "test -s /tmp/key && test -s /etc/page.txt", interval: 1s, retries: 20 }
    stop_grace_period: 1s
    working_dir: /srv
    restart: unless-stopped
volumes: { data: {} }
`,
);
const had = await docker("one", "image", "ls", "-q", "docker:dind");
/** What the group holds, as its own containers see it. */
const state = async (m: Name) => ({
  data: await docker(
    ...([m, "exec", "p27-grp-db-1", "sh", "-c"] as const),
    "cd /data && find . -exec stat -c '%n %a %u:%g %s' {} + | sort; find . -type f -exec sha256sum {} + | sort; sha256sum /etc/root.key",
  ),
  settings: await docker(
    ...([m, "exec", "p27-grp-page-1", "sh", "-c"] as const),
    `test "$DB_URI" = "http://u:${secret}@db:5432/" && echo "$KIND" && cat /etc/page.txt /tmp/key && pwd`,
  ),
  password: await docker(
    ...([m, "exec", "p27-grp-db-1", "sh", "-c"] as const),
    `test "$DB_PASSWORD" = "${secret}" && echo right $MODE`,
  ),
});
const states = async (m: Name) =>
  (
    await docker(
      ...([
        m,
        "ps",
        "-a",
        "--filter",
        "name=^p27-grp-(db|page|init)-1$",
      ] as const),
      ...["--format", "{{.Names}} {{.State}}"],
    )
  )
    .split("\n")
    .sort();

try {
  // Both are waited for, also when one fails: what starts late would be left behind.
  const begun = await Promise.allSettled([
    docker(
      "one",
      ...["compose", "--project-directory", work, "up", "--build", "--detach"],
      ...["--wait-timeout", "60", "--quiet-pull"],
    ),
    docker(
      "one",
      ...["run", "--detach", "--privileged", "--name", "p27-grp-engine"],
      ...[
        "--publish",
        `127.0.0.1:${PORT}:2375`,
        "--env",
        "DOCKER_TLS_CERTDIR=",
      ],
      // The second machine's fleet home is on this one, so its engine has to see it at the same path.
      ...["--volume", `${root}:${root}`, "docker:dind"],
    ),
  ]);
  for (const b of begun) if (b.status === "rejected") throw b.reason;
  for (let i = 0; (await on("two", ["docker", "info"])).code !== 0; i++) {
    if (i > 60) throw new Error("the second engine did not start");
    await Bun.sleep(500);
  }
  await docker(
    "one",
    ...["exec", "p27-grp-db-1", "sh", "-c"],
    "mkdir -p /data/empty && head -c 6000000 /dev/urandom > /data/big && ln -s big /data/link && chmod 700 /data/empty",
  );
  // The words of this file's own commands hold the secret; from here on nothing may.
  const rows: ServiceDef[] = [
    {
      name: "p27-grp-db",
      what: "a throwaway group",
      probe: { docker: "p27-grp-page-1" },
      host: "one",
      read_from: { compose: ["p27-grp"] },
    },
    {
      name: "p27-grp-page",
      what: "a part of it",
      probe: { docker: "p27-grp-db-1" },
      host: "one",
      with: "p27-grp-db",
    },
  ];
  writeList(homes.one, { services: rows.map((s) => stamped(s, "one")) });
  const before = await state("one");
  const running = await states("one");
  const v = await choices(c);
  same(
    "both services offer the second machine",
    [true, true],
    v.services.map((s) => s.choices.find((x) => x.machine === "two")?.ok),
  );
  told.length = 0;

  console.log("1. a move that fails at its last check");
  failAt = "services probe";
  c.probeWithinMs = 0;
  if (await change("two")) throw new Error("it should have failed");
  failAt = "";
  c.probeWithinMs = 20_000;
  for (const [what, ...ls] of [
    ["container", "ps", "-aq"],
    ["volume", "volume", "ls", "-q"],
    ["network", "network", "ls", "-q", "--filter", "type=custom"],
  ] as [string, ...string[]][])
    same(`no ${what} is left on two`, "", await docker("two", ...ls));
  same("the old ones run again", running, await states("one"));
  same("with the same data", before.data, (await state("one")).data);

  console.log("2. the move");
  told.length = 0;
  if (!(await change("two"))) throw new Error("it was not moved");
  const list = readList(homes.two);
  same(
    "the secret is in no command, step, note or list",
    false,
    `${told.join("\n")}${JSON.stringify(list)}`.includes(secret),
  );
  const after = await state("two");
  same("the same data, key, settings and file on two", before, after);
  same(
    "the old ones are stopped",
    running.map((x) => x.replace(/ running$/, " exited")),
    await states("one"),
  );
  same(
    "both services are on two in two's list",
    ["two", "two"],
    list?.services.map((s) => s.host),
  );

  console.log("3. and back, with a file written on two");
  await docker(
    ...(["two", "exec", "p27-grp-db-1", "sh", "-c"] as const),
    "echo two > /data/from-two",
  );
  const there = await state("two");
  if (!(await change("one"))) throw new Error("it was not moved back");
  same(
    "the same data, key, settings and file on one",
    there,
    await state("one"),
  );
  same(
    "its own file is used where it is",
    join(work, "page.txt"),
    (
      await docker(
        ...(["one", "inspect", "p27-grp-page-1", "--format"] as const),
        '{{range .Mounts}}{{if eq .Destination "/etc/page.txt"}}{{.Source}}{{end}}{{end}}',
      )
    ).replace(/^\/host_mnt/, ""),
  );
  console.log("all good");
} finally {
  // Everything below carries this proof's own name.
  const mine = async (...ls: string[]) =>
    (await docker("one", ...ls)).split("\n").filter(Boolean);
  const boxes = await mine("ps", "-a", "--filter", "name=^p27-grp-", "-q");
  if (boxes.length) await docker("one", "rm", "--force", "--volumes", ...boxes);
  for (const kind of ["volume", "network"]) {
    const x = await mine(kind, "ls", "--filter", "name=p27-grp", "-q");
    if (x.length) await docker("one", kind, "rm", ...x);
  }
  await on("one", ["docker", "image", "rm", "p27-grp-image"]);
  if (had === "") await on("one", ["docker", "image", "rm", "docker:dind"]);
  // The engine's own files in the fleet home of the second machine are root's; Docker takes them away.
  rmSync(root, { recursive: true, force: true });
}
