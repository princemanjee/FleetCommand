// Grilling and Spec on a project's page (task P35.SS6.SH1.T1, spec part 5.4, part 7 ticket 16).
// workspace.js draws this for the tab "intake". Reads `fleetctl project intake <target> --json`, shows each
// grilling round's questions with their options (answered here or on the Decisions page as one record), shows
// the spec's text with Approve, and once approved links to the proposal on the Plan page.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { readTextFile, setShared } from "herdr";
import {
  button, card, empty, iconEl, pill, toast, openPath, selectProject, showCenter,
  fleetctlNow, fleetctlUrgent, projectAsked, isLocalFleet, liveHandle, statusRev,
  OK, WARN, BAD, INFO,
} from "./lib.js";
import { skeleton } from "./ide.js";
import { answerBy } from "./decisions.js";
import { selectable } from "./selectable.js";

export const POLL_MS = 20000;
const NONE = /no project named|is not a fleetctl command/i;
const APPROVE_YES = /^\s*(yes|approved?|go ahead)\b/i;
const APPROVE_NO = /\b(not|but|except|unless|after|once|with changes|change it)\b/i;
const S = (globalThis.__fvIntake ??= new Map()); // project key -> state

const safe = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
const firstLine = (s) => String(s ?? "").split(/\r?\n/)[0].replace(/^fleetctl (?:project intake|answer): /, "").slice(0, 240);
const joinPath = (root, rel) => `${String(root).replace(/[\\/]+$/, "")}/${String(rel).replace(/^[\\/]+/, "")}`;

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// ------------------------------------------------------------ pure helpers

/** Context for a loaded project `p` (workspace.js). */
export function intakeCtx(p) {
  if (!p) return null;
  const fleet = p.fleet && !isLocalFleet(p.fleet) ? String(p.fleet) : "local";
  const root = p.path ? String(p.path) : "";
  const name = p.name ? String(p.name) : "";
  const slug = p.slug ? String(p.slug) : name;
  if (!root && !name) return null;
  return { key: `${fleet}|${root || slug}`, fleet, root, name, slug };
}

/**
 * Reads the project's intake state (`fleetctl project intake <target> --json`) and, when the spec is written on a
 * local project, its text. `run(argv)` resolves like fleetctlNow.
 */
export async function readIntakeState(ctx, run, readFile = readTextFile) {
  const target = ctx?.root || ctx?.name;
  if (!target) return { intake: null, specText: null, err: "Project has no folder or name." };
  const r = await run(["project", "intake", target, "--json"]);
  if (!r.ok) {
    if (NONE.test(r.err ?? "")) return { intake: null, specText: null, err: null };
    return { intake: null, specText: null, err: firstLine(r.err) || "fleetctl gave no answer." };
  }
  const intake = parse(r.out);
  if (!intake || !intake.spec) return { intake: null, specText: null, err: "Invalid project intake output." };
  let specText = null;
  if (intake.spec.written && intake.spec.file && ctx.root && isLocalFleet(ctx.fleet) && typeof readFile === "function") {
    specText = await readFile(joinPath(ctx.root, intake.spec.file)).catch(() => null);
  }
  let specOptions = [];
  if (intake.spec.state === "waiting" && intake.spec.decision) {
    const holdsArgv = ["hold", "list", "--json", ...(ctx.root ? ["--root", ctx.root] : [])];
    const hr = await run(holdsArgv).catch(() => ({ ok: false, out: "" }));
    const list = hr.ok ? parse(hr.out) : null;
    if (Array.isArray(list)) {
      const hit = list.find((h) => h?.id === intake.spec.decision);
      if (Array.isArray(hit?.options)) specOptions = hit.options;
    }
  }
  return { intake, specText, specOptions, err: null };
}

/** Default option indexes (0-based) for a waiting question: recommended options, else [0] for single-select. */
export function defaultPick(q) {
  const opts = Array.isArray(q?.options) ? q.options : [];
  if (!opts.length) return [];
  const rec = opts.map((o, i) => (o?.recommended ? i : -1)).filter((i) => i >= 0);
  if (rec.length) return q?.multi ? rec : [rec[0]];
  return q?.multi ? [] : [0];
}

/**
 * Arguments for `fleetctl answer` to answer one grilling question (same held decision as the Decisions page).
 * `pick`: `{ indexes?: number[], words?: string }`. Returns null when nothing is chosen and no words are typed.
 */
export function questionAnswerArgs(q, pick, root, by = answerBy()) {
  if (!q?.hold) return null;
  const opts = Array.isArray(q.options) ? q.options : [];
  const raw = Array.isArray(pick?.indexes) ? pick.indexes : [];
  const indexes = [...new Set(raw)].filter((i) => Number.isInteger(i) && i >= 0 && i < opts.length);
  const words = String(pick?.words ?? "").trim();
  const base = ["answer", String(q.hold), "--by", String(by)];
  if (root) base.push("--root", String(root));
  if (indexes.length > 0) {
    const chosen = q.multi ? indexes : [indexes[0]];
    const args = [...base, ...chosen.flatMap((i) => ["--option", String(i + 1)])];
    if (words) args.push("--words", words);
    return args;
  }
  if (!words) return null;
  return [...base, "--words", words];
}

/** Index (0-based) of the option that approves the spec, or -1 if none. */
export function approveOptionIndex(options) {
  const list = Array.isArray(options) ? options : [];
  return list.findIndex((o) => {
    const text = String(typeof o === "string" ? o : o?.text ?? "");
    return APPROVE_YES.test(text) && !APPROVE_NO.test(text);
  });
}

/**
 * Arguments for `fleetctl answer` to approve the spec's waiting approval decision.
 * Sends `--option <n>` (1-based) when the decision has an option that approves; falls back to `--words "Approved"` otherwise.
 */
export function specApproveArgs(spec, root, by = answerBy(), options = []) {
  if (!spec?.decision || spec.state !== "waiting") return null;
  const args = ["answer", String(spec.decision), "--by", String(by)];
  if (root) args.push("--root", String(root));
  const idx = approveOptionIndex(options);
  if (idx >= 0) args.push("--option", String(idx + 1));
  else args.push("--words", "Approved");
  return args;
}

/** Readable summary of an answered question's recorded answer. */
export function formatAnswer(answer) {
  if (!answer) return "Answered";
  const chosen = Array.isArray(answer.chosen) && answer.chosen.length ? answer.chosen.join("; ") : "";
  const own = String(answer.own ?? "").trim();
  const words = String(answer.words ?? "").trim();
  const option = String(answer.option ?? "").trim();
  if (chosen && own && own !== chosen) return `${chosen} — ${own}`;
  return chosen || own || words || option || "Answered";
}

/** Waiting rounds first (newest first within each group), so what waits on you is always at the top. */
export function orderedRounds(rounds) {
  return [...(Array.isArray(rounds) ? rounds : [])].sort((a, b) => {
    const aw = a.state === "waiting" ? 0 : 1;
    const bw = b.state === "waiting" ? 0 : 1;
    if (aw !== bw) return aw - bw;
    return Number(b.round ?? 0) - Number(a.round ?? 0);
  });
}

export const resetIntake = () => S.clear();

// ------------------------------------------------------------ state & polling

function ensureState(key) {
  let s = S.get(key);
  if (!s) {
    s = {
      at: 0,
      rev: -1,
      busy: false,
      pressed: false,  // Refresh was pressed and its read is not in yet: the button says so
      read: null,
      picks: {},       // holdId -> number[]
      inputs: {},      // holdId -> InputState
      sending: {},     // holdId -> boolean
      qErr: {},        // holdId -> string | null
      approving: false,
      specErr: null,
    };
    S.set(key, s);
  }
  return s;
}

function prepInputs(s, intake) {
  for (const r of intake?.rounds ?? []) {
    for (const q of r.questions ?? []) {
      if (q.state !== "waiting") continue;
      if (!s.picks[q.hold]) s.picks[q.hold] = defaultPick(q);
      s.inputs[q.hold] = liveHandle(s.inputs[q.hold]);
      if (!s.inputs[q.hold]) {
        try { s.inputs[q.hold] = InputState.new({ placeholder: "Or add your own words…" }); } catch {}
      }
    }
  }
}

function refreshNow(ctx, s, cx) {
  if (s.busy) return;
  s.busy = true;
  s.rev = statusRev();
  const gen = s.gen ?? 0;
  cx.spawn(async (cx) => {
    try {
      const read = await readIntakeState(ctx, (argv) => fleetctlNow(ctx.fleet, argv), readTextFile);
      if (gen !== (s.gen ?? 0)) { s.busy = false; s.pressed = false; cx.notify(); return; }
      s.read = read;
      if (read.intake) prepInputs(s, read.intake);
    } catch (e) {
      s.read = { intake: null, specText: null, specOptions: [], err: firstLine(e?.message ?? e) };
    }
    s.at = Date.now();
    s.busy = false;
    s.pressed = false;
    cx.notify();
  });
}

function stateOf(ctx, cx) {
  const s = ensureState(ctx.key);
  const revChanged = s.rev !== statusRev();
  if (!s.busy && (revChanged || Date.now() - s.at > POLL_MS)) {
    refreshNow(ctx, s, cx);
  }
  return s;
}

// ------------------------------------------------------------ actions

function openDecisions(p) {
  setShared("mp.view", { kind: "decisions", slug: p.slug, at: Date.now() });
  showCenter("mp-view");
}

function openPlan(p) {
  selectProject(p.slug, "plan");
  showCenter("mp-view");
}

function answerQuestion(ws, ctx, s, q, cx) {
  if (s.sending[q.hold]) return;
  const indexes = s.picks[q.hold] ?? defaultPick(q);
  let words = "";
  try { words = s.inputs[q.hold]?.value() ?? ""; } catch {}
  const argv = questionAnswerArgs(q, { indexes, words }, ctx.root);
  if (!argv) {
    toast("Pick an option", "Select an option or enter your own words first.", "info");
    return;
  }
  s.sending[q.hold] = true;
  s.qErr[q.hold] = null;
  cx.notify();
  cx.spawn(async (cx) => {
    const r = await fleetctlUrgent(ctx.fleet, argv).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
    s.sending[q.hold] = false;
    if (r.ok) {
      delete s.picks[q.hold];
      delete s.inputs[q.hold];
      projectAsked(ctx.slug);
      toast("Answered", q.prompt.slice(0, 80), "success");
      s.at = 0;
      refreshNow(ctx, s, cx);
      ws?.reload?.(cx);
    } else {
      s.qErr[q.hold] = firstLine(r.err) || "fleetctl gave no reason.";
      toast("Could not save answer", s.qErr[q.hold], "error");
    }
    cx.notify();
  });
}

function acceptRecommendedRound(ws, ctx, s, round, cx) {
  const waiting = (round.questions ?? []).filter((q) => q.state === "waiting" && !s.sending[q.hold]);
  if (!waiting.length) return;
  for (const q of waiting) {
    s.sending[q.hold] = true;
    s.qErr[q.hold] = null;
  }
  cx.notify();
  cx.spawn(async (cx) => {
    let okCount = 0;
    for (const q of waiting) {
      const argv = questionAnswerArgs(q, { indexes: defaultPick(q), words: "" }, ctx.root);
      if (!argv) { s.sending[q.hold] = false; continue; }
      const r = await fleetctlUrgent(ctx.fleet, argv).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
      s.sending[q.hold] = false;
      if (r.ok) {
        okCount++;
        delete s.picks[q.hold];
        delete s.inputs[q.hold];
      } else {
        s.qErr[q.hold] = firstLine(r.err) || "fleetctl gave no reason.";
      }
    }
    if (okCount > 0) {
      projectAsked(ctx.slug);
      toast(`Round ${round.round} answered`, `${okCount} question${okCount === 1 ? "" : "s"} answered.`, "success");
      s.at = 0;
      refreshNow(ctx, s, cx);
      ws?.reload?.(cx);
    }
    cx.notify();
  });
}

const unacceptedWords = (spec) => `Answered yes, but ${spec?.reason || "the plan gate did not accept it"}.`;

/** What to say once Approve is sent, from the state read after it: approved only when the plan gate accepted it. */
function approveNotice(read, name) {
  const spec = read?.intake?.spec;
  if (spec?.state === "approved") return ["Spec approved", spec.file ?? name, "success"];
  if (spec?.state === "not-accepted") return ["Spec not approved", unacceptedWords(spec), "error"];
  if (spec?.state === "waiting") return ["Spec not approved yet", "The approval question is still open. Press Approve again.", "error"];
  return ["Answer sent", read?.err ? `Could not read whether it was accepted: ${read.err}` : "The spec does not read as approved.", "info"];
}

/** The Approve press. `io` stands in for the window's calls in a test. */
export function approveSpec(ws, ctx, s, spec, cx, io = {}) {
  const {
    write = (argv) => fleetctlUrgent(ctx.fleet, argv),
    run = (argv) => fleetctlNow(ctx.fleet, argv),
    readFile = readTextFile,
    say = toast,
    by = answerBy(),
  } = io;
  if (s.approving) return;
  const argv = specApproveArgs(spec, ctx.root, by, s.read?.specOptions ?? []);
  if (!argv) return;
  s.approving = true;
  s.specErr = null;
  cx.notify();
  cx.spawn(async (cx) => {
    const failed = (e) => ({ ok: false, err: String(e?.message ?? e) });
    const r = await write(argv).catch(failed);
    if (r.ok) {
      projectAsked(ctx.slug);
      s.gen = (s.gen ?? 0) + 1;
      const read = await readIntakeState(ctx, run, readFile).catch((e) => ({ intake: null, err: firstLine(e?.message ?? e) }));
      if (read.intake) {
        s.read = read;
        s.at = Date.now();
        prepInputs(s, read.intake);
      } else s.at = 0;
      say(...approveNotice(read, ctx.name));
      ws?.reload?.(cx);
    } else {
      s.specErr = firstLine(r.err) || "fleetctl gave no reason.";
      say("Spec not approved", s.specErr, "error");
    }
    s.approving = false;
    cx.notify();
  });
}

// ------------------------------------------------------------ rendering pieces

function stepChip(t, id, label, detail, tone, done = false) {
  const active = tone !== t.dim;
  return h_flex().id(id).h(T.h.rowDense).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl)
    .bg(active ? `${tone}1a` : t.surface).border_1().border_color(active ? tone : t.border)
    .when(done, (e) => e.child(iconEl("check", OK, T.icon.sm)))
    .when(!done, (e) => e.child(div().size(T.dot).rounded_full().bg(tone)))
    .child(div().text_size(T.text.sm).font_medium().text_color(t.foreground).child(label))
    .child(div().text_size(T.text.xs).text_color(active ? tone : t.muted).child(detail));
}

function progressBar(t, p, ctx, s, intake, cx) {
  const rounds = intake.rounds ?? [];
  const waitingQs = rounds.reduce((n, r) => n + (r.questions ?? []).filter((q) => q.state === "waiting").length, 0);
  const grillDone = rounds.length > 0 && waitingQs === 0;
  const grillTone = waitingQs > 0 ? WARN : grillDone ? OK : t.dim;
  const grillText = waitingQs > 0 ? `${waitingQs} waiting` : grillDone ? "Answered" : "Not started";

  const st = intake.spec?.state ?? "not-written";
  const specTone = st === "approved" ? OK : st === "waiting" || st === "not-accepted" ? WARN : st === "refused" ? BAD : st === "written" ? INFO : t.dim;
  const specText = st === "approved" ? "Approved" : st === "waiting" ? "Waiting for approval" : st === "not-accepted" ? "Not accepted" : st === "refused" ? "Changes requested" : st === "written" ? "Written" : "Not written";

  const propWaiting = Boolean(intake.proposal?.waiting);
  const propTone = propWaiting ? OK : t.dim;
  const propText = propWaiting ? `${intake.proposal.areas} area${intake.proposal.areas === 1 ? "" : "s"} ready` : "Not ready";

  return h_flex().id("mp-intake-steps").gap(T.sp.md).items_center().flex_wrap()
    .child(stepChip(t, "mp-intake-step-grill", "Grilling", grillText, grillTone, grillDone))
    .child(stepChip(t, "mp-intake-step-spec", "Spec", specText, specTone, st === "approved"))
    .child(stepChip(t, "mp-intake-step-prop", "Proposal", propText, propTone, propWaiting))
    .child(div().flex_1())
    .child(button(t, "mp-intake-decisions", "Decisions", () => openDecisions(p), { small: true, iconName: "check-circle" }))
    .child(button(t, "mp-intake-refresh", s.pressed ? "Reading…" : "Refresh", (_e, cx2) => { s.pressed = true; s.at = 0; refreshNow(ctx, s, cx2); cx2.notify(); }, { small: true }));
}

function approvedBanner(t, p, intake) {
  if (!intake.spec?.approved) return null;
  const prop = intake.proposal;
  const detail = prop?.waiting
    ? `Proposal waiting (${prop.areas} area${prop.areas === 1 ? "" : "s"}). Review and approve it on the Plan page.`
    : "Open the Plan page to review the proposal once its tickets are written.";
  return h_flex().id("mp-intake-approved-banner").px(T.pad.card).py(T.pad.card).gap(T.sp.md).items_center().flex_wrap()
    .rounded(T.r.panel).bg(`${OK}1a`).border_1().border_color(OK)
    .child(iconEl("check-circle", OK, T.icon.toolbar))
    .child(v_flex().flex_1().min_w(220).gap(T.sp.xxs)
      .child(h_flex().gap(T.sp.sm).items_center()
        .child(div().text_size(T.text.base).font_semibold().text_color(t.foreground).child("Spec approved"))
        .child(pill(t, "Approved", OK)))
      .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(detail)))
    .child(button(t, "mp-intake-open-proposal", prop?.waiting ? "Open proposal on Plan page" : "Open Plan page", () => openPlan(p), { primary: true, small: true, iconName: "map" }));
}

function specTextBlock(t, text) {
  const lines = String(text ?? "").split(/\r?\n/);
  return v_flex().id("mp-intake-spec-text").max_h(480).overflow_y_scroll().p(T.pad.card).gap(T.sp.xxs)
    .rounded(T.r.ctrl).bg(t.background).border_1().border_color(t.border)
    .children(lines.map((line, i) => {
      const heading = /^#+\s*/.test(line);
      return div().id(`mp-intake-spec-l${i}`).min_h(T.lh.sm).text_size(heading ? T.text.base : T.text.sm)
        .font_weight(heading ? T.weight.semibold : T.weight.regular)
        .text_color(heading ? t.foreground : t.muted)
        .whitespace_normal()
        .child(heading ? line.replace(/^#+\s*/, "") : (line || " "));
    }));
}

function specSection(ws, t, p, ctx, s, intake, specText) {
  const spec = intake.spec ?? { written: false, approved: false, state: "not-written" };
  const pillInfo = {
    approved: ["Approved", OK],
    waiting: ["Waiting for approval", WARN],
    "not-accepted": ["Not accepted", WARN],
    written: ["Written", INFO],
    refused: ["Changes requested", BAD],
    "not-written": ["Not written", t.dim],
  }[spec.state] ?? ["Not written", t.dim];
  const canApprove = spec.state === "waiting" && Boolean(spec.decision);
  const canOpenFile = Boolean(spec.file && ctx.root && isLocalFleet(ctx.fleet));

  const head = h_flex().px(T.pad.card).py(T.pad.card).gap(T.sp.md).items_center()
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
      .child(h_flex().gap(T.sp.sm).items_center().flex_wrap()
        .child(div().text_size(T.text.lg).font_semibold().text_color(t.foreground).child("Spec"))
        .child(pill(t, pillInfo[0], pillInfo[1])))
      .when(Boolean(spec.file), (e) => e.child(h_flex().gap(T.sp.sm).items_center()
        .child(div().min_w(0).truncate().text_size(T.text.xs).font_family("JetBrains Mono").text_color(t.muted).child(spec.file))
        .when(Boolean(spec.commit), (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`at ${spec.commit}`))))))
    .child(h_flex().flex_none().gap(T.sp.sm).items_center()
      .when(canOpenFile, (e) => e.child(button(t, "mp-intake-spec-open", "Open file", () => {
        openPath(joinPath(ctx.root, spec.file)).catch((err) => toast("Could not open file", String(err?.message ?? err), "error"));
      }, { small: true, iconName: "external" })))
      .when(canApprove, (e) => e.child(button(t, "mp-intake-spec-approve", s.approving ? "Approving…" : "Approve", (_e, cx) => approveSpec(ws, ctx, s, spec, cx), { primary: true, small: true, iconName: "check" }))));

  const body = v_flex().p(T.pad.card).gap(T.sp.md)
    .when(Boolean(s.specErr), (e) => e.child(div().id("mp-intake-spec-err").text_size(T.text.sm).text_color(BAD).whitespace_normal().child(s.specErr)))
    .when(spec.state === "not-accepted", (e) => e.child(h_flex().id("mp-intake-spec-unaccepted").p(T.sp.md).gap(T.sp.sm).items_center()
      .rounded(T.r.ctrl).bg(`${WARN}1a`).border_1().border_color(WARN)
      .child(iconEl("alert", WARN, T.icon.row))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(unacceptedWords(spec)))
        .child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal()
          .child("That question is closed. Approve returns here when the spec approval is asked again.")))
      .child(button(t, "mp-intake-spec-decisions", "See it on Decisions", () => openDecisions(p), { small: true }))))
    .when(spec.state === "not-written", (e) => e.child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child("No spec yet. It is written after the grilling rounds are answered.")))
    .when(spec.state === "written", (e) => e.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child("The spec file is written. Approve appears here once the intake mission asks for approval.")))
    .when(spec.written && Boolean(specText), (e) => e.child(specTextBlock(t, specText)))
    .when(spec.written && !specText, (e) => e.child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(
      isLocalFleet(ctx.fleet) ? `Spec file: ${spec.file ?? "spec.md"} (could not read text).` : `Spec file: ${spec.file ?? "spec.md"} (on ${ctx.fleet}).`,
    )));

  return card(t, "mp-intake-spec").child(head).child(div().h(1).bg(t.border)).child(body);
}

function optionRow(t, q, opt, idx, selected, onToggle) {
  const id = `mp-intake-opt-${safe(q.hold)}-${idx}`;
  const mark = q.multi
    ? h_flex().flex_none().w(14).h(14).items_center().justify_center().rounded(T.r.chip)
        .border_1().border_color(selected ? t.accent : t.border).bg(selected ? t.accent : "#00000000")
        .when(selected, (e) => e.child(iconEl("check", t.background, 10)))
    : h_flex().flex_none().w(14).h(14).items_center().justify_center().rounded_full()
        .border_1().border_color(selected ? t.accent : t.border)
        .when(selected, (e) => e.child(div().size(T.dot).rounded_full().bg(t.accent)));

  return h_flex().id(id).px(T.sp.md).py(T.sp.sm).gap(T.sp.md).items_start().rounded(T.r.ctrl).cursor_pointer()
    .border_1().border_color(selected ? t.accent : t.border)
    .bg(selected ? `${t.accent}14` : t.background)
    .hover((st) => st.bg(selected ? `${t.accent}1f` : t.hover))
    .on_click((_e, cx) => { onToggle(idx); cx.notify(); })
    .child(div().pt(T.sp.xxs).child(mark))
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
      .child(h_flex().gap(T.sp.sm).items_center().flex_wrap()
        .child(div().text_size(T.text.sm).font_medium().text_color(t.foreground).whitespace_normal().child(`${idx + 1}. ${opt.text}`))
        .when(Boolean(opt.recommended), (e) => e.child(pill(t, "Recommended", OK))))
      .when(Boolean(opt.reason), (e) => e.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(opt.reason))));
}

function questionEl(ws, t, ctx, s, q, idx) {
  const id = `mp-intake-q-${safe(q.hold)}`;
  const open = q.state === "waiting";
  const busy = Boolean(s.sending[q.hold]);
  const picks = s.picks[q.hold] ?? defaultPick(q);
  const place = { root: ctx.root, fleet: ctx.fleet };
  const toggle = (i) => {
    if (q.multi) {
      const next = picks.includes(i) ? picks.filter((x) => x !== i) : [...picks, i].sort((a, b) => a - b);
      s.picks[q.hold] = next;
    } else {
      s.picks[q.hold] = [i];
    }
  };

  const showReason = Boolean(q.reasons) && !(q.options ?? []).some((o) => String(o?.reason ?? "").trim() === String(q.reasons ?? "").trim());

  return v_flex().id(id).px(T.pad.card).py(T.pad.card).gap(T.sp.md)
    .child(h_flex().gap(T.sp.md).items_start()
      .child(div().flex_none().w(20).text_size(T.text.sm).font_medium().text_color(t.dim).child(`${idx + 1}.`))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
        .child(selectable(t, `${id}-prompt`, String(q.prompt ?? ""), { ...place, size: T.text.base, weight: T.weight.medium }))
        .when(showReason, (e) => e.child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(q.reasons))))
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(q.hold)))
    .when(open, (e) => e.child(v_flex().pl(T.sp.xxl).gap(T.sp.sm)
      .when(Boolean(q.multi), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).child("Select one or more options")))
      .children((q.options ?? []).map((opt, oi) => optionRow(t, q, opt, oi, picks.includes(oi), toggle)))
      .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
        .when(Boolean(liveHandle(s.inputs[q.hold])), (el) => el.child(
          h_flex().flex_1().min_w(220).on_mouse_down("left", (_ev, cx) => cx.stop_propagation())
            .child(Input.new(s.inputs[q.hold]).w_full().min_w(0).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl)
              .border_1().border_color(t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground)),
        ))
        .child(button(t, `mp-intake-ans-${safe(q.hold)}`, busy ? "Sending…" : "Answer", (_ev, cx) => answerQuestion(ws, ctx, s, q, cx), { primary: true, small: true })))
      .when(Boolean(s.qErr[q.hold]), (el) => el.child(div().id(`${id}-err`).text_size(T.text.xs).text_color(BAD).whitespace_normal().child(s.qErr[q.hold])))))
    .when(!open, (e) => e.child(h_flex().pl(T.sp.xxl).gap(T.sp.sm).items_center()
      .child(iconEl("check-circle", OK, T.icon.row))
      .child(div().flex_1().min_w(0).child(selectable(t, `${id}-answer`, formatAnswer(q.answer), { ...place, color: OK, size: T.text.sm })))));
}

function roundCard(ws, t, ctx, s, r) {
  const open = r.state === "waiting";
  const waitingN = (r.questions ?? []).filter((q) => q.state === "waiting").length;
  const anyBusy = (r.questions ?? []).some((q) => s.sending[q.hold]);
  const id = `mp-intake-r${r.round}`;
  const head = h_flex().px(T.pad.card).py(T.pad.card).gap(T.sp.md).items_center().flex_wrap()
    .child(div().text_size(T.text.base).font_semibold().text_color(t.foreground).child(`Round ${r.round}`))
    .child(pill(t, open ? "Waiting on you" : "Answered", open ? WARN : OK))
    .child(div().text_size(T.text.xs).text_color(t.dim).child(`${(r.questions ?? []).length} question${(r.questions ?? []).length === 1 ? "" : "s"}`))
    .child(div().flex_1())
    .when(open && waitingN > 1, (e) => e.child(button(t, `${id}-all`, anyBusy ? "Sending…" : "Accept recommended", (_ev, cx) => acceptRecommendedRound(ws, ctx, s, r, cx), { small: true, iconName: "check" })));
  const qs = r.questions ?? [];
  return card(t, id).child(head).children(qs.flatMap((q, i) => [div().h(1).bg(t.border), questionEl(ws, t, ctx, s, q, i)]));
}

function roundsSection(ws, t, ctx, s, intake) {
  const rounds = orderedRounds(intake.rounds);
  return v_flex().id("mp-intake-rounds").gap(T.sp.lg)
    .child(v_flex().gap(T.sp.xxs)
      .child(div().text_size(T.text.lg).font_semibold().text_color(t.foreground).child("Grilling"))
      .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal()
        .child("Each question is the same held decision shown on the Decisions page. Answering it here or there updates both.")))
    .when(rounds.length === 0, (e) => e.child(empty(t, intake.task
      ? "No grilling rounds yet. Questions from the intake mission will appear here as they are asked."
      : "No grilling or intake mission yet for this project.")))
    .children(rounds.map((r) => roundCard(ws, t, ctx, s, r)));
}

// ------------------------------------------------------------ tab entry

/** The project page's Grilling and Spec tab. `p` is the loaded project. */
export function projectIntake(ws, t, p, cx) {
  const ctx = intakeCtx(p);
  if (!ctx) return empty(t, "No project selected.");
  const s = stateOf(ctx, cx);
  if (!s.read) return v_flex().id("mp-intake-loading").gap(T.sp.lg).child(skeleton(t, 4));
  if (s.read.err) {
    return card(t, "mp-intake-err").p(T.pad.card).gap(T.sp.md)
      .child(h_flex().gap(T.sp.sm).items_center()
        .child(iconEl("alert", BAD, T.icon.row))
        .child(div().text_size(T.text.base).font_semibold().text_color(t.foreground).child("Could not read grilling and spec state")))
      .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(s.read.err))
      .child(h_flex().child(button(t, "mp-intake-retry", "Try again", (_e, cx2) => { s.at = 0; refreshNow(ctx, s, cx2); cx2.notify(); }, { small: true })));
  }
  const intake = s.read.intake;
  if (!intake) return empty(t, "No grilling or spec intake for this project yet.");

  const hasWaitingRounds = (intake.rounds ?? []).some((r) => r.state === "waiting");
  const banner = approvedBanner(t, p, intake);
  const specEl = specSection(ws, t, p, ctx, s, intake, s.read.specText);
  const roundsEl = roundsSection(ws, t, ctx, s, intake);

  return v_flex().id("mp-intake-view").gap(T.sp.xl)
    .child(progressBar(t, p, ctx, s, intake, cx))
    .when(Boolean(banner), (e) => e.child(banner))
    // Show what currently waits on the owner first: waiting grilling rounds, else spec first.
    .children(hasWaitingRounds ? [roundsEl, specEl] : [specEl, roundsEl]);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectintake.js";
import { registerMod } from "./modreg.js";
registerMod("projectintake", SELF_MOD);
