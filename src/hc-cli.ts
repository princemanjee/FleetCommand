// `fleetctl hc discover` and `fleetctl hc status` (plan tasks 28 and 29).
// discover prints the method names the typed herdr-core client knows, from the
// generated method table (src/herdr/types.ts) — no core needed. status asks the
// running core for its version through the read-only `hello` and `server.status`
// calls; it connects directly or through `hc connect`, and when no core is
// running it fails with `core_not_running` and starts nothing. Standard library
// only.
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { HC_METHOD_NAMES } from "./herdr/types.ts";

export const HC_USAGE =
  "Usage: fleetctl hc discover [--json] | hc status [--json]";

export interface HcCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
}

function parseFlags(args: string[], o: HcCommandOptions): boolean | null {
  for (const a of args)
    if (a !== "--json") {
      o.err(`unknown option ${a}`);
      o.err(HC_USAGE);
      return null;
    }
  return args.includes("--json");
}

function errorBody(e: unknown): {
  kind: string;
  message: string;
  hint?: string;
} {
  if (e instanceof HcCoreNotRunningError)
    return {
      kind: "core_not_running",
      message: e.message,
      hint: "start the core yourself (hc server start); fleetctl never does",
    };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return {
    kind: "error",
    message: e instanceof Error ? e.message : String(e),
  };
}

async function runStatus(args: string[], o: HcCommandOptions): Promise<number> {
  const json = parseFlags(args, o);
  if (json === null) return 1;
  const connect = o.connect ?? connectHc;
  let session: HcSession | undefined;
  try {
    session = await connect(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const status = await client.call("server.status", {});
    if (json) o.out(JSON.stringify(status, null, 2));
    else
      o.out(
        `herdr-core ${status.version} (${status.core.name}): ${status.live} live, ${status.finished} finished`,
      );
    return 0;
  } catch (e) {
    const body = errorBody(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`${body.kind}: ${body.message}`);
    return 1;
  } finally {
    session?.close();
  }
}

/** Run one `hc` command; returns the exit code. */
export function runHcCommand(
  args: string[],
  o: HcCommandOptions,
): number | Promise<number> {
  const verb = args[0];
  if (verb === "status") return runStatus(args.slice(1), o);
  if (verb !== "discover") {
    o.err(HC_USAGE);
    return 1;
  }
  const json = parseFlags(args.slice(1), o);
  if (json === null) return 1;
  const names = [...HC_METHOD_NAMES];
  if (json) o.out(JSON.stringify(names, null, 2));
  else for (const n of names) o.out(n);
  return 0;
}
