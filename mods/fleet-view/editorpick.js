// Settings › Editor (task P8.SS1.SH1.T32): which editor each machine's Editor tab opens.
// For every machine the list shows the editors fleetctl found (`fleetctl screen editor list`): Neovim and the
// app editors on this computer (VS Code, Cursor, Trae, Antigravity, Notepad++…), the terminal editors on the
// machine itself (nano, vim, Helix…), plus Automatic (Neovim where it is installed) and a command of the owner's own.
// The pick is saved with `fleetctl screen editor set|reset`; editor.js reads it when the Editor tab opens.
// Lists: shared("mp.editorLists") = { [machine]: list | { loading } | { error } }.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, readTextFile, hc } from "herdr";
import { execFleetctl, parseJson, toast, card, tile, demo, sshAlias, fleetHome, iconButton, clear, sharedRead, view } from "./lib.js";
import { cardHead } from "./ide.js";

// The SSH login the editor uses for a machine, or null when it is this computer (or demo mode).
export function editorLogin(m) {
  if (!m || demo() || m.here || m.local) return null;
  if (m.herdr) {
    const target = String(m.target ?? (m.user && m.host ? `${m.user}@${m.host}` : ""));
    return target || null;
  }
  return sshAlias(m.name);
}

// Another machine than this one (a row the terminal core or the live store lists).
const elsewhere = (m) => Boolean(!demo() && m?.herdr && !m.here && !m.local);

// Task P30.SS2.SH6.T2: a row from the live store carries no SSH login, so every machine read as this computer and was
// offered its editors. The terminal core keeps the login (`hc machine ls`).
export async function withLogin(m) {
  if (!elsewhere(m) || editorLogin(m)) return m;
  const r = await hc(["machine", "ls", "--json"]).catch(() => null);
  const hit = (parseJson(r?.stdout)?.machines ?? []).find((c) => c?.name === m.name);
  // A machine reached through a relay, or a "target" that is a command, is no SSH login.
  return hit?.target && !hit.via && !/\s/.test(hit.target) ? { ...m, target: hit.target } : m;
}

// The saved pick for a machine, read from the fleet home's settings.json (null = Automatic).
export async function savedEditor(vm) {
  const s = parseJson(await readTextFile(`${fleetHome()}/settings.json`).catch(() => null));
  const v = s?.editors?.[vm];
  return v && typeof v === "object" ? v : null;
}

// What the chip row says about a pick.
export function choiceKey(choice) {
  if (!choice) return "auto";
  if (choice.command) return "custom";
  return String(choice.id ?? "auto");
}

const lists = () => shared("mp.editorLists") ?? {};
const setList = (vm, v) => setShared("mp.editorLists", { ...lists(), [vm]: v });

export async function loadEditorList(m, force = false) {
  const cur = lists()[m.name];
  if (cur && !force && !cur.error) return cur;
  if (cur?.loading) return cur;
  setList(m.name, { loading: true });
  const login = editorLogin(await withLogin(m));
  // With no login nothing is asked: the answer would be this computer's editors under another machine's name.
  if (!login && elsewhere(m)) {
    const v = { noLogin: true };
    setList(m.name, v);
    return v;
  }
  const r = await execFleetctl(["screen", "editor", "list", m.name, ...(login ? ["--ssh", login] : [])], { timeout: 90000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  const list = r.code === 0 ? parseJson(r.stdout) : null;
  const v = list ?? { error: (r.stderr || r.stdout || "no answer").trim().split(/\r?\n/)[0] };
  setList(m.name, v);
  return v;
}

// Saves a pick: "auto", a known editor's id, or { command, kind } for a command of the owner's own.
export async function chooseEditor(vm, pick) {
  const args = pick === "auto" ? ["reset", vm]
    : typeof pick === "object" ? ["set", vm, "--command", pick.command, ...(pick.kind === "gui" ? ["--gui"] : [])]
    : ["set", vm, String(pick)];
  const r = await execFleetctl(["screen", "editor", ...args], { timeout: 30000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
  if (r.code !== 0) { toast("Could not save the editor", (r.stderr || r.stdout || "").trim().split(/\r?\n/)[0], "error"); return false; }
  const saved = parseJson(r.stdout)?.choice ?? null;
  const cur = lists()[vm];
  if (cur && !cur.loading && !cur.error) setList(vm, { ...cur, choice: saved });
  return true;
}

// Editors listed but not offered yet (task P8.SS1.SH1.T35, owner 2026-11-27): Notepad++ shows "Coming soon"
// and cannot be picked until its hand-off works.
export const COMING_SOON = new Set(["notepadpp"]);
export const comingSoon = (id) => COMING_SOON.has(String(id ?? ""));

const AUTO_TIP = "Neovim when it is installed here; otherwise the editor setting, $VISUAL, $EDITOR, then vim, vi or nano on the machine";

export function editorsCard(ws, t) {
  const machines = ws.machines ?? [];
  // Not from render itself: the load sets shared state.
  for (const m of machines) if (!lists()[m.name]) Promise.resolve().then(() => loadEditorList(m));
  const chip = (id, label, on, onClick, tip) => h_flex().id(id).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
    .bg(on ? t.surface : clear).border_1().border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted)
    .hover((st) => st.text_color(t.foreground)).when(Boolean(tip), (el) => el.tooltip(tip))
    .on_click(onClick).child(label);
  const soon = (id, label) => h_flex().id(id).h(22).px(T.sp.md).rounded(T.r.chip).items_center().text_size(T.text.sm).font_medium()
    .bg(clear).border_1().border_color(t.border).text_color(t.dim).opacity(0.6)
    .tooltip("Coming soon: not available to pick yet").child(`${label} — Coming soon`);
  const row = (m) => {
    const l = lists()[m.name] ?? { loading: true };
    const name = m.label ?? m.name; // the name every other page gives the machine
    const key = choiceKey(l.choice);
    const pick = (p) => () => { chooseEditor(m.name, p).then((ok) => { if (ok) toast(`Editor for ${name} saved`, "It opens the next time the Editor tab starts.", "success"); }); };
    const tipFor = (e) => (e.kind === "gui" ? `Opens as its own window on this computer${l.remote ? `, reaching ${name} over SSH` : ""}` : e.id === "neovim" ? `The IDE: runs here and edits ${name}${l.remote ? " over SSH" : ""}` : `Opens in a terminal pane on ${l.remote ? name : "this computer"}`);
    const chips = l.loading || l.error || l.noLogin ? [] : [
      chip(`mp-set-ed-${m.name}-auto`, l.default === "neovim" ? "Automatic (Neovim)" : "Automatic", key === "auto", pick("auto"), AUTO_TIP),
      ...(l.editors ?? []).map((e) => comingSoon(e.id) ? soon(`mp-set-ed-${m.name}-${e.id}`, e.name) : chip(`mp-set-ed-${m.name}-${e.id}`, e.name, key === e.id, pick(e.id), tipFor(e))),
      // A pick that is no longer installed stays visible, so the owner sees why the tab says so.
      ...(key !== "auto" && key !== "custom" && !(l.editors ?? []).some((e) => e.id === key) ? [chip(`mp-set-ed-${m.name}-gone`, `${key} (not found)`, true, () => {}, "Chosen, but not found any more")] : []),
      chip(`mp-set-ed-${m.name}-custom`, key === "custom" ? `Custom: ${l.choice.command}` : "Custom…", key === "custom",
        () => modOf("form", () => import("./form.js")).then((f) => f.openForm("editor-custom", { machine: m.name, command: l.choice?.command ?? "", editorKind: l.choice?.kind ?? "terminal" })),
        "Your own command, run in a terminal pane or as its own app"),
    ];
    return v_flex().id(`mp-set-ed-${m.name}`).px(12).py(8).gap(6).border_t_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(tile(m.name, { kind: "vm", size: 16, radius: 4 }))
        .child(div().text_size(T.text.sm).font_medium().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(l.where ?? ""))
        .child(iconButton(t, `mp-set-ed-${m.name}-again`, "loader", () => loadEditorList(m, true), "Look again")))
      .when(Boolean(l.loading), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child("Looking for editors…")))
      .when(Boolean(l.noLogin), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(`No SSH login is known for ${name}, so its editors cannot be looked up.`)))
      .when(Boolean(l.error), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(`Could not look for editors: ${l.error}`)))
      .when(!l.loading && Boolean(l.editors), (el) => el.child(h_flex().flex_wrap().gap(6).children(chips)))
      .when(Boolean(l.error === undefined && l.editors && !l.loading && l.remote && l.editors.every((e) => e.here)), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(`No terminal editor was found on ${name}.`)));
  };
  return card(t, "mp-set-editor").child(cardHead(t, "Editor", null, "Which editor each machine's Editor tab opens"))
    .child(div().px(12).pb(8).text_size(T.text.xs).text_color(t.dim).whitespace_normal()
      .child("Terminal editors open in a pane under the machine; app editors open as their own window on this computer."))
    .when(machines.length === 0, (el) => el.child(div().px(12).pb(12).text_size(T.text.xs).text_color(t.dim).child(sharedRead() && (!ws.key || ws.loadedKey === ws.key(view())) ? "No machines yet." : "The machines are not read yet.")))
    .children(machines.map(row));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./editorpick.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("editorpick", SELF_MOD);
