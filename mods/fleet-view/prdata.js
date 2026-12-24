// Data and action state for the pull request list and review screens (plan tasks 97 and 98).
// Reads come from the fleetctl ledger only (`fleetctl pr list --json`); approval and two-step
// merge go through `fleetctl pr approve` and `fleetctl pr merge`. Kept free of UI imports so a
// test can load it on Windows and on macOS.

import { openerFor } from "./lib.js";

export const SECTOR_LABEL = { windows: "Windows", macos: "macOS" };
export const SECTORS = ["windows", "macos"];

// Row colour: pass is green, fail is red, running/not-run is amber, nothing recorded is neutral.
export const VERDICT_TONE = { pass: "ok", fail: "bad", running: "warn", "not-run": "warn", none: "dim" };
export const VERDICT_TEXT = { pass: "passed", fail: "failed", running: "running", "not-run": "not run", none: "no result" };

/** Normalise `fleetctl pr list --json` into rows the screens can draw; bad input gives no rows. */
export function parsePrList(json) {
  if (!Array.isArray(json)) return [];
  return json.filter((r) => r && typeof r.item === "string" && typeof r.url === "string").map((r) => {
    const so = r.signoff && typeof r.signoff === "object" ? r.signoff : {};
    const officer = so.officer === "captain" || so.officer === "commander" ? so.officer : null;
    return {
      item: r.item,
      level: String(r.level ?? "task"),
      title: String(r.title ?? r.item),
      status: String(r.status ?? ""),
      url: r.url,
      branch: String(r.branch ?? ""),
      head: typeof r.head === "string" ? r.head : null,
      approved: r.approved === true,
      merged: r.merged === true,
      signoff: {
        ship: typeof so.ship === "string" ? so.ship : null,
        officer,
        task: typeof so.task === "string" ? so.task : null,
        signedOff: so.signed_off === true,
        line: typeof so.line === "string" ? so.line : "",
        actor: typeof so.actor === "string" ? so.actor : null,
        ts: typeof so.ts === "string" ? so.ts : null,
      },
      verification: Object.fromEntries(SECTORS.map((s) => [s, VERDICT_TEXT[r.verification?.[s]] ? r.verification[s] : "none"])),
    };
  });
}

/** One line per machine, e.g. "Windows passed · macOS failed". */
export const verificationLine = (row) => SECTORS.map((s) => `${SECTOR_LABEL[s]} ${VERDICT_TEXT[row.verification[s]]}`).join(" · ");

/** Overall state of a row: merged, failing (any fail), ready (both pass), or waiting. */
export function overall(row) {
  if (row?.merged) return "merged";
  const v = SECTORS.map((s) => row.verification[s]);
  if (v.includes("fail")) return "failing";
  return v.every((x) => x === "pass") ? "ready" : "waiting";
}

/** Display label for the Ship's commanding officer (Captain or Commander). */
export function officerLabel(signoff) {
  if (!signoff?.officer) return "Commanding officer";
  if (signoff.officer === "captain") return "Captain";
  return signoff.task ? `Commander (${signoff.task})` : "Commander";
}

/** One-line summary of the Ship commanding officer's recorded sign-off. */
export function officerSignoffText(row) {
  const so = row?.signoff;
  const who = officerLabel(so);
  if (so?.signedOff) return so.line ? `${who} signed off — ${so.line}` : `${who} signed off`;
  return `${who} — not yet`;
}

/** Why merge is not ready yet, or "" when the panel may arm and run merge. */
export function mergeBlockReason(row) {
  if (row?.merged) return "Already merged";
  if (!row?.head) return "Branch is missing";
  const missing = SECTORS.filter((s) => row.verification[s] !== "pass");
  if (missing.length > 0) return `Needs pass on ${missing.map((s) => SECTOR_LABEL[s]).join(" and ")}`;
  if (!row.approved) return "Approve the pull request first";
  return "";
}

/** Short reference for a pull request: the number at the end of its URL, else its item id. */
export function prRef(row) {
  const m = String(row.url).match(/\/pull\/(\d+)(?:[/?#].*)?$/);
  return m ? `#${m[1]}` : row.item;
}

/** The arguments for `fleetctl`, and the options for `hp`: a plain list, no shell. */
export const prListArgs = (root) => ({ positional: ["pr", "list"], options: { json: true, ...(root ? { root } : {}) } });

/** Target options (`--task` or `--ship`, plus `--root`) for `fleetctl pr approve|merge`. */
export function prTargetOptions(row, root) {
  const flag = row.level === "sprint" ? "ship" : "task";
  return { [flag]: row.item, ...(root ? { root } : {}) };
}

export const prApproveArgs = (row, root, body) => ({
  positional: ["pr", "approve"],
  options: {
    ...prTargetOptions(row, root),
    ...(body && String(body).trim() ? { body: String(body).trim() } : {}),
  },
});

export const prMergeArgs = (row, root) => ({
  positional: ["pr", "merge"],
  options: prTargetOptions(row, root),
});

/** Panel state for one project's pull request screen (shared by prs.js and tests). */
export function createPrPanelState() {
  return {
    loading: false,
    rows: [],
    err: "",
    open: null,
    busy: null,
    mergeArmed: null,
    actionErr: {},
  };
}

/** Submit the Fleet Admiral's approval through `fleetctl pr approve`. */
export async function approvePr(state, row, root, run, body) {
  if (state.busy || row.merged) return { ok: false, skipped: true };
  state.busy = { item: row.item, action: "approve" };
  delete state.actionErr[row.item];
  try {
    const { positional, options } = prApproveArgs(row, root, body);
    const r = await run(positional, options);
    if (!r.ok) {
      state.actionErr[row.item] = r.err || "Could not approve the pull request.";
      return r;
    }
    row.approved = true;
    return r;
  } finally {
    state.busy = null;
  }
}

/**
 * Two-step merge click:
 * - Blocked when checks have not passed on both machines or approval is missing.
 * - First click arms confirmation (`step: "armed"`) and runs nothing.
 * - Second click on the armed item runs `fleetctl pr merge` (`step: "merged"` or `"failed"`).
 */
export async function clickMergePr(state, row, root, run) {
  if (state.busy) return { ok: false, step: "busy" };
  const reason = mergeBlockReason(row);
  if (reason) {
    state.mergeArmed = null;
    return { ok: false, step: "blocked", reason };
  }
  if (state.mergeArmed !== row.item) {
    state.mergeArmed = row.item;
    delete state.actionErr[row.item];
    return { ok: false, step: "armed" };
  }
  state.mergeArmed = null;
  state.busy = { item: row.item, action: "merge" };
  delete state.actionErr[row.item];
  try {
    const { positional, options } = prMergeArgs(row, root);
    const r = await run(positional, options);
    if (!r.ok) {
      state.actionErr[row.item] = r.err || "Could not merge the pull request.";
      return { ...r, step: "failed" };
    }
    row.merged = true;
    return { ...r, step: "merged" };
  } finally {
    state.busy = null;
  }
}

/** Cancel a pending merge confirmation (for one item, or any item when omitted). */
export function cancelMergePr(state, item) {
  if (item === undefined || state.mergeArmed === item) state.mergeArmed = null;
}

/** The program and arguments that open a link or folder on this machine; platform is process.platform. */
export function openArgv(platform, target) {
  const p = String(platform);
  const os = p === "win32" || p === "windows" ? "windows" : p === "darwin" || p === "macos" ? "macos" : "linux";
  return [openerFor(os), [target]];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./prdata.js";
import { registerMod } from "./modreg.js";
registerMod("prdata", SELF_MOD);
