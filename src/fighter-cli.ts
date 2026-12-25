// `fleetctl fighter launch|accept|ls|reservations` (plan task 107) from the command line. They
// reach the core the way `fleetctl dispatch` does (directly or through `hc connect`, session from
// HC_SESSION) and never start one. Standard library only.

import {
  AdapterError,
  findShipClass,
  SHIP_CLASSES,
  type ShipClass,
} from "./adapters.ts";
import {
  type AgentTemplate,
  loadTemplates,
  toAgentTemplate,
} from "./agent-templates.ts";
import { CharterError, loadCharter } from "./charter.ts";
import { DispatchError } from "./dispatch.ts";
import { loadChosenTemplate, runChoice } from "./dispatch-template.ts";
import {
  acceptFighter,
  assertFighterTemplate,
  FighterError,
  LABEL_TARGET,
  launchFighter,
} from "./fighter.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { findRepoRoot } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";
import {
  DEFAULT_LEASE_SECONDS,
  ReservationError,
  readReservations,
  release,
} from "./reservations.ts";
import { missingSkillsWarning } from "./template-skills.ts";

export const FIGHTER_USAGE = `Usage: fleetctl fighter launch --target <id> [--parent <terminal>] [--files <a,b>] [--lease SECONDS] [--shared] [--agent <template>] [--class C] [--model M] [--repo DIR] [--ready-timeout SECONDS] [--json]
       fleetctl fighter accept --target <id> [--force] [--repo DIR] [--json]
       fleetctl fighter ls [--json]
       fleetctl fighter reservations [--release --target <id>] [--repo DIR] [--json]`;

export interface FighterCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** The terminal the command runs in; default HC_TERMINAL_ID. */
  caller?: string;
  /** Ship Classes to choose from; default SHIP_CLASSES. */
  classes?: readonly ShipClass[];
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
}

const VALUE_FLAGS = new Set([
  "target",
  "parent",
  "files",
  "lease",
  "class",
  "model",
  "agent",
  "repo",
  "ready-timeout",
]);
const SWITCHES = new Set(["json", "shared", "force", "release"]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof FighterError) return { kind: e.kind, message: e.message };
  if (e instanceof DispatchError) return { kind: e.kind, message: e.message };
  if (e instanceof ReservationError)
    return { kind: e.kind, message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  if (e instanceof CharterError)
    return { kind: "plan", message: e.problems.join("; ") };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

function parse(args: string[]): Map<string, string | true> | string {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) return `unexpected argument ${a}`;
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string?];
    if (SWITCHES.has(key) && inline === undefined) flags.set(key, true);
    else if (VALUE_FLAGS.has(key)) {
      const value = inline ?? args[++i];
      if (value === undefined) return `option --${key} needs a value`;
      flags.set(key, value);
    } else return `unknown option ${a}`;
  }
  return flags;
}

/** Run `fleetctl fighter ...`; returns the exit code. */
export async function runFighterCommand(
  args: string[],
  o: FighterCommandOptions,
): Promise<number> {
  const verb = args[0];
  const parsed = parse(args.slice(1));
  if (
    typeof parsed === "string" ||
    !["launch", "accept", "ls", "reservations"].includes(verb ?? "")
  ) {
    if (typeof parsed === "string") o.err(parsed);
    o.err(FIGHTER_USAGE);
    return 1;
  }
  const flags = parsed;
  const str = (k: string): string | undefined => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const json = flags.has("json");
  const repo = str("repo") ?? ".";
  const target = str("target");
  const fail = (e: unknown): number => {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl fighter ${verb}: ${body.kind}: ${body.message}`);
    return 1;
  };
  if (
    ((verb === "launch" || verb === "accept") && target === undefined) ||
    (verb !== "launch" &&
      [
        "parent",
        "files",
        "lease",
        "shared",
        "class",
        "model",
        "agent",
        "ready-timeout",
      ].some((k) => flags.has(k))) ||
    (verb !== "accept" && flags.has("force")) ||
    (verb !== "reservations" && flags.has("release")) ||
    (verb === "ls" && (flags.has("target") || flags.has("repo")))
  ) {
    o.err(FIGHTER_USAGE);
    return 1;
  }

  if (verb === "reservations") {
    try {
      const { root } = resolveSpacedock(repo, undefined, o.home);
      if (flags.has("release")) {
        if (target === undefined) {
          o.err(FIGHTER_USAGE);
          return 1;
        }
        const n = await release(root, { task: target }, { home: o.home });
        o.out(json ? JSON.stringify({ released: n }) : `released ${n}`);
        return 0;
      }
      const list = readReservations(root, { home: o.home });
      if (json) o.out(JSON.stringify(list, null, 2));
      else if (list.length === 0) o.out("no live reservations");
      else
        for (const r of list)
          o.out(
            `r${r.id}  ${r.pattern}  ${r.owner}  ${r.exclusive ? "exclusive" : "shared"}  until ${r.expires}`,
          );
      return 0;
    } catch (e) {
      return fail(e);
    }
  }

  // A Lieutenant template (task P23.SS1.SH1.T6): any other rank is refused before a session is
  // opened or anything is made; its class and model are the run's unless --class or --model is
  // given.
  const classes = o.classes ?? SHIP_CLASSES;
  let className = str("class");
  let template: AgentTemplate | undefined;
  let missingSkills: string[] = [];
  let model = str("model");
  const agent = str("agent");
  if (verb === "launch" && agent !== undefined) {
    try {
      const lo = {
        repoRoot: findRepoRoot(repo, { home: o.home }),
        ...(o.home === undefined ? {} : { home: o.home }),
      };
      // The rank is checked first, so a Commander template is refused for its rank whatever else
      // is wrong with it.
      const peek = loadTemplates(lo).find((t) => t.slug === agent);
      if (peek?.table !== undefined) {
        let ranked: AgentTemplate | undefined;
        try {
          ranked = toAgentTemplate(peek);
        } catch {
          ranked = undefined;
        }
        if (ranked !== undefined) assertFighterTemplate(ranked);
      }
      const chosen = loadChosenTemplate({ slug: agent, source: "flag" }, lo);
      template = chosen.template;
      assertFighterTemplate(template);
      // A template's skills are wanted (task P10.SS1.SH1.T177): what is missing is said.
      for (const p of chosen.skills.installed)
        o.err(
          `fleetctl fighter: template ${template.slug}: installed plugin ${p}`,
        );
      const w = missingSkillsWarning(template.slug, chosen.skills);
      if (w !== undefined) o.err(`fleetctl fighter: ${w}`);
      missingSkills = chosen.skills.missing.map((m) => m.name);
      const run = runChoice(
        template,
        {
          ...(className === undefined ? {} : { class: className }),
          ...(model === undefined ? {} : { model }),
        },
        (n) => findShipClass(n, classes),
      );
      className = run.className;
      model = run.model;
    } catch (e) {
      return fail(e);
    }
  }

  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    if (verb === "ls") {
      const { terminals } = await client.call("terminal.list", {
        labels: { "fleet.role": "fighter" },
      });
      const rows = terminals.map((t) => ({
        address: t.address,
        target: t.labels[LABEL_TARGET] ?? null,
        task: t.labels["fleet.task"] ?? null,
        parent: t.parent ?? null,
        status: t.status?.state ?? null,
      }));
      if (json) o.out(JSON.stringify(rows, null, 2));
      else if (rows.length === 0) o.out("no Fighters");
      else
        for (const r of rows)
          o.out(
            `${r.address}  ${r.target}  parent ${r.parent ?? "-"}  ${r.status ?? "starting"}`,
          );
      return 0;
    }
    if (verb === "accept") {
      const r = await acceptFighter(
        client,
        { target: target as string, repo, force: flags.has("force") },
        { home: o.home },
      );
      for (const w of r.warnings) o.err(`fleetctl fighter: ${w}`);
      o.out(
        json
          ? JSON.stringify(r, null, 2)
          : `accepted ${r.target}: done; closed ${r.closed.length === 0 ? "no terminal" : r.closed.join(", ")}; released ${r.released} reservation(s)`,
      );
      return 0;
    }
    // launch
    const parent = str("parent") ?? o.caller ?? process.env.HC_TERMINAL_ID;
    if (parent === undefined || parent === "")
      throw new FighterError(
        "no_commander",
        "run this from the Commander's terminal (HC_TERMINAL_ID) or name it with --parent",
      );
    const lease = str("lease");
    if (lease !== undefined && !/^[1-9]\d*$/.test(lease))
      throw new FighterError(
        "usage",
        `--lease: expected whole seconds, got "${lease}"`,
      );
    const ready = str("ready-timeout");
    if (ready !== undefined && !/^[1-9]\d*$/.test(ready))
      throw new FighterError(
        "usage",
        `--ready-timeout: expected whole seconds, got "${ready}"`,
      );
    if (className === undefined)
      className = loadCharter(findRepoRoot(repo, { home: o.home }), {
        home: o.home,
      }).charter.ship.default_class;
    const shipClass = findShipClass(className, classes);
    const r = await launchFighter(
      client,
      {
        target: target as string,
        repo,
        parent,
        shipClass,
        model,
        ...(template === undefined ? {} : { template }),
        ...(missingSkills.length === 0 ? {} : { missingSkills }),
        files: str("files")
          ?.split(",")
          .map((s) => s.trim())
          .filter((s) => s !== ""),
        leaseSeconds:
          lease === undefined ? DEFAULT_LEASE_SECONDS : Number(lease),
        shared: flags.has("shared"),
        ...(ready === undefined
          ? {}
          : { readyTimeoutMs: Number(ready) * 1000 }),
      },
      { home: o.home, routing: makeRouting({ client, home: o.home }) },
    );
    for (const w of r.warnings) o.err(`fleetctl fighter: ${w}`);
    o.out(
      json
        ? JSON.stringify(r, null, 2)
        : `launched ${r.rank} for ${r.target}${r.template === undefined ? "" : ` from template ${r.template}`} as ${r.address} (${r.class}), child of ${r.parent}, in ${r.berth}; reserved ${r.reservations.map((x) => x.pattern).join(", ")}`,
    );
    return 0;
  } catch (e) {
    return fail(e);
  } finally {
    session?.close();
  }
}
