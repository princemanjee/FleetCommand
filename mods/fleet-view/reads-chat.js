// What the chat beside every page reads from the live store (task P39.SS2.SH1.T2).
import { token } from "./livestore-read.js";

/** The newest lines of one project's log the chat and its Activity page hold, over every machine's copy of it. */
export const CHAT_LINES = 100;
/** How many more lines each press of "Earlier" asks the live store to read. */
export const CHAT_MORE = 100;
/** What the chat beside every page reads: the project in view's messages, reports and approvals, on every machine. */
// Task P30.SS1.SH1.T96: and each other machine's (`machines`) by itself. A busy machine's reports filled the newest 400 of all of
// them, and no line written on the other two was among them. `main`: the owner's, First Mate's, Orchestrator's and Director's lines beyond the limit.
export const chatReads = (c = {}) => (c.project ? ["*", ...(c.machines ?? []).map(token)].map((m) => ({ bucket: "log", filter: `${m}.${token(c.project)}.>`, last: c.last ?? CHAT_LINES, ...(m === "*" ? {} : { main: true }) })) : []);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-chat.js";
import { registerMod } from "./modreg.js";
registerMod("reads-chat", SELF_MOD);
