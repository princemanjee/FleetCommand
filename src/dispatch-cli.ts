// `fleetctl dispatch <task>` (plan task 45) from the command line. It reaches the core the
// way `fleetctl agent` does (directly or through `hc connect`, session from HC_SESSION)
// and never starts one. Standard library only.

import { AdapterError, findShipClass } from "./adapters.ts";
import { agentsBackfilled } from "./agent-suggest.ts";
import type { AgentTemplate } from "./agent-templates.ts";
import { agentsInWindow } from "./agent-window.ts";
import { BRIEF_KINDS, type BriefKind } from "./brief.ts";
import { CharterError, loadCharter } from "./charter.ts";
import type {
  DispatchDeps,
  DispatchedLimits,
  DispatchInput,
} from "./dispatch.ts";
import {
  DispatchError,
  dispatchTask,
  herdrAppWindow,
  type WindowNamer,
} from "./dispatch.ts";
import {
  chooseTemplateSlug,
  FALLBACK_TEMPLATE,
  fallbackWarning,
  loadChosenTemplate,
  noTemplateRefusal,
  runChoice,
  sourceWords,
  type TemplateSource,
} from "./dispatch-template.ts";
import { copyOrder, type ForkDeps, startPiece } from "./fork.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { commanderGate } from "./local-models.ts";
import { routeFromFlags } from "./local-route.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import {
  findItem,
  findRepoRoot,
  PlanError,
  requirePlan,
} from "./plan-store.ts";
import {
  LOCAL_ROUTE_HARNESS,
  providerRouteProblem,
} from "./provider-routes.ts";
import { readRoster } from "./roster.ts";
import {
  missingSkillsWarning,
  type PluginInstaller,
} from "./template-skills.ts";

export const DISPATCH_USAGE = `Usage: fleetctl dispatch <task> [--kind build|scout] [--agent TEMPLATE] [--class C] [--model M] [--repo DIR | --root DIR] [--ready-timeout SECONDS] [--show | --headless] [--no-window] [--owner-override "<the owner's words>"] [--despite-clash "<why>"] [--new-conversation] [--json]
       fleetctl dispatch <task> --local [--local-model M] [--local-server URL] [--local-key SECRET] [--local-on SECTOR] [--local-program PATH]`;

export interface DispatchCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** The window namer; undefined means the `herdr-app` command line, when there is one. */
  window?: WindowNamer | null;
  /** Test hooks for reaching the local model server a route may name. */
  probe?: import("./providers.ts").ProbeDeps;
  /** Test hooks for a local route (secret store, finding Codex, the tunnel). */
  local?: DispatchDeps["local"];
  /** Test hooks for the Berth sandbox: the fleet home read and the boundary. */
  sandbox?: DispatchDeps["sandbox"];
  /** Test hooks for the disk guard preflight: fleet home, floor or free-space reader. */
  disk?: DispatchDeps["disk"];
  /** Merges the project's plan with the plan home's first (task P10.SS1.SH1.T97); tests pass a stand-in. */
  homePull?: (root: string) => Promise<HomePullResult>;
  /** Test hook: override the owner's skills library folder(s). */
  skillsDir?: string | string[];
  /** Who is calling, for `--owner-override`: the environment and the terminal's role; tests pass stand-ins. */
  env?: Record<string, string | undefined>;
  callerRole?: () => Promise<string | undefined>;
  cwd?: string;
  /** What a start on a copied conversation uses in place of the real program and session files; tests. */
  fork?: Pick<ForkDeps, "classes" | "probe" | "ledger" | "preflight">;
  /** Installs a template's missing plugin; false never installs. Default: `claude plugin install`. */
  installPlugin?: PluginInstaller | false;
}

/** The plan home's plan into this machine's copy before dispatch reads the Task; a timeout or failure is said. */
async function pullHome(
  repoArg: string,
  o: DispatchCommandOptions,
): Promise<void> {
  let root: string;
  try {
    root = findRepoRoot(repoArg, { home: o.home });
  } catch {
    return; // dispatch itself says what is wrong with the folder
  }
  const r = await (o.homePull ?? ((x) => pullFromHome(x)))(root);
  if (r.state === "timed-out" || r.state === "failed")
    o.err(`fleetctl dispatch: ${r.line}`);
}

const VALUE_FLAGS = new Set([
  "kind",
  "agent",
  "class",
  "model",
  "repo",
  "root",
  "ready-timeout",
  "owner-override",
  "despite-clash",
  "local-server",
  "local-model",
  "local-key",
  "local-on",
  "local-program",
]);
const SWITCHES = new Set([
  "json",
  "no-window",
  "local",
  "show",
  "headless",
  // A piece of a split ticket starts with its brief, not on a copy of the first agent's conversation.
  "new-conversation",
]);

/**
 * The template a dispatch is built from (task P23.SS1.SH1.T5): `--agent`, else the Task's `agent`
 * field, else the template of the assignee's card, else `builder` with a warning. A local route
 * with none named has no template (the route sets the class and model).
 */
function pickTemplate(
  flag: string | undefined,
  taskId: string,
  repoArg: string,
  wantsLocal: boolean,
  o: DispatchCommandOptions,
):
  | {
      template: AgentTemplate;
      source: TemplateSource;
      warnings: string[];
      missingSkills: string[];
      installedPlugins: string[];
      /** The model the Task was prepared with, when the template is the Task's own (task P28.SS4.SH1.T1). */
      model?: string;
    }
  | undefined {
  const repoRoot = findRepoRoot(repoArg, { home: o.home });
  const item = findItem(requirePlan(repoRoot, { home: o.home }), taskId);
  const chosen = chooseTemplateSlug(
    flag,
    item,
    readRoster(o.sandbox?.fleetHome),
  );
  if (chosen === undefined && wantsLocal) return undefined;
  // Once the backfill has run on this plan, a Task with no template is refused (task P23.SS1.SH1.T7).
  if (chosen === undefined && agentsBackfilled(repoRoot, { home: o.home }))
    throw new DispatchError("no_template", noTemplateRefusal(item.id));
  const choice = chosen ?? { slug: FALLBACK_TEMPLATE, source: "fallback" };
  const { template, skills } = loadChosenTemplate(choice, {
    repoRoot,
    ...(o.home === undefined ? {} : { home: o.home }),
    ...(o.skillsDir === undefined ? {} : { skillsDir: o.skillsDir }),
    ...(o.installPlugin === undefined ? {} : { install: o.installPlugin }),
  });
  // A template's skills are wanted (task P10.SS1.SH1.T177): what is missing is said, not refused.
  const missingWarning = missingSkillsWarning(template.slug, skills);
  return {
    template,
    source: choice.source,
    warnings: [
      ...(choice.source === "fallback" ? [fallbackWarning(item.id)] : []),
      ...skills.installed.map(
        (p) => `template ${template.slug}: installed plugin ${p}`,
      ),
      ...(missingWarning === undefined ? [] : [missingWarning]),
    ],
    missingSkills: skills.missing.map((m) => m.name),
    installedPlugins: skills.installed,
    ...(choice.source === "task" && item.prepared?.model !== undefined
      ? { model: item.prepared.model }
      : {}),
  };
}

/** The lines the dispatch result prints for a template's effort, tools and MCP servers. */
export function limitsLines(l: DispatchedLimits | undefined): string[] {
  if (l === undefined) return [];
  const who = l.template === undefined ? "limits" : `template ${l.template}`;
  return [
    ...l.applied.map((a) => `${who}: ${a}`),
    ...l.notSupported.map((n) => `${who}: not supported: ${n}`),
  ];
}

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof DispatchError) return { kind: e.kind, message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  if (e instanceof PlanError) return { kind: "plan", message: e.message };
  if (e instanceof CharterError)
    return { kind: "charter", message: e.problems.join("; ") };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

/** Run `fleetctl dispatch ...`; returns the exit code. */
export async function runDispatchCommand(
  args: string[],
  o: DispatchCommandOptions,
): Promise<number> {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string?];
    if (SWITCHES.has(key) && inline === undefined) flags.set(key, true);
    else if (VALUE_FLAGS.has(key)) {
      const value = inline ?? args[++i];
      if (value === undefined) {
        o.err(`option --${key} needs a value`);
        o.err(DISPATCH_USAGE);
        return 1;
      }
      flags.set(key, value);
    } else {
      o.err(`unknown option ${a}`);
      o.err(DISPATCH_USAGE);
      return 1;
    }
  }
  if (positional.length !== 1) {
    o.err(DISPATCH_USAGE);
    return 1;
  }
  const json = flags.has("json");
  const str = (k: string) =>
    typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined;
  // --root is the name every other fleetctl command uses for the project; --repo is the same.
  const repoArg = str("root") ?? str("repo") ?? ".";
  const report = (e: unknown): number => {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl dispatch: ${body.kind}: ${body.message}`);
    return 1;
  };

  let session: HcSession | undefined;
  try {
    const kind = (str("kind") ?? "build") as BriefKind;
    if (!(BRIEF_KINDS as readonly string[]).includes(kind))
      throw new DispatchError(
        "usage",
        `--kind: expected one of ${BRIEF_KINDS.join(", ")}, got "${kind}"`,
      );
    const readySeconds = str("ready-timeout");
    if (readySeconds !== undefined && !/^[1-9]\d*$/.test(readySeconds))
      throw new DispatchError(
        "usage",
        `--ready-timeout: expected whole seconds, got "${readySeconds}"`,
      );
    // The owner's word past the plan gate (task P30.SS1.SH1.T40) is his alone, as at `task accept` and `ship merge`.
    const ownerOverride = str("owner-override");
    if (ownerOverride !== undefined) {
      if (ownerOverride.trim() === "")
        throw new DispatchError(
          "usage",
          "--owner-override needs the owner's words",
        );
      const { callerContext } = await import("./window-proof-cli.ts");
      const { notOwner } = await import("./window-proof.ts");
      const why = notOwner(await callerContext(o));
      if (why !== null)
        throw new DispatchError(
          "not_owner",
          `${why}; only the owner passes --owner-override, from the owner's own terminal. Nothing was started`,
        );
    }
    // An agent template (task P23.SS1.SH1.T3): its class and model unless named here, and its
    // effort, tool allow list and MCP servers on this launch.
    // Not the plan home: the Task may have been made there a moment ago (task P10.SS1.SH1.T97);
    // the Task's `agent` field is read from it, so it is pulled first.
    // An unknown --class is the first thing said, as before the plan is read.
    if (str("class") !== undefined) findShipClass(str("class") as string);
    await pullHome(repoArg, o);
    const wantsLocal = [...flags.keys()].some(
      (k) => k === "local" || k.startsWith("local-"),
    );
    const picked = pickTemplate(
      str("agent"),
      positional[0] as string,
      repoArg,
      wantsLocal,
      o,
    );
    const template = picked?.template;
    // A model is one class's: on another class the prepared one says nothing.
    const model =
      str("model") ??
      (str("class") === undefined || str("class") === template?.class
        ? picked?.model
        : undefined);
    const run =
      picked === undefined
        ? undefined
        : runChoice(
            picked.template,
            {
              ...(str("class") === undefined ? {} : { class: str("class") }),
              ...(model === undefined ? {} : { model }),
            },
            findShipClass,
            picked.source === "fallback",
          );
    // The owner's provider routes (P8.SS1.SH1.T57): a local (oMLX) route runs only through
    // OpenCode, so a class that breaks that is refused before anything else is read or made.
    const named = run?.className ?? str("class");
    if (named !== undefined) {
      const broken = providerRouteProblem(named, wantsLocal);
      if (broken !== null) throw new DispatchError("provider_route", broken);
    }
    // A local route: the flags over the fleet home's local-route.json.
    const localRoute = routeFromFlags(flags, { home: o.home });
    // The harness: the one named, else OpenCode for a local route, else the charter's default.
    let className =
      named ?? (localRoute === null ? undefined : LOCAL_ROUTE_HARNESS);
    if (className === undefined) {
      const repo = findRepoRoot(repoArg, { home: o.home });
      className = loadCharter(repo, { home: o.home }).charter.ship
        .default_class;
    }
    const shipClass = findShipClass(className);
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    // Headless unless asked (task P10.SS1.SH1.T171): `--show`, or the fleet setting
    // `agents_in_window: "on"`, gives the Commander a tab in the Herdr window.
    const show = agentsInWindow(
      flags.has("show")
        ? { show: true }
        : flags.has("headless")
          ? { show: false }
          : {},
    );
    const window =
      !show || flags.has("no-window")
        ? undefined
        : o.window === null
          ? undefined
          : (o.window ?? herdrAppWindow());
    const input: DispatchInput = {
      task: positional[0] as string,
      repo: repoArg,
      kind,
      kindNamed: str("kind") !== undefined,
      shipClass,
      // On a local route the model is the route's, picked by --local-model.
      model:
        localRoute === null
          ? run === undefined
            ? str("model")
            : run.model
          : undefined,
      ...(localRoute === null ? {} : { localRoute }),
      ...(picked === undefined || template === undefined
        ? {}
        : {
            template: {
              template,
              source: picked.source,
              tryIt: picked.source !== "fallback",
              warnings: picked.warnings,
              missingSkills: picked.missingSkills,
              installedPlugins: picked.installedPlugins,
            },
            limits: {
              template: template.slug,
              effort: template.effort,
              tools: template.tools.allow,
              mcp: template.tools.mcp,
              readOnly: template.tools.read_only,
            },
          }),
      ...(readySeconds === undefined
        ? {}
        : { readyTimeoutMs: Number(readySeconds) * 1000 }),
      ...(ownerOverride === undefined ? {} : { ownerOverride }),
      ...(str("despite-clash") === undefined
        ? {}
        : { clashReason: str("despite-clash") }),
      show,
    };
    const deps: DispatchDeps = {
      home: o.home,
      window,
      // A Commander route that names a local model is checked first: when its server is
      // away the charter says whether the next model is used or the Ship is held.
      routeGate: commanderGate({ home: o.home, probe: o.probe }),
      routing: makeRouting({ client, home: o.home }),
      ...(o.local === undefined ? {} : { local: o.local }),
      ...(o.sandbox === undefined ? {} : { sandbox: o.sandbox }),
      ...(o.skillsDir === undefined ? {} : { skillsDir: o.skillsDir }),
      ...(o.disk === undefined ? {} : { disk: o.disk }),
    };
    // A piece of a ticket split while its agent worked starts on a copy of that agent's conversation (P33.SS1.SH2.T3).
    const root = findRepoRoot(repoArg, { home: o.home });
    const order = copyOrder(
      findItem(requirePlan(root, { home: o.home }), input.task),
    );
    const r =
      order === undefined
        ? await dispatchTask(client, input, deps)
        : await startPiece(client, input, order, {
            ...(o.home === undefined ? {} : { home: o.home }),
            ...o.fork,
            fresh: flags.has("new-conversation") || localRoute !== null,
            dispatchDeps: deps,
          });
    for (const w of r.warnings) o.err(`fleetctl dispatch: ${w}`);
    if (json) o.out(JSON.stringify(r, null, 2));
    else {
      o.out(
        `dispatched ${r.task} as ${r.address} (${r.class}${localRoute === null ? "" : ` on the local model ${localRoute.model}`}) in ${r.berth.path}; space ${r.space}, tab ${r.tab}`,
      );
      o.out(
        `starts from commit ${r.berth.commit.slice(0, 12)}${r.berth.base === undefined ? "" : ` (${r.berth.base})`}`,
      );
      if (r.template !== undefined)
        o.out(
          `template ${r.template.slug} (${sourceWords(r.template.source, r.task)})`,
        );
      for (const line of limitsLines(r.limits)) o.out(line);
    }
    return 0;
  } catch (e) {
    return report(e);
  } finally {
    session?.close();
  }
}
