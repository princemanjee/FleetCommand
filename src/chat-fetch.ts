// A file a chat line names, brought here from the machine it lies on (task P31.SS1.SH1.T36): the way back of
// `chat attach` (chat-files.ts).
//
// `fleetctl chat fetch <path>` puts the file in a folder of its own in this machine's temporary folder. The other
// machine's fleetctl answers `chat give --hex <path>` with the file's size and sha256, then with its bytes part by
// part, over the same road as every `--fleet` command. The path crosses as hexadecimal, so no shell or launcher on
// either machine can read anything in it as a command. Nothing here opens a file: FleetView does (attachments.js).
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CARRY_CHUNK,
  CHAT_FILE_MAX,
  ChatFileError,
  fmtSize,
  safeName,
} from "./chat-files.ts";
import { type FleetsOptions, runInFleet, undoMsysPaths } from "./fleets.ts";
import { listSectors, withClient } from "./sector.ts";
import { membersHere } from "./sector-members.ts";

export const FETCH_USAGE =
  "Usage: fleetctl chat fetch <path> | --hex <path in hexadecimal> [--from <machine>] [--json]";
export const GIVE_USAGE =
  "Usage: fleetctl chat give --hex <path in hexadecimal> [--part <n>]";

export const toHex = (path: string) =>
  Buffer.from(path, "utf8").toString("hex");
function fromHex(hex: string): string {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex))
    throw new ChatFileError("--hex needs a path in hexadecimal");
  return Buffer.from(hex, "hex").toString("utf8");
}
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Why a machine does not give a file. `shape`: no path of that machine looks like this one. */
type GiveError = "shape" | "gone" | "folder" | "big" | "refused";
export type GiveAnswer =
  | { size: number; sha256: string; parts: number }
  | { part: number; data: string }
  | { error: GiveError; size?: number };

const isNetworkPath = (path: string) => /^[\\/]{2}/.test(path);

/** The file at `path` as this machine names it; null when no full path here has that shape. */
function pathHere(path: string, platform: NodeJS.Platform): string | null {
  // A network path would make this machine sign in to whatever computer the message names.
  if (isNetworkPath(path)) return null;
  if (/^~[\\/]/.test(path)) return join(homedir(), path.slice(2));
  const windows = /^[A-Za-z]:[\\/]/.test(path);
  return windows === (platform === "win32") && (windows || path.startsWith("/"))
    ? path
    : null;
}

/** What this machine answers about a file another one wants: its size and sha256, or (with `part`) those bytes. */
export function giveFile(
  path: string,
  o: { part?: number; platform?: NodeJS.Platform } = {},
): GiveAnswer {
  const platform = o.platform ?? process.platform;
  const file = pathHere(path, platform);
  if (file === null) return { error: "shape" };
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(file);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "EACCES" || code === "EPERM") return { error: "refused" };
    // A home folder of the other kind of system: the file was never on this machine.
    const other =
      platform === "darwin" ? "/home/" : platform === "linux" ? "/Users/" : "";
    return { error: other && file.startsWith(other) ? "shape" : "gone" };
  }
  if (st.isDirectory()) return { error: "folder" };
  if (!st.isFile()) return { error: "refused" }; // a device or a pipe has no end
  if (st.size > CHAT_FILE_MAX) return { error: "big", size: st.size };
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    return { error: "refused" };
  }
  if (o.part !== undefined)
    return {
      part: o.part,
      data: bytes
        .subarray((o.part - 1) * CARRY_CHUNK, o.part * CARRY_CHUNK)
        .toString("base64"),
    };
  return {
    size: bytes.length,
    sha256: sha256(bytes),
    parts: Math.ceil(bytes.length / CARRY_CHUNK),
  };
}

/** The name a fetched file gets: its own, with every character a shell or Explorer could act on made `_`. */
export function fetchedName(path: string): string {
  const base =
    String(path)
      .split(/[\\/]/)
      .filter((x) => x !== "")
      .at(-1) ?? "";
  const ext = /\.[A-Za-z0-9]{1,12}$/.exec(base)?.[0] ?? "";
  const stem = base.slice(0, base.length - ext.length).slice(0, 90);
  const name = safeName(`${stem}${ext}`).replace(
    /[^\p{L}\p{N} ._()+@=-]/gu,
    "_",
  );
  // Windows takes these for devices, whatever follows the dot.
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name;
}

/** This user's folder for fetched files. On a shared temporary folder another user could have made it first. */
function fetchRoot(temp: string): string {
  const uid = process.getuid?.();
  const root = join(temp, `fleet-files${uid === undefined ? "" : `-${uid}`}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const st = lstatSync(root);
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid))
    throw new ChatFileError(`${root} is not a folder of this user`);
  return root;
}

export interface FetchedFile {
  name: string;
  path: string;
  size: number;
  /** Not worked out for a folder or a big file of this machine. */
  sha256?: string;
  /** The machine it lies on; null: this one, and `path` is the file itself. */
  from: string | null;
  /** False: the copy of an earlier fetch was still the same file. */
  fetched: boolean;
}

/** `temp`: this machine's temporary folder (tests give their own). */
export type FetchOptions = FleetsOptions & { temp?: string };

/** `off`: its fleetctl did not answer. `old`: it does not know `chat give`. */
type Asked = { on: string; answer?: GiveAnswer; old?: boolean };
const errorOf = (a: Asked) =>
  a.answer !== undefined && "error" in a.answer ? a.answer : null;

async function askGive(
  on: string,
  words: string[],
  o: FetchOptions,
): Promise<Asked> {
  const said: string[] = [];
  const out: Buffer[] = [];
  const code = await runInFleet(on, ["chat", "give", ...words], {
    ...o,
    commandTimeout: 60,
    out: () => {},
    err: (l) => said.push(l),
    writeOut: (b: Uint8Array) => {
      out.push(Buffer.from(b));
    },
    writeErr: (b: Uint8Array) => {
      said.push(Buffer.from(b).toString("utf8"));
    },
  });
  if (code === 0)
    try {
      return { on, answer: JSON.parse(Buffer.concat(out).toString("utf8")) };
    } catch {
      // no answer that can be used
    }
  // A fleetctl from before this command prints how `chat` is used.
  return { on, old: said.join("\n").includes("Usage: fleetctl chat") };
}

/** The other machines of the fleet, for a path whose machine is not known; `off`: those that cannot be asked. */
async function otherMachines(
  o: FetchOptions,
): Promise<{ on: string[]; off: string[] }> {
  const on = new Set<string>();
  const off = new Set<string>();
  const said: string[] = [];
  const code = await withClient(
    { ...o, err: (l) => said.push(l) },
    false,
    async (client) => {
      const { machines } = await listSectors(client);
      for (const m of machines)
        if (m.state === "connected") on.add(m.name);
        // A test container that is stopped is no machine a file of the chat would lie on.
        else if (!/(127\.0\.0\.1|localhost)(:|$)/.test(m.target ?? ""))
          off.add(m.name);
      const rows = await membersHere(client, machines, o.fleetHome).then(
        (r) => r?.rows ?? [],
        () => [],
      );
      for (const r of rows) {
        if (r.how === "through") on.add(r.name);
        if (r.how === "this_machine") {
          on.delete(r.name);
          off.delete(r.name);
        }
      }
      return 0;
    },
  );
  if (code !== 0)
    throw new ChatFileError(
      `the fleet's machines could not be asked: ${said.join(" ")}`,
    );
  return { on: [...on], off: [...off].filter((m) => !on.has(m)) };
}

/** Why no machine gave the file, naming each one that was asked. */
function notGiven(name: string, asked: Asked[], off: string[] = []): string {
  for (const a of asked) {
    const e = errorOf(a);
    if (e?.error === "big")
      return `${name} on ${a.on} is ${fmtSize(e.size ?? 0)}; the chat fetches files up to ${fmtSize(CHAT_FILE_MAX)}.`;
    if (e?.error === "folder")
      return `${name} on ${a.on} is a folder, not a file.`;
    if (e?.error === "refused") return `${a.on} may not read ${name}.`;
  }
  const names = (l: Asked[]) => l.map((a) => a.on);
  const gone = names(asked.filter((a) => errorOf(a)?.error === "gone"));
  const old = names(asked.filter((a) => a.old));
  const away = [...names(asked.filter((a) => !a.answer && !a.old)), ...off];
  const lines = [
    gone.length > 0 ? `${name} is gone: it is not on ${gone.join(", ")}.` : "",
    away.length > 0
      ? `${away.join(", ")} ${away.length === 1 ? "is" : "are"} off or cannot be reached, so ${name} could not be fetched from there.`
      : "",
    old.length > 0
      ? `FleetCommand on ${old.join(", ")} is older and cannot send files back yet: upgrade it.`
      : "",
  ].filter((l) => l !== "");
  return lines.length > 0
    ? lines.join(" ")
    : `${name} was not found: no other machine of the fleet has a path like this.`;
}

/**
 * Brings the file at `path` here from the machine it lies on. `from`: the machine the chat line came from, asked
 * alone. When it is not known, is this one, or has no such paths, every other machine is asked and the first that
 * has the file gives it. The same unchanged file is not carried again.
 */
export async function fetchFile(
  path: string,
  o: FetchOptions & { from?: string },
): Promise<FetchedFile> {
  if (isNetworkPath(path))
    throw new ChatFileError("a network path is not opened from the chat");
  const name = fetchedName(path);
  // On this machine nothing is carried, so a folder or a file of any size is only named.
  const here = giveFile(path);
  const local = { name, from: null, fetched: false };
  if ("sha256" in here)
    return {
      ...local,
      path: pathHere(path, process.platform) as string,
      size: here.size,
      sha256: here.sha256,
    };
  if ("error" in here && (here.error === "folder" || here.error === "big"))
    return {
      ...local,
      path: pathHere(path, process.platform) as string,
      size: here.size ?? 0,
    };
  if ("error" in here && here.error === "refused")
    throw new ChatFileError(`this computer may not read ${name}.`);
  const words = ["--hex", toHex(path)];
  const known = o.from !== undefined && o.from !== "local" ? o.from : null;
  let asked = known === null ? [] : [await askGive(known, words, o)];
  let off: string[] = [];
  if (asked.every((a) => errorOf(a)?.error === "shape")) {
    const others = await otherMachines(o);
    off = others.off;
    asked = await Promise.all(
      others.on.filter((m) => m !== known).map((m) => askGive(m, words, o)),
    );
  }
  for (const { on, answer } of asked)
    if (answer !== undefined && "sha256" in answer)
      return carryHere(path, name, on, answer, o);
  throw new ChatFileError(notGiven(name, asked, off));
}

async function carryHere(
  path: string,
  name: string,
  from: string,
  is: { size: number; sha256: string; parts: number },
  o: FetchOptions,
): Promise<FetchedFile> {
  // One folder for each file as it is now: a changed one goes beside the copy a viewer may still hold open.
  const id = sha256(Buffer.from(`${from}\0${path}\0${is.sha256}`));
  const dir = join(fetchRoot(o.temp ?? tmpdir()), id.slice(0, 16));
  const to = join(dir, name);
  const file = { name, path: to, size: is.size, sha256: is.sha256, from };
  if (existsSync(to) && sha256(readFileSync(to)) === is.sha256)
    return { ...file, fetched: false };
  const got: Buffer[] = [];
  for (let k = 1; k <= is.parts; k++) {
    const words = ["--hex", toHex(path), "--part", String(k)];
    const a = await askGive(from, words, o);
    if (a.answer === undefined || !("data" in a.answer))
      throw new ChatFileError(notGiven(name, [a]));
    got.push(Buffer.from(a.answer.data, "base64"));
  }
  const bytes = Buffer.concat(got);
  if (sha256(bytes) !== is.sha256)
    throw new ChatFileError(
      `${name} changed on ${from} while it was fetched; click it again.`,
    );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Swapped in whole: a second click never opens half a file.
  const part = join(dir, `.${randomBytes(4).toString("hex")}.part`);
  writeFileSync(part, bytes, { mode: 0o600 });
  renameSync(part, to);
  return { ...file, fetched: true };
}

function give(args: string[], platform?: NodeJS.Platform): GiveAnswer {
  const [flag, hex, partFlag, part, ...more] = args;
  if (flag !== "--hex" || hex === undefined || more.length > 0)
    throw new ChatFileError(GIVE_USAGE);
  if (partFlag === undefined) return giveFile(fromHex(hex), { platform });
  if (partFlag !== "--part" || !/^[1-9]\d{0,3}$/.test(part ?? ""))
    throw new ChatFileError(GIVE_USAGE);
  return giveFile(fromHex(hex), { platform, part: Number(part) });
}

/** `fleetctl chat fetch|give`; returns the exit code. `platform` is what `give` takes this machine for. */
export async function runChatFetch(
  args: string[],
  o: FetchOptions & { platform?: NodeJS.Platform },
): Promise<number> {
  try {
    if (args[0] === "give") {
      o.out(JSON.stringify(give(args.slice(1), o.platform)));
      return 0;
    }
    let path: string | undefined;
    let from: string | undefined;
    let json = false;
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--json") json = true;
      else if (a === "--hex") path = fromHex(rest[++i] ?? "");
      else if (a === "--from" && rest[i + 1]) from = rest[++i];
      else if (path === undefined && !a.startsWith("--"))
        path = undoMsysPaths([a], o.env ?? process.env)[0];
      else throw new ChatFileError(FETCH_USAGE);
    }
    if (!path) throw new ChatFileError(FETCH_USAGE);
    const f = await fetchFile(path, { ...o, from });
    const how =
      f.from === null
        ? "is on this machine"
        : f.fetched
          ? `fetched from ${f.from}`
          : `is unchanged on ${f.from}, not fetched again`;
    o.out(
      json
        ? JSON.stringify(f)
        : `${f.name} (${fmtSize(f.size)}) ${how}: ${f.path}`,
    );
    return 0;
  } catch (e) {
    if (!(e instanceof ChatFileError)) throw e;
    o.err(`fleetctl chat: ${e.message}`);
    return 1;
  }
}
