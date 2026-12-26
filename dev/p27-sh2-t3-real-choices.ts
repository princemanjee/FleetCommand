// Task P27.SS1.SH2.T3, its "try it" on a real fleet that still runs an older version: what the Services page will say of
// every service on every machine. It only reads. This branch's own code is piped into `bun run -` on each machine, so
// nothing is installed, written, stopped or stored there; no secret store is asked, so a secret a program needs counts
// as not there. The list is a copy in a temporary folder here.
//   bun dev/p27-sh2-t3-real-choices.ts <machine that has the list>=<user@address> [<machine>=<user@address> ...] [--json] [--if-docker-ran]
//   --if-docker-ran: what it would say if Docker ran with 16 GB on every machine that has it
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import { type ServicesFile, servicesPath } from "../src/mac-services.ts";
import { type FactsRequest, readFacts } from "../src/services-facts.ts";
import { type Ran, runHere } from "../src/services-fleet.ts";
import { type ReadRequest, readServicesHere } from "../src/services-read.ts";

type Ask = { list?: true; facts?: FactsRequest; read?: ReadRequest };
declare global {
  /** Set in the copy that is piped to a machine. */
  var ASK: Ask | undefined;
}

/** What this machine answers. */
async function answer(q: Ask): Promise<unknown> {
  if (q.list) return Bun.file(servicesPath(getFleetHome())).json();
  if (q.facts)
    return readFacts(
      { ...q.facts, secrets: [] },
      tmpdir(),
      async (argv, timeoutMs) => runHere(argv, { timeoutMs }),
    );
  return readServicesHere(
    { ...(q.read as ReadRequest), store: false },
    {
      docker: (a) => runHere(["docker", ...a], { timeoutMs: 60_000 }),
      keep: async () => {
        throw new Error("nothing may be stored here");
      },
    },
  );
}

async function look(args: string[]): Promise<void> {
  const { choices } = await import("../src/services-setup.ts");
  const { readList, writeList } = await import("../src/services-store.ts");
  const at = new Map(
    args.flatMap((a) => {
      const [name = "", target] = a.split("=");
      return target ? [[name, target] as const] : [];
    }),
  );
  const first = [...at.keys()][0];
  if (!first) throw new Error("say which machines: <machine>=<user@address>");
  const built = await Bun.build({
    entrypoints: [import.meta.path],
    target: "bun",
    // The part that looks at the whole fleet is not needed there.
    external: ["../src/services-setup.ts", "../src/services-store.ts"],
  });
  const code = await (built.outputs[0] as Blob).text();
  const here = hostname().toLowerCase();
  const ask = async (m: string, q: Ask): Promise<Ran> => {
    if (m === here)
      return { code: 0, out: JSON.stringify(await answer(q)), err: "" };
    const r = await runHere(
      [
        ...["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"],
        ...[at.get(m) as string, "bun run - || ~/.bun/bin/bun run -"],
      ],
      {
        input: `globalThis.ASK=${JSON.stringify(q)};\n${code}`,
        timeoutMs: 90_000,
      },
    );
    return { ...r, out: r.out.trim().split("\n").at(-1) ?? "" };
  };
  const home = mkdtempSync(join(tmpdir(), "p27-real-"));
  try {
    const got = await ask(first, { list: true });
    if (!got.out) throw new Error(`no list from ${first}: ${got.err}`);
    writeFileSync(servicesPath(home), got.out);
    const list = readList(home) as ServicesFile;
    const old = new Set(["mac", "macos", first]);
    writeList(home, {
      ...list,
      services: list.services.map((s) =>
        s.host && old.has(s.host.toLowerCase()) ? { ...s, host: first } : s,
      ),
    });
    const v = await choices({
      fleetHome: home,
      fleet: {
        here,
        machines: [
          { name: here, here: true },
          ...[...at.keys()].map((name) => ({ name, here: false })),
        ],
        run: async () => {
          throw new Error("nothing is run on a machine here");
        },
        fleetctl: (m, a, o) => {
          const q = JSON.parse(o?.input ?? "{}");
          if (a[1] === "facts")
            return ask(m, { facts: q }).then((r) => {
              if (!args.includes("--if-docker-ran")) return r;
              const f = JSON.parse(r.out);
              if (f.docker.installed)
                f.docker = {
                  os: "linux",
                  memory_mb: 16384,
                  ...f.docker,
                  running: true,
                };
              return { ...r, out: JSON.stringify(f) };
            });
          if (a[1] === "read") return ask(m, { read: q });
          throw new Error(`${a.join(" ")} is not asked here`);
        },
        close: () => {},
      },
    });
    if (args.includes("--json")) return console.log(JSON.stringify(v));
    for (const s of v.services) {
      console.log(
        `${s.name} on ${s.primary ?? "no machine"}${s.together.length ? ` (with ${s.together.join(", ")})` : ""}`,
      );
      for (const c of s.choices)
        if (c.machine !== s.primary)
          console.log(`    ${c.machine}: ${c.ok ? "can run it" : c.why}`);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (globalThis.ASK) console.log(JSON.stringify(await answer(globalThis.ASK)));
else await look(process.argv.slice(2));
