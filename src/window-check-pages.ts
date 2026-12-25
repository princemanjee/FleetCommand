// Every FleetView page `fleetctl window check` visits (task P30.SS2.SH1.T1), with the command that opens it and what
// it must show on the throwaway fleet. The rows follow Part 3 of the fix plan (.scratch/fleetview-audit/fix-plan.md).
//
// A count is held against fleetctl's (`truth` names it: agents, working, decisions, bugs, secrets, projects, machines,
// services, clips, chatLines). `needYou` has no fleetctl command: a page's figure is held against the bottom line's.
import type { Expect, PageSpec } from "./window-check.ts";

const n = /^(\d+)$/;
/** The number a tile draws under its label. */
const tile = (label: string, truth: string, where?: string): Expect => ({
  what: `"${label}"`,
  under: label,
  find: n,
  truth,
  ...(where === undefined ? {} : { in: where }),
});

/** `shop` is the throwaway fleet's main project, `here` its machine. */
export function pagesFor(o: { shop: string; here: string }): PageSpec[] {
  const project = (tab: string) => `fleet-view.go:project:${o.shop}@${tab}`;
  // A project's pages and an agent's show the chat column beside them (toolbar.js MODES), and the side list of
  // projects with its count.
  const inProject = (p: PageSpec): PageSpec =>
    p.id.startsWith("project-") || p.id === "agent"
      ? {
          ...p,
          chat: true,
          expect: [
            ...(p.expect ?? []),
            tile("SPACEDOCKS", "projects", "sidebar"),
          ],
        }
      : p;
  const pages: PageSpec[] = [
    {
      id: "dashboard",
      title: "Dashboard",
      go: "fleet-view.dashboard",
      expect: [
        tile("Agents working", "working"),
        {
          what: "running agents under Agents working",
          find: /^of (\d+) running\b/,
          truth: "agents",
        },
        tile("Needs you", "needYou"),
        {
          what: "machines under Machines online",
          under: "Machines online",
          find: /^\d+\/(\d+)$/,
          truth: "machines",
        },
      ],
    },
    { id: "tasks", title: "Tasks", go: "fleet-view.tasks-page" },
    {
      id: "projects",
      title: "Projects",
      go: "fleet-view.projects-page",
      expect: [
        {
          what: "projects in the header",
          in: "header",
          find: /^(\d+) projects?\b/,
          truth: "projects",
        },
      ],
    },
    {
      id: "project-overview",
      title: "Spacedock: Overview",
      go: project("overview"),
    },
    { id: "project-plan", title: "Spacedock: Plan", go: project("plan") },
    { id: "project-board", title: "Spacedock: Board", go: project("board") },
    { id: "project-tasks", title: "Spacedock: Tasks", go: project("tasks") },
    { id: "project-agents", title: "Spacedock: Agents", go: project("agents") },
    {
      id: "agent",
      title: "An agent's page",
      go: `fleet-view.go-agent:${o.shop}|cmd-p1.ss1.sh1.t3`,
      // The agent opened is one that works on a Task.
      none: [{ text: /^No task in progress\.?$/, truth: "working" }],
    },
    {
      id: "project-activity",
      title: "Spacedock: Activity",
      go: project("activity"),
    },
    { id: "project-prs", title: "Spacedock: PRs", go: project("prs") },
    {
      id: "project-machines",
      title: "Spacedock: Machines",
      go: project("machines"),
      expect: [tile("Machines", "machines")],
    },
    {
      id: "project-settings",
      title: "Spacedock: Settings",
      go: project("settings"),
    },
    { id: "artifacts", title: "Artifacts", go: "fleet-view.artifacts" },
    {
      id: "plan-tree",
      title: "Artifacts: Plan breakdown",
      go: "fleet-view.plan-tree",
    },
    { id: "plan-map", title: "Artifacts: Map", go: "fleet-view.plan-map" },
    {
      id: "templates",
      title: "Agents: Templates",
      go: "fleet-view.templates",
      expect: [tile("AGENTS", "agents", "sidebar")],
    },
    {
      id: "limits",
      title: "Agents: Limits",
      go: "fleet-view.limits",
      expect: [tile("AGENTS", "agents", "sidebar")],
    },
    {
      id: "map",
      title: "Agent map",
      go: "fleet-view.map",
      none: [{ text: /^No agents$/, truth: "agents" }],
    },
    { id: "topology", title: "Topology", go: "fleet-view.topology" },
    {
      id: "mailbox",
      title: "Mailbox",
      go: "fleet-view.mailbox",
      expect: [
        {
          what: "items that need you, in the header",
          in: "header",
          find: /^(\d+) need you\b/,
          truth: "needYou",
        },
        {
          what: "decisions waiting, in the header",
          in: "header",
          find: /\b(\d+) decisions? waiting$/,
          truth: "decisions",
        },
      ],
    },
    {
      id: "shipslog",
      title: "Ship's Log",
      go: "fleet-view.shipslog",
      // Ticket E3 of the fix plan: "waiting on you" is one number in the Ship's Log, the Mailbox and the Dashboard.
      expect: [
        {
          what: "waiting on you, in the header",
          in: "header",
          find: /^(\d+) waiting on you$/,
          truth: "needYou",
        },
      ],
    },
    {
      id: "decisions",
      title: "Decisions",
      go: "fleet-view.decisions",
      expect: [
        {
          what: "decisions waiting, in the header",
          in: "header",
          find: /^(\d+) waiting on you$/,
          truth: "decisions",
        },
        tile("Decisions", "decisions"),
      ],
    },
    {
      id: "clipboard",
      title: "Clipboard",
      go: "fleet-view.clipboard",
      none: [{ text: /^Nothing saved yet/, truth: "clips" }],
    },
    {
      id: "bugs",
      title: "Bugs",
      go: "fleet-view.bugs",
      expect: [
        {
          what: "bugs reported, in the header",
          in: "header",
          find: /\b(\d+) reported$/,
          truth: "bugs",
        },
      ],
      none: [{ text: /^No bugs reported yet/, truth: "bugs" }],
    },
    {
      id: "assimilations",
      title: "Assimilations",
      go: "fleet-view.assimilations",
    },
    {
      id: "machines",
      title: "Machines",
      go: "fleet-view.go:machines",
      expect: [
        {
          what: "machines in the header",
          in: "header",
          find: /^(\d+) machines?$/,
          truth: "machines",
        },
        {
          what: "machines on the page",
          find: /^(\d+) machines? ·/,
          truth: "machines",
        },
      ],
    },
    {
      id: "machine",
      title: "A machine's page",
      go: `fleet-view.go:vm:${o.here}`,
    },
    {
      id: "services",
      title: "Services",
      go: "fleet-view.services:all",
      expect: [
        {
          what: "services on the page",
          find: /^(\d+) services? ·/,
          truth: "services",
        },
      ],
    },
    { id: "spend", title: "Spend", go: "fleet-view.spend" },
    {
      id: "tokens",
      title: "Tokens & Access",
      go: "fleet-view.tokens",
      expect: [
        {
          what: "secrets in the header",
          in: "header",
          find: /^(\d+) secrets?$/,
          truth: "secrets",
        },
      ],
      none: [{ text: /^No secrets yet/, truth: "secrets" }],
    },
    { id: "settings", title: "Settings", go: "fleet-view.bridge-settings" },
    {
      id: "chat",
      title: "Team chat, full width",
      // The chat column is shown beside a project's pages; from there it is made full width, and put back after.
      first: [project("overview")],
      go: "fleet-view.chat-full",
      after: ["fleet-view.chat-full"],
      chat: true,
      none: [{ text: /^No messages yet/, truth: "chatLines", in: "chat" }],
    },
  ];
  return pages.map(inProject);
}
