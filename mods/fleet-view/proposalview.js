// A project's proposal on the Plan page (task P36.SS8.SH1.T1, spec part 4.5 items 4 and 6). While the scan's proposal is
// not the plan yet, Breakdown and Map draw it, marked so, with Approve; while a scan runs the tabs say so. It is read with
// `fleetctl project proposal show --json` and the plan with `plan list --json`, and Approve is the owner's own press of
// `project proposal approve` (the command refuses an agent).
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { button, toast, iconEl, fleetctlNow, fleetctlUrgent, projectAsked, WARN, BAD, INFO } from "./lib.js";
import { rollUpStatuses } from "./planmodel.js";

export const PROPOSAL_WORDS = "Proposal: not the plan yet";
const READ_ONLY_WHY = "This is a proposal, not the plan yet, so it cannot be changed here. Approve makes it the plan.";
const FAST = 5000, SLOW = 30000; // how often it is read: while something is expected to change, else
const SETTLE_MS = 90000; // how long the proposal's picture stands in for a plan that is not read again yet
const P = (globalThis.__fvProposals ??= new Map()); // project key -> what was read of it

// ------------------------------------------------------------ the proposal's mark
// The plan says which proposal it was approved from by a digest of it (APPROVED_KEY, src/project-proposal-approve.ts).
// The window has no crypto library, so SHA-256 is here.
const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
export function sha256(text) {
  const bytes = Array.from(unescape(encodeURIComponent(text)), (c) => c.charCodeAt(0));
  const bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bits / 2 ** (8 * i)) & 0xff);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[at + 4 * i] << 24) | (bytes[at + 4 * i + 1] << 16) | (bytes[at + 4 * i + 2] << 8) | bytes[at + 4 * i + 3];
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = (w[i - 16] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7] + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10))) | 0;
    }
    let [a, b, c, d, e, f, g, x] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (x + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [x, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    [a, b, c, d, e, f, g, x].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
  }
  return h.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
/** The mark `project proposal approve` leaves on the Planets it approved. */
export const proposalMark = (proposal) => sha256(JSON.stringify(proposal)).slice(0, 16);

// ------------------------------------------------------------ the proposal as a plan
const source = (e) => `From: ${(e.from ?? []).join(", ")}${e.sure === false ? `\nNot sure: ${e.why}` : ""}`;
const day = (d) => `${d}T00:00:00.000Z`;
/** The items Approve would write into an empty plan, under the ids it would give them. */
export function proposalItems(proposal) {
  const items = [];
  let ref = 0;
  const add = (level, parent, id, title, more = {}) => {
    items.push({ id, level, parent, title, status: "backlog", desc: "", ...(level === "task" ? { ref: ++ref, after: [] } : {}), ...more });
    return id;
  };
  (proposal?.areas ?? []).forEach((area, i) => {
    const planet = add("epic", null, `P${i + 1}`, area.title, { desc: source(area) });
    (area.features ?? []).forEach((f, k) => {
      const station = add("feature", planet, `${planet}.SS${k + 1}`, f.title, { desc: `${f.state === "gone" ? "No longer there.\n" : ""}${source(f)}` });
      let ships = 0;
      const ship = (title, work, isDone) => {
        if (!work?.length) return;
        const id = add("sprint", station, `${station}.SH${++ships}`, title);
        work.forEach((w, n) => add("task", id, `${id}.T${n + 1}`, w.title, { desc: source(w), ...(isDone ? { status: "done", completed: day(w.date) } : {}) }));
      };
      ship("Done before registering", f.done, true);
      ship("Left to do", f.left, false);
    });
  });
  return rollUpStatuses(items);
}

// ------------------------------------------------------------ what stands
/** The project's scan, from its plan: the Mission "Scan <name>" under the Planet "Registering" (src/project-scan.ts). */
export function scanOf(rows) {
  const byId = new Map((rows ?? []).map((x) => [x.id, x]));
  const under = (x) => { for (let p = byId.get(x.parent); p; p = byId.get(p.parent)) if (p.level === "epic") return p.title === "Registering"; return false; };
  // A plan read level by level has no title for a Task that is not on show: under "Registering" it is the scan's.
  const m = (rows ?? []).find((x) => x.level === "task" && (x.title === undefined || x.title.startsWith("Scan ")) && under(x));
  if (!m) return null;
  if (m.status === "doing") return { is: "running" };
  if (m.status === "blocked") return { is: "stopped", why: String(m.blocked_reason ?? "") };
  return { is: "ended" };
}
/** True once this very proposal is in the plan. */
export const isApproved = (rows, proposal) => {
  const mark = proposalMark(proposal);
  return (rows ?? []).some((x) => x.detail?.proposal_approved === mark);
};
const NONE = /has no proposal|is not a fleetctl command/;
const firstLine = (s) => String(s ?? "").split(/\r?\n/)[0].replace(/^fleetctl project proposal: /, "").slice(0, 240);
/**
 * Reads the proposal of the project of `ctx`: { proposal (null: none), approved, err }. `run(argv)` resolves as fleetctlNow
 * does. The plan is read only while a proposal stands: not with none, nor with one that the page's own rows (`tree`) or an
 * earlier read (`done`, its mark) say is approved.
 */
export async function readProposalState(ctx, run, tree = [], done = null) {
  const shown = await run(["project", "proposal", "show", ctx.root, "--json"]);
  const proposal = shown.ok ? parse(shown.out) : null;
  if (!shown.ok && !NONE.test(shown.err ?? "")) return { proposal: null, approved: false, err: firstLine(shown.err) };
  if (!proposal?.areas) return { proposal: null, approved: false, err: null };
  if (done === proposalMark(proposal) || isApproved(tree, proposal)) return { proposal, approved: true, err: null };
  const listed = await run(["plan", "list", "--json", "--root", ctx.root]);
  const rows = listed.ok ? parse(listed.out) : null;
  // Without the plan it is not known whether this proposal is in it: nothing is offered for Approve.
  if (!Array.isArray(rows)) {
    // A project with no plan yet has no rows, which is no fault.
    if (!/no plan/i.test(listed.err ?? "")) return { proposal: null, approved: false, err: firstLine(listed.err) };
    return { proposal, approved: false, err: null };
  }
  const approved = isApproved(rows, proposal);
  // Approved: the plan's own rows too, which the page may not have read again yet.
  return { proposal, approved, err: null, ...(approved ? { rows } : {}) };
}
function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** The project's read state, read again when it is old. */
function stateOf(ctx, cx, tree, scan) {
  let s = P.get(ctx.key);
  if (!s) P.set(ctx.key, (s = { at: 0, busy: false, read: null, approving: false, failed: null, settle: 0, items: null, sign: "" }));
  // A scan that began or ended: what was read is from before it.
  if (s.scan !== undefined && s.scan !== scan?.is) { s.at = 0; if (!s.read?.proposal) s.read = null; }
  s.scan = scan?.is;
  const live = !s.read || scan?.is === "running" || (s.read.proposal && !s.read.approved);
  if (!s.busy && Date.now() - s.at > (live ? FAST : SLOW)) {
    s.busy = true;
    cx.spawn(async (cx) => {
      try { keep(s, await readProposalState(ctx, (argv) => fleetctlNow(ctx.fleet, argv), tree, s.settle ? null : s.done)); }
      catch (e) { s.read = { proposal: null, approved: false, err: firstLine(e?.message ?? e) }; }
      s.at = Date.now(); s.busy = false;
      cx.notify();
    });
  }
  return s;
}
function keep(s, read) {
  s.read = read;
  if (read.approved) s.done = proposalMark(read.proposal);
  const sign = read.proposal ? JSON.stringify(read.proposal) : "";
  // The same list for the same proposal: the tree and the map keep what they laid out for it.
  if (sign !== s.sign) { s.sign = sign; s.items = read.proposal ? proposalItems(read.proposal) : null; s.failed = null; }
  if (s.settle && read.rows && !s.planned) s.planned = rollUpStatuses(read.rows.map((x) => ({ ...x, parent: x.parent ?? null })));
}

/** True once the page's plan holds every Planet of the proposal. */
const holds = (tree, items) => {
  const titles = new Set(tree.filter((x) => x.level === "epic").map((x) => x.title));
  return items.every((x) => x.level !== "epic" || titles.has(x.title));
};

/**
 * What the Plan page shows of the proposal of plan entry `a`, whose own rows are `tree`: null for nothing, else
 * { items (drawn in place of the plan's; null: the plan's own), waits (Approve is offered), why (the read-only words),
 * button(), lines(tab, go) }.
 */
export function proposalFor(ws, t, cx, a, tree, reread = () => {}) {
  if (!a?.spacedock || !a.ctx) return null;
  const scan = scanOf(tree); // from the rows the page has: nothing is read for it
  const s = stateOf(a.ctx, cx, tree, scan);
  const r = s.read;
  if (!r) return null;
  const waits = Boolean(r.proposal) && !r.approved;
  // Approved, and the page still reads the plan from before: the plan as read here stands in, without the words (before
  // that read is in, the same picture as before the press).
  if (s.settle && (Date.now() - s.settle > SETTLE_MS || (s.items && holds(tree, s.items)))) { s.settle = 0; s.planned = null; }
  const items = waits ? s.items : s.settle ? s.planned ?? s.items : null;
  const running = scan?.is === "running";
  // A scan that ended with no proposal kept, in a plan that holds nothing but the scan, is said; in a plan with more it is history.
  const bare = tree.every((x) => x.level !== "epic" || x.title === "Registering");
  const stopped = !r.proposal && scan?.is === "stopped";
  const unkept = !r.proposal && scan?.is === "ended" && bare;
  if (!items && !running && !stopped && !unkept && !r.err && !s.failed) return null;

  const approve = (_e, cx) => {
    if (s.approving) return;
    s.approving = true; s.failed = null; cx.notify();
    cx.spawn(async (cx) => {
      const done = await fleetctlUrgent(a.ctx.fleet, ["project", "proposal", "approve", a.ctx.root])
        .catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
      s.approving = false;
      if (done.ok) {
        s.read = { ...s.read, approved: true }; s.settle = Date.now(); s.at = 0;
        projectAsked(a.key.slice(3));
        toast("Approved", `It is now ${a.project}'s plan.`, "success");
        reread(); // the list of plans is read again at once, not at its next turn
        ws.reload?.(cx);
      } else {
        s.failed = firstLine(done.err) || "fleetctl gave no reason.";
        toast("Not approved", s.failed, "error");
      }
      cx.notify();
    });
  };

  return {
    items, waits, why: waits ? READ_ONLY_WHY : "Approved just now: it can be changed here once the page has read the plan again.",
    button: () => (waits ? button(t, "mp-art-approve", s.approving ? "Approving…" : "Approve", approve, { primary: true, small: true }) : null),
    lines: (tab, go) => {
      const out = [];
      const line = (id, color, icon, words, more = null) => h_flex().id(id).px(T.pad.card).py(T.sp.md).gap(T.sp.md).items_center().flex_wrap()
        .rounded(T.r.ctrl).bg(`${color}1f`).border_1().border_color(color)
        .child(iconEl(icon, color, T.icon.row)).child(words).when(Boolean(more), (e) => e.child(more));
      const words = (title, rest) => v_flex().flex_1().min_w(220)
        .child(div().text_size(T.text.sm).font_semibold().whitespace_normal().child(title))
        .child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(rest));
      const link = (to, label) => div().id("mp-art-proposal-link").px(T.sp.md).h(T.h.btnSm).rounded(T.r.ctrl).border_1().border_color(t.border).cursor_pointer()
        .text_size(T.text.sm).font_medium().hover((x) => x.bg(t.hover)).child(h_flex().h_full().items_center().child(label)).on_click((_e, cx) => go(to, cx));
      if (running)
        out.push(line("mp-art-scan", INFO, "loader", words(`The scan of ${a.project} is running`, waits
          ? "What is below is the proposal from before it."
          : "Its proposal shows here, on Breakdown and Map, when the scan ends.")));
      if (stopped)
        out.push(line("mp-art-scan", BAD, "alert", words(`The scan of ${a.project} stopped, so there is no proposal`, scan.why || "It gave no reason.")));
      if (unkept)
        out.push(line("mp-art-scan", WARN, "alert", words(`The scan of ${a.project} ended`, "No proposal of it is kept for this project, so there is none to show yet.")));
      if (waits) {
        const n = (level) => items.filter((x) => x.level === level).length;
        const count = (k, one) => `${k} ${one}${k === 1 ? "" : "s"}`;
        const what = `The scan proposes ${count(n("epic"), "area")}, ${count(n("feature"), "feature")} and ${count(n("task"), "piece")} of work. Approve makes it ${a.project}'s plan.`;
        const to = tab === "map" ? ["tree", "See it as a list"] : ["map", "See it on the map"];
        out.push(line("mp-art-proposal", WARN, "alert", words(PROPOSAL_WORDS, what), link(...to)));
      }
      if (r.err) out.push(line("mp-art-proposal-err", BAD, "alert", words("The proposal could not be read", r.err)));
      if (s.failed) out.push(line("mp-art-approve-err", BAD, "alert", words("Not approved", s.failed)));
      return out;
    },
  };
}
export const resetProposals = () => P.clear();

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./proposalview.js";
import { registerMod } from "./modreg.js";
registerMod("proposalview", SELF_MOD);
