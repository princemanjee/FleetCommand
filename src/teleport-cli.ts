// `fleetctl teleport <task> --to <sector>` (task P16.SS3.SH1.T1) and the target's two halves,
// `fleetctl teleport check` and `fleetctl teleport arrive`, which the source runs on the target
// through herdr-core's machine exec. Each half prints one JSON line.
import { AdapterError } from "./adapters.ts";
import { getFleetHome } from "./fleet-home.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { ResumeError } from "./resume.ts";
import { execOnSector } from "./sector.ts";
import { pushFile, sectorPushTarget } from "./sector-transfer.ts";
import { readHandoffText } from "./supervisor.ts";
import {
  type ArriveDeps,
  type ArriveInput,
  type Arrived,
  arriveTask,
  checkTarget,
  type TargetCheck,
  type TargetDeps,
  type TargetLink,
  type Teleported,
  type TeleportDeps,
  TeleportError,
  teleportTask,
} from "./teleport.ts";
import type { HcClient } from "./herdr/client.ts";

export const TELEPORT_USAGE = `Usage: fleetctl teleport <task> --to <sector> [--repo DIR] [--json]
       fleetctl teleport check --task <task> --spacedock <name> --class <class> --id <id> [--model <model>]
       fleetctl teleport arrive < <arrival JSON>`;

export interface TeleportCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** Standard input for `arrive`; default the process's. */
  readStdin?: () => Promise<string>;
  /** Fakes for tests. */
  teleport?: Partial<TeleportDeps>;
  target?: TargetDeps;
  arrive?: ArriveDeps;
}

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof TeleportError) return { kind: e.kind, message: e.message };
  if (e instanceof ResumeError) return { kind: e.kind, message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

function parse(
  args: string[],
): { positional: string[]; flags: Map<string, string | true> } | string {
  const values = new Set([
    "to",
    "repo",
    "task",
    "spacedock",
    "class",
    "id",
    "model",
  ]);
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (name === "json") flags.set(name, true);
    else if (values.has(name)) {
      const v = args[++i];
      if (v === undefined || v.startsWith("--"))
        return `--${name} needs a value`;
      flags.set(name, v);
    } else return `unknown option ${a}`;
  }
  return { positional, flags };
}

function lastJson(sector: string, text: string): Record<string, unknown> {
  const line = text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .pop();
  try {
    return JSON.parse(line ?? "") as Record<string, unknown>;
  } catch {
    throw new TeleportError(
      "target",
      `${sector} answered something other than JSON: ${text.trim().slice(0, 200)}`,
    );
  }
}

/** The real link: the target's own fleetctl, through herdr-core's machine exec. */
export function sectorLink(
  client: HcClient,
  sector: string,
  program = "fleetctl",
): TargetLink {
  const run = async (
    args: string[],
    o: { input?: string; timeout?: number } = {},
  ): Promise<Record<string, unknown>> => {
    const r = await execOnSector(client, [program, "teleport", ...args], {
      on: sector,
      timeout: o.timeout ?? 120,
      ...(o.input === undefined
        ? {}
        : { input: new Uint8Array(Buffer.from(o.input, "utf8")) }),
    });
    const out = Buffer.from(r.stdout).toString("utf8");
    const err = Buffer.from(r.stderr).toString("utf8").trim();
    if (r.timedOut)
      throw new TeleportError("target", `${sector} did not answer in time`);
    if (r.code !== 0) {
      let why = err || `fleetctl exited ${r.code}`;
      try {
        const e = lastJson(sector, err) as { error?: { message?: string } };
        if (typeof e.error?.message === "string") why = e.error.message;
      } catch {
        // plain text
      }
      throw new TeleportError("target", `${sector}: ${why}`);
    }
    return lastJson(sector, out);
  };
  return {
    check: async (i) =>
      (await run([
        "check",
        "--task",
        i.task,
        "--spacedock",
        i.spacedock,
        "--class",
        i.class,
        "--id",
        i.id,
        ...(i.model === undefined ? [] : ["--model", i.model]),
      ])) as unknown as TargetCheck,
    putFile: async (local, remote) => {
      await pushFile(local, sectorPushTarget(client, sector, remote, program));
    },
    arrive: async (i) =>
      (await run(["arrive"], {
        input: JSON.stringify(i),
        timeout: 600,
      })) as unknown as Arrived,
  };
}

async function readAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin)
    chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

export function teleportedLine(r: Teleported): string {
  if (r.outcome === "already")
    return r.warnings[0] ?? `${r.task}: nothing changed`;
  return r.how === "resume"
    ? `teleported ${r.task} from ${r.from} to ${r.to}: resumed into its own conversation as ${r.terminal} in ${r.berth}`
    : `teleported ${r.task} from ${r.from} to ${r.to}: started as ${r.terminal} in ${r.berth} with a fresh conversation`;
}

/** Run `fleetctl teleport ...`; returns the exit code. */
export async function runTeleportCommand(
  args: string[],
  o: TeleportCommandOptions,
): Promise<number> {
  const parsed = parse(args);
  if (typeof parsed === "string") {
    o.err(`fleetctl teleport: ${parsed}`);
    o.err(TELEPORT_USAGE);
    return 1;
  }
  const { positional, flags } = parsed;
  const str = (k: string): string | undefined => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const sub = positional[0];

  if (sub === "check" && positional.length === 1) {
    const task = str("task");
    const spacedock = str("spacedock");
    const cls = str("class");
    const id = str("id");
    if (!task || !spacedock || !cls || !id) {
      o.err(TELEPORT_USAGE);
      return 1;
    }
    try {
      const model = str("model");
      o.out(
        JSON.stringify(
          checkTarget(
            {
              task,
              spacedock,
              class: cls,
              id,
              ...(model === undefined ? {} : { model }),
            },
            { home: o.home, ...o.target },
          ),
        ),
      );
      return 0;
    } catch (e) {
      o.err(JSON.stringify({ error: failure(e) }));
      return 1;
    }
  }

  const arriving = sub === "arrive" && positional.length === 1;
  const moving =
    !arriving && positional.length === 1 && str("to") !== undefined;
  if (!arriving && !moving) {
    o.err(TELEPORT_USAGE);
    return 1;
  }
  const json = arriving || flags.has("json");
  let session: HcSession | undefined;
  try {
    let input: ArriveInput | undefined;
    if (arriving) {
      const text = await (o.readStdin ?? readAll)();
      try {
        input = JSON.parse(text) as ArriveInput;
      } catch {
        throw new TeleportError(
          "input",
          "teleport arrive reads its arrival as JSON on standard input",
        );
      }
    }
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const handoff = (spacedock: string, task: string): string =>
      readHandoffText(getFleetHome({ home: o.home }), spacedock, task);
    if (input !== undefined) {
      const r = await arriveTask(client, input, {
        home: o.home,
        handoff,
        ...o.arrive,
        resumeDeps: {
          home: o.home,
          routing: makeRouting({ client, home: o.home }),
          ...o.arrive?.resumeDeps,
        },
      });
      o.out(JSON.stringify(r));
      return 0;
    }
    const to = str("to") as string;
    const r = await teleportTask(
      client,
      { task: positional[0] as string, repo: str("repo") ?? ".", to },
      { home: o.home, link: sectorLink(client, to), ...o.teleport },
    );
    for (const w of r.outcome === "already" ? [] : r.warnings)
      o.err(`fleetctl teleport: ${w}`);
    o.out(json ? JSON.stringify(r, null, 2) : teleportedLine(r));
    return 0;
  } catch (e) {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl teleport: ${body.kind}: ${body.message}`);
    return 1;
  } finally {
    session?.close();
  }
}
