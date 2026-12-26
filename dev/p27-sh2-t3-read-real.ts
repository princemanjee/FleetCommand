// Task P27.SS1.SH2.T3 proof: the definitions of the example list's services, read from the containers of a real machine.
// It only reads: nothing is made, stopped, stored or changed there. Of each setting its name is printed and where it
// goes, never its value.
//   bun dev/p27-sh2-t3-read-real.ts <user@machine>
import example from "../examples/services.json" with { type: "json" };
import type { ServiceDef } from "../src/mac-services.ts";
import { runHere } from "../src/services-fleet.ts";
import { readServicesHere } from "../src/services-read.ts";

const machine = process.argv[2];
if (!machine) throw new Error("say which machine: <user@machine>");
const quoted = (a: string) => `'${a.replaceAll("'", `'\\''`)}'`;
const rows = (example.services as unknown as ServiceDef[]).flatMap((s) =>
  s.read_from ? [{ name: s.name, from: s.read_from }] : [],
);
const read = await readServicesHere(
  { services: rows, store: false },
  {
    docker: (args) =>
      runHere(
        [
          ...["ssh", "-o", "BatchMode=yes", machine],
          `PATH=$PATH:/usr/local/bin:/opt/homebrew/bin docker ${args.map(quoted).join(" ")}`,
        ],
        { timeoutMs: 60_000 },
      ),
    keep: async () => {
      throw new Error("nothing may be stored here");
    },
    isFile: (p) => /\.\w+$/.test(p),
  },
);
for (const s of read) {
  console.log(
    `== ${s.name}: ${s.problem ?? `${s.containers.length} containers`}`,
  );
  if (Object.keys(s.unnamed).length) console.log("  no name:", s.unnamed);
  for (const c of s.containers) {
    const { env, secrets, args, entrypoint, health, ...rest } = c;
    console.log(`  ${JSON.stringify(rest)}`);
    console.log(
      `    plain settings: ${Object.keys(env ?? {}).join(", ") || "none"}; in the secret store: ${
        Object.entries(secrets ?? {})
          .map(([k, v]) => `${k} as ${v}`)
          .join(", ") || "none"
      }; its own command: ${args || entrypoint ? "yes" : "no"}; its own check: ${health ? "yes" : "no"}`,
    );
  }
}
