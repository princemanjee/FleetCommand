// Machine view: Overview, Metrics, Editor (editor.js), Access, Settings.
import { cardHead as cardHeader, section, emptyLine } from "./ide.js";
import { T } from "./tokens.js";
import { runRefresh, busy } from "./pagerefresh.js";
import { drawNews } from "./drawpace.js";
import { BY_TAILSCALE, NOT_JOINED } from "./fleetroster.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { liveNews, rowsNews,
  vmStats, selectProject, button, meter, pill, card, empty, tile, iconEl,
  fmtBytes, pct, hpCmd, installKey, grid, gridCols, sshAlias, OK, WARN, BAD, INFO, colorFor, agentAvatar, liveAgent,
  splitRow, sideCol, lockOf, lockTip, openVm, loadMachines, loadLocks, vmHealth, clear, demo, setLocalAttach, toast,
  hp, loadProject, projectKind,
  agentMachine, machineChip, tagChips, machineShort, shortAgentName,
  crewNow, crewProjects, machinesNow, machineOnline, machineDegraded, engineHas, isLocalFleet, machineAddress, isWatcher, isWatcherProject, everyPageRead, sharedRead, holdAttach, livePollNow, liveDown, offBefore,} from "./lib.js";
import { isFirstMate, shownTags } from "./activityview.js";
import { shared } from "herdr";
import { machKey } from "./crew.js";
import { moneyStrip } from "./spendview.js";
import { spark, heatGrid, loadColor, legend } from "./charts.js";
import { openForm, switchEl } from "./form.js";
import { machineServices } from "./servicesview.js";
import { machineLimitsCard } from "./limitsview.js";
import { netOf } from "./status.js";

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
export const machinesWord = (n) => `${n} machine${n === 1 ? "" : "s"}`;
/** The agents working on a machine's row, from the one list every place counts (crew.js). */
export const workingOn = (m, crew) => crew.working.filter((r) => (r.machine === null ? Boolean(m.here || m.local) : machKey(r.machine) === machKey(m.name)));
function uptime(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
const rate = (b) => `${fmtBytes(b)}/s`;
/** A tile's figure: never a dash (ticket H1). "…" while it is read, "not read" when it could not be. */
const figure = (v, waiting) => (Number.isFinite(v) ? pct(v) : waiting ? "…" : "not read");
const bytes = (a, sep, b) => (Number.isFinite(a) && Number.isFinite(b) ? `${fmtBytes(a)}${sep}${fmtBytes(b)}` : "");

/** One figure as a line over time (the Metrics tab). */
function lineCard(t, id, title, value, history, since, color, w, max) {
  const min = Math.max(1, Math.round((Date.now() - (since ?? Date.now())) / 60000));
  return card(t, id).child(cardHeader(t, title))
    .child(v_flex().px(12).pb(12).gap(T.sp.sm)
      .child(div().text_size(T.text.lg).font_semibold().child(value))
      // Low enough that all four cards stand in a window without scrolling.
      .child(history.length < 2 ? div().h(64).text_size(T.text.sm).text_color(t.dim).child("Reading… the line starts with the second reading.")
        : spark(`${id}-line`, history, color, w, 64, max ? { max } : {}))
      .when(history.length >= 2, (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(`over the last ${min} min`))));
}

// A firstmate project (or a Herdr space) is listed on the machine it lives on (its firstmate home, its space),
// which no file records as an attachment, so the click could only answer "Cannot detach" while the chip looked
// like every other toggle. The same held for an engine project attached to a machine that is not in the engine's
// SSH list. Such chips are now fixed and labelled; the rest toggle.
// Returns { on, fixed: null | short label, why }.
export function attachState(p, m) {
  const k = projectKind(p);
  if (k === "real") {
    // A spacedock lives on its fleet's machine (this fleet's on this computer, another fleet's on that Sector), as the
    // Overview's Projects list says. That is no attachment the engine can undo, so the chip is fixed (task 166: the
    // Access tab listed every fleet's spacedocks unticked, two of each name, where the Overview said "Projects 5").
    if (!p.fm && !p.herdr && !p.loose && (m.here ? isLocalFleet(p.fleet) : p.fleet === m.name)) {
      return { on: true, fixed: "lives here", why: `${p.name} is a spacedock of the fleet on ${m.name}; it lives there and cannot be detached from it.` };
    }
    if (p.loose && (m.here ? isLocalFleet(p.fleet) : p.fleet === m.name || arr(p.machines).includes(m.name))) {
      return { on: true, fixed: "lives here", why: `${p.agents?.[0]?.name ?? p.name} is running on ${m.name}; it lives there and cannot be detached from it.` };
    }
    const on = arr(p.machines).includes(m.name);
    // Without the engine's project attach, a spacedock elsewhere cannot be attached here: it is left out of the list.
    if (!on && !engineHas("project", "attach")) return { on, fixed: null, why: "", hidden: true };
    // fleetctl attaches and detaches a sector by name (`spacedock attach|detach`): every machine the core knows toggles.
    if (m.herdr && on && !engineHas("project", "detach")) return { on, fixed: "not in SSH list", why: `${m.name} is connected through Herdr, not in Fleet-View's SSH list, and the engine only detaches machines in that list. Add ${m.name} with Add Machine, then detach it here.` };
    return { on, fixed: null, why: "" };
  }
  const home = k === "herdr" ? (arr(p.base ?? p.machines)[0] ?? null) : (p.fmMachine ?? null); // null: this computer
  if (home === null ? Boolean(m.local) : home === m.name) {
    return { on: true, fixed: "lives here", why: k === "herdr" ? `${p.name} is a Herdr space on ${m.name}; a space cannot be detached from the machine it runs on.`
      : `${p.name} lives on ${m.name}: its firstmate home is there and firstmate runs its workers there, so it cannot be detached from it.` };
  }
  return { on: arr(p.machines).includes(m.name), fixed: null, why: "" };
}
/**
 * The one line of why, out of what a failed program wrote (task P30.SS2.SH4.T15). A crash prints the source around it
 * first, and the notice showed "644 | ): void {" for a reason. A notice cuts each of its lines at some 40 letters, so
 * the error's code and a file's folders are left out.
 */
export function failureReason(text) {
  const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const said = lines.find((l) => /^(E[A-Z]{3,}|error|[A-Za-z]*Error):/.test(l)) ?? lines.find((l) => !/^(\d+ \||\^|at )/.test(l));
  return said ? said.replace(/^(E[A-Z]{3,}|error):\s*/, "").replace(/, \w+ '[^']*?([^'/\\]+)'/, ": $1") : "The engine gave no reason.";
}

// One click on an "Attached to" chip. Engine projects go through hp (project attach/detach);
// firstmate projects and Herdr spaces through attached-machines.json in the fleet home. Either way the project is read back
// (what the page will show) before the toast, so the toast reports the real state, not the intent.
// Returns { title, body, level } for a toast.
export async function toggleAttach(p, m) {
  const st = attachState(p, m), on = st.on, verb = on ? "detach" : "attach", rel = on ? "from" : "to";
  // The whole reason is the chip's tooltip; a notice cuts a line that long (task P30.SS2.SH4.T15).
  if (st.fixed) return { title: `${p.name} stays on ${m.name}`, body: st.fixed === "lives here" ? "It lives there; it cannot be detached." : "Not in the SSH list; cannot detach.", level: "info" };
  if (demo()) return { title: `Not ${on ? "detached" : "attached"}`, body: "Demo mode: nothing was changed.", level: "info" };
  const real = projectKind(p) === "real";
  if (real && m.herdr && !on && !engineHas("project", "attach")) return { title: `Cannot attach ${m.name} to ${p.name}`, body: `${m.name} is connected through Herdr, not in Fleet-View's SSH list. Add it with Add Machine first.`, level: "info" };
  try {
    if (real) {
      const r = await hp(["project", on ? "detach" : "attach", m.name], { p: p.slug });
      if (!r.ok) throw new Error(r.err || "The engine gave no reason.");
      // The engine has written it: the read below, and the page, must not be answered by the copy's older list.
      holdAttach(p.slug, m.name, !on);
      livePollNow();
    } else await setLocalAttach(p.slug, m.name, !on);
  } catch (e) { return { title: `Could not ${verb} ${p.name}`, body: failureReason(e?.message ?? e), level: "error" }; }
  const q = await loadProject(p.slug).catch(() => null);
  const now = q ? arr(q.machines).includes(m.name) : null;
  if (now === !on) return { title: on ? "Detached" : "Attached", body: `${m.name} ${on ? "detached from" : "attached to"} ${p.name}.`, level: "success" };
  return { title: `Could not ${verb} ${m.name} ${rel} ${p.name}`, body: q ? `The change was written, but reading ${p.name} back shows ${m.name} ${now ? "still attached" : "not attached"}.` : `The change was written, but ${p.name} could not be read back.`, level: "error" };
}

// Chip label on the Machine > Access "Attached to" card: when two spacedocks or loose agents share a name
// across fleets (e.g. FleetCommand or fleet-watcher on both Mac and PC), append the fleet's short machine name
// so the user can tell which copy each chip refers to (P1.SS2.SH1.T18).
export function attachChipLabel(p, allProjects = []) {
  const base = p.loose ? `${p.agents?.[0]?.name ?? p.name} (agent)` : p.name;
  const key = base.toLowerCase();
  const same = (allProjects ?? []).filter((x) => (x.loose ? `${x.agents?.[0]?.name ?? x.name} (agent)` : x.name).toLowerCase() === key);
  if (same.length <= 1) return base;
  const mach = machineShort(p.local === false ? p.fleet : isLocalFleet(p.fleet) ? null : p.fleet);
  return mach ? `${base} · ${mach}` : base;
}

// Color for Memory and Disk meters: consistent with All machines (red >= 90%, amber >= 75%).
export const loadMeterColor = (v, fallback) => (Number.isFinite(v) && v >= 90 ? BAD : Number.isFinite(v) && v >= 75 ? WARN : fallback);

// Metric cell of a stat strip (no card of its own): label + value on one line, chart or meter, a dim note.
function metric(ws, t, id, iconName, color, label, value, sub, v, history, n = 4) {
  const w = Math.max(100, Math.floor((ws.contentW() - 2) / (ws.contentW() >= 720 ? n : 2)) - 2 * T.pad.card);
  return v_flex().id(id).flex_1().min_w(0).h(100).px(T.pad.card).py(T.sp.md).gap(T.sp.xs)
    .child(h_flex().gap(T.sp.md).items_baseline()
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(label))
      .child(div().flex_none().text_size(T.text.lg).font_semibold().child(value)))
    .when(history != null, (el) => el.child(spark(`${id}-h`, history, color, w, 26)))
    .when(v !== undefined, (el) => el.child(div().pt(T.sp.md).child(meter(t, v, color, 4))))
    .child(div().flex_1())
    .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(sub ?? ""));
}
// Cells in one bordered panel split by 1px dividers (two rows of two when narrow).
function strip(ws, t, id, cells) {
  const per = ws.contentW() >= 720 ? cells.length : 2;
  const rows = [];
  for (let i = 0; i < cells.length; i += per) rows.push(cells.slice(i, i + per));
  return v_flex().id(id).w_full().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
    .children(rows.map((r, ri) => h_flex().id(`${id}-r${ri}`).w_full().when(ri > 0, (e) => e.border_t_1().border_color(t.border))
      .children(r.map((c, ci) => (ci > 0 ? c.border_l_1().border_color(t.border) : c)))));
}

/**
 * Why a machine reads Degraded, or "": what the fleet says of it, else which of its figures is nearly full (ticket D2: two rows
 * said Degraded and gave no reason). The limits are vmHealth's.
 */
export function degradedReason(st, m) {
  const said = m ? machineDegraded(m) ?? m.degraded : null;
  if (said) return said;
  if (!st?.ok) return "";
  return [["CPU", st.cpu, 90], ["memory", st.ram, 92], ["disk", st.disk, 92]].filter(([, v, max]) => v > max).map(([n, v]) => `${n} ${Math.round(v)}% full`).join(" · ");
}

/**
 * Of a machine's agents, the ones that have not ended (ticket D2): running, asleep, on a machine not heard from, or sent out a
 * moment ago. The First Mate is one, and it commands every machine.
 */
function livingAgents(rows, allProjects) {
  if (demo()) return rows;
  const crew = crewNow(allProjects);
  const alive = new Set([...crew.running.flatMap((r) => [r.a, ...r.rows]), ...crew.asleep.map((r) => r.a), ...crew.away.flatMap((m) => m.rows.map((r) => r.a))]);
  const out = rows.filter(({ a, p }) => !isFirstMate(a) && (alive.has(a) || a.starting || a.startReq?.state === "pending" || liveAgent(p, a.name)));
  const mate = crew.running.find((r) => isFirstMate(r.a));
  return mate ? [{ a: mate.a, p: mate.p }, ...out] : out;
}

// Projects and agents belonging to one machine, watchers left out (bug B11).
export function machineScope(allProjects, m) {
  const attachable = arr(allProjects).filter((p) => !isWatcherProject(p));
  // A spacedock lives on its fleet's machine (this fleet's on this machine), besides those attached by hand.
  const attached = attachable.filter((p) => arr(p.machines).includes(m.name) || (!p.loose && !p.herdr && !p.fm && (m.here ? isLocalFleet(p.fleet) : p.fleet === m.name)));
  const projects = attached.filter((p) => !p.loose);
  const agents = livingAgents(attached.flatMap((p) => arr(p.agents).filter((a) => !isWatcher(a) && (!arr(a.machines).length || arr(a.machines).includes(m.name))).map((a) => ({ a, p }))), arr(allProjects));
  return { attachable, attached, projects, agents };
}

export function vmView(ws, t, v, cx) {
  const m = machinesNow(ws.machines).find((x) => x.name === v.name); // as it is now (task P30.SS1.SH1.T37)
  // No nought and no "none" or "does not exist" before the page's read, or after one that failed (task P30.SS2.SH3.T5).
  const read = sharedRead() && (!ws.key || ws.loadedKey === ws.key(v));
  if (!m) return card(t, "mp-vm-missing").child(empty(t, read ? `Machine ${v.name} does not exist.` : "The machines are not read yet."));
  const st = m.unheard ? undefined : vmStats()[m.name]; // what was measured before it fell silent says nothing of now
  const lost = m.unheard ? `Not connected · ${m.state}` : null;
  const { attachable, projects, agents } = machineScope(ws.projects, m);
  const tab = v.tab ?? "overview";
  const hist = st?.cpuHistory ?? [];
  const counted = (n) => (n || read ? n : "–");

  const waiting = !m.unheard && (!st || st.err === "Measuring…");
  // Network is left out where it cannot be measured (ticket H1).
  const netKnown = Number.isFinite(st?.rx) && Number.isFinite(st?.tx); // else it is read for this page alone
  const net = st?.ok && netKnown ? { state: "ok", rx: st.rx, tx: st.tx, history: st.netHistory ?? [], since: st.since }
    : tab === "overview" || tab === "metrics" ? netOf(m, st, cx) : { state: "none" };
  const netValue = st?.ok && netKnown ? rate(st.rx + st.tx) : net.state === "ok" ? rate(net.rx + net.tx) : "…";

  if (tab === "metrics") {
    const w = Math.max(300, ws.contentW() - 2 * 12 - 2);
    const line = (id, title, value, history, since, color, max) => lineCard(t, id, title, value, history ?? [], since, color, w, max);
    return v_flex().gap(16)
      .child(line("mp-vm-cpu", "CPU", figure(st?.cpu, waiting), hist, st?.since, t.accent, 100))
      .child(line("mp-vm-ram", "Memory", figure(st?.ram, waiting), st?.ramHistory, st?.since, loadMeterColor(st?.ram, INFO), 100))
      .child(line("mp-vm-disk", "Disk", figure(st?.disk, waiting), st?.diskHistory, st?.since, loadMeterColor(st?.disk, WARN), 100))
      .when(net.state !== "none", (el) => el.child(line("mp-vm-net", "Network", netValue, net.history, net.since, INFO)));
  }

  if (tab === "services") return machineServices(ws, t, m, cx);

  // Settings (task P27.SS2.SH1.T4): this machine's own agent limits, read from and written through `fleetctl director`.
  if (tab === "settings") return v_flex().gap(16).child(machineLimitsCard(t, m.name, cx));

  // Which rule or changed key keeps this machine from it, and what to do (task P30.SS1.SH1.T78): whole, never cut short.
  const trouble = m.trouble ? card(t, "mp-vm-trouble").child(cardHeader(t, "Why it is not reached from here"))
    .child(div().px(12).pb(12).text_size(T.text.sm).text_color(WARN).whitespace_normal().child(m.trouble)) : null;

  if (tab === "access") {
    const herdrOnly = Boolean(m.herdr);
    return v_flex().gap(16)
      .when(Boolean(trouble), (el) => el.child(trouble))
      .when(herdrOnly, (el) => el.child(card(t, "mp-vm-ssh").child(cardHeader(t, "Connection"))
        .child(div().px(12).pb(12).text_size(T.text.sm).text_color(t.muted).whitespace_normal()
          .child(lost ? `${m.name}: ${lost}. It stays on the list until fleetctl sector rm takes it off.` : m.local ? "This computer. Fleet-View reads its stats directly; there is no SSH login to manage."
            : `${m.name} is connected through Herdr (hc machine), not through Fleet-View's SSH list, so SSH key, password and sudo settings do not apply here. Manage it in Herdr's Settings → Machines, or add it with Add Machine to use them.`))))
      .when(!herdrOnly, (el) => el.child(card(t, "mp-vm-ssh").child(cardHeader(t, "SSH & sudo"))
        .child(v_flex().px(12).pb(12).gap(12)
          // The login user's sudo rights: on/off per machine. Agents still need sudo granted per machine.
          .child(h_flex().gap(8).items_center()
            .when(engineHas("vm", "set"), (el) => el.child(switchEl(t, "mp-vm-sudo-sw", Boolean(m.sudo), (cx) => ws.act(cx, ["vm", "set", m.name], { sudo: m.sudo ? "off" : "on" }, m.sudo ? "Sudo turned off" : "Sudo turned on"))))
            .child(div().text_size(T.text.sm).child(`Sudo access${m.sudo ? ` — ${m.user} can use sudo` : " is off"}`)))
          .child(h_flex().gap(8).items_center().child(div().size(T.dot).rounded_full().bg(st?.ok ? OK : st ? BAD : t.dim))
            .child(div().text_size(T.text.sm).child(st?.ok ? "Key-based login works." : st ? `Key login failed: ${st.err ?? ""}` : "Checking…")))
          .child(h_flex().gap(8).flex_wrap()
            .when(engineHas("vm", "password"), (el) => el.child(button(t, "mp-vm-ssh-pw", "Change SSH Password", () => openForm("vm-password", { machine: m.name, user: m.user }), { small: true, iconName: "key" })))
            .child(button(t, "mp-vm-trust", "Install SSH Key", () => installKey(m.name), { small: true, iconName: "terminal" }))))))
      .child(card(t, "mp-vm-proj").child(cardHeader(t, "Attached to"))
        .child(h_flex().px(12).pb(12).gap(8).flex_wrap()
          .when(attachable.length === 0, (el) => el.child(div().text_size(T.text.sm).text_color(t.dim).child(read ? "No projects yet." : "The projects are not read yet.")))
          .children([...attachable.filter((p) => !p.loose), ...attachable.filter((p) => p.loose)].filter((p) => !attachState(p, m).hidden).map((p) => {
            const st = attachState(p, m), on = st.on;
            return h_flex().id(`mp-vm-p-${p.slug}`).h(T.h.btnSm).px(T.sp.md).gap(6).rounded(T.r.ctrl).items_center().text_size(T.text.sm)
              .when(!st.fixed, (el) => el.cursor_pointer())
              .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted)
              .tooltip(st.fixed ? st.why : on ? "Click to detach" : "Click to attach")
              .on_click((_e, cx) => {
                cx.spawn(async (cx) => {
                  const r = await toggleAttach(p, m).catch((e) => ({ title: "That did not work", body: String(e?.message ?? e), level: "error" }));
                  toast(r.title, r.body, r.level);
                  ws.reload(cx);
                });
              })
              .child(p.loose ? tile(p.name, { size: 14, glyph: "bot", radius: 7 }) : tile(p.name, { kind: "project", size: 14, color: p.color }))
              .child(attachChipLabel(p, attachable))
            .when(on, (el) => el.child(iconEl("check", t.accent, 12)))
            .when(Boolean(st.fixed), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(st.fixed)));
          }))))
      .child(card(t, "mp-vm-agents").child(cardHeader(t, `Agents with access (${counted(agents.length)})`))
        .child(v_flex().px(12).pb(12)
          .when(agents.length === 0, (el) => el.child(emptyLine(t, "mp-vm-a-empty", read && everyPageRead() ? "No agent can use this machine." : "Reading the agents…")))
          .children(agents.map(({ a, p }, i) => h_flex().id(`mp-vm-a-${i}`).h(T.h.rowDense).gap(8).items_center()
            .child(agentAvatar(t, a.name, liveAgent(p, a.name), 18))
            .child(div().text_size(T.text.sm).child(a.name)).child(machineChip(t, agentMachine(p, a, liveAgent(p, a.name)))).child(tagChips(t, shownTags(p.slug, a, liveAgent(p, a.name), true), { compact: true })).child(div().flex_1())
            .when((a.sudo ?? []).includes(m.name), (el) => el.child(div().text_size(T.text.xs).text_color(WARN).child("sudo")))
            .child(div().text_size(T.text.xs).text_color(t.muted).child(p.loose ? "loose agent" : p.name))))));
  }

  // overview
  const connText = m.here ? "This machine: the terminal core runs here"
    : lost ?? (m.herdr ? `Terminal core machine · ${m.state ?? "unknown"}${m.byTailscale ? ` · ${BY_TAILSCALE}` : ""}${m.unjoined ? ` · ${NOT_JOINED}` : ""}` : null);
  const showDesc = Boolean(m.desc) && m.desc !== connText;
  const cols = net.state === "none" ? 3 : 4;
  const cell = (id, iconName, color, label, value, sub, v, history) => metric(ws, t, id, iconName, color, label, value, sub, v, history, cols);
  const os = st?.os || m.os;
  return v_flex().gap(16)
    .when(Boolean(trouble), (el) => el.child(trouble))
    .child(strip(ws, t, "mp-vm-og", [cell("mp-vm-o-cpu", "cpu", t.accent, "CPU", figure(st?.cpu, waiting), st?.cores ? `${st.cores} cores` : "", undefined, hist.slice(-24)),
      cell("mp-vm-o-ram", "memory", loadMeterColor(st?.ram, INFO), "Memory", figure(st?.ram, waiting), st?.ok ? bytes(st.memUsed, " / ", st.memTotal) : "", st?.ram),
      cell("mp-vm-o-disk", "hard-drive", loadMeterColor(st?.disk, WARN), "Disk", figure(st?.disk, waiting), st?.ok && Number.isFinite(st.diskTotal - st.diskUsed) ? `${fmtBytes(st.diskTotal - st.diskUsed)} free` : "", st?.disk),
      ...(cols === 4 ? [cell("mp-vm-o-net", "network", INFO, "Network", netValue, net.state === "ok" ? `↓ ${rate(net.rx)}  ·  ↑ ${rate(net.tx)}` : "")] : [])]))
    .child(splitRow(ws.contentW())
      .child(card(t, "mp-vm-info").flex_1().min_w(0).child(cardHeader(t, "Machine"))
        .child(v_flex().px(12).pb(12)
          .when(Boolean(st?.err), (el) => el.child((st.err === "Measuring…" ? ws.metaRow(t, "Load", st.err) : ws.metaRow(t, "Error", st.err, BAD))))
          .when(Boolean(lockOf(m.name)), (el) => el.child(ws.metaRow(t, "Locked", lockOf(m.name) ? lockTip(lockOf(m.name)).replace(/^Locked by /, "by ") : "", WARN)))
          .when(Boolean(os), (el) => el.child(ws.metaRow(t, "OS", os)))
          .child(ws.metaRow(t, "Address", machineAddress(m)))
          .child(connText ? ws.metaRow(t, "Connection", connText, lost ? BAD : undefined) : ws.metaRow(t, "SSH alias", sshAlias(m.name)))
          .child(ws.metaRow(t, "Sudo", m.sudo ? `On for ${m.user}` : "Off"))
          .when(Boolean(st?.uptime), (el) => el.child(ws.metaRow(t, "Uptime", uptime(st.uptime))))
          .when(showDesc && !lost, (el) => el.child(ws.metaRow(t, "Description", m.desc)))))
      .child(sideCol(card(t, "mp-vm-rel"), ws.contentW(), 340).child(cardHeader(t, `Projects (${counted(projects.length)})`))
        .child(v_flex().px(12).pb(12)
          .when(projects.length === 0, (el) => el.child(emptyLine(t, "mp-vm-ov-p-empty", read ? "Not attached to a project." : "The projects are not read yet.", ["Attach", () => openVm(m.name, "access")])))
          .children(projects.map((p) => h_flex().id(`mp-vm-ov-p-${p.slug}`).h(T.h.rowDense).px(T.sp.sm).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => selectProject(p.slug, "overview"))
            .child(tile(p.name, { kind: "project", size: 16, color: p.color })).child(div().flex_1().text_size(T.text.sm).child(p.name)))))
        .child(div().px(12).child(section(t, "Agents with access", { count: counted(agents.length) })))
        .child(v_flex().px(12).pb(12).children(agents.map(({ a, p }, i) => h_flex().id(`mp-vm-ov-a-${i}`).h(T.h.rowDense).px(T.sp.sm).gap(8).items_center().tooltip(a.name)
          // The short id, as the other narrow lists write it: beside the chips the whole name was cut to a few letters.
          .child(agentAvatar(t, a.name, liveAgent(p, a.name), 16)).child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(shortAgentName(a.name))).child(machineChip(t, agentMachine(p, a, liveAgent(p, a.name)))).child(tagChips(t, shownTags(p.slug, a, liveAgent(p, a.name), true), { compact: true }))
          .child(div().text_size(T.text.xs).text_color(t.dim).child(p.loose ? "loose" : p.name)))))));
}

// ------------------------------------------------------------ machines overview (view { kind: "machines" })
// The fleet at a glance, built for 80+ machines: a heat grid (one square per machine, colored by CPU —
// Datadog's host map), then a dense sortable table (Linear/Zed 32px rows) with search, status filters,
// grouping by project or name prefix and "Show more" pages of 24.
const PAGE = 24;
const awaited = (r) => !r.m.unheard && r.on !== false && (!r.st || r.st.err === "Measuring…");
/**
 * With the store away a machine not heard from is not known, not offline ("1/11" on the ROG, task P30.SS2.SH3.T5), one
 * that was off before still is; each is counted once: `names` of those not connected -> { unknown, off }.
 */
export function machineCounts(online, names) {
  const unknown = liveDown() ? names.filter((n) => !offBefore(n)).length : 0;
  return { unknown, off: names.length - unknown };
}
const MS = (globalThis.__fvMachinesOv ??= { at: 0, loading: 0, list: [], q: "", status: "all", group: "none", sort: "name", dir: 1, limit: PAGE, closed: {}, many: null });
function msRefresh(cx) {
  runRefresh(MS, cx, async (cx) => {
    try { MS.list = await loadMachines(); MS.failed = false; await loadLocks().catch(() => {}); } catch { MS.failed = true; }
    MS.at = Date.now(); drawNews(MS, cx, liveNews(MS.failed, rowsNews(MS.list, true), shared("mp.locks")));
  }, { silentMs: 30000 });
}
// The search field's state lives on the view that draws it, never in MS: MS is kept on globalThis across a mod
// reload (an upgrade), and an InputState made by the old copy is released with it ("this input state has been
// released", the whole Machines page lost; task 166). The query itself stays in MS.
export function msInput(owner) {
  if (!owner) return null;
  if (!owner.msSearch) {
    const st = InputState.new({ value: MS.q ?? "", placeholder: "Search machines, hosts, projects" });
    st.on("change", (_e, cx) => { MS.q = st.value().trim().toLowerCase(); MS.limit = PAGE; cx.notify(); });
    owner.msSearch = st;
  }
  return owner.msSearch;
}
const prefixOf = (name) => String(name).replace(/[-_]?\d+$/, "") || name;
const HOT = 80;
const STATUS = [
  ["all", "All", () => true],
  ["online", "Online", (r) => r.on && !r.degraded],
  // Task P10.SS1.SH1.T131: a member whose upgrade failed or has not finished stays in the fleet, Degraded, not Offline.
  // One whose processor, memory or disk is nearly full says Degraded on its row, so it is in this count too (P30.SS1.SH1.T63).
  ["degraded", "Degraded", (r) => Boolean(r.degraded) || r.health[0] === "Degraded"],
  ["offline", "Not connected", (r) => r.on === false],
  ["hot", "High CPU", (r) => r.st?.ok && r.st.cpu >= HOT],
  ["locked", "Locked", (r) => Boolean(r.lock)],
];
// Mini usage bar + number (CPU / RAM / disk cells).
function usage(t, v, w, waiting) {
  const ok = Number.isFinite(v);
  const c = !ok ? t.dim : v >= 90 ? BAD : v >= 75 ? WARN : t.muted;
  return h_flex().flex_none().w(w).gap(T.sp.md).items_center()
    .child(div().flex_1().h(4).rounded_full().bg(t.hover).overflow_hidden().when(ok, (e) => e.child(div().h_full().w(`${Math.max(2, Math.min(100, v))}%`).rounded_full().bg(v >= 75 ? c : loadColor(Math.min(v, 69), t)))))
    .child(div().flex_none().w(32).text_right().text_size(T.text.xs).text_color(ok && v >= 75 ? c : t.muted).child(ok ? `${Math.round(v)}%` : waiting ? "…" : ""));
}
export function machinesOverview(ws, t, cx) {
  const manyKey = `${demo()}:${Boolean(shared("mp.demoMany"))}`;
  if ((Date.now() - MS.at > 5000 && !busy(MS)) || MS.many !== manyKey) { MS.many = manyKey; msRefresh(cx); }
  // InputState cannot be created during render: make it in a task, then draw the field.
  // Workspace.init makes it (plan task 156: made inside cx.spawn it never appeared); a timer task is the fallback.
  if (!ws.msSearch && !ws.msSearchAsked) { ws.msSearchAsked = true; cx.timer.after(1, (cx) => { try { msInput(ws); } catch {} cx.notify(); }); }
  const machines = machinesNow(MS.at ? MS.list : ws.machines); // as they are now, as the status bar has them (task P30.SS1.SH1.T37)
  const stats = vmStats();
  const bySlug = new Map((ws.projects ?? []).map((p) => [p.slug, p]));
  const crew = crewNow(crewProjects());
  const rows = machines.map((m) => {
    const st = m.unheard ? undefined : stats[m.name]; // what was measured before it fell silent says nothing of now
    // A spacedock lives on its fleet's machine: this fleet's on this machine, another fleet's on that Sector.
    const livesOn = (p) => p.machines.includes(m.name) || (!p.herdr && !p.fm && (m.here ? isLocalFleet(p.fleet) : p.fleet === m.name));
    const projects = (m.demoProjects ?? (ws.projects ?? []).filter((p) => !p.loose && livesOn(p)).map((p) => p.slug)).map((s) => bySlug.get(s) ?? { slug: s, name: s }).filter(Boolean);
    return { m, st, on: machineOnline(m, stats), degraded: degradedReason(st, m) || null, health: vmHealth(st, m), projects, lock: lockOf(m.name), working: workingOn(m, crew).length };
  });
  const counts = Object.fromEntries(STATUS.map(([k, , f]) => [k, rows.filter(f).length]));
  // A nought or a "none" is said only of machines that were read (the rule of mailbox.js, task P30.SS2.SH3.T5).
  const read = Boolean(MS.at) && !MS.failed && sharedRead();
  const counted = (n) => (n || read ? String(n) : "–");
  const notRead = MS.failed ? "The machines could not be read." : "Reading the machines…";
  const q = MS.q;
  const filt = STATUS.find(([k]) => k === MS.status)?.[2] ?? (() => true);
  const shown = rows.filter((r) => filt(r) && (!q || `${r.m.name} ${r.m.host ?? ""} ${r.st?.os ?? r.m.os ?? ""} ${r.projects.map((p) => p.name).join(" ")}`.toLowerCase().includes(q)));
  const val = (r) => {
    switch (MS.sort) {
      case "cpu": return r.st?.ok ? r.st.cpu : -1;
      case "ram": return r.st?.ok ? r.st.ram : -1;
      case "disk": return r.st?.ok ? r.st.disk : -1;
      case "status": return r.st?.ok ? (r.health[0] === "Degraded" ? 1 : 2) : 0;
      default: return null;
    }
  };
  shown.sort((a, b) => { const va = val(a), vb = val(b); const la = String(a.m.label ?? a.m.name), lb = String(b.m.label ?? b.m.name); return (va == null ? la.localeCompare(lb) : va - vb || la.localeCompare(lb)) * MS.dir; });
  // This machine leads the list in name order; a column sort is obeyed (task 166: CPU ascending kept it first).
  if (MS.sort === "name") shown.sort((a, b) => Number(Boolean(b.m.here)) - Number(Boolean(a.m.here)));
  // Groups (by first project or name prefix), largest first; "none" = one flat list.
  const groups = new Map();
  for (const r of shown) {
    const g = MS.group === "project" ? (r.projects[0]?.name ?? "No project") : MS.group === "prefix" ? prefixOf(r.m.name) : "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const G = [...groups.entries()].sort((a, b) => (MS.group === "none" ? 0 : b[1].length - a[1].length || a[0].localeCompare(b[0])));

  const cw = ws.contentW();
  const showProj = cw >= 980, showDisk = cw >= 760, showRam = cw >= 640;
  const online = counts.online, offline = counts.offline;
  const unjoined = rows.filter((r) => r.m.unjoined).map((r) => r.m.label ?? r.m.name); // members with no place in the live store (task P30.SS1.SH1.T37)
  const okSt = rows.filter((r) => r.st?.ok);
  const avg = (k) => (okSt.length ? Math.round(okSt.reduce((s, r) => s + (r.st[k] ?? 0), 0) / okSt.length) : null);
  const fullDisks = okSt.filter((r) => r.st.disk >= 85).length;
  // An average of nothing is "…" while a machine is still read, and "not read" after (ticket H1: no dash).
  const average = (k) => figure(avg(k) ?? NaN, rows.some(awaited));

  // Header + summary. In a narrow window the summary wraps, on a line of its own where need be: cut, it lost its end.
  const { unknown, off } = machineCounts(online, rows.filter((r) => r.on === false).map((r) => r.m.name));
  const header = h_flex().w_full().flex_wrap().gap(T.sp.lg).items_baseline()
    .child(div().flex_none().text_size(T.text.xl).font_semibold().child("Machines"))
    .child(div().flex_1().min_w(200).whitespace_normal().text_size(T.text.sm).text_color(t.muted)
      // The plural is mended after: the window check's self-test plants its fault in the words as written here.
      .child(!rows.length && !read ? notRead : `${rows.length} machines · ${online} online${unknown ? ` · ${unknown} not known` : ""} · ${crew.working.length} agent${crew.working.length === 1 ? "" : "s"} working${counts.hot ? ` · ${counts.hot} high CPU` : ""}${counts.degraded ? ` · ${counts.degraded} degraded` : ""}${off ? ` · ${off} not connected` : ""}${unjoined.length ? ` · ${unjoined.join(", ")} ${NOT_JOINED}` : ""}${counts.locked ? ` · ${counts.locked} locked` : ""}`.replace(/^1 machines/, machinesWord(1)).replace(/ 0 (?=online|agent)/g, read ? " 0 " : " – ")))
    .when(engineHas("vm", "add"), (el) => el.child(button(t, "mp-mo-add", "Add Machine", () => openForm("vm-add", {}), { small: true, iconName: "plus" })));

  // Heat grid: every machine, grouped order, colored by CPU; offline = outlined red.
  const heatRows = G.flatMap(([, rs]) => rs).concat(rows.filter((r) => !shown.includes(r)));
  const cells = heatRows.map((r) => ({
    key: r.m.name,
    color: r.degraded && !r.st?.ok ? `${WARN}55` : r.st?.ok ? loadColor(r.st.cpu, t) : r.on === false ? `${BAD}33` : t.raised,
    outline: r.degraded ? WARN : r.on === false ? BAD : r.lock ? WARN : null,
    tip: `${r.m.label ?? r.m.name} · ${r.degraded ? `Degraded: ${r.degraded}` : r.st?.ok ? `CPU ${Math.round(r.st.cpu)}% · RAM ${Math.round(r.st.ram)}% · Disk ${Math.round(r.st.disk)}%` : r.on === false ? `Not connected${r.m.unheard ? ` · ${r.m.state}` : ""}` : r.on ? "Online, no figures yet" : "Checking"}${r.lock ? " · locked" : ""}`,
    onClick: () => openVm(r.m.name),
  }));
  const big = (label, value, color) => v_flex().flex_none().w(96).gap(T.sp.xxs)
    .child(div().text_size(T.text.xs).text_color(t.dim).child(label))
    .child(div().text_size(T.text.xl).font_semibold().text_color(color ?? t.foreground).child(value));
  const heat = v_flex().w_full().p(T.pad.cardRoomy).gap(T.sp.lg).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border)
    .child(h_flex().gap(T.sp.lg).items_center()
      .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child("Load"))
      .child(div().flex_1())
      .child(legend(t, [["< 20%", loadColor(10, t)], ["45%", loadColor(50, t)], ["70%", loadColor(75, t)], ["85%+", loadColor(90, t)], ["Not connected", `${BAD}33`]])))
    .child(h_flex().w_full().gap(T.sp.xxl).items_start()
      .child(div().flex_1().min_w(0).child(heatGrid(t, "mp-mo-heat", cells, { size: rows.length > 120 ? 10 : 14, gap: 3 })))
      .when(cw >= 760, (e) => e.child(h_flex().flex_none().gap(T.sp.lg)
        .child(big("Avg CPU", average("cpu")))
        .child(big("Avg RAM", average("ram")))
        .child(big("Disks ≥ 85%", counted(fullDisks), fullDisks ? WARN : null))
        .child(big("Not connected", counted(off), off ? BAD : null)))));

  // Toolbar: search, status filter (counts), grouping.
  const seg = (id, items, cur, pick) => h_flex().flex_none().p(T.sp.xxs).gap(T.sp.xxs).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
    .children(items.map(([k, label, n]) => h_flex().id(`${id}-${k}`).h(22).px(T.sp.md).gap(T.sp.sm).rounded(T.r.chip).items_center().cursor_pointer()
      .bg(cur === k ? t.surface : clear).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { pick(k); MS.limit = PAGE; cx.notify(); })
      .child(div().text_size(T.text.sm).font_medium().text_color(cur === k ? t.foreground : t.muted).child(label))
      .when(n != null, (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(String(n))))));
  const toolbar = h_flex().w_full().gap(T.sp.md).items_center().flex_wrap()
    .child(h_flex().id("mp-mo-q").flex_none().w(260).h(T.h.btnSm + 2).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).bg(t.raised).border_1().border_color(q ? t.accent : t.border)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(iconEl("search", t.dim, 12))
      .child(ws.msSearch ? Input.new(ws.msSearch).flex_1().h(24).text_size(T.text.sm).text_color(t.foreground) : div().flex_1()))
    .child(seg("mp-mo-st", STATUS.map(([k, l]) => [k, l, counted(counts[k])]), MS.status, (k) => { MS.status = k; }))
    .child(div().flex_1())
    .child(div().text_size(T.text.xs).text_color(t.dim).child("Group"))
    .child(seg("mp-mo-g", [["none", "None"], ["project", "Project"], ["prefix", "Prefix"]], MS.group, (k) => { MS.group = k; MS.closed = {}; }));

  // Table
  const COLS = [["name", "Machine", "grow"], ["status", "Status", 104], ["cpu", "CPU", 120], ...(showRam ? [["ram", "RAM", 120]] : []), ...(showDisk ? [["disk", "Disk", 120]] : []),
    ...(showProj ? [[null, "Projects", 170]] : []), [null, "", 20]];
  const head = h_flex().h(T.h.rowDense).px(T.sp.md).gap(T.sp.lg).items_center().border_b_1().border_color(t.border)
    .children(COLS.map(([k, label, w], i) => {
      let el = h_flex().id(`mp-mo-h-${i}`).min_w(0).gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(MS.sort === k ? t.foreground : t.dim);
      el = w === "grow" ? el.flex_1() : el.flex_none().w(w);
      if (k) el = el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { if (MS.sort === k) MS.dir = -MS.dir; else { MS.sort = k; MS.dir = k === "name" ? 1 : -1; } cx.notify(); });
      return el.child(label).when(MS.sort === k, (e) => e.child(MS.dir > 0 ? "↑" : "↓"));
    }));
  const rowEl = (r) => {
    const [hl, hc] = r.health;
    const reading = awaited(r);
    const el = h_flex().id(`mp-mo-r-${r.m.name}`).h(T.h.row).px(T.sp.md).gap(T.sp.lg).items_center().rounded(T.r.ctrl).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => openVm(r.m.name))
      // Cut at the column's edge: "you are here" ran into Status in a narrow window (task P30.SS1.SH1.T93).
      .child(h_flex().flex_1().min_w(0).overflow_hidden().gap(T.sp.md).items_center()
        .child(div().flex_none().size(T.dot).rounded_full().bg(hc))
        .child(div().flex_none().max_w("60%").truncate().text_size(T.text.sm).font_medium().child(r.m.label ?? r.m.name))
        .child(machineChip(t, r.m.here ? null : r.m.name))
        .when(Boolean(r.m.here), (e) => e.child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(t.raised).border_1().border_color(t.border).text_size(T.text.xs).text_color(t.muted).child("this machine · you are here")))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(r.degraded ? WARN : t.dim).child(r.degraded ? `Degraded: ${r.degraded}` : [r.working ? `${r.working} working` : "", r.m.host ?? "", r.m.here || !r.m.herdr ? "" : r.m.unheard ? r.m.state : `core: ${r.m.state ?? "unknown"}`, r.m.byTailscale ? BY_TAILSCALE : "", r.m.unjoined ? NOT_JOINED : ""].filter(Boolean).join(" · "))))
      .child(div().id(`mp-mo-s-${r.m.name}`).flex_none().w(104).truncate().text_size(T.text.xs).text_color(hl === "Online" ? t.muted : hc).when(Boolean(r.degraded), (e) => e.tooltip(`Degraded: ${r.degraded}`)).child(hl))
      .child(usage(t, r.st?.ok ? r.st.cpu : NaN, 120, reading))
      .when(showRam, (e) => e.child(usage(t, r.st?.ok ? r.st.ram : NaN, 120, reading)))
      .when(showDisk, (e) => e.child(usage(t, r.st?.ok ? r.st.disk : NaN, 120, reading)))
      .when(showProj, (e) => e.child(h_flex().flex_none().w(170).min_w(0).gap(T.sp.sm).items_center().overflow_hidden()
        .children(r.projects.slice(0, 1).map((p) => h_flex().min_w(0).gap(T.sp.sm).items_center().child(tile(p.name, { kind: "project", size: 14, color: p.color }))
          .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(p.name))))
        .when(r.projects.length > 1, (x) => x.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`+${r.projects.length - 1}`)))
        .when(!r.projects.length, (x) => x.child(div().text_size(T.text.xs).text_color(t.dim).child("—")))))
      .child(h_flex().id(`mp-mo-l-${r.m.name}`).flex_none().w(20).justify_end().when(Boolean(r.lock), (e) => e.tooltip(lockTip(r.lock)).child(iconEl("lock", WARN, 12))));
    return ws.navMark ? ws.navMark(el, { key: `vm:${r.m.name}`, open: () => openVm(r.m.name), ref: { kind: "machine", name: r.m.name } }) : el;
  };
  const body = v_flex().w_full();
  let left = MS.limit, total = shown.length;
  for (const [g, rs] of G) {
    if (left <= 0) break;
    const closed = MS.group !== "none" && MS.closed[g];
    if (MS.group !== "none") {
      const okG = rs.filter((r) => r.st?.ok);
      const avgG = okG.length ? Math.round(okG.reduce((s, r) => s + r.st.cpu, 0) / okG.length) : null;
      const offG = rs.length - okG.length;
      body.child(h_flex().id(`mp-mo-g-${g}`).h(T.h.rowDense).mt(T.sp.md).px(T.sp.md).gap(T.sp.md).items_center().cursor_pointer().rounded(T.r.ctrl).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { MS.closed[g] = !closed; cx.notify(); })
        .child(iconEl(closed ? "chevron-right" : "chevron-down", t.dim, 12))
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(g))
        .child(div().text_size(T.text.xs).text_color(t.dim).child(`${rs.length}${avgG != null ? ` · avg CPU ${avgG}%` : ""}${offG ? ` · ${offG} offline` : ""}`))
        .child(div().flex_1())
        .child(h_flex().flex_none().gap(2).children(rs.slice(0, 40).map((r) => div().size(6).rounded(1).bg(r.st?.ok ? loadColor(r.st.cpu, t) : `${BAD}88`)))));
    }
    if (closed) { total -= rs.length; continue; }
    for (const r of rs.slice(0, left)) body.child(rowEl(r));
    left -= rs.length;
  }
  const hidden = Math.max(0, total - MS.limit);
  const more = (id, label, fn) => h_flex().id(id).h(T.h.btnSm).px(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { fn(); cx.notify(); }).child(div().text_size(T.text.sm).text_color(t.accent).child(label));
  const foot = h_flex().h(T.h.row).px(T.sp.sm).gap(T.sp.md).items_center()
    .child(div().text_size(T.text.xs).text_color(t.dim).child(`Showing ${Math.min(total, MS.limit)} of ${shown.length}${shown.length !== rows.length ? ` (filtered from ${rows.length})` : ""}`))
    .when(hidden > 0, (e) => e.child(more("mp-mo-more", `Show ${Math.min(PAGE, hidden)} more`, () => { MS.limit += PAGE; }))
      .child(more("mp-mo-all", `Show all ${total}`, () => { MS.limit = Infinity; })))
    .when(MS.limit > PAGE && hidden === 0 && total > PAGE, (e) => e.child(more("mp-mo-less", "Show less", () => { MS.limit = PAGE; })));
  const table = v_flex().w_full().px(T.sp.xs).pb(T.sp.xs).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border)
    .child(head)
    .when(!shown.length, (e) => e.child(emptyLine(t, "mp-mo-none", rows.length ? "No machine matches." : read ? "No machines yet." : notRead, rows.length ? ["Clear filters", () => { MS.q = ""; MS.status = "all"; ws.msSearch?.set_value(""); }] : ["Add machine", () => openForm("vm-add", {})])))
    .child(body)
    .when(shown.length > 0, (e) => e.child(foot.border_t_1().border_color(t.border).mt(T.sp.xs)));
  // P8.SS1.SH1.T42: money spent in dollars, today and this week, on the fleet's All machines page too.
  return v_flex().w_full().gap(T.sp.xl).child(header).when(!demo(), (e) => e.child(moneyStrip(t, "mp-mo-money", cx))).child(heat).child(toolbar).child(table);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./vmview.js";
import { registerMod } from "./modreg.js";
registerMod("vmview", SELF_MOD);
