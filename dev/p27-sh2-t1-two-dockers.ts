// Task P27.SS1.SH2.T1 proof: a service with data moves between two real Docker engines and back, and a move that fails
// puts everything back. Runs on the machine agents use Docker on. The second engine is a throwaway Docker inside a
// container. It uses fleet homes of its own and the names p27-try-* only, and removes what it made, also when it fails.
//   bun dev/p27-sh2-t1-two-dockers.ts [megabytes of data, default 60]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunOptions, runHere, said } from "../src/services-fleet.ts";
import {
  planChange,
  runSteps,
  type SetupContext,
} from "../src/services-setup.ts";
import { readList, stamped, writeList } from "../src/services-store.ts";

const PORT = "18975";
const root = mkdtempSync(join(tmpdir(), "p27-try-"));
const homes = { one: join(root, "one"), two: join(root, "two") };
const cli = join(import.meta.dir, "..", "src", "cli.ts");
const megabytes = Number(process.argv[2] ?? 60);
type Name = keyof typeof homes;

const on = (m: string, argv: string[], o?: RunOptions) =>
  runHere(
    [
      "env",
      `FLEET_HOME=${homes[m as Name]}`,
      ...(m === "two" ? [`DOCKER_HOST=tcp://127.0.0.1:${PORT}`] : []),
      ...argv,
    ],
    o,
  );
const fleet: SetupContext["fleet"] = {
  here: "one",
  machines: [
    { name: "one", here: true },
    { name: "two", here: false },
  ],
  run: on,
  fleetctl: (m, args, o) => on(m, [process.execPath, cli, ...args], o),
  close: () => {},
};
const c: SetupContext = { fleetHome: homes.one, fleet, probeWithinMs: 10_000 };
const docker = async (m: Name, ...args: string[]) => {
  const r = await on(m, ["docker", ...args], { timeoutMs: 300_000 });
  if (r.code !== 0) throw new Error(`${m}: docker ${args[0]}: ${said(r)}`);
  return r.out.trim();
};
const had = await docker("one", "image", "ls", "-q", "docker:dind");

async function change(to: Name): Promise<boolean> {
  const p = await planChange(c, "p27-try", { primary: to });
  if (p.refused) throw new Error(p.refused);
  for (const n of p.notes) console.log(`  note: ${n}`);
  const t0 = Date.now();
  const r = await runSteps(p.steps);
  for (const s of r.steps)
    console.log(`  ${s.state.padEnd(7)} ${s.text}: ${s.result}`);
  console.log(
    `  ${r.ok ? "moved" : r.why} (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
  );
  return r.ok;
}
const files =
  "cd /srv/data && find . | sort | xargs -d '\\n' stat -c '%n %a %u:%g %F' && find . -type f | sort | xargs -d '\\n' sha256sum | sha256sum";
const same = (what: string, a: string, b: string) => {
  if (a !== b) throw new Error(`${what} differs:\n${a}\n---\n${b}`);
  console.log(`ok: ${what}`);
};

try {
  await docker(
    "one",
    ...["run", "--detach", "--privileged", "--name", "p27-try-engine"],
    ...["--publish", `127.0.0.1:${PORT}:2375`, "--env", "DOCKER_TLS_CERTDIR="],
    "docker:dind",
  );
  for (let i = 0; (await on("two", ["docker", "info"])).code !== 0; i++) {
    if (i > 60) throw new Error("the second engine did not start");
    await Bun.sleep(500);
  }
  writeList(homes.one, {
    services: [
      stamped(
        {
          name: "p27-try",
          what: "a throwaway service with data",
          probe: { docker: "p27-try-box" },
          host: "one",
          container: {
            name: "p27-try-box",
            image: "alpine:latest",
            args: ["sleep", "100000"],
            volumes: [{ name: "p27-try-data", path: "/srv/data" }],
          },
        },
        "one",
      ),
    ],
  });
  await docker(
    "one",
    ...["run", "--detach", "--name", "p27-try-box", "--restart", "always"],
    ...["--volume", "p27-try-data:/srv/data", "alpine:latest"],
    ...["sleep", "100000"],
  );
  const long = "deep".repeat(40);
  await docker(
    "one",
    ...["exec", "p27-try-box", "sh", "-c"],
    `cd /srv/data && mkdir -p empty '${long}/é' && head -c ${megabytes}000000 /dev/urandom > big && echo hi > '${long}/é/n.txt' && ln -s big link && ln big hard && touch none && chown 1000:33 big && chmod 700 empty && chown 999:999 . && chmod 750 .`,
  );
  const before = await docker("one", "exec", "p27-try-box", "sh", "-c", files);

  console.log("1. a move that fails at its probe");
  const real = fleet.fleetctl;
  fleet.fleetctl = (m, args, o) =>
    real(m, args[1] === "probe" ? ["services", "probe", "no"] : args, o);
  if (await change("two")) throw new Error("it should have failed");
  fleet.fleetctl = real;
  same(
    "the old one runs again with its data",
    before,
    await docker("one", "exec", "p27-try-box", "sh", "-c", files),
  );
  same("no container on two", "", await docker("two", "ps", "-aq"));
  same("no volume on two", "", await docker("two", "volume", "ls", "-q"));

  console.log("2. the move");
  if (!(await change("two"))) throw new Error("it was not moved");
  same(
    "names, rights, owners and content on two",
    before,
    await docker("two", "exec", "p27-try-box", "sh", "-c", files),
  );
  const state = ["inspect", "--format", "{{.State.Status}}", "p27-try-box"];
  same("the old one is stopped", "exited", await docker("one", ...state));
  same("two knows it", "two", String(readList(homes.two)?.services[0]?.host));

  console.log("3. and back, with a file written on two");
  await docker(
    "two",
    ...["exec", "p27-try-box", "sh", "-c", "echo two > /srv/data/from-two"],
  );
  const there = await docker("two", "exec", "p27-try-box", "sh", "-c", files);
  if (!(await change("one"))) throw new Error("it was not moved back");
  same(
    "names, rights, owners and content on one",
    there,
    await docker("one", "exec", "p27-try-box", "sh", "-c", files),
  );
  console.log(
    await docker("one", "volume", "ls", "--filter", "name=p27-try", "-q"),
  );
  console.log("all good");
} finally {
  // Everything below carries this proof's own name.
  const mine = async (...ls: string[]) =>
    (await docker("one", ...ls)).split("\n").filter(Boolean);
  const boxes = await mine(
    ...["ps", "-a", "--filter", "name=^p27-try-(box|engine)", "-q"],
  );
  if (boxes.length) await docker("one", "rm", "--force", "--volumes", ...boxes);
  const volumes = await mine(
    ...["volume", "ls", "--filter", "name=^p27-try-data", "-q"],
  );
  if (volumes.length) await docker("one", "volume", "rm", ...volumes);
  if (had === "") await docker("one", "image", "rm", "docker:dind");
  rmSync(root, { recursive: true, force: true });
}
