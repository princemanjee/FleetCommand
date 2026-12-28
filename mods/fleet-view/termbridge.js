// Finding the terminal bridge for a live terminal, two ways (task P22.SS2.SH1.T3; the owner, 20 Dec, D1: "BOTH
// ... if teh default mechanism fails there is a back up plan for degraded systems. Bertter to limp along while
// fixes are built than to fall over entirely").
//
// 1. The herdr API (the default). A detached bridge (`fleetctl term serve --detach`) publishes its port, token,
//    pid and state on its terminal as the herdr label `fleet.bridge` (`fleet.bridge.look` when look-only), and
//    `terminals()` hands that label to FleetView with no program started. When no live bridge is labelled, the
//    bridge is started (herdr's `exec()` on the terminal's machine, or FleetView's own fleetctl route here) and
//    the address is read back from the label, never from what the start printed.
// 2. The hc fallback: `hc exec [--on <machine>] fleetctl term serve <terminal> --detach --json` starts the bridge
//    (or reuses the one running) and its printed record gives the address.
// A terminal on another machine has its bridge there; FleetView reaches it through a detached local ssh forward
// (`fleetctl term serve --on <machine> --remote-port <port> --token <token> --detach`), run the same way as its path.
// Whichever path connected is shown on the live terminal, so the owner sees when the default has failed.
import { terminals, exec, hc, shared, setShared } from "herdr";
import { WebSocket } from "websocket";
import { fleetctlBin, fleetctlArgv, coreExecArgs, execFleetctl } from "./lib.js";

export const PATH_API = "api";
export const PATH_HC = "hc";
export const PATH_READ = "read";
// The shared key that turns the herdr API path off (palette "term-api:off" / "term-api:on"), to try the fallback.
export const API_OFF_KEY = "fv.termApiOff";
export const LABEL = "fleet.bridge";
export const labelKey = (lookOnly) => (lookOnly ? `${LABEL}.look` : LABEL);
const LABEL_WAIT_MS = 4000;
const START_TIMEOUT_MS = 30000;

export function pathText(path) {
  if (path === PATH_API) return "live via herdr API";
  if (path === PATH_HC) return "live via hc fallback";
  if (path === PATH_READ) return "no bridge: hc read every second";
  return "connecting…";
}

export const apiOff = () => { try { return Boolean(shared(API_OFF_KEY)); } catch { return false; } };
export function setApiOff(off) { try { setShared(API_OFF_KEY, off ? true : null); } catch {} }

// `pc/t7` -> { machine: "pc", local: "t7" }; `t7` -> { machine: null, local: "t7" }.
export function splitAddr(addr) {
  const s = String(addr ?? "");
  const i = s.indexOf("/");
  return i < 0 ? { machine: null, local: s } : { machine: s.slice(0, i), local: s.slice(i + 1) };
}

// The bridge a terminal's label names: { port, token, pid, state } when it is live and whole, else null.
export function labelBridge(info, lookOnly) {
  const raw = info?.labels?.[labelKey(lookOnly)];
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const b = JSON.parse(raw);
    if (b?.state !== "live" || !Number.isInteger(b?.port) || typeof b?.token !== "string" || b.token === "") return null;
    return { port: b.port, token: b.token, pid: b.pid ?? null, state: b.state };
  } catch { return null; }
}

export function bridgeUrl(port, token, offset) {
  const q = `token=${encodeURIComponent(token)}${Number.isInteger(offset) && offset > 0 ? `&offset=${offset}` : ""}`;
  return `ws://127.0.0.1:${port}/?${q}`;
}

// The JSON record a `--detach` run prints (its last JSON line), or throws with what it said instead.
export function parseRecord(r, what) {
  const lines = String(r?.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("{"));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]);
      if (Number.isInteger(j?.port) && typeof j?.token === "string") return j;
    } catch {}
  }
  const why = (r?.stderr || r?.stdout || `exited ${r?.code}`).trim().split("\n").pop();
  throw new Error(`${what}: ${why}`);
}

// Task P10.SS1.SH1.T213: from the PC, every Mac terminal stayed look-only. The Mac's herdr-core is started by the
// system (launchd), so its PATH is /usr/bin:/bin:/usr/sbin:/sbin and the bare name "fleetctl" cannot start there
// ("cannot start fleetctl: No such file or directory"); no bridge started, and the view fell back to reading the
// screen. fleetctl's own calls to a Sector look for it where an install puts it (src/fleets.ts
// FLEETCTL_INSTALL_PATHS, kept equal to this list by test/fleet-view-t213-terminal-typing.test.ts); so does this.
export const FLEETCTL_INSTALL_PATHS = ['"$HOME/.local/bin/fleetctl"', "/opt/homebrew/bin/fleetctl", "/usr/local/bin/fleetctl"];
export const FIND_FLEETCTL_LINE = `for p in ${FLEETCTL_INSTALL_PATHS.join(" ")}; do if [ -x "$p" ]; then printf '%s' "$p"; exit 0; fi; done; exit 1`;
// Whether a run failed because the program could not be started (herdr's exec throws it; hc prints it as JSON).
export const cannotStart = (x) => /cannot start fleetctl|spawn_failed/.test(String(x?.message ?? x?.stdout ?? x ?? "") + String(x?.stderr ?? ""));
const firstPath = (r) => { const p = String(r?.stdout ?? "").trim().split(/\r?\n/)[0] ?? ""; return r?.code === 0 && p.startsWith("/") ? p : null; };
// The fleetctl found on each machine, so the lookup runs once per machine.
const FOUND = (globalThis.__fvFleetctlOn ??= new Map());
export function forgetFleetctlPaths() { FOUND.clear(); }

const serveArgs = (local, lookOnly) => ["term", "serve", local, "--detach", "--json", ...(lookOnly ? ["--look-only"] : [])];
const forwardArgs = (machine, b) => ["term", "serve", "--on", machine, "--remote-port", String(b.port), "--token", b.token, "--detach", "--json"];
const listed = (addr, list) => (list ?? []).find((t) => t.address === addr) ?? null;

// The default: the herdr API. deps (tests): { terminals, exec, sleep, now, apiOff }.
export async function findViaApi(addr, lookOnly, deps = {}) {
  const list = deps.terminals ?? terminals;
  const run = deps.exec ?? exec;
  const fleetctl = deps.fleetctl ?? execFleetctl;
  // Mods have no setTimeout: the view passes a sleep built on its cx.timer.
  const sleep = deps.sleep ?? (async () => {});
  const now = deps.now ?? Date.now;
  if ((deps.apiOff ?? apiOff)()) throw new Error("the herdr API path is turned off (palette: term-api:on)");
  const { machine, local } = splitAddr(addr);
  let info = listed(addr, list());
  if (!info) throw new Error(`herdr does not list ${addr}`);
  let b = labelBridge(info, lookOnly);
  if (!b) {
    // Started on the terminal's machine: herdr's exec there ("fleetctl" on that machine's PATH), or here through
    // FleetView's own fleetctl route (on the Mac that goes through herdr-core, which may read ~/Documents).
    const startOn = (bin) => run(bin, serveArgs(local, lookOnly), { on: machine, timeout: START_TIMEOUT_MS });
    let r;
    if (machine) {
      try { r = await startOn(FOUND.get(machine) ?? "fleetctl"); } catch (e) {
        if (!cannotStart(e)) throw e;
        const found = firstPath(await run("sh", ["-c", FIND_FLEETCTL_LINE], { on: machine, timeout: 20000 }).catch(() => null));
        if (!found) throw new Error(`fleetctl is not on ${machine}'s core PATH or in ${FLEETCTL_INSTALL_PATHS.join(", ")}`);
        FOUND.set(machine, found);
        r = await startOn(found);
      }
    } else r = await fleetctl(serveArgs(local, lookOnly), { timeout: START_TIMEOUT_MS });
    if (r.code !== 0) parseRecord(r, "the bridge did not start");
    const until = now() + LABEL_WAIT_MS;
    while (!b && now() < until) {
      await sleep(200);
      info = listed(addr, list());
      b = labelBridge(info, lookOnly);
    }
    if (!b) throw new Error(`herdr did not report the bridge for ${addr} (no ${labelKey(lookOnly)} label)`);
  }
  if (!machine) return { port: b.port, token: b.token, path: PATH_API };
  const f = parseRecord(await fleetctl(forwardArgs(machine, b), { timeout: START_TIMEOUT_MS }), `no forward to ${machine}`);
  return { port: f.port, token: b.token, path: PATH_API };
}

// The fallback: hc running fleetctl term serve. deps (tests): { hc }.
export async function findViaHc(addr, lookOnly, deps = {}) {
  const run = deps.hc ?? hc;
  const { machine, local } = splitAddr(addr);
  const onArgs = (argv) => (machine ? [argv[0], "--on", machine, ...argv.slice(1)] : argv);
  const bin = machine ? FOUND.get(machine) ?? "fleetctl" : fleetctlBin();
  const lead = machine ? serveArgs(local, lookOnly) : fleetctlArgv(serveArgs(local, lookOnly));
  let started = await run(onArgs(coreExecArgs(bin, lead, { timeout: START_TIMEOUT_MS })));
  // Not on that machine's core PATH (a Mac's launchd core): found where an install puts it, as findViaApi does.
  if (machine && started?.code !== 0 && cannotStart(started)) {
    const found = firstPath(await run(onArgs(coreExecArgs("sh", ["-c", FIND_FLEETCTL_LINE], { timeout: 20000 }))));
    if (found) { FOUND.set(machine, found); started = await run(onArgs(coreExecArgs(found, lead, { timeout: START_TIMEOUT_MS }))); }
  }
  const b = parseRecord(started, "hc could not start the bridge");
  if (!machine) return { port: b.port, token: b.token, path: PATH_HC };
  const f = parseRecord(await run(coreExecArgs(fleetctlBin(), fleetctlArgv(forwardArgs(machine, b)), { timeout: START_TIMEOUT_MS })), `no forward to ${machine}`);
  return { port: f.port, token: b.token, path: PATH_HC };
}

let lastLogged = "";
/**
 * A program's own words about a failure go to the log, never into the view (task P30.SS2.SH4.T13). The same words again (a
 * retry every second) are not logged again, and a bridge's token is taken out. Returns the words.
 */
export function logWhy(e) {
  const said = String(e?.message ?? e).replace(/(token(?:=|\s+|":\s*"))[^&\s"]+/gi, "$1…");
  if (said !== lastLogged) { lastLogged = said; console.warn("terminal view:", said); }
  return said;
}

// Connects a viewer: the herdr API first, then the hc fallback. Resolves { ws, port, token, path, failed } where
// `failed` says why the API path did not connect (null when it did); throws when both fail, with both reasons.
// deps (tests): { connect, api, hc } plus what findViaApi / findViaHc take.
export async function connectBridge(addr, lookOnly, deps = {}) {
  const connect = deps.connect ?? ((url) => WebSocket.connect(url));
  const tryPath = async (find) => {
    const b = await find(addr, lookOnly, deps);
    // Another bridge (its token is its own) counts its output from its own start, so the offset is asked per bridge.
    const offset = typeof deps.offset === "function" ? deps.offset(b.token) : deps.offset;
    let ws;
    try { ws = await connect(bridgeUrl(b.port, b.token, offset)); } catch (e) {
      logWhy(e);
      throw new Error("the bridge did not take the connection"); // a view shows this one
    }
    return { ...b, ws };
  };
  let failed = null;
  try { return { ...(await tryPath(deps.api ?? findViaApi)), failed: null }; } catch (e) { failed = String(e?.message ?? e); }
  try { return { ...(await tryPath(deps.hcFind ?? findViaHc)), failed }; } catch (e) {
    throw new Error(`herdr API: ${failed}; hc fallback: ${String(e?.message ?? e)}`);
  }
}

// Bytes from the bridge, kept as the screen: OUTPUT frames add to it, and RIS (ESC c) starts it over. Kept at
// most SCREEN_BYTES, cut after a line break, so a long history never slows the view. Bytes, not text, so a
// character split across two frames is whole again before it is decoded.
export const SCREEN_BYTES = 256 * 1024;
export function applyOutput(screen, chunk, max = SCREEN_BYTES) {
  let all = concatBytes(screen ?? new Uint8Array(0), chunk ?? new Uint8Array(0));
  for (let i = all.length - 2; i >= 0; i--) {
    if (all[i] === 0x1b && all[i + 1] === 0x63) { all = all.slice(i + 2); break; }
  }
  if (all.length > max) {
    let cut = all.length - max;
    while (cut < all.length && all[cut - 1] !== 0x0a) cut++;
    all = all.slice(cut);
  }
  return all;
}
// UTF-8 by hand: herdr-app gives mods no global Buffer or TextDecoder (test/fleet-view.test.ts keeps it so).
// A sequence that is broken or cut short becomes U+FFFD.
export function utf8(bytes) {
  let out = "";
  const n = bytes.length;
  for (let i = 0; i < n; ) {
    const b = bytes[i];
    let cp = 0xfffd;
    let len = 1;
    if (b < 0x80) cp = b;
    else if (b >= 0xc2 && b < 0xe0) len = 2;
    else if (b >= 0xe0 && b < 0xf0) len = 3;
    else if (b >= 0xf0 && b < 0xf5) len = 4;
    if (len > 1) {
      let ok = i + len <= n;
      let v = len === 2 ? b & 0x1f : len === 3 ? b & 0x0f : b & 0x07;
      for (let k = 1; ok && k < len; k++) {
        const c = bytes[i + k];
        if ((c & 0xc0) !== 0x80) ok = false;
        else v = (v << 6) | (c & 0x3f);
      }
      if (ok && v >= [0, 0, 0x80, 0x800, 0x10000][len] && v <= 0x10ffff && !(v >= 0xd800 && v <= 0xdfff)) cp = v;
      else len = 1;
    }
    out += String.fromCodePoint(cp);
    i += len;
  }
  return out;
}
// A socket message as bytes. herdr-app on the Mac hands binary messages over as a Uint8Array; other builds may
// give an ArrayBuffer, another typed array or a plain array of numbers, so each is taken. null: no bytes in it.
export function asBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data) || (data && typeof data === "object" && Number.isInteger(data.length))) {
    try { return Uint8Array.from(data); } catch { return null; }
  }
  if (typeof data !== "string") return null;
  const out = [];
  for (const ch of data) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return new Uint8Array(out);
}

// Frames off the wire: kind byte, 4-byte big-endian length, data. Returns { frames, rest }.
export function takeFrames(buf) {
  const frames = [];
  let b = buf;
  while (b.length >= 5) {
    const len = ((b[1] << 24) >>> 0) + (b[2] << 16) + (b[3] << 8) + b[4];
    if (b.length < 5 + len) break;
    frames.push({ kind: b[0], data: b.slice(5, 5 + len) });
    b = b.slice(5 + len);
  }
  return { frames, rest: b };
}

export function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./termbridge.js";
import { registerMod } from "./modreg.js";
registerMod("termbridge", SELF_MOD);
