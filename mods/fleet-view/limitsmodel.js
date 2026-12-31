// Agent limits (task P27.SS2.SH1.T4; mock-up 3, owner decisions D1 and D3): the pure part. It turns
// `fleetctl director show --json` and `director plan --json` into rows for the machine's Settings tab
// ("Agents on this machine") and for Agents > Limits, and a change into the `director set` or `director override`
// call. No UI and no fleetctl here, so a test can check all of it. FleetView never writes the charter itself (spec E1).

const arr = (x) => (Array.isArray(x) ? x : []);
const num = (x) => (Number.isFinite(Number(x)) && x !== null && x !== "" ? Number(x) : undefined);
const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();

// The charter's folder, from the file `director show` names (`<root>/.fleet/ops.toml`): `director override` takes it as --root.
export const rootOf = (file) => (/[\\/]\.fleet[\\/][^\\/]+$/.test(String(file ?? "")) ? String(file).replace(/[\\/]\.fleet[\\/][^\\/]+$/, "") : "");

// `director show --json`: the numbers as the charter holds them.
export function showOf(doc) {
  const d = doc && typeof doc === "object" ? doc : {};
  const machines = arr(d.machines).filter((m) => m && m.name).map((m) => ({
    name: String(m.name),
    core: m.core ? String(m.core) : "",
    minCloud: num(m.min_cloud) ?? 0,
    minLocal: num(m.min_local) ?? 0,
    maxCloud: num(m.max_cloud),
    maxLocal: num(m.max_local),
    minFreeGb: num(m.min_free_gb),
    localAllowed: m.local_allowed !== false,
    degraded: typeof m.degraded === "string" && m.degraded.trim() ? m.degraded.trim() : "",
  }));
  return {
    file: String(d.file ?? ""),
    root: rootOf(d.file),
    caps: d.caps && typeof d.caps === "object" ? { ...d.caps } : {},
    modelCaps: d.model_caps && typeof d.model_caps === "object" ? { ...d.model_caps } : {},
    primary: d.primary ? String(d.primary) : "",
    machines,
    overrides: arr(d.overrides).filter((o) => o && o.target).map((o, i) => ({
      n: i + 1, // the number `director override --end` takes
      target: String(o.target),
      value: o.value === "none" ? "none" : num(o.value),
      until: String(o.until ?? ""),
      why: String(o.why ?? ""),
    })),
  };
}

// `director plan --json` (a dry run): how many agents run now. Nothing in it changes the fleet.
export function runningOf(doc) {
  const d = doc && typeof doc === "object" ? doc : {};
  const machines = {};
  for (const m of arr(d.machines)) {
    const name = m?.def?.name;
    if (!name) continue;
    machines[name] = { cloud: num(m.running?.cloud) ?? 0, local: num(m.running?.local) ?? 0, freeGb: num(m.freeGb), unavailable: typeof m.unavailable === "string" ? m.unavailable : "" };
  }
  const byClass = {};
  for (const c of arr(d.classCaps)) if (c?.class) byClass[String(c.class)] = num(c.running) ?? 0;
  const byModel = {};
  for (const c of arr(d.modelCaps)) if (c?.key) byModel[String(c.key)] = num(c.running) ?? 0;
  return { machines, byClass, byModel, idle: typeof d.idle === "string" ? d.idle : "" };
}

// A FleetView machine (its Sector name, any case) is a charter machine when the name or its core name is the same.
export const machineOfName = (show, name) => arr(show?.machines).find((m) => same(m.name, name) || (m.core && same(m.core, name))) ?? null;
// Its place in the spawn order, from 1.
export const orderOf = (show, name) => { const m = machineOfName(show, name); return m ? show.machines.indexOf(m) + 1 : 0; };

// ---- fleet caps: one row per class, its models under it
export const splitKey = (key) => { const i = String(key).indexOf("."); return i < 0 ? { cls: String(key), model: "" } : { cls: String(key).slice(0, i), model: String(key).slice(i + 1) }; };
// The models a service offers, by the names the Director's caps count them under (src/director.ts modelCapKey), so that each
// can be given a limit (task P31.SS1.SH1.T26). A service with no fixed list shows only the models its charter names.
export const OFFERED = { "claude-code": ["fable", "opus", "sonnet", "haiku"], antigravity: ["carbon", "neon", "hydrogen"] };
// One row per model: the offered ones in their order, then any other the charter names. No cap is undefined.
function modelRows(show, running, cls) {
  const held = Object.keys(show.modelCaps ?? {}).filter((k) => splitKey(k).cls === cls);
  const offered = (OFFERED[cls] ?? []).map((m) => held.find((k) => same(splitKey(k).model, m)) ?? `${cls}.${m}`);
  return [...new Set([...offered, ...held])].map((key) => {
    const cap = num(show.modelCaps?.[key]);
    // The Director counts only the models that have a limit.
    return { key, model: splitKey(key).model, cap, running: running?.byModel && cap !== undefined ? (running.byModel[key] ?? 0) : undefined };
  });
}
export function capRows(show, running) {
  const classes = [...new Set([...Object.keys(show?.caps ?? {}), ...Object.keys(show?.modelCaps ?? {}).map((k) => splitKey(k).cls)])];
  return classes.map((cls) => ({
    cls,
    cap: num(show.caps?.[cls]),
    // Not read yet is undefined, never 0 (task P30.SS1.SH1.T13, message 28).
    running: running?.byClass ? (running.byClass[cls] ?? 0) : undefined,
    models: modelRows(show, running, cls),
  }));
}
// What a limit may be told to a person: "none" is no limit.
export const valueWord = (v) => (v === "none" ? "no limit" : v === undefined || v === null ? "no limit" : String(v));
export const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ---- overrides
export const isActive = (o, now = Date.now()) => Date.parse(o.until) > now;
export const activeOverrides = (list, now = Date.now()) => arr(list).filter((o) => isActive(o, now));
// "ends 14:35 (in 4 min)": the time and how long is left.
export function leftWord(until, now = Date.now()) {
  const ms = Date.parse(until) - now;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "ended";
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `in ${s} s`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return r ? `in ${h} h ${r} min` : `in ${h} h`;
  const dd = Math.floor(h / 24);
  return `in ${dd} d ${h % 24} h`;
}
export const clockOf = (until) => {
  const t = new Date(until);
  return Number.isNaN(t.getTime()) ? String(until) : `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
};
export const DURATIONS = [["5 minutes", 5 * 60000], ["30 minutes", 30 * 60000], ["1 hour", 3600000], ["4 hours", 4 * 3600000], ["1 day", 24 * 3600000]];
// What an override may target: a class, "<class>.<model>", or "<machine>.<limit>".
export const MACHINE_LIMITS = ["max_cloud", "max_local", "min_cloud", "min_local"];
export const targetOptions = (show) => [
  ...Object.keys(show?.caps ?? {}),
  ...Object.keys(show?.modelCaps ?? {}),
  ...arr(show?.machines).flatMap((m) => MACHINE_LIMITS.map((l) => `${m.name}.${l}`)),
];
export function targetWord(target, classNames = {}) {
  const t = String(target);
  const { cls, model } = splitKey(t);
  return model ? `${classNames[cls] ?? cls} · ${model}` : classNames[cls] ?? cls;
}

// ---- the calls
const whole = (v) => /^\d+$/.test(String(v ?? "").trim());
// The charter's number boxes hold text: a whole number or nothing. Returns the number, or null when it is not one.
export const wholeOf = (v) => (whole(v) ? Number(String(v).trim()) : null);

// `n`: a whole number, or "none", which takes a model's limit away.
export const capCall = (key, n) => ({ positional: ["director", "set", "cap", String(key), String(n)], options: {} });
// `changes`: only the keys that changed, in the page's words.
export function machineCall(name, changes) {
  const options = {};
  if ("minCloud" in changes) options["min-cloud"] = String(changes.minCloud);
  if ("maxCloud" in changes) options["max-cloud"] = String(changes.maxCloud);
  if ("minLocal" in changes) options["min-local"] = String(changes.minLocal);
  if ("maxLocal" in changes) options["max-local"] = String(changes.maxLocal);
  if ("minFreeGb" in changes) options["min-free-gb"] = String(changes.minFreeGb);
  if ("localAllowed" in changes) options["local-allowed"] = changes.localAllowed ? "true" : "false"; // a string: hp() leaves a boolean false out
  if ("degraded" in changes) { if (changes.degraded) options.degraded = changes.degraded; else options["not-degraded"] = true; }
  return { positional: ["director", "set", "machine", String(name)], options };
}
export const primaryCall = (name) => ({ positional: ["director", "set", "primary", String(name)], options: {} });
export const orderCall = (names) => ({ positional: ["director", "set", "order", arr(names).join(",")], options: {} });
export const overrideCall = (target, value, untilIso, why, root) => ({
  positional: ["director", "override", String(target), value === "none" ? "none" : String(value)],
  options: { until: untilIso, why: String(why).trim(), ...(root ? { root } : {}) },
});
export const endCall = (n, root) => ({ positional: ["director", "override"], options: { end: String(n), ...(root ? { root } : {}) } });

// A refusal in plain words: fleetctl's own reason, without the program prefix or the usage lines.
export function refusalOf(text) {
  const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(Usage:|fleetctl director (set|show|override) )/.test(l) || /^fleetctl director (set|override): /.test(l))
    .map((l) => l.replace(/^fleetctl director (set|override|show): /, ""))
    .filter((l) => !/^\s*fleetctl director /.test(l));
  return lines.length ? lines : ["fleetctl gave no reason"];
}

// What each draft box of one machine holds, turned into the changes against the charter's values.
export function machineChanges(draft, m) {
  const out = {}, bad = [];
  const count = (k, label, orig) => {
    const raw = String(draft[k] ?? "").trim();
    if (raw === "" && orig === undefined) return;
    if (raw === "") { bad.push(`${label}: fleetctl cannot clear a maximum yet; type a number`); return; }
    const n = wholeOf(raw);
    if (n === null) { bad.push(`${label} must be a whole number, 0 or more, not "${raw}"`); return; }
    if (n !== orig) out[k] = n;
  };
  count("minCloud", "Cloud minimum", m.minCloud); count("maxCloud", "Cloud maximum", m.maxCloud);
  count("minLocal", "Local minimum", m.minLocal); count("maxLocal", "Local maximum", m.maxLocal);
  const gb = String(draft.minFreeGb ?? "").trim();
  if (gb !== "" && !/^\d+(\.\d+)?$/.test(gb)) bad.push(`Free memory must be gigabytes, 0 or more, not "${gb}"`);
  else if (gb !== "" && Number(gb) !== m.minFreeGb) out.minFreeGb = Number(gb);
  if (Boolean(draft.localAllowed) !== m.localAllowed) out.localAllowed = Boolean(draft.localAllowed);
  const why = String(draft.degraded ?? "").trim();
  if (draft.isDegraded && !why) bad.push("Degraded needs a reason");
  else if (draft.isDegraded && why !== m.degraded) out.degraded = why;
  else if (!draft.isDegraded && m.degraded) out.degraded = "";
  return { changes: out, bad };
}
export const draftOfMachine = (m) => ({
  minCloud: String(m.minCloud), maxCloud: m.maxCloud === undefined ? "" : String(m.maxCloud),
  minLocal: String(m.minLocal), maxLocal: m.maxLocal === undefined ? "" : String(m.maxLocal),
  minFreeGb: m.minFreeGb === undefined ? "" : String(m.minFreeGb),
  localAllowed: m.localAllowed, isDegraded: Boolean(m.degraded), degraded: m.degraded,
});

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./limitsmodel.js";
import { registerMod } from "./modreg.js";
registerMod("limitsmodel", SELF_MOD);
