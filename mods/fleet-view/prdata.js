// Data for the pull request list and review screens: read from the fleetctl ledger only.
// The list is `fleetctl pr list --json`; each row carries its verification result from the ledger
// for the Windows and the macOS machine. Kept free of UI imports so a test can load it.

export const SECTOR_LABEL = { windows: "Windows", macos: "macOS" };
export const SECTORS = ["windows", "macos"];

// Row colour: pass is green, fail is red, anything else (not run, nothing recorded) is neutral.
export const VERDICT_TONE = { pass: "ok", fail: "bad", "not-run": "warn", none: "dim" };
export const VERDICT_TEXT = { pass: "passed", fail: "failed", "not-run": "not run", none: "no result" };

/** Normalise `fleetctl pr list --json` into rows the screens can draw; bad input gives no rows. */
export function parsePrList(json) {
  if (!Array.isArray(json)) return [];
  return json.filter((r) => r && typeof r.item === "string" && typeof r.url === "string").map((r) => ({
    item: r.item,
    level: String(r.level ?? "task"),
    title: String(r.title ?? r.item),
    status: String(r.status ?? ""),
    url: r.url,
    branch: String(r.branch ?? ""),
    head: typeof r.head === "string" ? r.head : null,
    approved: r.approved === true,
    verification: Object.fromEntries(SECTORS.map((s) => [s, VERDICT_TEXT[r.verification?.[s]] ? r.verification[s] : "none"])),
  }));
}

/** One line per machine, e.g. "Windows passed · macOS failed". */
export const verificationLine = (row) => SECTORS.map((s) => `${SECTOR_LABEL[s]} ${VERDICT_TEXT[row.verification[s]]}`).join(" · ");

/** Overall state of a row: ready (both pass), failing (any fail), or waiting. */
export function overall(row) {
  const v = SECTORS.map((s) => row.verification[s]);
  if (v.includes("fail")) return "failing";
  return v.every((x) => x === "pass") ? "ready" : "waiting";
}

/** Short reference for a pull request: the number at the end of its URL, else its item id. */
export function prRef(row) {
  const m = String(row.url).match(/\/pull\/(\d+)(?:[/?#].*)?$/);
  return m ? `#${m[1]}` : row.item;
}

/** The arguments for `fleetctl`, and the options for `hp`: a plain list, no shell. */
export const prListArgs = (root) => ({ positional: ["pr", "list"], options: { json: true, ...(root ? { root } : {}) } });

/** The program and arguments that open a link or folder on this machine; platform is process.platform. */
export function openArgv(platform, target) {
  const p = String(platform);
  if (p === "win32" || p === "windows") return ["explorer.exe", [target]];
  if (p === "darwin" || p === "macos") return ["open", [target]];
  return ["xdg-open", [target]];
}
