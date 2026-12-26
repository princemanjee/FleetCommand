// Every field each FleetView page shows, and the live-store key and records that set it (task P26.SS2.SH1.T1).
//
// Read from the screen check's recorders (src/screen-check-render.ts: the counts and rows each page records) and
// from each page's code in mods/fleet-view. The spec's "Keys and values" table is printed from this list by
// `bun scripts/livestore-keys-table.ts`, and test/livestore-keys.test.ts checks that every page is listed, every
// recorder count has a field, and every source named is a record kind the mapping takes, a plan field, or
// something the watcher reads.

import type { Bucket } from "./livestore-keys.ts";
import type { PageName } from "./screen-check-render.ts";

export interface PageField {
  page: PageName;
  /** What the page shows. */
  field: string;
  /** The screen check's name for it (a count in PageRecord.counts, or "rows"/"text"), when it records it. */
  recorded?: string;
  bucket: Bucket;
  /** The key, `<machine>.<spacedock>.<id>` with the id's form. */
  key: string;
  /**
   * What sets it: a ledger record kind (`ship.report`), a plan field (`plan:status`), a file beside the plan
   * (`file:bugs.json`), or what the watcher reads each pass (`watcher:<what>`).
   */
  sources: string[];
  /** Where in the page code it is read. */
  code: string;
}

const HOLD = "<m>.<sd>.<hold id>";
const TASK = "<m>.<sd>.<task id>";
const AGENT = "<m>.<sd>.<task id or agent name>";
const APPROVAL = "<m>.<sd>.approval-<record id>";
const ASKS = "<m>.<sd>.asks-<sender>";
const LISTING = "<m>.<sd>.listing";
const SUMMARY = "<m>.<sd>.summary";
const DOCK = "<m>.<sd>.dock";
const ACTIVITY = "<m>.<sd>.activity";
const MACHINE = "<m>._.machine";
const SPEND_DAY = "<m>.<sd>.day.<YYYY-MM-DD>";
const LOG = "log.<m>.<sd>.<record id>";
const AGENT_RECORDS = [
  "ship.dispatch",
  "ship.report",
  "ship.sleep",
  "ship.wake",
  "ship.resume",
  "ship.teardown",
  "quota.held",
  "quota.resumed",
  "watcher:agent terminals",
];

export const PAGE_FIELDS: PageField[] = [
  // ---------------------------------------------------------------- Decisions
  {
    page: "decisions",
    field: "Decisions waiting (count, header, sidebar badge and tooltip)",
    recorded: "waiting, header, pageRows, sidebarBadge, sidebarTooltip",
    bucket: "decisions",
    key: `${HOLD} and ${APPROVAL}`,
    sources: [
      "plan:hold.state",
      "plan:status",
      "approval.ask",
      "approval.decide",
    ],
    code: "decisions.js decisionsWaiting, decisionsHeader; sidebar.js",
  },
  {
    page: "decisions",
    field:
      "An open decision's row: question, options, recommendation, reasons, origin, priority",
    recorded: "rows",
    bucket: "decisions",
    key: HOLD,
    sources: [
      "plan:hold.prompt",
      "plan:hold.options",
      "plan:hold.reasons",
      "plan:hold.origin",
      "plan:title",
      "plan:priority",
    ],
    code: "decisions.js build, bearingsToRaw",
  },
  {
    page: "decisions",
    field: "An answered or deferred decision (left the list, with its reason)",
    recorded: "closed",
    bucket: "decisions",
    key: HOLD,
    sources: ["plan:hold.state", "plan:hold.answer", "plan:hold.deferred"],
    code: "decisions.js build",
  },
  {
    page: "decisions",
    field: "A blocked Task with no decision (a row to unblock)",
    recorded: "rows",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:blocked_reason", "plan:title"],
    code: "decisions.js build (g.plan)",
  },
  {
    page: "decisions",
    field: "A Task waiting for review (a row to accept)",
    recorded: "rows",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:title", "plan:accepted"],
    code: "decisions.js build (g.review)",
  },
  {
    page: "decisions",
    field: "An approval asked of the owner",
    recorded: "rows",
    bucket: "decisions",
    key: APPROVAL,
    sources: ["approval.ask", "approval.decide"],
    code: "decisions.js, counts.js answeredLater",
  },
  {
    page: "decisions",
    field: "The project and machine each group is under",
    recorded: "projects",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:spacedock list"],
    code: "decisions.js loadDecisions (listProjects)",
  },
  {
    page: "decisions",
    field: "Answers not yet on origin (the red banner)",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:bearings unsynced"],
    code: "decisions.js unsyncedRows",
  },
  {
    page: "decisions",
    field: "Suggested options for a decision with fewer than two",
    bucket: "decisions",
    key: "<m>.<sd>.suggest.<hold id>",
    sources: ["file:decision-suggestions.json"],
    code: "decisions.js ensureSuggestions",
  },
  {
    page: "decisions",
    field: "Grilling questions of an assimilation",
    bucket: "assimilations",
    key: "<m>.<project>.<assimilation id>",
    sources: ["watcher:assimilation list"],
    code: "assimilationsview.js loadGrilling",
  },

  // ---------------------------------------------------------------- Dashboard
  {
    page: "dashboard",
    field:
      "Each project's open and lately finished tasks, running agents and open decisions, while no page of it is open",
    bucket: "spacedocks",
    key: SUMMARY,
    sources: ["watcher:summary of the values it put"],
    code: "livepages.js pageValues",
  },
  {
    page: "dashboard",
    field: "Needs you: approvals and questions to the owner",
    recorded: "needsYou",
    bucket: "decisions",
    key: `${APPROVAL} and ${ASKS}`,
    sources: ["approval.ask", "approval.decide", "message.say"],
    code: "dashboard.js dashboardRows (mail), counts.js needsYouItems",
  },
  {
    page: "dashboard",
    field: "Needs you: blocked and review Tasks",
    recorded: "needsYou",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:title"],
    code: "dashboard.js dashboardRows (mail kind task)",
  },
  {
    page: "dashboard",
    field: "Needs you: an agent waiting in its terminal",
    recorded: "rows",
    bucket: "agents",
    key: AGENT,
    sources: ["watcher:agent terminals"],
    code: "dashboard.js dashboardRows (live.status blocked)",
  },
  {
    page: "dashboard",
    field:
      "Working: each working agent, what it is doing, its Task and since when",
    recorded: "working",
    bucket: "agents",
    key: AGENT,
    sources: [
      "watcher:agent terminals",
      "ship.dispatch",
      "ship.report",
      "plan:started",
      "plan:title",
    ],
    code: "dashboard.js dashboardRows (working)",
  },
  {
    page: "dashboard",
    field: "Ready: Tasks whose dependencies are done",
    recorded: "ready",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:after", "plan:priority"],
    code: "dashboard.js dashboardRows (ready)",
  },
  {
    page: "dashboard",
    field: "Done in the last 7 days",
    recorded: "done7Days",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:completed"],
    code: "dashboard.js dashboardRows (done)",
  },
  {
    page: "dashboard",
    field: "Decisions tile",
    recorded: "decisionsTile",
    bucket: "decisions",
    key: `${HOLD} and ${APPROVAL}`,
    sources: ["plan:hold.state", "approval.ask", "approval.decide"],
    code: "decisions.js decisionsWaiting",
  },
  {
    page: "dashboard",
    field: "Waiting to land (count, longest wait, one line each)",
    bucket: "spacedocks",
    key: DOCK,
    sources: [
      "land.queued",
      "land.step",
      "land.stuck",
      "land.catchup",
      "land.landed",
      "land.cancelled",
      "ship.merge",
    ],
    code: "dashboard.js landingSummary",
  },
  {
    page: "dashboard",
    field: "Activity chart (records per day, 30 days)",
    bucket: "spacedocks",
    key: ACTIVITY,
    sources: [
      "ship.report",
      "ship.dispatch",
      "usage.tokens",
      "land.step",
      "message.say",
    ],
    code: "dashboard.js (screen events, older records cut down)",
  },
  {
    page: "dashboard",
    field: "Usage and spend tiles",
    bucket: "spend",
    key: SPEND_DAY,
    sources: ["usage.tokens"],
    code: "dashboard.js refreshUsage, spendview.js ensureSpend",
  },
  {
    page: "dashboard",
    field: "Machines strip (online, version)",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine state"],
    code: "dashboard.js (loadMachines)",
  },
  {
    page: "dashboard",
    field: "Project name and machine of every row",
    recorded: "projects",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:spacedock list"],
    code: "dashboard.js load",
  },

  // ---------------------------------------------------------------- Tasks
  {
    page: "tasks",
    field: "Projects (one per repo, with the machine holding it)",
    recorded: "repos",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:spacedock list", "watcher:plan home"],
    code: "tasksmodel.js tasksPage (repos)",
  },
  {
    page: "tasks",
    field: "A project that could not be read",
    recorded: "reposUnread",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:plan read error"],
    code: "tasksmodel.js (repo.error)",
  },
  {
    page: "tasks",
    field: "Each Task: id, title, status, priority, order, machine, level",
    recorded: "tasks",
    bucket: "tasks",
    key: TASK,
    sources: [
      "plan:id",
      "plan:title",
      "plan:status",
      "plan:priority",
      "plan:order",
      "plan:machine",
      "plan:level",
      "plan:parent",
    ],
    code: "tasksmodel.js tasksPage (tasks)",
  },
  {
    page: "tasks",
    field: "The plan's name and labels",
    bucket: "tasks",
    key: "<m>.<sd>.plan",
    sources: ["plan:title", "plan:labels"],
    code: "tasksview.js",
  },
  {
    page: "tasks",
    field: "Agents on each Task (class, model, state)",
    recorded: "agents",
    bucket: "agents",
    key: AGENT,
    sources: [
      "ship.dispatch",
      "ship.session",
      "ship.report",
      "agent.local_model",
      "watcher:agent terminals",
    ],
    code: "tasksmodel.js tasksPage (agents)",
  },

  // ---------------------------------------------------------------- Machines
  {
    page: "machines",
    field: "Machines (count) and each machine's name",
    recorded: "machines",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine state"],
    code: "vmview.js machinesOverview",
  },
  {
    page: "machines",
    field: "Each machine's CPU, memory, disk, online or offline",
    recorded: "rows",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine stats"],
    code: "vmview.js machinesOverview (heat grid)",
  },
  {
    page: "machines",
    field: "Each machine's version, watcher and feed lag",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine state", "watcher:feed position"],
    code: "vmview.js, lib.js liveSync",
  },
  {
    page: "machines",
    field: "Agents running on each machine",
    bucket: "agents",
    key: AGENT,
    sources: ["watcher:agent terminals"],
    code: "vmview.js (agents)",
  },

  // ---------------------------------------------------------------- Map
  {
    page: "map",
    field: "Each ship: state, zone, current Task, tool, machine",
    recorded: "text",
    bucket: "agents",
    key: AGENT,
    sources: AGENT_RECORDS,
    code: "mapview.js mapShipFacts, factsOf (shipState)",
  },
  {
    page: "map",
    field: "A ship's Task title, status and hold",
    recorded: "text",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:title", "plan:status", "plan:hold.state", "plan:machine"],
    code: "mapview.js factsOf (currentTask, workerTasksOf)",
  },
  {
    page: "map",
    field: "Past ships (torn down in the last days)",
    recorded: "text",
    bucket: "agents",
    key: AGENT,
    sources: ["ship.teardown"],
    code: "mapview.js mapShipFacts (past), lib.js pastShipsDays",
  },
  {
    page: "map",
    field: "Blocked objects and who holds them",
    recorded: "text",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:hold.state", "plan:blocked_reason"],
    code: "mapview.js blockedObjects",
  },
  {
    page: "map",
    field: "Assimilation sector (REA, the Borg)",
    recorded: "text",
    bucket: "assimilations",
    key: "<m>.<project>.<assimilation id>",
    sources: ["watcher:assimilation list"],
    code: "mapview.js reaSector, borgSector",
  },
  {
    page: "map",
    field: "Sync strip (each machine's last read)",
    recorded: "text",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:feed position"],
    code: "mapview.js syncStrip",
  },

  // ---------------------------------------------------------------- Spacedocks
  {
    page: "spacedocks",
    field: "Each project: name, machine, path",
    recorded: "text",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:spacedock list"],
    code: "projectsview.js dockOf",
  },
  {
    page: "spacedocks",
    field: "Commanders' reports (status)",
    recorded: "text",
    bucket: "agents",
    key: AGENT,
    sources: ["ship.report", "ship.dispatch"],
    code: "projectsview.js dockOf (fleetctl status)",
  },
  {
    page: "spacedocks",
    field: "Plan progress bars (items by status and level)",
    recorded: "text",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:level", "plan:parent", "plan:accepted"],
    code: "projectsmodel.js projectRows",
  },
  {
    page: "spacedocks",
    field: "Decisions per project",
    recorded: "text",
    bucket: "decisions",
    key: HOLD,
    sources: ["plan:hold.state"],
    code: "projectsview.js holdsFor",
  },
  {
    page: "spacedocks",
    field: "Isolated copies (berth state per Task)",
    recorded: "text",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:berth list"],
    code: "projectsview.js dockOf (berths)",
  },
  {
    page: "spacedocks",
    field: "Live agents per project",
    recorded: "text",
    bucket: "agents",
    key: AGENT,
    sources: ["watcher:agent terminals"],
    code: "projectsview.js liveOn",
  },
  {
    page: "spacedocks",
    field: "When the plan was last written",
    recorded: "text",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:plan write time"],
    code: "projectsview.js dockOf (planAt)",
  },

  // ---------------------------------------------------------------- Ship's Log
  {
    page: "shipslog",
    field: "Each line: time, from, kind, to, state, words, spacedock",
    recorded: "logLines",
    bucket: "log",
    key: LOG,
    sources: [
      "message.say",
      "message.ack",
      "ship.report",
      "supervisor.nudge",
      "supervisor.retried",
      "supervisor.stuck",
      "supervisor.gave_up",
      "supervisor.restart",
      "inbox.delivered",
      "inbox.accepted",
      "inbox.completed",
      "inbox.moved",
      "inbox.cancelled",
      "approval.ask",
      "approval.decide",
      "vice.finding",
    ],
    code: "shipslog.js conversation, readFleetLogs",
  },
  {
    page: "shipslog",
    field: "Waiting on the owner (count)",
    bucket: "decisions",
    key: `${ASKS} and ${APPROVAL}`,
    sources: ["message.say", "approval.ask", "approval.decide"],
    code: "shipslog.js waitingOnOwner",
  },
  {
    page: "shipslog",
    field: "Spacedocks to pick and reply to",
    recorded: "text",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:spacedock list"],
    code: "shipslog.js readLog (listProjects)",
  },

  // ---------------------------------------------------------------- Topology
  {
    page: "topology",
    field: "Each fleet, reachable or not, and its Sectors",
    recorded: "text",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine state", "watcher:sectors"],
    code: "topologyview.js topologyRows",
  },
  {
    page: "topology",
    field: "Each spacedock's launched Ships and their verification marks",
    recorded: "text",
    bucket: "spacedocks",
    key: LISTING,
    sources: ["watcher:ship list"],
    code: "topologyview.js shipVerification",
  },
  {
    page: "topology",
    field:
      "Each agent's rank and state (First Mate, Captains, Commanders, Fighters)",
    recorded: "text",
    bucket: "agents",
    key: AGENT,
    sources: ["ship.dispatch", "ship.report", "watcher:agent terminals"],
    code: "topologyview.js topologyRows",
  },
  {
    page: "topology",
    field: "Landing routes per Sector",
    recorded: "text",
    bucket: "spacedocks",
    key: DOCK,
    sources: ["route.reachable", "route.unreachable"],
    code: "topologyview.js (reachable)",
  },

  // ---------------------------------------------------------------- Bugs
  {
    page: "bugs",
    field: "Each bug: id, title, severity, created, its fix Task",
    recorded: "text",
    bucket: "bugs",
    key: "<m>.<sd>.<bug id>",
    sources: ["file:bugs.json"],
    code: "bugsview.js loadBugs (bug list)",
  },
  {
    page: "bugs",
    field: "A bug's state (open, fixing, closed) and when it closed",
    recorded: "text",
    bucket: "tasks",
    key: TASK,
    sources: ["plan:status", "plan:completed"],
    code: "src/bugs.ts BugView (from its Task)",
  },
  {
    page: "bugs",
    field: "A machine that could not be read",
    recorded: "text",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine state"],
    code: "bugsview.js (reachable)",
  },

  // ---------------------------------------------------------------- Assimilations
  {
    page: "assimilations",
    field:
      "Each assimilation: title, program, feature, machine, status, stage, report",
    recorded: "text",
    bucket: "assimilations",
    key: "<m>.<project>.<assimilation id>",
    sources: ["watcher:assimilation list", "plan:status"],
    code: "assimilationsview.js loadAssimilations",
  },
  {
    page: "assimilations",
    field: "Fleets that could not be read",
    recorded: "text",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:machine state"],
    code: "assimilationsview.js (unreachable)",
  },

  // ---------------------------------------------------------------- Spend
  {
    page: "spend",
    field: "Today's spend: total, by spacedock, Ship, rank, Task and model",
    recorded: "text",
    bucket: "spend",
    key: SPEND_DAY,
    sources: ["usage.tokens"],
    code: "spendview.js (spend panel)",
  },
  {
    page: "spend",
    field: "Rank and Ship of each Task's spend",
    recorded: "text",
    bucket: "agents",
    key: AGENT,
    sources: ["ship.dispatch"],
    code: "src/spend-panel.ts",
  },
  {
    page: "spend",
    field: "History (one bar per day)",
    recorded: "text",
    bucket: "spend",
    key: SPEND_DAY,
    sources: ["usage.tokens"],
    code: "spendview.js (spend --period history)",
  },
  {
    page: "spend",
    field: "Claude Code and Codex usage from session logs",
    recorded: "text",
    bucket: "spend",
    key: "<m>._.sessions.<YYYY-MM-DD>",
    sources: ["watcher:session logs"],
    code: "spendview.js (usage), src/spend-panel.ts",
  },
  {
    page: "spend",
    field: "Workflow runs: name, status, budget, spent, calls",
    recorded: "text",
    bucket: "spend",
    key: "<m>.<sd>.workflow.<run id>",
    sources: ["workflow.run", "workflow.call"],
    code: "src/spend-panel.ts workflowBuckets",
  },
  {
    page: "spend",
    field:
      "Dollars, by dimension, week and month, the gateway split and Tokens by Task; the history; the session-log usage (each as its program prints it on that machine)",
    recorded: "text",
    bucket: "spend",
    key: "<m>._.panel, <m>._.history, <m>._.usage and <m>._.waste (over 64 KB: a head and <key>.part.<i>)",
    sources: ["watcher:spend panel"],
    code: "spendview.js refresh, src/livestore-spend.ts",
  },
  {
    page: "spend",
    field: "Each Ship's shield (budget)",
    recorded: "text",
    bucket: "fleet",
    key: MACHINE,
    sources: ["watcher:fleet settings"],
    code: "src/spend-panel.ts",
  },
];

/** What the watcher reads each pass (no record says these), and the function that turns it into key changes. */
export const WATCHER_SOURCES: Record<string, string> = {
  "agent terminals": "agentPassChanges",
  "spacedock list": "dockPassChanges",
  "bearings unsynced": "dockPassChanges",
  "plan read error": "dockPassChanges",
  "plan write time": "dockPassChanges",
  "summary of the values it put": "Summaries.changes",
  "plan home": "machinePassChanges",
  "berth list": "dockPassChanges",
  "ship list": "dockPassChanges",
  "machine state": "machinePassChanges",
  "machine stats": "machinePassChanges",
  "feed position": "machinePassChanges",
  sectors: "machinePassChanges",
  "fleet settings": "machinePassChanges",
  "session logs": "sessionUsageChanges",
  "spend panel": "spendReadChanges",
  "assimilation list": "assimilationChanges",
};

/** Files beside the plan, and their function. */
export const FILE_SOURCES: Record<string, string> = {
  "bugs.json": "bugChanges",
  // The suggestion cache in the fleet home (`hold suggest`).
  "decision-suggestions.json": "suggestionChanges",
};
