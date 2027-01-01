// The dialog that splits a ticket (overlay role "ticketsplit", props { ctx, id, title }; task P33.SS1.SH2.T9): the ticket as it
// is on the left, the new ones on the right, what happens to it below. Its rules are in ticketsplitmodel.js. It is opened from
// the menu of a plan's row or card (planeditview.js openSplit).
//
// Nothing is in the plan before Split is pressed. What is typed is kept as a draft on this computer, so closing the dialog or the
// window loses none of it. The save is one `fleetctl task split`, all or nothing. For a ticket that was started, `--check` says first
// whether an agent is at work on it, and what the agents that the save starts would start from (task P33.SS1.SH2.T3).
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { appHome, closeOverlay, props, theme, writeTextFile } from "herdr";
import { T } from "./tokens.js";
import { button, clear, demo, fleetctlUrgent, iconButton, iconEl, sleepMs, toast, BAD, OK, WARN } from "./lib.js";
import { draftsStore } from "./drafts.js";
import { splitInto, whyNot } from "./planedit.js";
import { placeOf as machineOf, planSaved, readPlan, splitSaved } from "./planeditview.js";
import {
  addTicket, agentNews, agentsStarted, changes, dropTicket, factsOf, fileOf, isEmpty, listed, newDraft, pack, placeOf, problems, put, rebase, sharedWith,
  splitKey, statusWord, staysAt, tickFile, unpack, whatHappens,
} from "./ticketsplitmodel.js";
import * as fs from "./safefs.js";

const SAVE_MS = 120000, CHECK_MS = 60000;
/** With an agent at work the command also has the others started, which takes a minute each; the dialog waits for the plan only. */
const START_MS = 600000, LOOK_MS = 2000;
const partsOf = (items, id) => (items ?? []).filter((x) => x.detail?.split_from === id).map((x) => x.id);
const stop = (_e, cx) => cx.stop_propagation();
let files = 0;

export class TicketSplit {
  init(cx) {
    this.p = props() ?? {};
    this.ctx = this.p.ctx ?? {};
    this.id = String(this.p.id ?? "");
    this.facts = null; // the ticket as the plan has it (factsOf)
    this.d = null; // the draft
    this.boxes = []; // each new ticket's text boxes
    this.err = null; // why it was not saved, or cannot be shown
    this.note = null; // what changed in the ticket meanwhile
    this.back = false; // the draft came back from before
    this.saving = false;
    this.asking = false; // whether an agent is at work is being asked
    this.noWord = ""; // why that could not be told
    cx.spawn((cx) => this.read(cx));
  }

  key() { return splitKey(this.ctx.key ?? "", this.id); }
  keep() { draftsStore().set(this.key(), this.d && !isEmpty(this.d) ? pack(this.d) : ""); }
  close() { try { closeOverlay(this.p.overlay); } catch {} }

  /** The ticket from the plan's own file; a draft from before stands on it as it is now. */
  async read(cx) {
    this.err = null;
    const [r] = await Promise.all([readPlan(this.ctx).catch((e) => ({ err: String(e?.message ?? e) })), draftsStore().load()]);
    const facts = r.items ? factsOf(r.items, this.id) : null;
    if (!facts) {
      this.err = r.items ? `${this.id} is no longer in the plan.` : `The plan could not be read: ${whyNot(r.err, machineOf(this.ctx))}`;
      cx.notify();
      return;
    }
    this.facts = facts;
    const kept = unpack(draftsStore().get(this.key()));
    this.back = Boolean(kept);
    this.begin(kept ?? newDraft(facts));
    this.follow();
    cx.notify();
    cx.timer?.after?.(60, () => { try { this.boxes[0]?.title.focus(); } catch {} });
    if (this.asks(facts)) await this.ask(cx);
  }
  /** Only a ticket that was started can have an agent: for any other nothing is asked. */
  asks(f) { return !demo() && (f.item.status === "doing" || Boolean(f.item.started) || Boolean(f.agent)); }
  /** Whether an agent is at work on it, and what the others would start from. */
  async ask(cx) {
    this.asking = true;
    this.noWord = "";
    cx.notify();
    try {
      const r = await fleetctlUrgent(this.ctx.fleet, ["task", "split", this.id, "--check", "--json", "--root", this.ctx.root], { timeout: CHECK_MS, write: false });
      if (r.ok) this.facts.agent = JSON.parse(r.out).agent ?? null;
      else this.noWord = `Whether an agent is at work on it cannot be told: ${this.why(r.err)}`;
    } catch (e) { this.noWord = `Whether an agent is at work on it cannot be told: ${String(e?.message ?? e)}.`; }
    this.asking = false;
    cx.notify();
  }
  why(err) { return whyNot(String(err ?? "").replace(/^(error: )?fleetctl task( split)?: /i, ""), machineOf(this.ctx)); }
  /** The boxes of `d`. Never in a draw: a box cannot be made in one. */
  begin(d) {
    this.d = d;
    this.boxes = d.tickets.map((t) => this.boxesOf(t));
  }
  boxesOf(t) {
    const box = (key, S, o) => {
      const b = S.new({ ...o, value: t[key] });
      b.on("change", (_e, cx) => { t[key] = String(b.value() ?? ""); this.keep(); try { cx?.notify?.(); } catch {} });
      return b;
    };
    const many = (key, placeholder, rows) => {
      const b = box(key, TextareaState, { placeholder, rows });
      try { b.set_soft_wrap(true); } catch {}
      return b;
    };
    return {
      title: box("title", InputState, { placeholder: "Title of the new ticket" }),
      desc: many("desc", "What it is, and how to know it is done", 4),
      newSteps: many("newSteps", "One new step to a line: `command`, or \"by eye in the window\"", 2),
      more: box("more", InputState, { placeholder: "More files, with commas between; or none" }),
    };
  }
  /** The ticket changed since the draft was begun: said, and the draft put on it as it is now. */
  follow() {
    const what = changes(this.d, this.facts);
    if (!what.length) return false;
    this.note = `${this.id} changed meanwhile: ${what.join("; ")}. What you typed is kept, on the ticket as it is now.`;
    rebase(this.d, this.facts);
    this.keep();
    return true;
  }
  /** Why this ticket cannot be split now; "" when it can. */
  refused() {
    const x = this.facts?.item;
    if (!x) return "";
    const into = splitInto(x);
    if (into.length) return `It was split into ${listed(into)}.`;
    return x.withdrawn ? "It is withdrawn." : ["done", "review"].includes(x.status) ? "Its work is finished." : this.asking ? "Asking whether an agent is at work on it…" : this.noWord;
  }

  async save(cx) {
    if (this.saving || !this.facts || this.refused() || problems(this.d, this.facts).length) return;
    Object.assign(this, { saving: true, err: null, note: null });
    cx.notify();
    try { await this.write(cx); } catch (e) { this.err = `Not split: ${String(e?.message ?? e)}. What you typed is kept.`; } finally { this.saving = false; }
    cx.notify();
  }
  async write(cx) {
    if (demo()) { toast("Split", "Demo mode: nothing was changed.", "success"); this.done(); return; }
    // The plan is read again first: what changed is shown, and nothing is written over it.
    const r = await readPlan(this.ctx), now = r?.items ? factsOf(r.items, this.id) : null;
    if (r?.items && !now) { this.err = `Not split: ${this.id} is no longer in the plan. What you typed is kept.`; return; }
    if (now) {
      const was = this.facts.agent;
      this.facts = { ...now, agent: was };
      if (this.asks(this.facts)) await this.ask(cx);
      const news = this.noWord ? "" : agentNews(was, this.facts.agent), other = this.follow();
      if (news && !other) this.note = `${this.id} changed meanwhile: ${news}. What you typed is kept: look at it again, then save.`;
      if (other || news || this.refused()) return;
    }
    const file = `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/ticket-split-${Date.now()}-${++files}.json`;
    await writeTextFile(file, JSON.stringify(fileOf(this.d, this.facts)), null);
    const { agent } = this.facts;
    let over = false;
    const running = fleetctlUrgent(this.ctx.fleet, ["task", "split", this.id, "--file", file, "--json", "--root", this.ctx.root], { timeout: agent ? START_MS : SAVE_MS })
      .finally(() => { over = true; fs.unlink?.(file)?.catch?.(() => {}); });
    const ran = await (agent ? Promise.race([running, this.written(partsOf(r?.items, this.id), () => over, running)]) : running);
    if (!ran.ok) {
      this.err = `Not split: ${this.why(ran.err)} What you typed is kept.`;
      // An agent the plan did not show: it is asked for, so that the ticket that stays can be marked.
      if (!agent && /agent is working on/i.test(String(ran.err))) await this.ask(cx);
      return;
    }
    let made = null;
    try { made = JSON.parse(ran.out); } catch {}
    const ids = (made?.made ?? []).map((x) => x.id);
    toast(`${this.id} is split${ids.length ? ` into ${listed(ids)}` : ""}`, agent ? this.startWords(made?.starts) : made?.closed === false ? `${this.id} stays open: its branch or isolated copy holds work.` : "", "success");
    planSaved(this.ctx, cx);
    splitSaved(this.ctx);
    this.done();
  }
  /** The save as the plan shows it, before the agents have started; what the command says when it never does. */
  async written(had, over, running) {
    while (!over()) {
      // A wait that failed took no time: looking on would never rest.
      const slept = await sleepMs(LOOK_MS);
      if (over() || slept?.code !== 0) break;
      const r = await readPlan(this.ctx).catch(() => null), made = partsOf(r?.items, this.id).filter((x) => !had.includes(x));
      if (made.length) return { ok: true, out: JSON.stringify({ made: made.map((id) => ({ id })) }) };
    }
    return running;
  }
  /** What became of the agents: `starts` as the command says it, or nothing yet. */
  startWords(starts) {
    if (!starts) return "Its agent goes on with its part. The others are being started: each ticket says what it waits for.";
    const on = starts.filter((s) => s.started).length, off = starts.length - on;
    return [on ? `${on} ${on === 1 ? "agent starts" : "agents start"}.` : "", off ? `${off} ${off === 1 ? "waits: its ticket says" : "wait: each ticket says"} for what.` : ""].filter(Boolean).join(" ");
  }
  done() { draftsStore().set(this.key(), ""); this.close(); }

  // ------------------------------------------------------------ drawing
  render() {
    const t = theme(), f = this.facts, d = this.d;
    const shell = (...kids) => v_flex().id("fsp").size_full().bg(t.background).text_color(t.foreground).children(kids.filter(Boolean));
    const x = f?.item;
    const head = h_flex().flex_none().px(T.pad.cardRoomy).py(T.sp.lg).gap(T.sp.lg).items_start().border_b_1().border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .child(div().text_size(T.text.lg).font_semibold().whitespace_normal().child(`Split ${this.id} · ${x?.title ?? this.p.title ?? ""}`))
        .child(div().id("fsp-state").text_size(T.text.sm).text_color(t.muted).child(!x ? "Reading the ticket…" : `${statusWord(x.status)} · ${f.agent ? "an agent is at work on it" : x.started ? "it was started before" : "no agent has started"}`)))
      .child(iconButton(t, "fsp-close", "x", () => this.close(), "Close (Esc). What you typed is kept."));
    if (!f || !d) return shell(head, this.err ? v_flex().p(T.pad.cardRoomy).gap(T.sp.md).items_start().child(this.box(t, "fsp-err", BAD, this.err)).child(button(t, "fsp-again", "Try again", (_e, cx) => cx.spawn((cx) => this.read(cx)), { small: true })) : null);
    const no = this.refused();
    return shell(head,
      h_flex().flex_1().min_h(0).items_start()
        .child(v_flex().id("fsp-old").flex_none().w(300).h_full().min_h(0).overflow_y_scroll().p(T.pad.cardRoomy).gap(T.sp.xl).bg(t.surface).border_r_1().border_color(t.border).children(this.old(t).filter(Boolean)))
        .child(v_flex().id("fsp-new").flex_1().min_w(0).h_full().min_h(0).overflow_y_scroll().p(T.pad.cardRoomy).gap(T.sp.lg)
          .when(Boolean(this.note), (el) => el.child(this.box(t, "fsp-note", WARN, this.note)))
          .when(this.back && !this.note, (el) => el.child(h_flex().id("fsp-back").gap(T.sp.md).items_center().text_size(T.text.xs).text_color(t.muted).child("These are your words from before.")
            .child(button(t, "fsp-over", "Start over", (_e, cx) => { this.back = false; this.begin(newDraft(this.facts)); this.keep(); cx.notify(); }, { small: true, ghost: true }))))
          .children(d.tickets.map((_, k) => this.ticket(t, k)))
          .child(h_flex().child(button(t, "fsp-add", "Add another", (_e, cx) => { addTicket(d); this.boxes.push(this.boxesOf(d.tickets[d.tickets.length - 1])); cx.notify(); }, { small: true, iconName: "plus" })))),
      this.foot(t, no));
  }
  box(t, id, color, text) {
    return h_flex().id(id).w_full().gap(T.sp.md).items_start().p(T.sp.md).rounded(T.r.ctrl).border_1().border_color(color).bg(`${color}1a`)
      .child(div().flex_none().pt(T.sp.xxs).child(iconEl("alert", color, 13)))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).whitespace_normal().child(text));
  }
  label(t, text) { return div().text_size(T.text.xs).font_medium().text_color(t.muted).child(text); }
  /** A line with a tick before it; `side` stands at its end. */
  tick(t, id, on, text, click, { side = "", tip = null, wrap = false } = {}) {
    let words = div().flex_1().min_w(0).text_size(T.text.sm).text_color(on ? t.foreground : t.muted);
    words = wrap ? words.whitespace_normal() : words.truncate();
    let el = h_flex().id(id).gap(T.sp.md).px(T.sp.xs).py(T.sp.xxs).items_start().rounded(T.r.chip).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop).on_click((_e, cx) => { if (this.saving) return; click(); this.keep(); cx.notify(); })
      .child(h_flex().flex_none().mt(T.sp.xxs).size(14).rounded(T.r.chip).items_center().justify_center().border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : clear)
        .when(on, (b) => b.child(iconEl("check", t.accent_foreground, 10))))
      .child(words.child(text));
    if (side) el = el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(side));
    return tip ? el.tooltip(tip) : el;
  }

  /** The ticket as it is: read, but for "Not needed" at each step and Target. */
  old(t) {
    const { facts: f, d } = this;
    const text = (s) => div().text_size(T.text.sm).line_height(`${T.lh.sm}px`).whitespace_normal().child(s);
    const part = (title, ...kids) => v_flex().gap(T.sp.xs).child(this.label(t, title)).children(kids.flat().filter(Boolean));
    // Where it goes, and that it is not needed; what has no place yet is marked.
    const place = (key, x, id) => {
      const k = placeOf(d, key, x);
      return h_flex().gap(T.sp.md).items_center()
        .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(k == null ? WARN : t.dim).child(k == null ? "No ticket yet" : k === "none" ? "Goes nowhere" : `In ticket ${k + 1}`))
        .child(div().flex_none().child(this.tick(t, `fsp-none-${id}`, k === "none", "Not needed", () => put(d, key, x, "none"))));
    };
    return [
      part("Details", (f.details || "No details.").split("\n").map((l) => (l.trim() ? text(l) : div().h(T.sp.sm)))),
      part("Files", text(f.files === undefined ? "It does not say." : f.files.length ? f.files.join(", ") : "none")),
      part("Try it", f.steps.length ? f.steps.map((s, i) => v_flex().id(`fsp-step-${i + 1}`).pb(T.sp.sm).child(text(`${i + 1}. ${s}`)).child(place("steps", i + 1, `step-${i + 1}`))) : text("It has no steps.")),
      f.targets.length || f.done.length ? part("Targets", f.targets.map((x) => v_flex().id(`fsp-target-${x.id}`).pb(T.sp.sm).child(text(x.title)).child(place("targets", x.id, `target-${x.id}`))),
        f.done.map((x) => h_flex().gap(T.sp.sm).items_start().text_color(t.dim).child(div().flex_none().pt(T.sp.xxs).child(iconEl("check", OK, 11))).child(div().flex_1().min_w(0).child(text(x.title))))) : null,
      f.questions.length ? part("Open questions", f.questions.map((x) => text(`${x.id} ${x.title}`)), f.agent ? null : this.tick(t, "fsp-questions", d.closeQuestions, "Close as not needed", () => { d.closeQuestions = !d.closeQuestions; })) : null,
    ];
  }

  /** One new ticket. */
  ticket(t, k) {
    const { facts: f, d } = this, x = d.tickets[k], b = this.boxes[k], at = `fsp-t${k}`;
    const field = (el, tall) => el.w_full().px(T.sp.md).py(tall ? T.sp.sm : 0).rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground);
    const part = (title, ...kids) => v_flex().gap(T.sp.xs).child(this.label(t, title)).children(kids.flat().filter(Boolean));
    const elsewhere = (key, y) => { const p = placeOf(d, key, y); return p == null || p === k ? "" : p === "none" ? "not needed" : `in ticket ${p + 1}`; };
    const mine = Boolean(f.agent) && staysAt(d) === k;
    const shares = sharedWith(d, k), oneLine = (s) => s.replace(/\s+/g, " ");
    return v_flex().id(at).flex_none().gap(T.sp.lg).p(T.pad.card).rounded(T.r.panel).bg(t.surface).border_1().border_color(mine ? t.accent : t.border)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().flex_1().text_size(T.text.sm).font_semibold().child(mine ? `Ticket ${k + 1} · stays ${this.id}` : `Ticket ${k + 1}`))
        .when(Boolean(f.agent), (el) => el.child(this.tick(t, `${at}-stays`, mine, "Stays with the agent", () => { d.stays = k; }, { tip: mine ? "The agent at work goes on with this one" : "It gets an agent of its own. Press to leave this one with the agent at work instead" })))
        .when(k > 0 && !mine, (el) => el.child(this.tick(t, `${at}-after`, x.after, `After ticket ${k}`, () => { x.after = !x.after; }, { tip: `It waits until ticket ${k} is done` })))
        .when(k > 1, (el) => el.child(iconButton(t, `${at}-drop`, "x", (_e, cx) => { if (this.saving) return; dropTicket(d, k); this.boxes.splice(k, 1); this.keep(); cx.notify(); }, "Take this ticket away"))))
      .child(part("Title", field(Input.new(b.title), false).h(T.h.inputLg)))
      .child(part("Details", field(Textarea.new(b.desc), true).h(84)))
      .child(part("Try it",
        f.steps.map((s, i) => this.tick(t, `${at}-step-${i + 1}`, x.steps.includes(i + 1), `${i + 1}. ${oneLine(s)}`, () => put(d, "steps", i + 1, k), { side: elsewhere("steps", i + 1), tip: s })),
        field(Textarea.new(b.newSteps), true).h(48)))
      .child(part("Files",
        (f.files ?? []).map((s, i) => this.tick(t, `${at}-file-${i}`, x.files.includes(s), s, () => tickFile(d, k, s), { tip: s })),
        field(Input.new(b.more), false).h(T.h.inputLg),
        shares ? h_flex().id(`${at}-shares`).gap(T.sp.sm).items_start().child(div().flex_none().pt(T.sp.xxs).child(iconEl("alert", WARN, 12))).child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(WARN).whitespace_normal().child(shares)) : null))
      .when(f.targets.length > 0, (el) => el.child(part("Targets", f.targets.map((y) => this.tick(t, `${at}-target-${y.id}`, x.targets.includes(y.id), y.title, () => put(d, "targets", y.id, k), { side: elsewhere("targets", y.id), tip: y.id })))));
  }

  foot(t, no) {
    const { facts: f, d } = this, lacks = no ? [no] : problems(d, f), n = d.tickets.length;
    const small = (s, color) => div().text_size(T.text.xs).text_color(color).whitespace_normal().child(s);
    return v_flex().flex_none().border_t_1().border_color(t.border).px(T.pad.cardRoomy).py(T.sp.lg).gap(T.sp.md)
      .when(Boolean(this.err), (el) => el.child(this.box(t, "fsp-err", BAD, this.err)))
      .when(Boolean(f.agent?.says.length), (el) => el.child(this.box(t, "fsp-start", WARN, f.agent.says.join(" "))))
      .child(h_flex().gap(T.sp.xl).items_end()
        .child(v_flex().id("fsp-what").flex_1().min_w(0).gap(T.sp.xxs).child(this.label(t, `What happens to ${this.id}`)).children(no ? [small(no, t.muted)] : whatHappens(d, f).map((s) => small(s, t.muted))))
        .child(v_flex().flex_none().w(300).gap(T.sp.md).items_end()
          .when(lacks.length > 0 && !no, (el) => el.child(v_flex().id("fsp-lacks").w_full().gap(T.sp.xxs).children(lacks.map((s) => small(s, WARN)))))
          .when(Boolean(f.agent), (el) => el.child(div().id("fsp-agents").text_size(T.text.sm).font_medium().child(`Starts ${agentsStarted(d, f)} ${agentsStarted(d, f) === 1 ? "agent" : "agents"}; 1 stays`)))
          .child(h_flex().gap(T.sp.md).items_center()
            .child(button(t, "fsp-cancel", "Cancel", () => this.close(), { ghost: true }))
            .child(button(t, "fsp-save", this.saving ? "Splitting…" : `Split into ${n} tickets`, (_e, cx) => cx.spawn((cx) => this.save(cx)), { primary: true, disabled: this.saving || lacks.length > 0 })))));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./ticketsplit.js";
import { registerMod } from "./modreg.js";
registerMod("ticketsplit", SELF_MOD);
