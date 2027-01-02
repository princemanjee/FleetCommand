// Slim 24 px IDE status bar (focusable F6 zone). Also: this computer (CPU/RAM/disk every 5 s) and every virtual machine
// (every 15 s). It also collects machine stats for the rest of the app
// (shared "mp.vmstats"), because it is always visible.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, shared, setShared, spaces, panes, window as win } from "herdr";
import { liveNews, projectsNews, rowsNews, seen, keepLists, keptLists, crewNow, crewOfProject, awayLine, machineShort, sharedReady, everyPageReady, everyPageRead, liveDown, offBefore,liveUsable, liveListed, liveBaseReady, liveProjectsReady, liveWaiting, liveProjectsNow, agentsKnown } from "./lib.js";
import { countsOf, countsText } from "./crew.js";
import { drawNews } from "./drawpace.js";
import { countKnown } from "./localcopy.js";
import { asOfText } from "./chatsaved.js";
import { exec, lendHoldTimer, demo, machineCount, oldText, silentText, livePollNow, engineHas, loadLocalStats, statsOfMachine, meter, fmtBytes, fmtTime, hp, loadMachines, listAllProjects, listProjects, currentSlug, selectProject, loginProvider, measure, sshAlias, vmStats, vmHealth, openVm, showCenter, pct, watchData, isCurrentBuild, repeat, setSharedIf, clear, iconEl, OK, WARN, BAD, projectSpace, fleetShips, countOfShip, fleetctlRate } from "./lib.js";
import { limitRows, limitText, limitColor, refreshLimits } from "./sidebar.js";
import { loadSupervisorState } from "./supervisor.js";
import { loadNote, noteRoom, noteState, giveRoomBack, NOTE_ROOM_TIP } from "./updatenote.js";

const KSM = new WeakMap();
const KS = (o) => { let s = KSM.get(o); if (!s) KSM.set(o, (s = {})); return s; };
import { liveBars } from "./charts.js";

const LOCAL_EVERY = 10000;
// This computer's figures not answered after this long are asked for again: `fleetctl stats` itself ends at 15 s, and the answer to
// what was asked before a switch of the look may never come (task P30.SS1.SH1.T64).
const LOCAL_ASK_MS = 20000;
const VM_EVERY = 15000;
const LINK_LOOK_MS = 5000; // the bar looks at most this often whether the live link stands still
// No figure yet: what the fleet-wide refresh holds is looked at again this often, for the first ten seconds.
const QUICK_EVERY = 500, QUICK_TRIES = 20;
// A figure older than this says when it was read (an unfocused window reads every 30 s).
const STALE_MS = 90000;
const FIGURES_OLD_MS = 15000; // older than this, the bar on screen asks for them itself

// A failed probe keeps a machine's last figures this long: one slow answer took its CPU away (ticket H1).
const KEEP_GOOD_MS = 60000;
// Network read for a machine's page: again after this long, and after a machine that could not be read, this long.
const NET_EVERY = 15000, NET_RETRY = 300000;
const HISTORY = 40;
const NET_FN = "N() { awk '/:/ && !/ lo:/ {gsub(\":\",\" \"); r+=$2; t+=$10} END {print \"net\", r+0, t+0}' /proc/net/dev; }";

// Two CPU/network samples 1 s apart, memory, disk "/", OS, cores, uptime.
const VM_PROBE = [
  NET_FN,
  "head -1 /proc/stat; N; sleep 1; head -1 /proc/stat; N",
  "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo",
  "df -P / | tail -1 | awk '{print \"disk\", $2, $3, $4}'",
  "echo os $( . /etc/os-release 2>/dev/null; echo ${PRETTY_NAME:-$(uname -sr)} )",
  "echo cores $(nproc 2>/dev/null || echo 1)",
  "echo up $(cut -d. -f1 /proc/uptime)",
].join("; ");

export const MAC_NET = "netstat -ibn | awk '$1 !~ /^lo/ && $3 ~ /^<Link/ {i += $(NF-4); o += $(NF-1)} END {print \"net\", i+0, o+0}'";
const MAC_PROBE = [
  // The bytes in and out of every interface but loopback, before and after top's one-second sample (P8.SS1.SH1.T48:
  // the probe printed "net 0 0" twice, so the Mac's Network tile always read 0 B/s). netstat leaves the Address
  // column empty on some interfaces, so the byte columns are counted from the end of the line.
  "echo cpu 0 0 0 0",
  MAC_NET,
  "top -l 2 -n 0 -s 1 | awk '/CPU usage/ {u=$3; s=$5; i=$7} END {print \"cpu\", int(u*100), 0, int(s*100), int(i*100)}'",
  MAC_NET,
  "echo MemTotal: $(( $(sysctl -n hw.memsize) / 1024 ))",
  "vm_stat | awk '/page size of/ {ps=$8} /Pages free/ {f=$3} /Pages inactive/ {n=$3} /Pages speculative/ {sp=$3} /Pages purgeable/ {pu=$3} END {print \"MemAvailable:\", int((f+n+sp+pu)*ps/1024)}'",
  "df -Pk /System/Volumes/Data 2>/dev/null | tail -1 | awk '{print \"disk\", $2, $3, $4}'",
  "echo os $(sw_vers -productName) $(sw_vers -productVersion)",
  "echo cores $(sysctl -n hw.ncpu)",
  "echo up $(( $(date +%s) - $(sysctl -n kern.boottime | awk '{gsub(\",\",\"\"); print $4}') ))",
].join("; ");
const ANY_PROBE = `if [ "$(uname)" = Darwin ]; then ${MAC_PROBE}; else ${VM_PROBE}; fi`;
const NET_PROBE = `if [ "$(uname)" = Darwin ]; then ${MAC_NET}; sleep 1; ${MAC_NET}; else ${NET_FN}; N; sleep 1; N; fi`;

/** The bytes a second in and out of this computer or a machine of the core, or null where it cannot be measured. */
export async function readNet(run, m) {
  try {
    const r = await run("sh", ["-c", NET_PROBE], { ...(m.local ? {} : { on: m.name }), timeout: 8000 });
    const p = r.code === 0 ? parseProbe(r.stdout) : null;
    return p && Number.isFinite(p.rx) && Number.isFinite(p.tx) ? { rx: p.rx, tx: p.tx } : null;
  } catch { return null; }
}

const NET = (globalThis.__fvNet ??= new Map());
/**
 * A machine's Network for its page (ticket H1): { state: "ok" | "reading" | "none", rx, tx, history, since }. The
 * figures of this computer and those a machine's watcher puts in the store carry none, so it is read here, only while
 * a page asks for it. "none": it cannot be measured, and the tile is left out.
 */
export function netOf(m, st, cx, run = exec) {
  if (m.unheard || demo() || (st && !st.ok && st.err !== "Measuring…") || /^windows/i.test(st?.os || m.os || "")) return { state: "none" };
  if (!st?.ok) return { state: "reading" };
  if (!m.local && !m.herdr) return { state: "none" }; // the ssh probe reads it with the rest
  let e = NET.get(m.name);
  if (!e) NET.set(m.name, (e = { at: 0, busy: false, failed: false, value: null, history: [], since: null }));
  if (!e.busy && cx?.spawn && Date.now() - e.at >= (e.failed ? NET_RETRY : NET_EVERY)) {
    e.busy = true;
    cx.spawn(async (cx) => {
      const r = await readNet(run, m);
      Object.assign(e, { busy: false, at: Date.now(), failed: !r, value: r });
      if (r) { e.since ??= e.at; e.history.push(r.rx + r.tx); if (e.history.length > HISTORY) e.history.shift(); }
      cx.notify();
      // The page draws again when the next reading is due: it drew only when something else changed, and the line
      // never got its second point. A page left is not drawn, so the reading ends with it.
      if (r) cx.timer.after(NET_EVERY, (cx) => cx.notify());
    });
  }
  if (e.value) return { state: "ok", ...e.value, history: [...e.history], since: e.since };
  return { state: e.failed ? "none" : "reading" };
}
// A Windows machine of the terminal core has no `sh` (P1.SS2.SH1.T12: the Mac showed the PC "Offline · Unknown OS"
// with "`herdr.exec`: cannot start sh: program not found" while its core was connected). Such a machine is a fleet
// with its own fleetctl: its `fleetctl stats --json` (asked with --fleet, through the core) is read instead.
const OS_NAME = { win32: "Windows", darwin: "macOS", linux: "Linux" };
export function fleetStats(j) {
  if (!j || typeof j !== "object" || !j.cpu) return { ok: false, err: "fleetctl stats gave no numbers" };
  return {
    ok: true, cpu: Number(j.cpu.usagePercent), rx: null, tx: null,
    ram: Number(j.memory?.usedPercent), memTotal: Number(j.memory?.totalBytes) || 0, memUsed: Number(j.memory?.usedBytes) || 0,
    disk: Number(j.disk?.usedPercent), diskTotal: Number(j.disk?.totalBytes) || 0, diskUsed: Number(j.disk?.usedBytes) || 0,
    os: [OS_NAME[j.platform] ?? j.platform, j.release].filter(Boolean).join(" "), cores: Number(j.cpu.cores) || null, uptime: Number(j.uptimeSeconds) || null,
  };
}
// A Windows machine with Git for Windows may have an `sh` that exits 0 with bogus numbers (P2.SS1.SH1.T72: MSYS has
// no MemAvailable and no /proc/net/dev, and its df line breaks on the space in "Program Files"). Such an answer is
// not used: that machine is read through its own fleetctl, as one without `sh` is.
const usableProbe = (s) => !/^(MINGW|MSYS|CYGWIN)/i.test(s.os) && [s.ram, s.disk, s.diskTotal].every(Number.isFinite);
// Machines whose `sh` probe was no use and whose fleetctl answered: asked through fleetctl from then on.
const FLEET_STATS = (globalThis.__fvFleetStats ??= new Set());
// One stats read of a machine of the terminal core. `run` is herdr's exec, `readFleet(name)` fleetctl's answer.
export async function coreStats(run, readFleet, name) {
  const viaFleet = async () => {
    const r = await readFleet(name);
    return r.ok && r.json ? fleetStats(r.json) : { ok: false, err: r.err || "fleetctl stats failed" };
  };
  if (FLEET_STATS.has(name)) return viaFleet();
  let err;
  try {
    const r = await run("sh", ["-c", ANY_PROBE], { on: name, timeout: 14000 });
    const probe = r.code === 0 ? parseProbe(r.stdout) : null;
    if (probe && usableProbe(probe)) return { ...probe, ok: true };
    err = probe ? "the sh probe gave no usable memory and disk numbers" : (r.stderr || "").trim().split("\n").pop() || `exit code ${r.code}`;
  } catch (e) { err = String(e?.message ?? e); }
  let f;
  try { f = await viaFleet(); } catch { f = { ok: false }; }
  if (!f.ok) return { ok: false, err };
  FLEET_STATS.add(name);
  return f;
}

export function parseProbe(out) {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nums = (l) => l.split(/\s+/).slice(1).map(Number);
  const cpus = lines.filter((l) => /^cpu\s/.test(l)).map(nums);
  const nets = lines.filter((l) => l.startsWith("net ")).map(nums);
  let cpu = NaN, rx = NaN, tx = NaN;
  if (cpus.length >= 2) {
    const idle = (v) => (v[3] ?? 0) + (v[4] ?? 0);
    const total = (v) => v.slice(0, 8).reduce((a, b) => a + (b || 0), 0);
    const dt = total(cpus[1]) - total(cpus[0]);
    cpu = dt > 0 ? 100 * (1 - (idle(cpus[1]) - idle(cpus[0])) / dt) : 0;
  }
  if (nets.length >= 2) { rx = Math.max(0, nets[1][0] - nets[0][0]); tx = Math.max(0, nets[1][1] - nets[0][1]); }
  const kb = (key) => Number((lines.find((l) => l.startsWith(key)) ?? "").split(/\s+/)[1]);
  const memTotal = kb("MemTotal:"), memAvail = kb("MemAvailable:");
  const d = nums(lines.find((l) => l.startsWith("disk ")) ?? "disk");
  const after = (k) => (lines.find((l) => l.startsWith(k + " ")) ?? "").slice(k.length + 1).trim();
  return {
    cpu, rx, tx,
    ram: memTotal > 0 ? 100 * (1 - memAvail / memTotal) : NaN,
    memTotal: memTotal * 1024, memUsed: (memTotal - memAvail) * 1024,
    disk: d[1] + d[2] > 0 ? (100 * d[1]) / (d[1] + d[2]) : NaN,
    diskTotal: d[0] * 1024, diskUsed: d[1] * 1024,
    os: after("os"), cores: Number(after("cores")) || null, uptime: Number(after("up")) || null,
  };
}

// The fleetctl programs FleetView started in the last minute, for the status bar's debug tooltip (plan task 157).
export function fleetctlTip() {
  const r = fleetctlRate();
  const by = Object.entries(r.by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`).join(", ");
  return `\nfleetctl: ${r.perMinute} started in the last minute (${r.total} in all) · ${r.alive} running · ${r.waiting} waiting${by ? `\n${by}` : ""}`;
}

/**
 * The status bar's live-store entry from the shared "mp.live": { level: "ok" | "warn" | "bad", text, tip }. `at(ms)` words a
 * time. Task P10.SS1.SH1.T227 (review): a poll that failed is said at once, while the link and the values are still kept.
 */
export function liveEntry(lv, at) {
  const asOf = lv.asOf ? ` · as of ${at(lv.asOf)}` : "";
  const next = lv.nextPollAt ? `\nNext poll at ${at(lv.nextPollAt)}.` : "";
  const down = lv.phase === "down";
  const missed = !down && Boolean(lv.error || lv.quiet);
  const ok = lv.phase === "live" && !missed;
  const text = ok ? `Live · ${lv.keys} values${asOf}`
    : missed || down ? `Live store not answering${lv.asOf ? `, last values as of ${at(lv.asOf)}` : ""}` : `Live store: reading…${asOf}`;
  const tip = `${ok ? `Read from the live store${asOf}: ${lv.keys} values.` : lv.error ?? (missed ? "The live store has sent nothing for a while; the window goes on asking." : "Reading the live store.")}${next}\nEnter: poll now.`;
  return { level: ok ? "ok" : down ? "bad" : "warn", text, tip };
}

/** No left cell of the status bar gives way below this width: its dot or icon and a few letters before the "…". */
export const GIVE_MIN = 56;
/**
 * How readily a left cell gives way when the bar is too long: the larger, the sooner. The project's "N working in …"
 * first (its project is named in the cell before it), the agents cell last, the others between. A cell that has
 * reached GIVE_MIN gives no more, and the next one does.
 */
export const leftGive = (id) => (id === "work" ? 1000 : id === "fleet" ? 1 : 30);

// Task P30.SS2.SH3.T5: in a narrow window the bar ran out of it, and Herdr's "Updated" note stood over its right end. The
// bar now says less until it fits. A cell's width is worked out from its text (11 px, monospace): nothing measures it.
const CHAR_W = 6.7;
const cellWidth = (x) => 14 + (x.icon ? 16 : 0) + (x.dot ? 10 : 0) + (x.bars ? 24 : 0) + Math.ceil(String(x.text ?? "").length * CHAR_W);
/** How wide the bar is with these cells. */
export const barNeeds = (items) => items.reduce((n, x) => n + cellWidth(x) + 2, 12);
const shorter = (x) => (x.id === "live" ? x.text.replace(/ · \d+ values/, "") : x.text);
// Cells that go, first to last, once graphs and words are gone. Each is also on a page, or in the tip of a cell that stays.
const DROPPED = [/^keys$/, /^disk$/, /^ram$/, /^cpu$/, /^work$/, /^lim-/]; // the limits last: the owner looks at them most
/**
 * The cells that fit a window `width` wide with `room` of it left free: graphs go first, then words, then cells. A width
 * not measured yet (0) changes nothing.
 */
export function fitBar(items, width, room = 0) {
  if (!width) return items;
  const most = width - room;
  const fits = (list) => barNeeds(list) <= most;
  let out = items;
  if (fits(out)) return out;
  out = out.map(({ bars, ...x }) => x);
  if (fits(out)) return out;
  out = out.map((x) => ({ ...x, text: shorter(x) }));
  for (const id of DROPPED) {
    if (fits(out)) break;
    // "waiting for orders" is cut short only when nothing but the limits is left to give.
    if (id.source === "^lim-") out = out.map((x) => (x.id === "wait" ? { ...x, text: x.text.replace(" waiting for orders", " waiting") } : x));
    if (fits(out)) break;
    out = out.filter((x) => !id.test(x.id));
  }
  return out;
}

const shipKey = (s) => `${s.p.slug}|${s.a.name}`;
/**
/**
 * The next agent that "N waiting for orders" counts, after the one shown last (task P30.SS1.SH1.T93: the press asked for
 * agents stopped at a prompt only, so an idle one was never shown). null when the figure counts none.
 */
export function nextWaiting(ships, last) {
  const list = ships.filter((s) => countOfShip(s) === "waiting");
  if (!list.length) return null;
  return list[(list.findIndex((s) => shipKey(s) === last) + 1) % list.length];
}
function showWaiting(projects) {
  const next = nextWaiting(fleetShips(projects), globalThis.__fvIdleShown);
  if (next) globalThis.__fvIdleShown = shipKey(next);
  modOf("attention", () => import("./attention.js")).then((m) => (next
    ? m.openWaiting({ why: "blocked", slug: next.p.slug, name: next.a.name }) : m.jumpNextWaiting()));
}

export class Status {
  init(cx) {
    lendHoldTimer(cx);
    this.cx = cx; // init's own may be kept: the look at the link begins from a draw, whose cx ends with it
    cx.spawn(async (cx) => { await loadNote().catch(() => null); cx.notify(); });
    this.s = null;
    this.busy = 0; // when this computer's figures were asked for; 0: no answer awaited
    const kept = keptLists(); // what the window last listed, until this copy's own read is in
    this.machines = kept.machines ?? [];
    this.machinesRead = Boolean(kept.machines);
    if (kept.projects) { this.projects = kept.projects; this.projectsFromCopy = liveUsable(); }
    this.stats = { ...vmStats() };
    this.history = {}; // machine -> recent CPU samples
    this.local = { cpu: [], ram: [], disk: [] };
    if (kept.local) ({ s: this.s, local: this.local } = kept.local); // the figures the bar before a switch of the look had
    try { KS(this).fh = cx.focus_handle(); } catch {}
    // Every bar keeps its own loops, as watchData's do (task P30.SS2.SH3.T1): each look keeps its bar alive, and with one
    // claim for all the bar made last took the others' loops, so the bar switched back to showed figures 86 to 98 s old.
    const alive = isCurrentBuild;
    this.probeLocal(cx);
    // One round serves all the bars: a bar asks only when no figure as young as this round is kept.
    repeat(cx, LOCAL_EVERY, (cx) => {
      this.watchLink();
      const s = this.newest();
      if (s && Date.now() - s.at < LOCAL_EVERY - 1000) cx.notify();
      else this.probeLocal(cx);
    }, alive);
    watchData(cx, (cx) => cx.spawn(async (cx) => {
      const before = this.machines.map((m) => m.name).join(",");
      // A list read before the copy is in names this machine alone, and the next round is 10 s away: wait for it.
      // The projects are built from it a moment later: read before that, the bar said "No project" for 10 s (task P30.SS1.SH1.T19).
      const early = !(await sharedReady(cx));
      if (!early) await everyPageReady(cx);
      this.machines = await loadMachines();
      this.machinesRead = !early;
      const fromCopy = liveUsable() && liveProjectsReady(); // a read of the copy before its spacedocks were built is empty
      await this.readProjects();
      this.projectsFromCopy = fromCopy && liveUsable();
      if (!demo()) loadSupervisorState().catch(() => {});
      if (this.machines.map((m) => m.name).join(",") !== before) this.probeVms(cx);
      drawNews(this, cx, liveNews(projectsNews(this.projects), rowsNews(this.machines), this.machinesRead, this.projectsFailed, this.projectsFromCopy));
    }), 10000, "status");
    // One round of the other machines for all the bars: the first whose turn comes makes it.
    repeat(cx, VM_EVERY, (cx) => {
      if (Date.now() - (globalThis.__fvVmRound ?? 0) < VM_EVERY - 1000) return;
      globalThis.__fvVmRound = Date.now();
      this.probeVms(cx);
    }, alive);
  }

  // A read that failed is no empty list: the list of the last good one stays, and the bar says what is not known.
  async readProjects(read = listAllProjects) {
    const all = await read().catch(() => null);
    this.projectsFailed = !all;
    if (all) this.projects = all;
  }

  // Task P30.SS2.SH2.T7: a link whose own timers are lost is begun anew (livestart.js linkOverdue). Asked for from a timer and from
  // the draw, after the draw has ended and with no timer in between, so it works where timers do not.
  watchLink() {
    const now = Date.now();
    if (now - (this.linkLookAt ?? 0) < LINK_LOOK_MS) return;
    this.linkLookAt = now;
    modOf("livestart", () => import("./livestart.js")).then((m) => m.checkLiveFill(this.cx)).catch(() => {});
  }

  // The newest figures any bar kept. After a change of look a bar's own read may never return (task P30.SS1.SH1.T93),
  // so none waits for another: each draws these, and the one on screen asks itself once they are old.
  newest() {
    const k = keptLists().local;
    if (k?.s && k.s.at > (this.s?.at ?? 0)) ({ s: this.s, local: this.local } = k);
    return this.s;
  }

  freshen(cx) {
    if (!cx?.spawn) return;
    const s = this.newest();
    if (s && Date.now() - s.at <= FIGURES_OLD_MS) return;
    if (Date.now() - (this.localAt ?? 0) <= FIGURES_OLD_MS) return; // asked a moment ago: no ask at every drawing
    this.probeLocal(cx, true);
  }

  // `quick`: asked again because no figure has come yet, so the slower pace of an unfocused window does not apply.
  probeLocal(cx, quick = false) {
    if (this.busy && Date.now() - this.busy < LOCAL_ASK_MS) return;
    // Probe local stats: every 5 s while the window is active, every 30 s otherwise.
    let active = true;
    try { active = win().active !== false; } catch {}
    // Plan task 157: the stats come with the fleet-wide refresh, which starts nothing while the window is
    // hidden; reading what it has starts no program, so a hidden window still shows the last figures.
    if (!quick && !active && Date.now() - (this.localAt ?? 0) < 30000) return;
    this.localAt = Date.now();
    const asked = (this.busy = Date.now());
    // Task P30.SS2.SH1.T9: with a local copy a read is this computer's own program; without one it reads what the
    // fleet-wide refresh has, which starts nothing by itself. Only the second kind is asked again quickly.
    const ownProgram = liveListed() || liveUsable();
    cx.spawn(async (cx) => {
      let why = "fleetctl gave no figures for this computer";
      let read = false;
      try {
        const r = await loadLocalStats();
        let cpu, ramUsed, ramTotal, diskUsed, diskTotal, uptime = null, cores = null;
        if (r.ok && r.json && typeof r.json === "object") {
          const d = r.json;
          cpu = Number(d.cpu?.usagePercent ?? d.cpu);
          ramUsed = Number(d.memory?.usedBytes ?? d.ram_used);
          ramTotal = Number(d.memory?.totalBytes ?? d.ram_total);
          diskUsed = Number(d.disk?.usedBytes ?? d.disk_used ?? 0);
          diskTotal = Number(d.disk?.totalBytes ?? d.disk_total ?? 0);
          uptime = Number(d.uptimeSeconds) > 0 ? Number(d.uptimeSeconds) : null;
          cores = Number(d.cpu?.cores) > 0 ? Number(d.cpu.cores) : null;
        } else if (r.ok && r.out) {
          [cpu, ramUsed, ramTotal, diskUsed, diskTotal] = r.out.split("|").map(Number);
        }
        if (r.ok && Number.isFinite(cpu)) {
          read = true;
          this.s = { cpu, ramUsed, ramTotal, diskUsed, diskTotal, uptime, cores, at: Date.now() };
          const push = (k, v) => { this.local[k].push(v); if (this.local[k].length > 30) this.local[k].shift(); };
          push("cpu", cpu);
          push("ram", ramTotal > 0 ? (100 * ramUsed) / ramTotal : 0);
          push("disk", diskTotal > 0 ? (100 * diskUsed) / diskTotal : 0);
          keepLists({ local: { s: this.s, local: this.local } });
        }
      } catch (e) { why = String(e?.message ?? e); }
      if (this.busy === asked) this.busy = 0;
      // The first read, made before the window knows whether it has a store, is refused; the next round was 10 s away,
      // 30 s in a window without the focus, and the bar drew dashes all that time.
      if (read) this.why = null;
      else if (!this.s && !ownProgram && (this.quick ?? 0) < QUICK_TRIES) {
        this.quick = (this.quick ?? 0) + 1;
        try { cx.timer.after(QUICK_EVERY, (cx) => this.probeLocal(cx, true)); } catch {}
      } else this.why = why;
      // This machine's page and row take the first figures at once, not at the next round over the machines.
      if (this.s && this.stats && !Object.values(this.stats).some((x) => x?.ok)) this.probeVms(cx);
      // Other machines' figures may be in already: this computer's row must not wait for the next round (ticket H1).
      else if (this.s && this.stats) for (const m of this.machines) if (m.local && !this.stats[m.name]?.ok) { this.put(m, this.localStats(m)); setSharedIf("mp.vmstats", { ...this.stats }, ["at", "goodAt"]); }
      cx.notify();
    });
  }

  localStats(m) {
    const s = this.s;
    // Network is not in this computer's figures: null, not a zero that reads as an idle link (task 162); netOf reads it.
    return s ? { ok: true, cpu: s.cpu, rx: null, tx: null, ram: (100 * s.ramUsed) / s.ramTotal, memTotal: s.ramTotal, memUsed: s.ramUsed,
      disk: (100 * s.diskUsed) / s.diskTotal, diskTotal: s.diskTotal, diskUsed: s.diskUsed, os: m.os || "", cores: s.cores ?? null, uptime: s.uptime ?? null }
      : statsOfMachine(m) ?? { ok: false, err: "Measuring…" };
  }

  // One machine's answer, with what was read of it over time (the Metrics tab's lines).
  put(m, st, now = Date.now()) {
    const prev = this.stats[m.name];
    if (!st.ok && !m.unheard && prev?.ok && now - prev.goodAt < KEEP_GOOD_MS) return;
    const h = (this.history[m.name] ??= []);
    const add = (list, v) => (Number.isFinite(v) ? [...(list ?? []), Math.round(v)].slice(-HISTORY) : list ?? []);
    if (st.ok) { h.push(Math.round(st.cpu)); if (h.length > HISTORY) h.shift(); }
    const trend = st.ok
      ? { ramHistory: add(prev?.ramHistory, st.ram), diskHistory: add(prev?.diskHistory, st.disk), netHistory: add(prev?.netHistory, (st.rx ?? NaN) + (st.tx ?? NaN)), since: prev?.since ?? now, goodAt: now }
      : { ramHistory: prev?.ramHistory, diskHistory: prev?.diskHistory, netHistory: prev?.netHistory, since: prev?.since };
    this.stats[m.name] = { ...st, ...trend, at: now, cpuHistory: [...h] };
  }

  probeVms(cx) {
    const names = new Set(this.machines.map((m) => m.name));
    for (const k of Object.keys(this.stats)) if (!names.has(k)) delete this.stats[k];
    let left = this.machines.length;
    if (!left) { setSharedIf("mp.vmstats", {}); return; }
    // One round of ssh probes at a time (a slow or hanging machine must not stack rounds).
    if (this.vmBusy && Date.now() - this.vmBusy < 30000) return;
    this.vmBusy = Date.now();
    // What is here already goes in together: written one by one, each machine's figures drew every view (task P32.SS1.SH2.T23).
    const here = (m) => (m.local ? this.localStats(m) : m.unheard ? { ok: false, err: "Not connected" } : statsOfMachine(m)); // one that is away is not asked (task P30.SS1.SH1.T37)
    const ask = this.machines.filter((m) => { const st = here(m); if (st) { this.put(m, st); left--; } return !st; });
    if (ask.length < this.machines.length) setSharedIf("mp.vmstats", { ...this.stats }, ["at", "goodAt"]);
    if (!left) this.vmBusy = 0;
    for (const m of ask) {
      cx.spawn(async (cx) => {
        let st;
        try {
          if (m.herdr) st = await coreStats(exec, (name) => hp(["stats"], { fleet: name, json: true }, 14000), m.name);
          else {
            const r = await exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", sshAlias(m.name), VM_PROBE], { timeout: 14000 });
            st = r.code === 0 ? { ...parseProbe(r.stdout), ok: true } : { ok: false, err: (r.stderr || "").trim().split("\n").pop() || `exit code ${r.code}` };
          }
        } catch (e) {
          st = { ok: false, err: String(e?.message ?? e) };
        }
        this.put(m, st);
        // Each answer is shared as it comes: the Dashboard's machines said 2/2 while this bar already said "1 degraded" (task P30.SS1.SH1.T63).
        setSharedIf("mp.vmstats", { ...this.stats }, ["at", "goodAt"]);
        if (--left === 0) this.vmBusy = 0;
        cx.notify();
      });
    }
  }

  // Slim 24 px IDE status bar (VS Code: F6 lands here, ←/→ move between entries, Enter runs one).
  // Left: current project · branch · agents working. Right: waiting, CPU/RAM/disk, machines, usage limits, keys.
  items(t) {
    // The newest of this bar's own figures and the ones kept for the window (the other look's bar reads them too).
    const kept = keptLists().local?.s;
    const s = kept && (kept.at ?? 0) > (this.s?.at ?? 0) ? kept : this.s;
    const ratio = (a, b) => (b > 0 ? (100 * a) / b : NaN);
    const st = shared("mp.storage");
    const storeTip = st?.ok ? `Fleet data: ${fmtBytes(st.bytes)}`
      + `\nEvents database ${fmtBytes(st.parts?.db ?? 0)} · projects ${fmtBytes(st.parts?.projects ?? 0)} · editor plugins ${fmtBytes(st.parts?.nvim ?? 0)}`
      + `\nLast cleanup at ${fmtTime(st.at)} (old events archived, logs capped, temp files removed; every 6 h)`
      : engineHas("maintain") ? "Herdr data size: checking…" : "This computer: disk";
    const slug = currentSlug();
    const p = (this.projects ?? []).find((x) => x.slug === slug);
    const name = p ? (p.loose ? p.agents?.[0]?.name ?? p.name : p.name) : null;
    let branch = null;
    try {
      const sp = p ? projectSpace(p) : null;
      const ps = panes().filter((x) => sp?.tabs?.some((tb) => tb.id === x.tab));
      branch = (ps.find((x) => x.focused) ?? ps.find((x) => x.branch))?.branch ?? null;
    } catch {}
    const copyNow = liveUsable() && liveProjectsReady();
    const listNow = copyNow ? liveProjectsNow() : (this.projects ?? []);
    // The open project's agents on every machine that holds a copy of it (task P30.SS1.SH1.T63).
    const working = p ? crewOfProject(p, listNow).working.length : 0;
    // How many wait is asked at this draw: the map's own number, kept for a minute, was seen a step behind (task P30.SS1.SH1.T63).
    // The crew's number, as the cell with all the words says it (task P32.SS1.SH2.T51).
    const waiting = countsOf(crewNow(listNow).running).waiting;
    const stats = vmStats(); // the shared answers, as the Dashboard and every machine page read them (task P30.SS1.SH1.T63)
    // Not heard from is known at each draw, not at the next read of the list (task P30.SS1.SH1.T32).
    const count = machineCount(this.machines, stats); // the Dashboard's too (task P30.SS1.SH1.T37)
    const silent = new Map(count.list.map((m) => [m.name, m.here ? "" : silentText(m.name) || (m.unheard ? m.state : "")]));
    const offline = count.offline.map((m) => m.name);
    const out = [];
    out.push({ id: "proj", side: "l", icon: "git-branch", text: name ? `${name}${branch ? ` · ${branch}` : ""}` : slug && !everyPageRead() ? "project: reading…" : slug && this.projectsFailed ? "project: not known" : "No project", tip: name ? `${name}${branch ? `\nBranch ${branch}` : ""}\nEnter: open project` : "Open a project",
      go: () => { if (p) { selectProject(p.slug, p.loose ? "overview" : undefined); showCenter("mp-view"); } } });
    // Every agent of the fleet, on every machine, in a spacedock or loose (plan task 159): the owner's
    // "0 working" while six agents worked was the open project's count alone.
    // Task P30.SS1.SH1.T13 (review 1): with the local copy built, the count is the copy's own, read at once at each draw:
    // with the store stopped the bar showed "agents: reading…" until its timed read came round.
    // Task P30.SS1.SH1.T63: the crew, from the window's own terminals: `fleetctl agent ls`'s number, as every page has it.
    // With the store away those counted last stay, "as of" then (lib.js agentsKnown, task P30.SS2.SH1.T11).
    const crew = crewNow(listNow), { running: live, at: heardAt, kept: held } = agentsKnown(listNow);
    const counts = countsOf([...crew.running, ...held], crew.asleep.length + held.filter((r) => r.word === "asleep").length), busy = counts.working;
    const lost = crew.away.length ? `\nNot counted: ${crew.away.map((m) => `${machineShort(m.machine)} (${awayLine(m)})`).join(", ")}` : "";
    // Until the spacedocks are built from the local copy the count is not known: never a 0.
    // While the other machines' lists are still coming, this machine alone is no count of the fleet: "0 agents, 1/1 online"
    // stood there before the read (the ROG, task P30.SS2.SH3.T5).
    const coming = !everyPageRead();
    const known = live > 0 || !coming && liveBaseReady() && (copyNow || countKnown({ read: this.projects != null, fromCopy: Boolean(this.projectsFromCopy), usable: liveUsable(), ready: liveProjectsReady(), waiting: liveWaiting() }));
    const old = known ? oldText() : ""; // counts of the last values say how old they are (task P30.SS1.SH1.T32)
    const oldLive = heardAt ? asOfText(heardAt) : crew.running.some((r) => r.terminal) ? "" : old; // the terminals are read live, store or no store
    // One state (review, message 1 of task P30.SS2.SH4.T5): while the counts are read the bar says "agents: reading…"
    // alone, with no "0 working" of the project and no second "reading" beside it.
    if (p && !p.loose && known) out.push({ id: "work", side: "l", dot: working ? OK : t.dim, text: `${working} working in ${p.name}`, tip: `Agents working in ${p.name}, on every machine · Enter: Agents tab`, go: () => { selectProject(p.slug, "agents"); showCenter("mp-view"); } });
    out.push({ id: "fleet", side: "l", icon: "users", dot: busy ? OK : t.dim, text: known ? `${countsText(counts)}${oldLive ? ` ${oldLive}` : ""}` : this.projectsFailed ? "agents: not known" : "agents: reading…", tip: `Every agent on every machine: ${countsText(counts)} · Enter: Agents${lost}`,
      go: () => modOf("sidebar", () => import("./sidebar.js")).then((m) => m.openMode("agents")) });
    // Task P26.SS3.SH1.T1: the live connection, only where this machine joined the live store. A problem is one
    // plain sentence (livestore.js plainError), never the password.
    const lv = shared("mp.live");
    if (lv && lv.phase && lv.phase !== "off" && lv.phase !== "stopped") {
      // Task P10.SS1.SH1.T231: a poll every couple of minutes, and one at once on Enter or a click here.
      const { level, text, tip } = liveEntry(lv, (ms) => fmtTime(new Date(ms).toISOString()));
      out.push({ id: "live", side: "l", dot: { ok: OK, warn: WARN, bad: BAD }[level], color: level === "bad" ? BAD : undefined, text, tip, go: () => livePollNow() });
    }
    const late = demo() ? null : shared("mp.wakes"); // task P30.SS1.SH1.T66: written by watcherdown.js
    if (late?.text) out.push({ id: "wakes", side: "l", dot: BAD, color: BAD, text: late.text, tip: late.tip, go: () => {} });
    // One state (task P30.SS2.SH4.T5, review message 1): while the counts are read "agents: reading…" says so alone; no
    // second "reading" stands beside it. The number is the crew's (task P30.SS1.SH1.T63).
    if (known || waiting) out.push({ id: "wait", side: "r", dot: waiting ? WARN : null, color: waiting ? WARN : t.dim, text: `${waiting || (this.projectsFailed && !copyNow ? "–" : 0)} waiting for orders${old ? ` ${old}` : ""}`, tip: "Ships waiting for your orders (the map's Federation Space) · Enter: show the next one",
      go: () => showWaiting(listNow) });
    // Until this bar's own read is in, the figures this machine's watcher put in the store stand in (the Machines page's).
    const w = s ? null : statsOfMachine((this.machines ?? []).find((m) => m.local));
    const at = s?.at ?? w?.asOf;
    const age = at && Date.now() - new Date(at).getTime() > STALE_MS ? ` · ${asOfText(at)}` : "";
    // "reading…" while it is read; a figure that cannot be known is left out, never a dash (ticket H1).
    const reading = !s && !w && !this.why;
    const meterItem = (id, label, v, color, tip) => {
      if (!reading && !Number.isFinite(v)) return;
      out.push({ id, side: "r", text: reading ? `${label} reading…` : `${label} ${pct(v)}${age}`, bars: [this.local[id], color], go: () => {},
        tip: reading ? `${tip}\nReading…` : age && this.why ? `${tip}\nNot read since: ${this.why}` : tip });
    };
    meterItem("cpu", "CPU", s ? s.cpu : w?.cpu, t.accent, "This computer: CPU");
    meterItem("ram", "RAM", s ? ratio(s.ramUsed, s.ramTotal) : w?.ram, "#7fa9cf", "This computer: memory");
    meterItem("disk", "Disk", s ? ratio(s.diskUsed, s.diskTotal) : w?.disk, OK, storeTip);
    // With the store away a machine not heard from is not known, and paints nothing red; one that was off before still is.
    const unknown = liveDown() ? offline.filter((n) => !offBefore(n)) : [];
    const off = offline.filter((n) => !unknown.includes(n));
    out.push({ id: "vms", side: "r", icon: "server", dot: off.length ? BAD : count.degraded.length ? WARN : unknown.length ? t.dim : count.list.length ? OK : t.dim, text: (this.machinesRead && !coming) || demo() ? `${unknown.length ? `${count.online.length} online · ${unknown.length} not known${off.length ? ` · ${off.length} offline` : ""}` : `${count.online.length}/${count.list.length} online`}${count.degraded.length ? ` · ${count.degraded.length} degraded` : ""}` : "machines: reading…",
      tip: (count.degraded.length ? `Degraded: ${count.degraded.map((m) => m.label ?? m.name).join(", ")}\n` : "") + (unknown.length ? `Not known while the live store is away: ${unknown.join(", ")}\n` : "") + (off.length ? `Not connected: ${off.map((n) => (silent.get(n) ? `${n} (${silent.get(n)})` : n)).join(", ")}\nEnter: open ${off[0]}` : "Machines online · Enter: Machines explorer") + fleetctlTip(),
      go: () => { if (off.length) { openVm(off[0]); showCenter("mp-view"); } else { setShared("mp.explorer", "vms"); setShared("mp.focus", { to: "sidebar", reveal: "vms", at: Date.now() }); } } });
    for (const r of limitRows()) {
      // Task P30.SS2.SH4.T5: "Claude 100%" did not say of what; the figure names its window, says "left", and says
      // when it was read once that is a while ago (limitstext.js).
      const f = limitText(r);
      // Ticket H1: a limit not known is left out; while the first read is running (sidebar.js limitsTurn) the bar says so.
      const unknown = f.pct == null && !f.signedOut;
      if (unknown && (shared("mp.limits") || !(Date.now() - globalThis.__fvLimitsRead?.busyAt < 90000))) continue;
      out.push({ id: `lim-${r.key}`, side: "r", dot: r.color, text: unknown ? `${r.name} limit: reading…` : f.text, color: f.signedOut ? WARN : f.pct != null && !f.stale ? limitColor(f.pct, t) : t.dim,
        tip: `${f.tip}\nEnter: ${f.signedOut ? "log in" : "refresh"}`, go: () => (f.signedOut ? loginProvider(r.key) : refreshLimits()) });
    }
    out.push({ id: "keys", side: "r", icon: "list", text: "F6", tip: "Keyboard: F6 / Shift+F6 cycle zones · Ctrl+/ shortcuts", go: () => modOf("palette", () => import("./palette.js")).then((m) => m.openPaletteWith({ mode: "keys" })) });
    return out;
  }

  key(e, cx) {
    const k = e.key, m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform || !KS(this).fh?.is_focused()) return;
    const ids = (KS(this).items ?? []).map((x) => x.id);
    let i = Math.max(0, ids.indexOf(this.sel));
    if (k === "right" || k === "l") i = Math.min(ids.length - 1, i + 1);
    else if (k === "left" || k === "h") i = Math.max(0, i - 1);
    else if (k === "home") i = 0;
    else if (k === "end") i = ids.length - 1;
    else if (k === "enter" || k === "space") KS(this).items?.[i]?.go();
    else if (k === "escape" || k === "up") setShared("mp.focus", { to: "view", at: Date.now() });
    else return;
    this.sel = ids[i];
    cx.stop_propagation();
    cx.notify();
  }

  render(cx) {
    const t = theme();
    this.watchLink();
    if (!KS(this).fh && !KS(this).asked) { KS(this).asked = true; cx.timer.after(1, (cx) => { try { KS(this).fh = cx.focus_handle(); } catch {} cx.notify(); }); }
    const fr = shared("mp.focus");
    if (KS(this).fh && fr && fr.at !== this.focusAt) {
      this.focusAt = fr.at;
      if (fr.to === "status" && Date.now() - fr.at < 3000) { globalThis.__fvZone = "status"; cx.timer.after(1, (cx) => { KS(this).fh.focus(); cx.notify(); cx.timer.after(60, (cx) => cx.notify()); }); }
    }
    if (KS(this).fh) (globalThis.__fvFH ??= {}).status = KS(this).fh;
    const kbOn = Boolean(KS(this).fh?.is_focused?.());
    this.freshen(cx); // only a bar that is drawn gets here: the one on screen
    // In the LCARS look the note sits below this bar, over the frame's bottom strip, which leaves the room (lcars.js).
    const room = shared("layout") !== "fleet-view-lcars" ? noteRoom(noteState()) : 0;
    const items = fitBar(this.items(t), Number(shared("mp.winW")) || 0, room);
    seen("status", { cells: items.map((x) => ({ id: x.id, text: x.text })), noteRoom: room });
    KS(this).items = items;
    if (!items.some((x) => x.id === this.sel)) this.sel = items[0]?.id;
    // `gives`: how readily a left cell gives way when the bar is too long for the window (0: never, a right cell). Its
    // text then ends in "…". Cut bare at the edge, "4 agents · 0 working" ran into the next cell and read "4 agents ·
    // 0 waiting for orders"; with one cell alone giving way, "0 working i" was still cut bare and the agents cell was
    // gone (task P30.SS2.SH4.T5, message 25). Every left cell gives way, none below GIVE_MIN: `leftGive` has the order.
    const cell = (x, gives = 0) => h_flex().id(`mp-sb-${x.id}`).when(!gives, (el) => el.flex_none()).when(gives > 0, (el) => el.flex_shrink(gives).min_w(GIVE_MIN).overflow_hidden())
      .h(20).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).cursor_pointer()
      .border_1().border_color(kbOn && this.sel === x.id ? t.accent : clear)
      .hover((s) => s.bg(t.hover)).tooltip(x.tip)
      .on_mouse_down("left", (_e, cx) => { this.sel = x.id; cx.notify(); })
      .on_click(() => x.go())
      .when(Boolean(x.icon), (el) => el.child(iconEl(x.icon, t.dim, 12)))
      .when(Boolean(x.dot), (el) => el.child(div().flex_none().size(T.dot).rounded_full().bg(x.dot)))
      .child(div().when(gives > 0, (el) => el.flex_shrink_1().min_w(0).truncate()).text_size(T.text.xs).text_color(x.color ?? t.muted).child(x.text))
      // No graph before there are two readings: its stand-in of two noughts drew stray dots between the figures (T93).
      .when(x.bars?.[0]?.length > 1, (el) => el.child(liveBars(`mp-sb-bars-${x.id}`, x.bars[0], x.bars[1], 20, 10, { max: 100 })));
    return h_flex().id("mp-status").size_full().pl(T.sp.sm).pr(T.sp.sm).gap(T.sp.xxs).items_center().bg(t.chrome).border_t_1().border_color(t.border)
      .when(Boolean(KS(this).fh), (el) => el.track_focus(KS(this).fh)).key_context("HvStatus").on_key_down((e, cx) => this.key(e, cx))
      // The status bar spans the window: its width is the window's, which folds the side panels when narrow.
      .on_size_change((size) => { measure("status")(size); const w = Math.round(size.width); if (Math.abs(w - (Number(shared("mp.winW")) || 0)) >= 8) setShared("mp.winW", w); })
      // Too long for the window, the left end is cut, never the right one pushed out of it (task P30.SS1.SH1.T64).
      .child(h_flex().flex_1().min_w(0).overflow_hidden().gap(T.sp.xxs).items_center().children(items.filter((x) => x.side === "l").map((x) => cell(x, leftGive(x.id)))))
      .children(items.filter((x) => x.side === "r").map((x) => cell(x)))
      // Herdr's "Updated to" note sits over this corner for a launch after an update: the bar leaves it room
      // (updatenote.js; task P30.SS2.SH4.T5, review point 1).
      // In the LCARS look the note sits below this bar, over the frame's bottom strip, which leaves the room (lcars.js).
      .when(shared("layout") !== "fleet-view-lcars" && noteRoom(noteState()) > 0, (el) => el.child(div().id("mp-sb-note-room").flex_none().w(noteRoom(noteState())).h(20).tooltip(NOTE_ROOM_TIP)
        .on_click((_e, cx) => { giveRoomBack(); cx.notify(); })));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./status.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("status", SELF_MOD);
