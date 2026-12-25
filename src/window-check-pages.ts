// Every FleetView page `fleetctl window check` visits (task P30.SS2.SH1.T1), with the command that opens it and what
// it must show on the throwaway fleet. The rows follow Part 3 of the fix plan (.scratch/fleetview-audit/fix-plan.md).
import type { PageSpec } from "./window-check.ts";

/** `shop` is the throwaway fleet's main project, `here` its machine. */
export function pagesFor(o: { shop: string; here: string }): PageSpec[] {
  const project = (tab: string) => `fleet-view.go:project:${o.shop}@${tab}`;
  // A project's pages and an agent's show the chat column beside them (toolbar.js MODES).
  const withChat = (p: PageSpec): PageSpec =>
    p.id.startsWith("project-") || p.id === "agent" ? { ...p, chat: true } : p;
  const pages: PageSpec[] = [
    { id: "dashboard", title: "Dashboard", go: "fleet-view.dashboard" },
    { id: "tasks", title: "Tasks", go: "fleet-view.tasks-page" },
    { id: "projects", title: "Projects", go: "fleet-view.projects-page" },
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
    { id: "templates", title: "Agents: Templates", go: "fleet-view.templates" },
    { id: "limits", title: "Agents: Limits", go: "fleet-view.limits" },
    { id: "map", title: "Agent map", go: "fleet-view.map" },
    { id: "topology", title: "Topology", go: "fleet-view.topology" },
    { id: "mailbox", title: "Mailbox", go: "fleet-view.mailbox" },
    { id: "shipslog", title: "Ship's Log", go: "fleet-view.shipslog" },
    { id: "decisions", title: "Decisions", go: "fleet-view.decisions" },
    { id: "clipboard", title: "Clipboard", go: "fleet-view.clipboard" },
    { id: "bugs", title: "Bugs", go: "fleet-view.bugs" },
    {
      id: "assimilations",
      title: "Assimilations",
      go: "fleet-view.assimilations",
    },
    { id: "machines", title: "Machines", go: "fleet-view.go:machines" },
    {
      id: "machine",
      title: "A machine's page",
      go: `fleet-view.go:vm:${o.here}`,
    },
    { id: "services", title: "Services", go: "fleet-view.services:all" },
    { id: "spend", title: "Spend", go: "fleet-view.spend" },
    { id: "tokens", title: "Tokens & Access", go: "fleet-view.tokens" },
    { id: "settings", title: "Settings", go: "fleet-view.bridge-settings" },
    {
      id: "chat",
      title: "Team chat, full width",
      // The chat column is shown beside a project's pages; from there it is made full width, and put back after.
      first: [project("overview")],
      go: "fleet-view.chat-full",
      after: ["fleet-view.chat-full"],
      chat: true,
    },
  ];
  return pages.map(withChat);
}
