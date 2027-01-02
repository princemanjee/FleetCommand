#!/usr/bin/env bun
import { homedir } from "node:os";
import { dirname } from "node:path";
import { runAcpHost } from "./acp-host.ts";
import { runAdmiralCommand } from "./admiral-cli.ts";
import { runAgentCommand } from "./agent-cli.ts";
import { runKitCommand } from "./agent-kits.ts";
import { runFromStories } from "./agent-stories.ts";
import { runTemplateDraft } from "./agent-template-draft.ts";
import { runTemplateNew } from "./agent-template-new.ts";
import { runTemplateCommand } from "./agent-templates.ts";
import { runLintCommand } from "./agents-lint.ts";
import { runApprovalCommand } from "./approvals.ts";
import { oldSpelling } from "./args.ts";
import { runAssimilationCommand } from "./assimilation-cli.ts";
import { runScreenAssimilations } from "./assimilations.ts";
import { berthMain } from "./berth-cli.ts";
import { runSandboxCommand } from "./berth-sandbox.ts";
import { runBoardCommand } from "./board-cli.ts";
import { doneScopeWarnings } from "./branch-scope.ts";
import { runBriefCommand } from "./brief.ts";
import { runBugCommand } from "./bugs-cli.ts";
import { runCaptainCommand } from "./captain-cli.ts";
import { runChainCommand } from "./chain-cli.ts";
import {
  CharterError,
  charterRepoProblems,
  charterWarnings,
  loadCharter,
} from "./charter.ts";
import { runChatFetch } from "./chat-fetch.ts";
import { runChatCommand } from "./chat-files.ts";
import { runClashesCommand } from "./clashes-cli.ts";
import {
  cachedStraysFor,
  findStrayClones,
  homeElsewhere,
  readStrayCache,
  recordStrays,
  remoteOf,
  sameFolder,
} from "./clones.ts";
import { runColorsCommand } from "./colors.ts";
import { runGuardCommand } from "./command-guard-cli.ts";
import { CommissionError, commission } from "./commission.ts";
import { runCommodoreCommand } from "./commodore-cli.ts";
import { runConsolidateCommand } from "./consolidate.ts";
import { runCursorDriver } from "./cursor-driver.ts";
import {
  type DecisionOption,
  optionsFromFlags,
  withFallback,
} from "./decision-options.ts";
import { runDecommissionCommand } from "./decommission.ts";
import { readOnlyRefusal } from "./deep-search.ts";
import { runDeltaCommand } from "./delta-cli.ts";
import { runDevEntry } from "./dev-entry.ts";
import { runDirectorCommand } from "./director-cli.ts";
import { runDispatchCommand } from "./dispatch-cli.ts";
import { runDoctorCommand } from "./doctor.ts";
import { runEventsCommand } from "./events-cli.ts";
import { inFeedThread, runFeedThread } from "./feeds.ts";
import { runFighterCommand } from "./fighter-cli.ts";
import {
  getFleetHome,
  listSpacedocks,
  UnreadableRegistryError,
} from "./fleet-home.ts";
import { runSyncCommand } from "./fleet-sync.ts";
import { startSpread } from "./fleet-upgrade.ts";
import { runFleetDoctor } from "./fleet-versions.ts";
import { runWaitCommand } from "./fleet-wait.ts";
import {
  extractFleetFlag,
  remoteProgram,
  runFleetCommand,
  runInFleet,
} from "./fleets.ts";
import { runPrCommand } from "./forge.ts";
import { runForkCommand } from "./fork-cli.ts";
import { runFsJsonCommand } from "./fs-json.ts";
import { runGateCommand } from "./gate.ts";
import { isGitJsonVerb, runGitJsonCommand } from "./git-json-cli.ts";
import { runHcCommand } from "./hc-cli.ts";
import {
  runAnswerCommand,
  runBearingsCommand,
  runHoldCommand,
} from "./hold.ts";
import { invokedAsHp, runHpCommand } from "./hp.ts";
import { runHqCommand } from "./hq.ts";
import { runImportCommand } from "./import-firstmate.ts";
import { runInboxCommand } from "./inbox.ts";
import { makeIconHooks, runIconCommand } from "./insignia-cli.ts";
import { herdrHomeDir, runInstallCommand } from "./install.ts";
import { realThrowawayReason } from "./install-scope.ts";
import { fileKeptVersions, takeExpectFlag } from "./kept-versions.ts";
import { runLandCommand } from "./land-cli.ts";
import { LedgerError } from "./ledger.ts";
import { runLessonCommand } from "./lesson-cli.ts";
import { runLimitsCommand } from "./limits.ts";
import { runLiveStoreCommand } from "./live-store-cli.ts";
import { runLoopCommand } from "./loop-cli.ts";
import { runMailboxCommand } from "./mailbox.ts";
import { runMarksCommand } from "./mailbox-marks.ts";
import { runMemoryCommand } from "./memory-cli.ts";
import { runMigrate } from "./migrate.ts";
import { runAssimilate, runScreenNewAssimilation } from "./new-assimilation.ts";
import { runOrchestratorCommand } from "./orchestrator-cli.ts";
import { runScreenOwn } from "./own-values.ts";
import { runOwnerEditCommand } from "./owner-edit.ts";
import { runOwnerSessionCommand } from "./owner-session.ts";
import { runOwnerCommand } from "./owner-wait.ts";
import { runPermissionCommand } from "./permission-hook.ts";
import { runPlanCommand, signedNoteArgs } from "./plan-command.ts";
import { PlanError } from "./plan-store.ts";
import { runPrListCommand } from "./pr-list.ts";
import { runPrVerifyCommand } from "./pr-verify.ts";
import { runPreviewCommand } from "./preview.ts";
import { runProjectCommand, runSourceCommand } from "./project-cli.ts";
import { runProofCommand } from "./proof-cli.ts";
import { coreMachines, setupLocalProvider } from "./providers.ts";
import { makeReaHooks } from "./rea.ts";
import { REA_RUN_TIMEOUT } from "./rea-run.ts";
import { runRepoSyncCommand } from "./repo-sync-cli.ts";
import { ReportError, report } from "./report.ts";
import { runReportQuery } from "./report-cli.ts";
import { runRetroCommand } from "./retro-cli.ts";
import { runRewindCommand } from "./rewind-cli.ts";
import { runRosterCommand } from "./roster.ts";
import { runRouteCommand } from "./route.ts";
import { runScreenCheck } from "./screen-check.ts";
import {
  hcRemote,
  runRemoteSnapshotCommand,
  runScreenFleet,
  spacedockTerminals,
} from "./screen-fleet.ts";
import { runScreenCommand } from "./screen-helpers.ts";
import { runScreenSnapshot } from "./screen-snapshot.ts";
import { runSearchCommand } from "./search-cli.ts";
import {
  runApiWithSecret,
  runGitWithSecret,
  runWithSecrets,
} from "./secret-run.ts";
import { runSecretCli } from "./secret-sync.ts";
import {
  hereMachine,
  runExecCommand,
  runSectorCommand,
  withClient,
} from "./sector.ts";
import { runTransferCommand } from "./sector-transfer.ts";
import { selfCommand } from "./self-command.ts";
import { runServicesCommand } from "./services-cli.ts";
import { runShipCommand } from "./ship-cli.ts";
import { runShipsLogCommand } from "./ships-log.ts";
import { runSigninCommand } from "./signin.ts";
import { runSkillsWhere } from "./skills.ts";
import { runSkillsLint } from "./skills-lint.ts";
import { runSpendCommand } from "./spend.ts";
import { runSpendPanelCommand } from "./spend-panel.ts";
import { installFleetCa } from "./starfleet-tls.ts";
import { runStatusCommand, writeStatusFile } from "./status.ts";
import { runSupervisorCommand } from "./supervisor-log.ts";
import { MEMORY_COMMANDS, runTeamMemoryCommand } from "./team-memory.ts";
import { runTeardownCommand } from "./teardown-cli.ts";
import { runTeleportCommand } from "./teleport-cli.ts";
import { runTermCommand } from "./term-cli.ts";
import { runTestsCommand } from "./test-queue-cli.ts";
import { runTopologyCommand } from "./topology.ts";
import {
  type InstalledPlace,
  installedProgram,
  inTemporaryPlace,
  runUpgradeCommand,
} from "./upgrade.ts";
import { getVersion } from "./version.ts";
import { runWakeCommand } from "./wake-cli.ts";
import { runWasteCommand } from "./waste.ts";
import {
  ensureWatcher,
  restartStaleWatcher,
  runWatchCommand,
} from "./watch-cli.ts";
import { runWindowCheckEntry } from "./window-check-entry.ts";
import { runWindowResult } from "./window-check-fetch.ts";
import { switchWindow } from "./window-layout.ts";
import {
  runTaskAccept,
  runTaskProof,
  runTaskReady,
} from "./window-proof-cli.ts";
import { runWorkflowCommand } from "./workflow-cli.ts";

export const HELP_LINES: readonly string[] = [
  "Usage: fleetctl <command> [options]",
  "",
  "Commands:",
  "  commission [path]           Register a repository",
  "  spacedock ls                List registered repositories",
  "  mission add --title <text>  Add a task to the plan",
  "  mission list                List tasks and their status",
  "  mission show <id>           Show task details and acceptance",
  "  mission accept <id> <words> Accept a completed task (a FleetView change needs task proof)",
  "  dispatch <task>             Start an agent on a task in an isolated copy",
  "  agent ls                    List running agents and their state",
  "  inbox send <task> <line>    Send a message to an agent",
  "  report <state> <line>       Report status from inside an agent's copy",
  "  berth diff <task>           Review an agent's branch: its commits and changes against main",
  "  ship merge <task>           Merge an accepted task branch into the default branch",
  "  teardown <task>             Clean up an agent's terminal and isolated copy",
  "  recover                     Check tasks after a restart and show what to run next",
  "  status [--mission <id>]     Where every task is, what is open, what was decided",
  "",
  "Frozen: (dev runs from a source checkout only)",
  "  admiral, answer, api, approve, ask, bearings, berth, board, brief, captain, chain, charter, clashes, colors,",
  "  commodore, consolidate, decide, decommission, delta, dev, director, doctor, events, exec, fighter, fleet, fork, fs, gate, git, guard, hc, hold,",
  "  hp, hq, icon, import, install, land, lesson, limits, lint, livestore, loop, mailbox, memory, migrate, orchestrator, owner, owner-session, plan,",
  "  permission, pr, preview, proof, recall, reject, remember, reposync, resume, retro, rewind, route, run, sandbox, say, screen, search, secret, sector, services,",
  "  signin, source, spend, stats, supervisor, sync, teleport, term, tests, thread, topology, upgrade, usage, wait, wait-approval, wake, waste, watch, workflow",
];

const REPORT_USAGE = [
  "Usage: fleetctl report <state> <line> [--key <slug>]",
  "       fleetctl report needs-decision <question> --key <slug> (--option <text> --reason <why>) x 2 to 4 --recommend <number|text> [--recommend ...] [--multi] [--category routine|taste|money|application|destructive|outside]",
  "       fleetctl report unknown <what> --key <slug> [--step <what would settle it>]",
  "       fleetctl report done <line> --proof <file>  (a build Task; the file is from fleetctl proof run)",
  "       fleetctl report order <task> <other task> <the order>  (the supervisor's; lets the first Task's branch hold the other's)",
].join("\n");

async function runReport(
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const rest: string[] = [];
  let key: string | undefined;
  const texts: string[] = [];
  const reasons: string[] = [];
  const recommend: string[] = [];
  let multi = false;
  const steps: string[] = [];
  const proofs: string[] = [];
  let category: string | undefined;
  const lists: Record<string, string[]> = {
    "--option": texts,
    "--reason": reasons,
    "--recommend": recommend,
    "--step": steps,
    "--proof": proofs,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const flag = a.split("=")[0] as string;
    if (a === "--multi") multi = true;
    else if (lists[flag] !== undefined) {
      const v = a.includes("=") ? a.slice(flag.length + 1) : args[++i];
      if (v === undefined) {
        err(REPORT_USAGE);
        return 1;
      }
      lists[flag]?.push(v);
    } else if (a === "--key") {
      key = args[++i];
      if (key === undefined) {
        err(REPORT_USAGE);
        return 1;
      }
    } else if (a.startsWith("--key=")) key = a.slice(6);
    else if (flag === "--category") {
      category = a.includes("=") ? a.slice(flag.length + 1) : args[++i];
      if (category === undefined) {
        err(REPORT_USAGE);
        return 1;
      }
    } else rest.push(a);
  }
  if (rest.length !== 2) {
    err(REPORT_USAGE);
    return 1;
  }
  try {
    const hasOptions =
      texts.length + reasons.length + recommend.length > 0 || multi;
    let options: DecisionOption[] | undefined;
    if (rest[0] === "needs-decision" && texts.length < 2) {
      // Plan task P8.SS1.SH1.T52: a decision always shows 2 or more options, so fewer is a warning
      // and the fixed fallback (the question as Yes, go ahead / No / Not now) is added.
      err(
        `fleetctl report: warning: ${texts.length} --option given; a decision needs 2 to 4, so the fixed fallback options are added`,
      );
      options = withFallback(
        texts.map((text, i) => ({
          text,
          recommended:
            recommend.includes(String(i + 1)) || recommend.includes(text),
          reason: reasons[i] ?? "",
        })),
        "hold",
        rest[1] as string,
      );
    } else if (rest[0] === "needs-decision") {
      try {
        options = optionsFromFlags(texts, reasons, recommend);
      } catch (e) {
        err(`fleetctl report: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    } else if (hasOptions) {
      err("fleetctl report: options go only with a needs-decision report");
      return 1;
    }
    const r = await report({
      state: rest[0] as string,
      line: rest[1] as string,
      key,
      options,
      multi,
      ...(steps.length === 0 ? {} : { step: steps.at(-1) }),
      ...(proofs.length === 0 ? {} : { proof: proofs.at(-1) }),
      ...(category === undefined ? {} : { category }),
    });
    out(`reported ${rest[0]}: ${r.record.id}`);
    const task = r.record.actor?.replace(/^cmd-/, "");
    if (task !== undefined && task !== r.record.actor) {
      const { followShip } = await import("./plan-regroup.ts");
      await followShip(r.root, task);
    }
    if (r.mirrorError)
      err(`fleetctl report: mirror not updated: ${r.mirrorError}`);
    if (r.ready !== undefined) out(`${r.ready} is ready for review`);
    if (r.held !== undefined) {
      const { heldByName, openHolds } = await import("./hold.ts");
      const open = openHolds(r.root);
      for (const id of r.held)
        out(`held ${id} by ${heldByName(open.find((h) => h.id === id) ?? {})}`);
    }
    for (const id of r.closed ?? [])
      out(`closed ${id}: the decision is closed`);
    if (r.holdWarning !== undefined)
      err(`fleetctl report: warning: ${r.holdWarning}`);
    if (r.pushWarning !== undefined)
      err(`fleetctl report: warning: ${r.pushWarning}`);
    for (const w of r.tryItWarnings ?? [])
      err(`fleetctl report: warning: ${w}`);
    for (const w of r.heredocWrites ?? [])
      err(`fleetctl report: warning: ${w}`);
    if (r.onMain !== undefined)
      out(
        `the branch is already on ${r.onMain}: nothing is left to merge${
          r.landing === "queued" || r.landing === "landing"
            ? "; the landing queue closes its landing now"
            : ""
        }`,
      );
    else if (r.landing === "queued" || r.landing === "landing")
      out("the catch-up worker reported done: the landing queue runs now");
    else if (r.landing === "landed") out("landed");
    else if (r.landing === "stuck")
      out("the landing is stuck on this report; fleetctl land status shows it");
    if (r.landingWarning !== undefined)
      err(`fleetctl report: warning: ${r.landingWarning}`);
    // Task P32.SS1.SH2.T7: a branch that holds more than its Task is warned of, never refused.
    if (rest[0] === "done")
      for (const w of await doneScopeWarnings(process.cwd()))
        err(`fleetctl report: warning: ${w}`);
    // Keep .fleet/status.md current, so where things are is surfaced without asking. Best
    // effort: a digest that cannot be written never fails the report.
    try {
      writeStatusFile(r.root);
    } catch {
      // the next report or `fleetctl status --write` writes it
    }
    if (r.planError !== undefined)
      err(
        `fleetctl report: the plan does not show the task as ready: ${r.planError}`,
      );
    return 0;
  } catch (e) {
    if (e instanceof ReportError || e instanceof LedgerError) {
      err(`fleetctl report: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/** `--fleet <machine>`: run `words` there. A note is signed here, by the terminal it is written in: that machine cannot see it. */
async function runElsewhere(
  fleet: string,
  words: string[],
  cwd: string | undefined,
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  let signed: string[];
  try {
    signed = await signedNoteArgs(words, o);
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    o.err(`fleetctl ${words[0]}: ${e.message}`);
    return 1;
  }
  return runInFleet(fleet, signed, {
    ...o,
    cwd,
    keptVersions: fileKeptVersions(getFleetHome()),
  });
}

/** Run the command line and return the process exit code. */
export function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): number | Promise<number> {
  // A command refused for a project list that cannot be read says so in its one sentence.
  const refused = (e: unknown): number => {
    if (!(e instanceof UnreadableRegistryError)) throw e;
    err(`fleetctl: ${e.message}`);
    return 1;
  };
  try {
    const code = runCommand(args, out, err);
    return typeof code === "number" ? code : code.catch(refused);
  } catch (e) {
    return refused(e);
  }
}

function runCommand(
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): number | Promise<number> {
  // Task P10.SS1.SH1.T237: another machine kept this fleetctl's version and sends it along; a different build refuses
  // before doing anything, so that machine asks the version again and sends the command once more.
  const expect = takeExpectFlag(args, getVersion());
  if ("refusal" in expect) {
    err(expect.refusal);
    return expect.code;
  }
  // `mission` and `--mission` are read as `task` and `--task` before anything looks at the words.
  args = oldSpelling(expect.rest);
  // A deep search's model runs fleetctl with FLEETCTL_READ_ONLY=1: only read-only commands (task P19.SS2.SH1.T1).
  const refusal = readOnlyRefusal(args);
  if (refusal !== undefined) {
    err(refusal);
    return 1;
  }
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
  // `doctor --fleet all` (task P17.SS3.SH1.T1): the agent program versions on every Sector, not one fleet's doctor.
  if (fleetFlag.fleet === "all" && fleetFlag.rest[0] === "doctor")
    return runFleetDoctor(fleetFlag.rest.slice(1), {
      out,
      err,
      withCore: (fn) => withClient({ out, err }, false, fn, "doctor"),
    });
  if (fleetFlag.fleet !== undefined)
    return runElsewhere(fleetFlag.fleet, fleetFlag.rest, fleetFlag.cwd, {
      out,
      err,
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
      exePath: import.meta.dir.includes("src") ? undefined : process.execPath,
    });
  if (args[0] === "berth") return berthMain(args.slice(1), out, err);
  // The ask tool (task P21.SS1.SH1.T1): `mcp-ask` is the MCP server dispatch gives each agent program.
  if (args[0] === "mcp-ask" || args[0] === "ask-owner")
    return import("./ask-tool.ts").then((m) =>
      m.runAskCommand(
        args[0] as "mcp-ask" | "ask-owner",
        process.stdin,
        out,
        err,
      ),
    );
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
      const repoProblems = charterRepoProblems(file, charter);
      if (repoProblems.length > 0) throw new CharterError(repoProblems);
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
  if (args[0] === "report" && args[1] === "order")
    return runReportQuery("order", args.slice(2), { out, err });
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
      terminals: async (root, name) => {
        const remote = hcRemote();
        try {
          return await spacedockTerminals(
            remote.terminals,
            "local",
            root,
            name,
          );
        } finally {
          remote.close();
        }
      },
    });
  if (args[0] === "screen" && args[1] === "assimilations")
    return runScreenAssimilations(args.slice(2), {
      out,
      err,
      others: async () => {
        const remote = hcRemote();
        try {
          const listing = await remote.listing();
          if (!listing) return null;
          const names = listing.fleets
            .filter((f) => !f.local && f.compatible)
            .map((f) => f.name);
          // Task P10.SS1.SH1.T109: every fleet at once, not one after another (17 s on the Mac, 19 s on the ROG).
          const answers = await Promise.all(
            names.map((n) =>
              remote.run(n, ["screen", "assimilations", "--here", "--json"]),
            ),
          );
          const got = new Map(names.map((n, i) => [n, answers[i]]));
          return {
            names,
            run: async (n: string) =>
              got.get(n) ?? { code: 1, stdout: "", stderr: "no answer" },
          };
        } finally {
          remote.close();
        }
      },
    });
  if (args[0] === "bug" || args[0] === "bugs")
    return runBugCommand(args.slice(1), { out, err, here: hereMachine().name });
  if (args[0] === "assimilation")
    return runAssimilationCommand(args.slice(1), {
      out,
      err,
      here: hereMachine().name,
      // A REA run goes to the machine the Species is on (task P10.SS1.SH1.T89).
      remote: async (sector, a) => {
        const r = hcRemote({ timeout: REA_RUN_TIMEOUT + 60 });
        try {
          return await r.run(sector, a);
        } finally {
          r.close();
        }
      },
      sectors: async () => {
        try {
          return (await coreMachines({ out: () => {}, err: () => {} })()).map(
            (m) => m.name,
          );
        } catch {
          return null;
        }
      },
      // A Scan's worker is started by the same dispatch `fleetctl dispatch` runs.
      dispatch: async (task, root, model) => {
        const lines: string[] = [];
        const code = await runDispatchCommand(
          [
            task,
            "--repo",
            root,
            ...(model ? ["--model", model] : []),
            "--json",
          ],
          {
            out: (l) => lines.push(l),
            err: (l) => lines.push(l),
            home: homedir(),
          },
        );
        return {
          ok: code === 0,
          message:
            lines.join(" ").trim() || (code === 0 ? "started" : "failed"),
        };
      },
    });
  if (
    (args[0] === "screen" && args[1] === "new-assimilation") ||
    args[0] === "assimilate"
  ) {
    const remote = hcRemote();
    const others = async () => {
      try {
        const listing = await remote.listing();
        if (!listing) return null;
        const names = listing.fleets
          .filter((f) => !f.local && f.compatible)
          .map((f) => f.name);
        return { names, run: (n: string, a: string[]) => remote.run(n, a) };
      } catch {
        return null;
      }
    };
    const done =
      args[0] === "assimilate"
        ? runAssimilate(args.slice(1), {
            out,
            err,
            others,
            // The worker is started by the same dispatch `fleetctl dispatch` runs.
            dispatch: async (task, root) => {
              const lines: string[] = [];
              const code = await runDispatchCommand(
                [task, "--repo", root, "--json"],
                {
                  out: (l) => lines.push(l),
                  err: (l) => lines.push(l),
                  home: homedir(),
                },
              );
              return {
                ok: code === 0,
                message:
                  lines.join(" ").trim() || (code === 0 ? "started" : "failed"),
              };
            },
          })
        : runScreenNewAssimilation(args.slice(2), { out, err, others });
    return done.finally(() => remote.close());
  }
  if (args[0] === "screen" && args[1] === "fleet")
    return runScreenFleet(args.slice(2), {
      run: (a, o, e) => main(a, o, e),
      out,
      err,
    });
  // The whole-app check on a throwaway fleet (task P30.SS2.SH1.T1, ticket G1): the real window, hidden, every page.
  if (args[0] === "window" && args[1] === "check")
    return runWindowCheckEntry(args.slice(2), { out, err });
  // What that check recorded here, for the machine that lands the work (task P30.SS2.SH1.T5).
  if (args[0] === "window" && args[1] === "result")
    return runWindowResult(args.slice(2), { out, err });
  // The after-landing screen check (task P10.SS1.SH1.T60).
  if (args[0] === "screen" && args[1] === "check")
    return runScreenCheck(args.slice(2), { out, err });
  // This machine's own values while the live store does not answer (task P30.SS1.SH1.T32).
  if (args[0] === "screen" && args[1] === "own")
    return runScreenOwn(args.slice(2), out, err);
  if (args[0] === "screen") return runScreenCommand(args.slice(1), out, err);
  if (args[0] === "report") return runReport(args.slice(1), out, err);
  if (
    args[0] === "project" ||
    (args[0] === "spacedock" && args[1] !== "ls" && args[1] !== "list")
  )
    return runProjectCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "source")
    return runSourceCommand(args.slice(1), { out, err });
  if (args[0] === "agent" && args[1] === "kit")
    return runKitCommand(args.slice(2), { out, err });
  if (
    args[0] === "agent" &&
    args[1] === "template" &&
    args[2] === "from-stories"
  )
    return runFromStories(args.slice(3), { out, err });
  if (args[0] === "agent" && args[1] === "template" && args[2] === "draft")
    return runTemplateDraft(args.slice(3), { out, err });
  if (args[0] === "agent" && args[1] === "template" && args[2] === "new")
    return runTemplateNew(args.slice(3), { out, err });
  if (args[0] === "agent" && args[1] === "template")
    return runTemplateCommand(args.slice(2), { out, err });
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
      // Plain listing starts nothing: remote and strays come from the cache a scan left. `--strays` scans now.
      const scan = rest.includes("--strays");
      const cache = readStrayCache();
      const list = listSpacedocks().map((s) => {
        if (!s.exists) return s;
        const cached = cachedStraysFor(cache, s.path);
        let remote = cached.remote;
        let strays = cached.strays;
        if (scan) {
          remote = remoteOf(s.path);
          strays = remote === "" ? [] : findStrayClones(s.path);
          recordStrays(s.path, remote, strays);
        }
        return {
          ...s,
          ...(remote !== "" ? { remote } : {}),
          ...(strays.length > 0 ? { strays } : {}),
        };
      });
      if (isJson) {
        out(JSON.stringify(list, null, 2));
      } else {
        if (list.length === 0) {
          out("no spacedocks registered");
        } else {
          for (const s of list) {
            const flag = s.exists ? "" : " (missing)";
            const paused = s.status === "paused" ? " (paused)" : "";
            out(`${s.name.padEnd(20)} ${s.path}${flag}${paused}`);
            const home = s.exists ? homeElsewhere(s.path, s.name) : null;
            for (const stray of (s as { strays?: string[] }).strays ?? [])
              out(
                home !== null && sameFolder(stray, home)
                  ? `${"".padEnd(20)} home: ${stray} (this copy is out of its home; run fleetctl consolidate)`
                  : `${"".padEnd(20)} stray clone: ${stray}`,
              );
          }
        }
      }
      return 0;
    }
    err("Usage: fleetctl spacedock ls [--strays] [--json]");
    return 1;
  }
  // A Task's proof: its try-it commands run, and run again (task P29.SS2.SH1.T1).
  if (args[0] === "proof")
    return runProofCommand(args.slice(1), { out, err, home: homedir() });
  // The window-proof gate (task P10.SS1.SH1.T233) runs before `task accept`; `task proof` records it.
  if (args[0] === "task" && (args[1] === "accept" || args[1] === "proof"))
    return (args[1] === "accept" ? runTaskAccept : runTaskProof)(
      args.slice(2),
      { out, err, home: homedir() },
    );
  if (args[0] === "task" && args[1] === "ready")
    return runTaskReady(args.slice(2), { out, err, home: homedir() });
  // A retro on a finished agent (task P29.SS3.SH1.T2).
  if (args[0] === "retro")
    return runRetroCommand(args.slice(1), { out, err, home: homedir() });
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
  if (args[0] === "chat" && (args[1] === "fetch" || args[1] === "give"))
    return runChatFetch(args.slice(1), {
      out,
      err,
      keptVersions: fileKeptVersions(getFleetHome()),
    });
  if (args[0] === "chat") return runChatCommand(args.slice(1), { out, err });
  // Every owner input kept three times (task P10.SS1.SH1.T234).
  if (args[0] === "owner-inputs")
    return import("./owner-inputs.ts").then((m) =>
      m.runOwnerInputsCommand(args.slice(1), { out, err }),
    );
  // The Mailbox's done and snoozed marks live in the fleet home, not a spacedock (task P10.SS1.SH1.T91).
  if (args[0] === "mailbox" && (args[1] === "marks" || args[1] === "mark"))
    return runMarksCommand(args.slice(1), { out, err });
  if (args[0] === "say" || args[0] === "thread" || args[0] === "mailbox")
    return runMailboxCommand(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "status")
    return runStatusCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "tests") return runTestsCommand(args.slice(1), { out, err });
  if (args[0] === "director")
    return runDirectorCommand(args.slice(1), { out, err });
  if (args[0] === "supervisor")
    return runSupervisorCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "shipslog")
    return runShipsLogCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "doctor")
    return runDoctorCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "decommission")
    return runDecommissionCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "secret")
    return runSecretCli(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "run")
    return runWithSecrets(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "api")
    return runApiWithSecret(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "git" && isGitJsonVerb(args[1]))
    return runGitJsonCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "fs" && args[1] === "write")
    return runOwnerEditCommand("fs-write", args.slice(2), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "git" && args[1] === "commit")
    return runOwnerEditCommand("git-commit", args.slice(2), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "fs")
    return runFsJsonCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "git")
    return runGitWithSecret(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "ship")
    return runShipCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "hq") return runHqCommand(args.slice(1), { out, err });
  if (args[0] === "hc") return runHcCommand(args.slice(1), { out, err });
  if (
    args[0] === "sector" &&
    (args[1] === "push" ||
      args[1] === "pull" ||
      args[1] === "recv" ||
      args[1] === "send")
  )
    return runTransferCommand(args[1], args.slice(2), {
      out,
      err,
      withClient: (json, fn, name) => withClient({ out, err }, json, fn, name),
      program: remoteProgram(process.env),
    });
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
  if (args[0] === "wait") {
    // Ctrl-C ends the wait; it exits 130.
    const stop = new AbortController();
    const onSigint = () => stop.abort();
    process.once("SIGINT", onSigint);
    return runWaitCommand(args.slice(1), {
      out,
      err,
      signal: stop.signal,
    }).finally(() => process.off("SIGINT", onSigint));
  }
  if (args[0] === "sync") return runSyncCommand(args.slice(1), { out, err });
  if (args[0] === "watch") {
    const stop = new AbortController();
    // The signal's name goes on record as why the watcher ended (task P30.SS1.SH1.T44).
    process.once("SIGINT", () => stop.abort("signal SIGINT (ctrl+c)"));
    process.once("SIGTERM", () =>
      stop.abort("signal SIGTERM (asked to stop from outside)"),
    );
    return runWatchCommand(args.slice(1), {
      out,
      err,
      signal: stop.signal,
      program: autostartProgram(),
    });
  }
  if (args[0] === "migrate")
    return runMigrate(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "route")
    return runRouteCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "signin")
    return runSigninCommand(args.slice(1), { out, err });
  if (args[0] === "owner-session")
    return runOwnerSessionCommand(args.slice(1), err);
  if (args[0] === "spend" && args[1] === "panel")
    return runSpendPanelCommand(args.slice(2), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "limits")
    return runLimitsCommand(args.slice(1), { out, err });
  if (args[0] === "waste")
    return runWasteCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "spend")
    return runSpendCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "wake") return runWakeCommand(args.slice(1), { out, err });
  if (args[0] === "preview")
    return runPreviewCommand(args.slice(1), { out, err });
  if (args[0] === "term")
    return runTermCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "teleport")
    return runTeleportCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "fork")
    return runForkCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "rewind")
    return runRewindCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "loop")
    return runLoopCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "workflow")
    return runWorkflowCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "reposync")
    return runRepoSyncCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "land")
    return runLandCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "clashes")
    return runClashesCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "delta") return runDeltaCommand(args.slice(1), { out, err });
  if (args[0] === "livestore")
    return runLiveStoreCommand(args.slice(1), { out, err });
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
  if (args[0] === "skills" && args[1] === "where")
    return runSkillsWhere(args.slice(2), { out, err });
  // An ACP agent program in this terminal (task P20.SS1.SH1.T1); dispatch starts it.
  if (args[0] === "acp-host") return runAcpHost(args.slice(1), undefined, err);
  // The small ACP driver around `cursor-agent -p` (task P20.SS1.SH1.T3); the ACP host starts it.
  if (args[0] === "cursor-driver") return runCursorDriver();
  if (args[0] === "lint")
    return args[1] === "skills"
      ? runSkillsLint(args.slice(2), { out, err })
      : runLintCommand(args.slice(1), { out, err });
  if (args[0] === "fighter")
    return runFighterCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "captain")
    return runCaptainCommand(args.slice(1), { out, err, home: homedir() });
  // `search` is the one search across every source (task P19.SS2.SH1.T1); the team memory keeps decide, remember and recall.
  if (args[0] === "search")
    return runSearchCommand(args.slice(1), { out, err, home: homedir() });
  if ((MEMORY_COMMANDS as readonly string[]).includes(args[0] as string))
    return runTeamMemoryCommand(
      args[0] as (typeof MEMORY_COMMANDS)[number],
      args.slice(1),
      { out, err, home: homedir() },
    );
  if (args[0] === "memory")
    return runMemoryCommand(args.slice(1), { out, err });
  if (args[0] === "lesson")
    return runLessonCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "fleet") return runFleetCommand(args.slice(1), { out, err });
  if (args[0] === "consolidate")
    return runConsolidateCommand(args.slice(1), { out, err });
  if (args[0] === "orchestrator")
    return runOrchestratorCommand(args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  if (args[0] === "admiral")
    return runAdmiralCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "commodore")
    return runCommodoreCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "chain")
    return runChainCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "topology")
    return runTopologyCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "dev") return runDevEntry(args.slice(1), { out, err });
  if (args[0] === "teardown" || args[0] === "recover" || args[0] === "resume")
    return runTeardownCommand(args[0], args.slice(1), {
      out,
      err,
      home: homedir(),
    });
  // An ask for work gets its Intake (task P29.SS1.SH1.T1); an agent's approval request keeps the same word.
  if (args[0] === "ask")
    return import("./ask.ts").then((m) => {
      const io = { out, err, home: homedir() };
      return m.isApprovalAsk(args.slice(1))
        ? runApprovalCommand("ask", args.slice(1), io)
        : m.runAskCommand(args.slice(1), io);
    });
  if (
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
  const iconBase = {
    out,
    err,
    srcDir: import.meta.dir,
    execPath: process.execPath,
  };
  const windowSwitch =
    process.env.FLEETCTL_NO_WINDOW_SWITCH === "1" ? undefined : switchWindow;
  if (args[0] === "install")
    return runInstallCommand(args.slice(1), {
      ...iconBase,
      icons: makeIconHooks(iconBase),
      rea: makeReaHooks(),
      window: windowSwitch,
    });
  if (args[0] === "upgrade")
    return runUpgradeCommand(args.slice(1), {
      ...iconBase,
      icons: makeIconHooks(iconBase),
      rea: makeReaHooks(),
      window: windowSwitch,
      // Task P10.SS1.SH1.T131: the rest of the fleet takes this build too.
      spread: (program) =>
        startSpread({
          program,
          env: process.env,
          throwaway: () =>
            realThrowawayReason(
              process.platform as "win32" | "darwin" | "linux",
              process.env,
            ),
        }),
    });
  if (args[0] === "icon") return runIconCommand(args.slice(1), iconBase);
  if (args[0] === "services")
    return runServicesCommand(args.slice(1), { out, err });
  if (args[0] === "owner") return runOwnerCommand(args.slice(1), { out, err });
  if (args[0] === "colors")
    return runColorsCommand(args.slice(1), { out, err, home: homedir() });
  if (args[0] === "guard") return runGuardCommand(args.slice(1), { out, err });
  if (args[0] === "permission")
    return runPermissionCommand(args.slice(1), { out, err });
  if (args[0] === "sandbox")
    return runSandboxCommand(args.slice(1), { out, err });
  const target = helpRequested ? out : err;
  for (const line of HELP_LINES) target(line);
  return helpRequested ? 0 : 1;
}

/** Where this machine's installed fleetctl is looked for. */
function installedPlace(): InstalledPlace {
  const platform = process.platform as "win32" | "darwin" | "linux";
  return { platform, herdrHome: herdrHomeDir({ platform }), env: process.env };
}

/**
 * The fleetctl a login item starts: the installed one, else this binary when compiled; none from source, and never
 * one in the temporary folder, which the system clears (task P30.SS1.SH1.T34).
 */
function autostartProgram(): string | undefined {
  const place = installedPlace();
  const installed = installedProgram(place);
  if (installed !== undefined) return installed;
  const [self, ...rest] = selfCommand();
  return self === undefined || rest.length > 0 || inTemporaryPlace(self, place)
    ? undefined
    : self;
}

/** What the restarted watcher runs: the installed fleetctl, else this program. */
function installedWatchArgv(): string[] {
  const installed = installedProgram(installedPlace());
  return [...(installed === undefined ? selfCommand() : [installed]), "watch"];
}

// The watcher's feeds run in a thread that is this program again (task P10.SS1.SH1.T225): no command runs in it.
if (inFeedThread()) runFeedThread();
else if (import.meta.main) {
  const argv = process.argv.slice(2);
  // StarFleet Command's own CA, when the fleet names one, is trusted for every request (task P8.SS1.SH1.T80).
  installFleetCa();
  // Started as `hp` (a copy of the binary under that name): same as `fleetctl hp ...`.
  const hp = invokedAsHp(process.argv0) || invokedAsHp(process.execPath);
  const code = await main(hp ? ["hp", ...argv] : argv);
  // After a good install or upgrade: set up the free oMLX provider when it answers. A line, never a failure.
  if (
    code === 0 &&
    (argv[0] === "install" || argv[0] === "upgrade") &&
    !argv.includes("--json")
  ) {
    try {
      const r = await setupLocalProvider(
        {},
        {
          machines: coreMachines({ out: console.log, err: () => {} }),
        },
      );
      console.log(`omlx provider: ${r.detail}`);
    } catch {}
    // A watcher still on the old build is restarted in its own terminal so the new code runs.
    try {
      const line = await restartStaleWatcher(getFleetHome(), {
        argv: installedWatchArgv(),
      });
      if (line !== undefined) console.log(line);
    } catch {}
    // Task P8.SS1.SH1.T81: the watcher runs on every machine (auto-approve needs it): the login item that starts
    // it after a reboot is put in place, and it is started now when none runs. A line each, never a failure.
    if (process.env.FLEETCTL_NO_AUTOSTART === undefined) {
      try {
        // Task P10.SS1.SH1.T100: the login item belongs to the user account, not the home folder (launchd labels,
        // the Run key and the systemd user manager are per account), so a throwaway install leaves it alone.
        const { watcherLoginItemStep } = await import("./install-scope.ts");
        const line = await watcherLoginItemStep({
          throwaway: () =>
            realThrowawayReason(
              process.platform as "win32" | "darwin" | "linux",
              process.env,
            ),
          program: autostartProgram(),
          enable: async (program) => {
            const { enableAutostart, realAutostartDeps } = await import(
              "./watch-autostart.ts"
            );
            return enableAutostart(await realAutostartDeps(program));
          },
        });
        if (line !== undefined) console.log(line);
        const r = await ensureWatcher(getFleetHome(), {
          waitMs: 0,
          argv: installedWatchArgv(),
        });
        console.log(
          r.ok
            ? r.started
              ? `watcher started in its own terminal, pid ${r.pid}`
              : `watcher running, pid ${r.pid}`
            : r.stopped !== undefined
              ? `watcher: ${r.problem}`
              : `watcher: not started (${r.problem}); it is tried again every 30 s, or run \`fleetctl watch --terminal\``,
        );
      } catch {}
    }
  }
  process.exit(code);
}
