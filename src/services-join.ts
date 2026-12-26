// Containers that are machines of the fleet (the Linux desktops), when they move (task P27.SS1.SH2.T3). The machine they
// run on holds them in its herdr-core, at 127.0.0.1 and the port that leads to their SSH: `fleetctl services join -`
// adds them on the new machine, `services leave -` takes them out on the old one. Their SSH host key is asked of the
// container that was just started on this same machine.
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ContainerDef, Runner } from "./mac-services.ts";

export interface JoinRequest {
  user: string;
  machines: { name: string; port: number }[];
}

export interface JoinDeps {
  run: Runner;
  home?: string;
  sleep?: (ms: number) => Promise<void>;
  tries?: number;
}

/** The containers a fleet can sign in to: each with its machine's port that leads to port 22. */
export function machinesOf(boxes: ContainerDef[]): JoinRequest["machines"] {
  return boxes.flatMap((b) => {
    const line = (b.ports ?? []).find((p) => /:22$/.test(p));
    const port = Number(line?.split(":").at(-2));
    return port > 0 ? [{ name: b.name, port }] : [];
  });
}

interface Machine {
  name: string;
  state: string;
  target: string;
}
function known(run: Runner): Machine[] {
  const r = run(["hc", "machine", "ls", "--json"], 15_000);
  try {
    const v = JSON.parse(r.stdout) as { machines?: Machine[] };
    if (Array.isArray(v.machines)) return v.machines;
  } catch {}
  throw new Error(
    "herdr-core does not answer there; open FleetView there, then try again",
  );
}

/** Take machines out of this one's herdr-core. One that is not in it is out already. */
export function leaveFleet(names: string[], d: JoinDeps): string[] {
  const have = known(d.run);
  const gone: string[] = [];
  for (const name of names) {
    if (!have.some((m) => m.name === name)) continue;
    const r = d.run(["hc", "machine", "rm", name, "--json"], 30_000);
    if (r.code !== 0)
      throw new Error(`${name} could not be taken out: ${r.stdout.trim()}`);
    gone.push(name);
  }
  return gone;
}

/** Add containers of this machine to its herdr-core. */
export async function joinFleet(
  q: JoinRequest,
  d: JoinDeps,
): Promise<string[]> {
  const { run } = d;
  const ssh = join(d.home ?? homedir(), ".ssh");
  const file = join(ssh, "known_hosts");
  const sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  known(run);
  for (const { name, port } of q.machines) {
    let key: string | undefined;
    for (let i = 0; key === undefined && i < (d.tries ?? 60); i++) {
      if (i > 0) await sleep(2000);
      key = run(
        [
          ...["ssh-keyscan", "-T", "5", "-t", "ed25519"],
          ...["-p", String(port), "127.0.0.1"],
        ],
        15_000,
      )
        .stdout.split(/\r?\n/)
        .find((l) => /^\S+ ssh-ed25519 \S+$/.test(l.trim()))
        ?.trim();
    }
    if (key === undefined)
      throw new Error(`${name} does not answer on its SSH port ${port}`);
    mkdirSync(ssh, { recursive: true, mode: 0o700 });
    // Another container may have had this port before.
    run(["ssh-keygen", "-R", `[127.0.0.1]:${port}`, "-f", file], 10_000);
    const [, type, blob] = key.split(" ");
    appendFileSync(file, `[127.0.0.1]:${port} ${type} ${blob}\n`, {
      mode: 0o600,
    });
    // One by this name that was here before is another core: herdr-core would refuse it.
    leaveFleet([name], d);
    const r = run(
      [
        ...["hc", "machine", "add", `${q.user}@127.0.0.1:${port}`],
        ...["--name", name, "--json"],
      ],
      60_000,
    );
    if (r.code !== 0)
      throw new Error(`${name} could not be added: ${r.stdout.trim()}`);
  }
  return q.machines.map((m) => m.name);
}
