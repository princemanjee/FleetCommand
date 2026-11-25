// The tasks page's data (tickets 17-19), with no gpui or herdr import so it loads in tests on every platform.
// Everything here is a pure function of what `fleetctl` prints as JSON: `spacedock ls --json` (the registered
// repos) and `task list --json --root <repo>` (each repo's tasks). The page (tasksview.js) only draws it and
// keeps nothing of its own beyond the last answer.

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

/**
 * Runs one fleetctl read and parses its JSON: { ok: true, json } or { ok: false, message }.
 * `run(args)` resolves to { code, stdout, stderr } and may throw when fleetctl cannot be started.
 */
export async function readJson(run, args) {
  let r;
  try {
    r = await run(args);
  } catch (e) {
    return { ok: false, message: String(e?.message ?? e) };
  }
  if (r?.code !== 0) return { ok: false, message: String(r?.stderr ?? "").trim() || `exit code ${r?.code}` };
  try {
    return { ok: true, json: JSON.parse(String(r.stdout ?? "").replace(/^﻿/, "")) };
  } catch {
    return { ok: false, message: "the answer is not JSON" };
  }
}

/**
 * Reads everything the page shows. Resolves to { error, repos: [{ name, path, tasks?, error? }] }.
 */
export async function loadPage(run) {
  const docks = await readJson(run, ["spacedock", "ls", "--json"]);
  if (!docks.ok) return { error: docks.message, repos: [] };
  const repos = [];
  for (const d of arr(docks.json)) {
    const name = String(d?.name ?? d?.path ?? "");
    const t = await readJson(run, ["task", "list", "--json", "--root", String(d?.path ?? "")]);
    repos.push(t.ok ? { name, path: d.path, tasks: arr(t.json) } : { name, path: d.path, error: t.message });
  }
  return { error: null, repos };
}
