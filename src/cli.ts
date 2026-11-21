#!/usr/bin/env bun
import { homedir } from "node:os";
import { dirname } from "node:path";
import { runAgentCommand } from "./agent-cli.ts";
import { runLintCommand } from "./agents-lint.ts";
import { berthMain } from "./berth-cli.ts";
import { runBriefCommand } from "./brief.ts";
import { runCaptainCommand } from "./captain-cli.ts";
import { CharterError, charterWarnings, loadCharter } from "./charter.ts";
import { CommissionError, commission } from "./commission.ts";
import { runDecommissionCommand } from "./decommission.ts";
import { runDevCommand } from "./dev-gate.ts";
import { runDispatchCommand } from "./dispatch-cli.ts";
import { runDoctorCommand } from "./doctor.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { runEventsCommand } from "./events-cli.ts";
import { runFighterCommand } from "./fighter-cli.ts";
import { extractFleetFlag, runFleetCommand, runInFleet } from "./fleets.ts";
import { runPrCommand } from "./forge.ts";
import { runPrListCommand } from "./pr-list.ts";
import { runPrVerifyCommand } from "./pr-verify.ts";
import { runGateCommand } from "./gate.ts";
import { runHcCommand } from "./hc-cli.ts";
import { invokedAsHp, runHpCommand } from "./hp.ts";
import { runHqCommand } from "./hq.ts";
import {
  runAnswerCommand,
  runBearingsCommand,
  runHoldCommand,
} from "./hold.ts";
import { runImportCommand } from "./import-firstmate.ts";
import { runInboxCommand } from "./inbox.ts";
import { runMemoryCommand } from "./memory-cli.ts";
import { LedgerError } from "./ledger.ts";
import { runProjectCommand, runSourceCommand } from "./project-cli.ts";
import { runRosterCommand } from "./roster.ts";
import { runMailboxCommand } from "./mailbox.ts";
import { MEMORY_COMMANDS, runTeamMemoryCommand } from "./team-memory.ts";
import { runPlanCommand } from "./plan-command.ts";
import { ReportError, report } from "./report.ts";
import { runReportQuery } from "./report-cli.ts";
import { runMigrate } from "./migrate.ts";
import { runRouteCommand } from "./route.ts";
import {
  runApiWithSecret,
  runGitWithSecret,
  runWithSecrets,
} from "./secret-run.ts";
import { runSecretCommand } from "./secret-store.ts";
import { runShipCommand } from "./ship-cli.ts";
import { runSkillsLint } from "./skills-lint.ts";
import { runScreenCommand } from "./screen-helpers.ts";
import { runRemoteSnapshotCommand, runScreenFleet } from "./screen-fleet.ts";
import { runScreenSnapshot } from "./screen-snapshot.ts";
import { runSpendCommand } from "./spend.ts";
import { runSpendPanelCommand } from "./spend-panel.ts";
import { runExecCommand, runSectorCommand } from "./sector.ts";
import { runTeardownCommand } from "./teardown-cli.ts";
import { getVersion } from "./version.ts";
import { runWakeCommand } from "./wake-cli.ts";
import { runWatchCommand } from "./watch-cli.ts";
import { runApprovalCommand } from "./approvals.ts";
import { runTopologyCommand } from "./topology.ts";
import { runBoardCommand } from "./board-cli.ts";
import { runInstallCommand } from "./install.ts";
import { runUpgradeCommand } from "./upgrade.ts";
import { runColorsCommand } from "./colors.ts";

const REPORT_USAGE = "Usage: fleetctl report <state> <line> [--key <slug>]";

async function runReport(
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const rest: string[] = [];
  let key: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--key") {
      key = args[++i];
      if (key === undefined) {
        err(REPORT_USAGE);
        return 1;
      }
    } else if (a.startsWith("--key=")) key = a.slice(6);
    else rest.push(a);
  }
  if (rest.length !== 2) {
    err(REPORT_USAGE);
    return 1;
  }
  try {
    const r = await report({
      state: rest[0] as string,
      line: rest[1] as string,
      key,
    });
    out(`reported ${rest[0]}: ${r.record.id}`);
    if (r.mirrorError)
      err(`fleetctl report: mirror not updated: ${r.mirrorError}`);
    return 0;
  } catch (e) {
    if (e instanceof ReportError || e instanceof LedgerError) {
      err(`fleetctl report: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/** Run the command line and return the process exit code. */
export function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): number | Promise<number> {
  // `--fleet <sector>` runs the command in that other fleet through herdr-core.
  const fleetFlag = extractFleetFlag(args);
  if (fleetFlag.error !== undefined) {
    err(fleetFlag.error);
    return 1;
  }
  // Another fleet's snapshot is assembled here when its fleetctl is older (plan task 157).
  if (
    fleetFlag.fleet !== undefined &&
    fleetFlag.rest[0] === "screen" &&
    fleetFlag.rest[1] === "snapshot"
  )
    return runRemoteSnapshotCommand(fleetFlag.fleet, fleetFlag.rest.slice(2), {
      out,
      err,
    });
  if (fleetFlag.fleet !== undefined)
    return runInFleet(fleetFlag.fleet, fleetFlag.rest, {
      out,
      err,
      cwd: fleetFlag.cwd,
    });
  // Words after `--` belong to a program fleetctl runs (`exec --on m -- git --version`).
  const own = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  if (own.includes("--version") || own.includes("-v")) {
    out(getVersion());
    return 0;
  }
  if (args[0] === "hp")
    return runHpCommand(args.slice(1), {
      run: (a) => main(a, out, err),
      out,
      err,
      binDir: import.meta.dir.includes("src")
        ? undefined
        : dirname(process.execPath),
    });
  if (args[0] === "berth") return berthMain(args.slice(1), out, err);
  if (args[0] === "commission") {
    if (args.length > 2) {
      err("Usage: fleetctl commission [path]");
      return 1;
    }
    try {
      const { root, changes } = commission(args[1] ?? ".");
      if (changes.length === 0)
        out(`no changes: ${root} is already commissioned`);
      else for (const c of changes) out(c);
      return 0;
    } catch (e) {
      if (e instanceof CommissionError) {
        err(`fleetctl commission: ${e.message}`);
        return 1;
      }
      throw e;
    }
  }
  if (args[0] === "charter") {
    if (args[1] !== "check" || args.length > 3) {
      err("Usage: fleetctl charter check [path]");
      return 1;
    }
    try {
      const { file, charter } = loadCharter(args[2] ?? ".", {
        home: homedir(),
      });
      for (const warning of charterWarnings(file, charter, { home: homedir() }))
        err(`fleetctl charter check: warning: ${warning}`);
      out(`charter ok: ${file}`);
      return 0;
    } catch (e) {
      if (e instanceof CharterError) {
        for (const problem of e.problems)
          err(`fleetctl charter check: ${problem}`);
        return 1;
      }
      throw e;
    }
  }
  if (args[0] === "report" && args[1] === "daily")
    return runReportQuery("daily", args.slice(2), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "usage" || args[0] === "stats")
    return runReportQuery(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "screen" && args[1] === "snapshot")
    return runScreenSnapshot(args.slice(2), {
      run: (a, o, e) => main(a, o, e),
      out,
      err,
    });
  if (args[0] === "screen" && args[1] === "fleet")
    return runScreenFleet(args.slice(2), {
      run: (a, o, e) => main(a, o, e),
      out,
      err,
    });
  if (args[0] === "screen") return runScreenCommand(args.slice(1), out, err);
  if (args[0] === "report") return runReport(args.slice(1), out, err);
  if (
    args[0] === "project" ||
    (args[0] === "spacedock" && args[1] !== "ls" && args[1] !== "list")
  )
    return runProjectCommand(args.slice(1), { out, err });
  if (args[0] === "source")
    return runSourceCommand(args.slice(1), { out, err });
  if (
    args[0] === "agent" &&
    ["join", "set", "list", "rm", "remove", "lead", "card"].includes(
      args[1] ?? "",
    )
  )
    return runRosterCommand(args[1] as string, args.slice(2), { out, err });
  if (args[0] === "spacedock") {
    const sub = args[1];
    if (sub === "ls" || sub === "list") {
      const rest = args.slice(2);
      const isJson = rest.includes("--json");
      const list = listSpacedocks();
      if (isJson) {
        out(JSON.stringify(list, null, 2));
      } else {
        if (list.length === 0) {
          out("no spacedocks registered");
        } else {
          for (const s of list) {
            const flag = s.exists ? "" : " (missing)";
            out(`${s.name.padEnd(20)} ${s.path}${flag}`);
          }
        }
      }
      return 0;
    }
    err("Usage: fleetctl spacedock ls [--json]");
    return 1;
  }
  if (args[0] === "plan" || args[0] === "task")
    return runPlanCommand(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "board")
    return runBoardCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "hold")
    return runHoldCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "answer")
    return runAnswerCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "bearings")
    return runBearingsCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "brief")
    return runBriefCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "import")
    return runImportCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "inbox")
    return runInboxCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "say" || args[0] === "thread" || args[0] === "mailbox")
    return runMailboxCommand(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "doctor")
    return runDoctorCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "decommission")
    return runDecommissionCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "secret")
    return runSecretCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "run")
    return runWithSecrets(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "api")
    return runApiWithSecret(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "git")
    return runGitWithSecret(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "ship")
    return runShipCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "hq") return runHqCommand(args.slice(1), { out, err });
  if (args[0] === "hc") return runHcCommand(args.slice(1), { out, err });
  if (args[0] === "sector")
    return runSectorCommand(args.slice(1), { out, err });
  if (args[0] === "exec") return runExecCommand(args.slice(1), { out, err });
  if (args[0] === "events") {
    // Ctrl-C ends the watch the way --timeout does.
    const stop = new AbortController();
    const onSigint = () => stop.abort();
    process.once("SIGINT", onSigint);
    return runEventsCommand(args.slice(1), {
      out,
      err,
      signal: stop.signal,
    }).finally(() => process.off("SIGINT", onSigint));
  }
  if (args[0] === "watch") {
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    process.once("SIGTERM", () => stop.abort());
    return runWatchCommand(args.slice(1), { out, err, signal: stop.signal });
  }
  if (args[0] === "migrate")
    return runMigrate(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "route")
    return runRouteCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "spend" && args[1] === "panel")
    return runSpendPanelCommand(args.slice(2), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "spend")
    return runSpendCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "wake") return runWakeCommand(args.slice(1), { out, err });
  if (
    args[0] === "pr" &&
    (args[1] === "verify" || args[1] === "approve" || args[1] === "merge")
  )
    return runPrVerifyCommand(args[1], args.slice(2), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "pr" && args[1] === "list")
    return runPrListCommand(args.slice(2), { out, err, home: homedir() });
  if (args[0] === "pr")
    return runPrCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "gate")
    return runGateCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "agent") return runAgentCommand(args.slice(1), { out, err });
  if (args[0] === "dispatch")
    return runDispatchCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "lint")
    return args[1] === "skills"
      ? runSkillsLint(args.slice(2), { out, err })
      : runLintCommand(args.slice(1), { out, err });
  if (args[0] === "fighter")
    return runFighterCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "captain")
    return runCaptainCommand(args.slice(1), { out, err, home: homedir() });
  if ((MEMORY_COMMANDS as readonly string[]).includes(args[0] as string))
    return runTeamMemoryCommand(
      args[0] as (typeof MEMORY_COMMANDS)[number],
      args.slice(1),
      { out, err, home: homedir() },
    );
  if (args[0] === "memory")
    return runMemoryCommand(args.slice(1), { out, err });
  if (args[0] === "fleet") return runFleetCommand(args.slice(1), { out, err });
  if (args[0] === "topology")
    return runTopologyCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "dev") return runDevCommand(args.slice(1), { out, err });
  if (args[0] === "teardown" || args[0] === "recover")
    return runTeardownCommand(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  if (
    args[0] === "ask" ||
    args[0] === "approve" ||
    args[0] === "reject" ||
    args[0] === "wait-approval"
  ) {
    if (args[0] === "wait-approval") {
      const stop = new AbortController();
      const onStop = () => stop.abort();
      process.once("SIGINT", onStop);
      process.once("SIGTERM", onStop);
      return runApprovalCommand(args[0], args.slice(1), {
        out,
        err,
        home: homedir(),
        signal: stop.signal,
      }).finally(() => {
        process.off("SIGINT", onStop);
        process.off("SIGTERM", onStop);
      });
    }
    return runApprovalCommand(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  }
  // A help request (no arguments, --help, -h, help) prints to stdout and exits 0; an unknown command is an
  // error: the usage goes to stderr and the exit code is 1.
  const helpRequested =
    args.length === 0 ||
    (args.length === 1 &&
      (args[0] === "--help" || args[0] === "-h" || args[0] === "help"));
  if (args[0] === "install")
    return runInstallCommand(args.slice(1), {
      out,
      err,
      srcDir: import.meta.dir,
      execPath: process.execPath,
    });
  if (args[0] === "upgrade")
    return runUpgradeCommand(args.slice(1), {
      out,
      err,
      srcDir: import.meta.dir,
      execPath: process.execPath,
    });
  if (args[0] === "colors")
    return runColorsCommand(args.slice(1), { out, err, home: homedir() });
  (helpRequested ? out : err)(
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls|show|set|rm (or project ...) | source add|set|ls|show|rm | agent join|set|list|rm|lead|card | berth get|return|ls | report <state> <line> [--key <slug>] | plan <verb> | task <verb> | hold <task>|answer|defer|list | answer <id> [--option O] [--words W] | bearings [--json|--schema] | brief render --task <id> [--kind build|scout] | import firstmate <home> [--on <sector>] [--dry-run] [--json] | inbox send|list|ack | doctor [path] [--fix] | decommission [path] [--force] | secret set|get|list|remove|share | run --secret <name> -- <program> | api <url> --secret <name> | git --secret <name> -- <git args> | sector ls [--json] | sector here [--json] | sector import [--file <ssh-config>] [--dry-run] [--json] | exec --on <sector> -- <program> [args...] | hc discover|status [--json] | agent ls|launch|close | events [--terminal T] [--label k=v] [--json] [--count N] [--timeout S] | dispatch <task> [--kind build|scout] [--class C] [--model M] | teardown <task> [--force] | recover | watch [--background] | watch stop|status|supervisor|manual-stop|reset-restarts | lint agents [file] | lint skills [folder|file] | dev gate 1 | dev gate 2 [--window S] | dev gate 3 [--mod F] | dev gate 4 | dev gate 5 | dev zero-token [--class C] [--window S] | ship launch <sprint-id> [--class C] [--budget USD] [--captain] | ship signoff <sprint-id> <words> | ship land <sprint-id> | ship ls [--json] | ship show <sprint-id> | ship merge <task> | ship report <state> <line> [--ship <sprint-id>] [--key <slug>] | ship resume <sprint-id> [--budget USD] [--daily USD] [--weekly USD] [--monthly USD] | fighter launch|accept|ls|reservations | fleet ls [--json] | migrate starfleet-command --to <sector> [--dry-run] [--copy] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate --undo | migrate --finish [--yes] | fleet home [--json] | topology [--local] [--json] | route status|detect|start|stop|sync|use|harden|tunnel|provider|complete|usage|shield|refused|resolve|prove | spend [--by spacedock|ship|rank|task] [--since D] [--until D] [--ship <sprint-id>] [--reconcile] [--json] | spend panel [--date D] [--json] | wake ls|hook|deliver | captain start|stop|send|ack <sprint-id> | pr create --task <id>|--ship <id> | pr verify|approve|merge --task <id>|--ship <id> | pr list [--json] | hq [--class C] [--model M] [--cwd DIR] [--json] | gate status [--json] | gate run <task> | report daily [--date D] [--json] | usage [--since D] [--json] | stats [--json] | say <to> <text> | thread <id> | mailbox inbox|ack|view | decide <decision> [--why <reason>] | remember <text> | recall <word> | search <phrase> | memory status [--json]|designate|adopt|hub start|writer claim|release|file report|file decision|hooks install --harness H|conduit create|ls|rm|route|sitrep|file|search|queue|flush|backup [--json] | ask <prompt> | approve <id> | reject <id> | wait-approval <id> | screen activity <request> <response> | screen write-tree <bundle> <root> | screen sleep <ms> | board [--json] [--root <path>] | hp <hp command>|install [--dir D] | install ui [--ui-dir D] [--home D] [--force] [--json] | upgrade [--to <path>] [--home D] [--ui-dir D] | colors [none|nightdrive|lcars] [--home D] [--no-apply] [--json] (any command in another fleet: fleetctl --fleet <sector> <command>)",
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls|show|set|rm (or project ...) | source add|set|ls|show|rm | agent join|set|list|rm|lead|card | berth get|return|ls | report <state> <line> [--key <slug>] | plan <verb> | task <verb> | hold <task>|answer|defer|list | answer <id> [--option O] [--words W] | bearings [--json|--schema] | brief render --task <id> [--kind build|scout] | import firstmate <home> [--on <sector>] [--dry-run] [--json] | inbox send|list|ack | doctor [path] [--fix] | decommission [path] [--force] | secret set|get|list|remove|share | run --secret <name> -- <program> | api <url> --secret <name> | git --secret <name> -- <git args> | sector ls [--json] | sector import [--file <ssh-config>] [--dry-run] [--json] | exec --on <sector> -- <program> [args...] | hc discover|status [--json] | agent ls|launch|close | events [--terminal T] [--label k=v] [--json] [--count N] [--timeout S] | dispatch <task> [--kind build|scout] [--class C] [--model M] | teardown <task> [--force] | recover | watch [--background] | watch stop|status|supervisor|manual-stop|reset-restarts | lint agents [file] | lint skills [folder|file] | dev gate 1 | dev gate 2 [--window S] | dev gate 3 [--mod F] | dev gate 4 | dev gate 5 | dev zero-token [--class C] [--window S] | ship launch <sprint-id> [--class C] [--budget USD] [--captain] | ship signoff <sprint-id> <words> | ship land <sprint-id> | ship ls [--json] | ship show <sprint-id> | ship merge <task> | ship report <state> <line> [--ship <sprint-id>] [--key <slug>] | ship resume <sprint-id> [--budget USD] [--daily USD] [--weekly USD] [--monthly USD] | fighter launch|accept|ls|reservations | fleet ls [--json] | migrate starfleet-command --to <sector> [--dry-run] [--copy] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate --undo | migrate --finish [--yes] | fleet home [--json] | topology [--local] [--json] | route status|detect|start|stop|sync|use|harden|tunnel|provider|complete|usage|shield|refused|resolve|prove | spend [--by spacedock|ship|rank|task] [--since D] [--until D] [--ship <sprint-id>] [--reconcile] [--json] | spend panel [--date D] [--json] | wake ls|hook|deliver | captain start|stop|send|ack <sprint-id> | pr create --task <id>|--ship <id> | pr verify|approve|merge --task <id>|--ship <id> | pr list [--json] | hq [--class C] [--model M] [--cwd DIR] [--json] | gate status [--json] | gate run <task> | report daily [--date D] [--json] | usage [--since D] [--json] | stats [--json] | say <to> <text> | thread <id> | mailbox inbox|ack|view | decide <decision> [--why <reason>] | remember <text> | recall <word> | search <phrase> | memory status [--json]|designate|adopt|hub start|writer claim|release|file report|file decision|hooks install --harness H|conduit create|ls|rm|route|sitrep|file|search|queue|flush|backup [--json] | ask <prompt> | approve <id> | reject <id> | wait-approval <id> | screen activity <request> <response> | screen write-tree <bundle> <root> | screen sleep <ms> | board [--json] [--root <path>] | hp <hp command>|install [--dir D] | install ui [--ui-dir D] [--home D] [--force] [--json] | colors [none|nightdrive|lcars] [--home D] [--no-apply] [--json] (any command in another fleet: fleetctl --fleet <sector> <command>)",
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls|show|set|rm (or project ...) | source add|set|ls|show|rm | agent join|set|list|rm|lead|card | berth get|return|ls | report <state> <line> [--key <slug>] | plan <verb> | task <verb> | hold <task>|answer|defer|list | answer <id> [--option O] [--words W] | bearings [--json|--schema] | brief render --task <id> [--kind build|scout] | import firstmate <home> [--on <sector>] [--dry-run] [--json] | inbox send|list|ack | doctor [path] [--fix] | decommission [path] [--force] | secret set|get|list|remove|share | run --secret <name> -- <program> | api <url> --secret <name> | git --secret <name> -- <git args> | sector ls [--json] | sector here [--json] | sector import [--file <ssh-config>] [--dry-run] [--json] | exec --on <sector> -- <program> [args...] | hc discover|status [--json] | agent ls|launch|close | events [--terminal T] [--label k=v] [--json] [--count N] [--timeout S] | dispatch <task> [--kind build|scout] [--class C] [--model M] | teardown <task> [--force] | recover | watch [--background] | watch stop|status|supervisor|manual-stop|reset-restarts | lint agents [file] | lint skills [folder|file] | dev gate 1 | dev gate 2 [--window S] | dev gate 4 | dev zero-token [--class C] [--window S] | ship launch <sprint-id> [--class C] [--budget USD] [--captain] | ship signoff <sprint-id> <words> | ship land <sprint-id> | ship ls [--json] | ship show <sprint-id> | ship merge <task> | ship report <state> <line> [--ship <sprint-id>] [--key <slug>] | ship resume <sprint-id> [--budget USD] [--daily USD] [--weekly USD] [--monthly USD] | fighter launch|accept|ls|reservations | fleet ls [--json] | migrate starfleet-command --to <sector> [--dry-run] [--copy] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate --undo | migrate --finish [--yes] | fleet home [--json] | topology [--local] [--json] | route status|detect|start|stop|sync|use|harden|tunnel|provider|complete|usage|shield|refused|resolve|prove | spend [--by spacedock|ship|rank|task] [--since D] [--until D] [--ship <sprint-id>] [--reconcile] [--json] | spend panel [--date D] [--json] | wake ls|hook|deliver | captain start|stop|send|ack <sprint-id> | pr create --task <id>|--ship <id> | pr verify|approve|merge --task <id>|--ship <id> | pr list [--json] | hq [--class C] [--model M] [--cwd DIR] [--json] | gate status [--json] | gate run <task> | report daily [--date D] [--json] | usage [--since D] [--json] | stats [--json] | say <to> <text> | thread <id> | mailbox inbox|ack|view | decide <decision> [--why <reason>] | remember <text> | recall <word> | search <phrase> | memory status [--json]|designate|adopt|hub start|writer claim|release|file report|file decision|hooks install --harness H|conduit create|ls|rm|route|sitrep|file|search|queue|flush|backup [--json] | ask <prompt> | approve <id> | reject <id> | wait-approval <id> | screen activity <request> <response> | screen write-tree <bundle> <root> | screen sleep <ms> | board [--json] [--root <path>] | hp <hp command>|install [--dir D] | install ui [--ui-dir D] [--home D] [--force] [--json] | colors [none|nightdrive|lcars] [--home D] [--no-apply] [--json] (any command in another fleet: fleetctl --fleet <sector> <command>)",
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls|show|set|rm (or project ...) | source add|set|ls|show|rm | agent join|set|list|rm|lead|card | berth get|return|ls | report <state> <line> [--key <slug>] | plan <verb> | task <verb> | hold <task>|answer|defer|list | answer <id> [--option O] [--words W] | bearings [--json|--schema] | brief render --task <id> [--kind build|scout] | import firstmate <home> [--on <sector>] [--dry-run] [--json] | inbox send|list|ack | doctor [path] [--fix] | decommission [path] [--force] | secret set|get|list|remove|share | run --secret <name> -- <program> | api <url> --secret <name> | git --secret <name> -- <git args> | sector ls [--json] | sector here [--json] | sector import [--file <ssh-config>] [--dry-run] [--json] | exec --on <sector> -- <program> [args...] | hc discover|status [--json] | agent ls|launch|close | events [--terminal T] [--label k=v] [--json] [--count N] [--timeout S] | dispatch <task> [--kind build|scout] [--class C] [--model M] | teardown <task> [--force] | recover | watch [--background] | watch stop|status|supervisor|manual-stop|reset-restarts | lint agents [file] | lint skills [folder|file] | dev gate 1 | dev gate 2 [--window S] | dev gate 4 | dev zero-token [--class C] [--window S] | ship launch <sprint-id> [--class C] [--budget USD] [--captain] | ship signoff <sprint-id> <words> | ship land <sprint-id> | ship ls [--json] | ship show <sprint-id> | ship merge <task> | ship report <state> <line> [--ship <sprint-id>] [--key <slug>] | ship resume <sprint-id> [--budget USD] [--daily USD] [--weekly USD] [--monthly USD] | fighter launch|accept|ls|reservations | fleet ls [--json] | migrate starfleet-command --to <sector> [--dry-run] [--copy] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate --undo | migrate --finish [--yes] | fleet home [--json] | topology [--local] [--json] | route status|detect|start|stop|sync|use|harden|tunnel|provider|complete|usage|shield|refused|resolve|prove | spend [--by spacedock|ship|rank|task] [--since D] [--until D] [--ship <sprint-id>] [--reconcile] [--json] | spend panel [--date D] [--json] | wake ls|hook|deliver | captain start|stop|send|ack <sprint-id> | pr create --task <id>|--ship <id> | pr verify|approve|merge --task <id>|--ship <id> | pr list [--json] | hq [--class C] [--model M] [--cwd DIR] [--json] | gate status [--json] | gate run <task> | report daily [--date D] [--json] | usage [--since D] [--json] | stats [--json] | say <to> <text> | thread <id> | mailbox inbox|ack|view | decide <decision> [--why <reason>] | remember <text> | recall <word> | search <phrase> | memory status [--json]|designate|adopt|hub start|writer claim|release|file report|file decision|hooks install --harness H|conduit create|ls|rm|route|sitrep|file|search|queue|flush|backup [--json] | ask <prompt> | approve <id> | reject <id> | wait-approval <id> | screen activity <request> <response> | screen write-tree <bundle> <root> | screen sleep <ms> | board [--json] [--root <path>] | hp <hp command>|install [--dir D] | install ui [--ui-dir D] [--home D] [--force] [--json] | upgrade [--to <path>] [--home D] [--ui-dir D] | colors [none|nightdrive|lcars] [--home D] [--no-apply] [--json] (any command in another fleet: fleetctl --fleet <sector> <command>)",
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls|show|set|rm (or project ...) | source add|set|ls|show|rm | agent join|set|list|rm|lead|card | berth get|return|ls | report <state> <line> [--key <slug>] | plan <verb> | task <verb> | hold <task>|answer|defer|list | answer <id> [--option O] [--words W] | bearings [--json|--schema] | brief render --task <id> [--kind build|scout] | import firstmate <home> [--on <sector>] [--dry-run] [--json] | inbox send|list|ack | doctor [path] [--fix] | decommission [path] [--force] | secret set|get|list|remove|share | run --secret <name> -- <program> | api <url> --secret <name> | git --secret <name> -- <git args> | sector ls [--json] | sector import [--file <ssh-config>] [--dry-run] [--json] | exec --on <sector> -- <program> [args...] | hc discover|status [--json] | agent ls|launch|close | events [--terminal T] [--label k=v] [--json] [--count N] [--timeout S] | dispatch <task> [--kind build|scout] [--class C] [--model M] | teardown <task> [--force] | recover | watch [--background] | watch stop|status|supervisor|manual-stop|reset-restarts | lint agents [file] | lint skills [folder|file] | dev gate 1 | dev gate 2 [--window S] | dev gate 3 [--mod F] | dev gate 4 | dev gate 5 | dev zero-token [--class C] [--window S] | ship launch <sprint-id> [--class C] [--budget USD] [--captain] | ship signoff <sprint-id> <words> | ship land <sprint-id> | ship ls [--json] | ship show <sprint-id> | ship merge <task> | ship report <state> <line> [--ship <sprint-id>] [--key <slug>] | ship resume <sprint-id> [--budget USD] [--daily USD] [--weekly USD] [--monthly USD] | fighter launch|accept|ls|reservations | fleet ls [--json] | migrate starfleet-command --to <sector> [--dry-run] [--copy] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate --undo | migrate --finish [--yes] | fleet home [--json] | topology [--local] [--json] | route status|detect|start|stop|sync|use|harden|tunnel|provider|complete|usage|shield|refused|resolve|prove | spend [--by spacedock|ship|rank|task] [--since D] [--until D] [--ship <sprint-id>] [--reconcile] [--json] | spend panel [--date D] [--json] | wake ls|hook|deliver | captain start|stop|send|ack <sprint-id> | pr create --task <id>|--ship <id> | pr verify|approve|merge --task <id>|--ship <id> | pr list [--json] | hq [--class C] [--model M] [--cwd DIR] [--json] | gate status [--json] | gate run <task> | report daily [--date D] [--json] | usage [--since D] [--json] | stats [--json] | say <to> <text> | thread <id> | mailbox inbox|ack|view | decide <decision> [--why <reason>] | remember <text> | recall <word> | search <phrase> | memory status [--json]|designate|adopt|hub start|writer claim|release|file report|file decision|hooks install --harness H|conduit create|ls|rm|route|sitrep|file|search|queue|flush|backup [--json] | ask <prompt> | approve <id> | reject <id> | wait-approval <id> | screen activity <request> <response> | screen write-tree <bundle> <root> | screen sleep <ms> | screen snapshot --root <path> [--name <spacedock>] | board [--json] [--root <path>] | hp <hp command>|install [--dir D] | install ui [--ui-dir D] [--home D] [--force] [--json] | colors [none|nightdrive|lcars] [--home D] [--no-apply] [--json] (any command in another fleet: fleetctl --fleet <sector> <command>)",
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls|show|set|rm (or project ...) | source add|set|ls|show|rm | agent join|set|list|rm|lead|card | berth get|return|ls | report <state> <line> [--key <slug>] | plan <verb> | task <verb> | hold <task>|answer|defer|list | answer <id> [--option O] [--words W] | bearings [--json|--schema] | brief render --task <id> [--kind build|scout] | import firstmate <home> [--on <sector>] [--dry-run] [--json] | inbox send|list|ack | doctor [path] [--fix] | decommission [path] [--force] | secret set|get|list|remove|share | run --secret <name> -- <program> | api <url> --secret <name> | git --secret <name> -- <git args> | sector ls [--json] | sector here [--json] | sector import [--file <ssh-config>] [--dry-run] [--json] | exec --on <sector> -- <program> [args...] | hc discover|status [--json] | agent ls|launch|close | events [--terminal T] [--label k=v] [--json] [--count N] [--timeout S] | dispatch <task> [--kind build|scout] [--class C] [--model M] | teardown <task> [--force] | recover | watch [--background] | watch stop|status|supervisor|manual-stop|reset-restarts | lint agents [file] | lint skills [folder|file] | dev gate 1 | dev gate 2 [--window S] | dev gate 3 [--mod F] | dev gate 4 | dev gate 5 | dev zero-token [--class C] [--window S] | ship launch <sprint-id> [--class C] [--budget USD] [--captain] | ship signoff <sprint-id> <words> | ship land <sprint-id> | ship ls [--json] | ship show <sprint-id> | ship merge <task> | ship report <state> <line> [--ship <sprint-id>] [--key <slug>] | ship resume <sprint-id> [--budget USD] [--daily USD] [--weekly USD] [--monthly USD] | fighter launch|accept|ls|reservations | fleet ls [--json] | migrate starfleet-command --to <sector> [--dry-run] [--copy] | migrate memory-alpha --to <sector> [--dry-run] [--json] | migrate --undo | migrate --finish [--yes] | fleet home [--json] | topology [--local] [--json] | route status|detect|start|stop|sync|use|harden|tunnel|provider|complete|usage|shield|refused|resolve|prove | spend [--by spacedock|ship|rank|task] [--since D] [--until D] [--ship <sprint-id>] [--reconcile] [--json] | spend panel [--date D] [--json] | wake ls|hook|deliver | captain start|stop|send|ack <sprint-id> | pr create --task <id>|--ship <id> | pr verify|approve|merge --task <id>|--ship <id> | pr list [--json] | hq [--class C] [--model M] [--cwd DIR] [--json] | gate status [--json] | gate run <task> | report daily [--date D] [--json] | usage [--since D] [--json] | stats [--json] | say <to> <text> | thread <id> | mailbox inbox|ack|view | decide <decision> [--why <reason>] | remember <text> | recall <word> | search <phrase> | memory status [--json]|designate|adopt|hub start|writer claim|release|file report|file decision|hooks install --harness H|conduit create|ls|rm|route|sitrep|file|search|queue|flush|backup [--json] | ask <prompt> | approve <id> | reject <id> | wait-approval <id> | screen activity <request> <response> | screen write-tree <bundle> <root> | screen sleep <ms> | screen snapshot --root <path> [--name <spacedock>] [--events] | screen fleet [--snapshots] [--stats-path <path>] | board [--json] [--root <path>] | hp <hp command>|install [--dir D] | install ui [--ui-dir D] [--home D] [--force] [--json] | upgrade [--to <path>] [--home D] [--ui-dir D] | colors [none|nightdrive|lcars] [--home D] [--no-apply] [--json] (any command in another fleet: fleetctl --fleet <sector> <command>)",
  );
  return helpRequested ? 0 : 1;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  // Started as `hp` (a copy of the binary under that name): same as `fleetctl hp ...`.
  const hp = invokedAsHp(process.argv0) || invokedAsHp(process.execPath);
  process.exit(await main(hp ? ["hp", ...argv] : argv));
}
