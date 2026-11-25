// The tasks page's data (tickets 17-19), with no gpui or herdr import so it loads in tests on every platform.
// Everything here is a pure function of what `fleetctl` prints as JSON: `spacedock ls --json` (the registered
// repos) and `task list --json --root <repo>` (each repo's tasks). The page (tasksview.js) only draws it and
// keeps nothing of its own beyond the last answer. When fleetctl cannot be read, the answer is a plain sentence
// that names the cause, never an empty list.

const arr = (x) => (Array.isArray(x) ? x : []);

/** A task's state in the owner's words, from its plan record. */
export function taskState(item) {
  const status = item?.status;
  if (status === "done") return "done";
  if (item?.accepted) return "accepted";
  if (item?.hold?.state === "open") return "waiting on you";
  switch (status) {
    case "backlog":
    case "todo":
      return "waiting";
    case "doing":
      return "working";
    case "blocked":
      return "waiting on you";
    case "review":
      return "ready for you";
    default:
      return String(status ?? "unknown");
  }
}

/** One row for each task of each repo, in the order fleetctl lists them: { key, repo, id, title, state }. */
export function taskRows(repos) {
  const rows = [];
  for (const r of arr(repos))
    for (const t of arr(r.tasks))
      rows.push({ key: `${r.name}:${t.id}`, repo: r.name, id: String(t.id), title: String(t.title ?? ""), state: taskState(t) });
  return rows;
}

const stripBom = (s) => String(s ?? "").replace(/^﻿/, "");

// fleetctl's own message from a failed call: its `{"error":{"message"}}` line, else its stderr without the
// leading `fleetctl <command>:`.
function failureText(r) {
  const lines = `${stripBom(r?.stderr)}\n${stripBom(r?.stdout)}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]);
      if (j && typeof j === "object" && j.error) return String(j.error.message ?? j.error.kind ?? j.error);
    } catch {}
  }
  const plain = stripBom(r?.stderr).split(/\r?\n/).map((l) => l.replace(/^fleetctl(?:\s+[a-z0-9-]+)*:\s*/i, "").trim()).filter(Boolean).join(" ");
  return plain || `it stopped with exit code ${r?.code ?? "unknown"}`;
}
const isTimeout = (reason) => /took longer than|timed out|time ?limit|timeout/i.test(reason);

/**
 * Runs one fleetctl read and parses its JSON list: { ok: true, json } or { ok: false, message }, the message a
 * plain sentence that names the cause. `run(args)` resolves to { code, stdout, stderr } and rejects when
 * fleetctl cannot be started; `bin` is the fleetctl the page runs, named in the message.
 */
export async function readJson(run, args, { bin = "fleetctl" } = {}) {
  const command = `fleetctl ${args.filter((a) => !String(a).startsWith("--")).slice(0, 2).join(" ")}`;
  let r;
  try {
    r = await run(args);
  } catch (e) {
    const reason = String(e?.message ?? e).trim() || "it could not be started";
    if (isTimeout(reason)) return { ok: false, message: `fleetctl did not answer in time (${bin}): ${reason}. The page tries again in a few seconds.` };
    return { ok: false, message: `Cannot find fleetctl (${bin}): ${reason}. Put fleetctl back on your PATH, or run fleetctl install ui again; the page tries again every few seconds.` };
  }
  if (r?.code !== 0) return { ok: false, message: `${command} failed: ${failureText(r)}` };
  let json;
  try {
    json = JSON.parse(stripBom(r.stdout));
  } catch {
    json = undefined;
  }
  if (!Array.isArray(json)) return { ok: false, message: `${command} gave an answer the page cannot read` };
  return { ok: true, json };
}

/**
 * Reads everything the page shows. Resolves to { error, repos: [{ name, path, tasks?, error? }] }: `error` is a
 * plain sentence when the registered repos cannot be read, and then there are no repos to show.
 */
export async function loadPage(run, { bin = "fleetctl" } = {}) {
  const docks = await readJson(run, ["spacedock", "ls", "--json"], { bin });
  if (!docks.ok) return { error: docks.message, repos: [] };
  const repos = [];
  for (const d of docks.json) {
    const name = String(d?.name ?? d?.path ?? "");
    const t = await readJson(run, ["task", "list", "--json", "--root", String(d?.path ?? "")], { bin });
    repos.push(t.ok ? { name, path: d.path, tasks: t.json } : { name, path: d.path, error: t.message });
  }
  return { error: null, repos };
}
