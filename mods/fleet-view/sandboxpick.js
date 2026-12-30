// Settings › Berth sandbox (task P9.SS2.SH3.T1, decision D25): whether each Commander starts inside an
// operating-system boundary that keeps its writes to its own Berth. Off by default. The setting lives in the
// fleet home's settings.json (`berth_sandbox`) and is saved with `fleetctl sandbox on|off`, which refuses
// to turn it on where this system has no boundary yet (Windows today).
// State: shared("mp.berthSandbox") = { value: "on" | "off", available, reason? } | { loading } | { error }.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { execFleetctl, parseJson, toast, card, clear } from "./lib.js";
import { cardHead } from "./ide.js";

export const SANDBOX_KEY = "mp.berthSandbox";

const firstLine = (r) => String(r?.stderr || r?.stdout || "no answer").trim().split(/\r?\n/)[0];

// What `fleetctl sandbox --json` says, kept in shared state.
export async function loadSandbox(force = false) {
  const cur = shared(SANDBOX_KEY);
  if (cur && !force && !cur.error) return cur;
  if (cur?.loading) return cur;
  setShared(SANDBOX_KEY, { loading: true });
  const r = await execFleetctl(["sandbox", "--json"], { timeout: 30000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  const body = r.code === 0 ? parseJson(r.stdout) : null;
  const v = body && (body.sandbox === "on" || body.sandbox === "off")
    ? { value: body.sandbox, available: body.available !== false, ...(body.reason ? { reason: body.reason } : {}) }
    : { error: firstLine(r) };
  setShared(SANDBOX_KEY, v);
  return v;
}

// Saves on or off; a refusal (no boundary on this system) shows as a toast and the setting stays as it was.
export async function chooseSandbox(on) {
  const r = await execFleetctl(["sandbox", on ? "on" : "off"], { timeout: 30000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  if (r.code !== 0) {
    toast("Could not turn the Berth sandbox on", firstLine(r).replace(/^fleetctl sandbox: /, ""), "error");
    return false;
  }
  await loadSandbox(true);
  toast(on ? "Berth sandbox on" : "Berth sandbox off",
    on ? "Commanders started from now on can write only inside their Berth." : "Commanders start as before, with no boundary.", "success");
  return true;
}

export const SANDBOX_NOTE = "On: a Commander started from now on can write only inside its Berth, the repository's git folder, the ledger, the temp folders and its harness's own folders. Off: Commanders start as before.";

// The setting reads as before until fleetctl has answered, so a press goes by what was last asked for, and the calls
// are made one after another: On and then Off before that ends Off (task P30.SS2.SH1.T14).
let asked = null;
let calls = Promise.resolve();
function pick(on) {
  if (on === (asked ?? shared(SANDBOX_KEY)?.value === "on")) return;
  asked = on;
  calls = calls.then(() => chooseSandbox(on)).finally(() => { if (asked === on) asked = null; });
}
/** Resolves once every press so far has been carried out. */
export const sandboxSettled = () => calls;

export function sandboxCard(t) {
  const st = shared(SANDBOX_KEY);
  // Not from render itself: the load sets shared state.
  if (!st) Promise.resolve().then(() => loadSandbox());
  const on = st?.value === "on";
  const opt = (id, label, sel, onClick, enabled = true) => h_flex().id(id).h(22).px(T.sp.md).rounded(T.r.chip).items_center()
    .text_size(T.text.sm).font_medium()
    .bg(sel ? t.surface : clear).text_color(sel ? t.foreground : enabled ? t.muted : t.dim)
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick))
    .when(!enabled, (el) => el.opacity(0.6).tooltip(st?.reason ?? "Not available on this computer"))
    .child(label);
  const canOn = st?.available !== false;
  return card(t, "mp-set-sandbox").child(cardHead(t, "Berth sandbox"))
    .child(v_flex().px(12).pb(12).gap(8)
      .child(h_flex().child(h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
        .child(opt("mp-set-sandbox-off", "Off", !on, () => pick(false)))
        .child(opt("mp-set-sandbox-on", "On", on, () => pick(true), canOn || on))))
      // Muted, not dim: at this size in dark mode the end of the line was hard to read (the window check's reader lost it).
      .child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(SANDBOX_NOTE))
      .when(Boolean(st?.reason), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(st.reason)))
      .when(Boolean(st?.error), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(`Could not read the setting: ${st.error}`))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./sandboxpick.js";
import { registerMod } from "./modreg.js";
registerMod("sandboxpick", SELF_MOD);
