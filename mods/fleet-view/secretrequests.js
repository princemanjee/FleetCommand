// Secret requests (task P18.SS5.SH1.T1): a Commander in a Berth ran `fleetctl secret request <name>`. The card on the
// Tokens & Access page lists each open request; the owner picks a stored secret or enters a value, and fleetctl writes
// it to the Berth's ignored .env (`fleetctl secret answer`). The value goes through a file of the app's own (read and
// deleted by fleetctl), never a command line, a message, a report or the ledger.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, writeTextFile, setShared } from "herdr";
import * as fs from "./safefs.js";
import { T } from "./tokens.js";
import { cardHead as cardHeader } from "./ide.js";
import { hp, button, card, toast, demo } from "./lib.js";
import { openForm } from "./form.js";

export const MAX_STORED_BUTTONS = 6;

// Open requests, oldest first. A failure or an old fleetctl answers none, so the page never breaks on it.
export async function loadSecretRequests() {
  if (demo()) return [];
  try {
    const r = await hp(["secret", "requests"], { json: true });
    const list = r?.ok && Array.isArray(r.json) ? r.json : [];
    return list.filter((x) => x && x.state === "open");
  } catch { return []; }
}

const changed = () => setShared("mp.secretsAt", Date.now());

// Answer with a secret already in the store. Nothing of the value passes through the app.
export async function answerWithStored(req, name) {
  const r = await hp(["secret", "answer", req.id], { use: name }, 60000);
  if (r.ok) { toast(`${req.name} sent to ${req.task}`, `${req.env} is now in that Berth's .env`, "success"); changed(); }
  else toast(`Could not answer ${req.name}`, r.err, "error");
  return r;
}

// Answer with a value typed in the form. fleetctl reads the file and deletes it; it is deleted here too, whatever happens.
export async function answerWithValue(req, value, io = {}) {
  const write = io.write ?? ((file, text) => writeTextFile(file, text, null));
  const unlink = io.unlink ?? (async (file) => { await fs.unlink(file).catch(() => {}); });
  const file = `${(io.home ?? appHome)()}/secret-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
  try { await write(file, value); } catch (e) { return { ok: false, err: `Could not hand the value to fleetctl: ${e?.message ?? e}` }; }
  let r;
  try { r = await (io.run ?? ((f) => hp(["secret", "answer", req.id], { "value-file": f }, 60000)))(file); }
  catch (e) { r = { ok: false, err: String(e?.message ?? e) }; }
  finally { await Promise.resolve().then(() => unlink(file)).catch(() => {}); }
  if (r.ok) { toast(`${req.name} sent to ${req.task}`, `${req.env} is now in that Berth's .env`, "success"); changed(); }
  return r;
}

// The card; null when nothing is asked for.
export function requestsCard(ws, t) {
  const reqs = ws.requests ?? [];
  if (!reqs.length) return null;
  const stored = (ws.secrets ?? []).map((s) => s.name).sort((a, b) => a.localeCompare(b)).slice(0, MAX_STORED_BUTTONS);
  return card(t, "mp-sreq").child(cardHeader(t, `Secret requests · ${reqs.length}`))
    .child(v_flex().px(12).pb(12).gap(12)
      .children(reqs.map((r) => v_flex().id(`mp-sreq-${r.id}`).gap(6)
        .child(div().text_size(T.text.sm).font_medium().text_color(t.foreground).child(`${r.task} asks for ${r.name}`))
        .child(div().text_size(T.text.xs).text_color(t.muted).child(`Written to ${r.env} in that Berth's .env, which git ignores. The value never goes in a message, report or the ledger.`))
        .child(h_flex().gap(6).flex_wrap()
          .children(stored.map((n) => button(t, `mp-sreq-${r.id}-use-${n}`, `Use ${n}`, () => { answerWithStored(r, n); }, { small: true })))
          .child(button(t, `mp-sreq-${r.id}-enter`, "Enter a value…", () => openForm("secret-answer", { request: r }), { small: true, primary: true }))))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./secretrequests.js";
import { registerMod } from "./modreg.js";
registerMod("secretrequests", SELF_MOD);
