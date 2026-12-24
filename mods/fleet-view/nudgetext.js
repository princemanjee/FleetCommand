// What the supervisor types into an agent's terminal: only commands fleetctl has
// (task show|list|start|block|done, report, inbox, say). Pure text, no host imports.
export const showTask = (id) => `fleetctl task show ${id}`;
export const claimTask = (id) => `fleetctl task start ${id}`;
export const readyWork = () => "fleetctl task list --status todo";
export const blockTask = (reason = "what is in the way") => `fleetctl report blocked "${reason}" --key <slug>`;
export const sayTo = (to, name) => `fleetctl say ${to} "..." --from ${name}`;

export const unblockedText = (x) => `Task #${x.id} ${x.title} is unblocked (all dependencies done). Run: ${showTask(x.id)}`;
export const leaseText = (x) => `Your claim on #${x.id} ${x.title} expired. Still on it: ${claimTask(x.id)} (renews). Cannot finish it: ${blockTask("where it stands")}`;
export const stuckText = (minutes, name) => `Supervisor: no visible progress for ${minutes} min. If you are stuck, say so: ${blockTask()} or ${sayTo("<agent|ty>", name)}. If a long command is running, carry on and report when it ends: fleetctl report working "progress"`;
export const epicText = (list, firstId) => `New epic${list.length > 1 ? "s" : ""} for you to plan: ${list.map((x) => `#${x.id} ${x.title}`).join("; ")}. Break it into tasks: fleetctl task add --parent ${firstId} --title "..." (see ${showTask(firstId)})`;
export const newTasksText = (ids) => `New task${ids.length > 1 ? "s" : ""} for you: ${ids.map((id) => "#" + id).join(", ")}. Run: ${readyWork()}, then ${claimTask("<id>")}`;
export const idleReadyText = (ready) => `You are idle and there is ready work: ${ready.map((x) => `#${x.id} ${x.title}`).join("; ")}. Run: ${readyWork()}, then ${claimTask("<id>")}`;
export const answerHint = (name) => `Run: fleetctl task list and fleetctl say ty "..." --from ${name} to answer, and create tasks if work is needed.`;
export const restartHint = (name) => `Run: fleetctl task list (you are ${name}), then continue the task that is In Progress (or start the next To Do).`;
export const planHint = (plans) => ` Epic${plans.length > 1 ? "s" : ""} waiting for your plan: ${plans.map((x) => `#${x.id} ${x.title} (${showTask(x.id)})`).join("; ")}.`;

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./nudgetext.js";
import { registerMod } from "./modreg.js";
registerMod("nudgetext", SELF_MOD);
