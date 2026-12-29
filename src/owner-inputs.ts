// Every owner input kept three times (task P10.SS1.SH1.T234). The owner, 21 Dec 2026 08:54: "FROM NOW ON EVERY MESSAGE
// I SEND GETS TREATED LIKE GOLD AND HAS A BACK UP, A REDUNDANCY TO THE BACK UP, AND A CONTINGENCY TO THE REDUNDANCY".
//
// 1. The backup: FleetView writes each input to an append-only file of its own, `<herdr home>/mods/fleet-view/.gen/
//    owner-inputs/<day>[-<part>].jsonl`, before anything else runs (mods/fleet-view/ownerinputs.js). The same file
//    takes a receipt line once the input reached its reader.
// 2. The redundancy: `fleetctl owner-inputs keep` writes each input of the backup into the ledger of the plan home's
//    spacedock (`owner.input` records), read back.
// 3. The contingency: the same call copies each input to a second machine's fleet home (`<fleet home>/owner-inputs/
//    copies.jsonl`, through `fleetctl --fleet <machine> owner-inputs receive`), read back there.
//
// An input is known by its id alone, never by its words: the same words sent twice are two inputs, kept twice.
// Nothing here ever removes or shortens a line.
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { appendFile } from "node:fs/promises";
import { hostname } from "node:os";
import {
  type FleetSettings,
  getFleetHome,
  readFleetSettings,
  readSpacedockRegistry,
} from "./fleet-home.ts";
import { herdrHomeDir } from "./install.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { fromProofWindow, temporaryFolder } from "./proof-source.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const OWNER_INPUT_KIND = "owner.input";
/** The backup's folder under the Herdr app home (mods write only under their own `.gen`). */
export const BACKUP_PARTS = [
  "mods",
  "fleet-view",
  ".gen",
  "owner-inputs",
] as const;
/** The second machine's copy, under its fleet home. */
export const COPY_DIR = "owner-inputs";
export const COPY_FILE = "copies.jsonl";
/** Each input's first write, beside the copies, before anything else can fail (task P30.SS1.SH1.T24). */
export const FIRST_FILE = "first.jsonl";
/** The receipt that says a person typed an input that was kept with `certain: false` (src/typed-lines.ts). */
export const TYPED_STEP = "typed";
/** A folder standing in for the second machine (tests and try-its in a throwaway home). */
export const COPY_DIR_ENV = "FLEET_OWNER_INPUTS_COPY_DIR";

/** One input as the window wrote it. `id` is unique per press of send. */
export interface OwnerInput {
  v?: number;
  id: string;
  at: string;
  kind: string;
  text: string;
  [k: string]: unknown;
}
/** A later line about an input: `delivered` once its reader has it. */
export interface Receipt {
  v?: number;
  receipt: string;
  step: string;
  at: string;
  [k: string]: unknown;
}

const isInput = (x: unknown): x is OwnerInput =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as OwnerInput).id === "string" &&
  typeof (x as OwnerInput).text === "string" &&
  typeof (x as OwnerInput).at === "string";
const isReceipt = (x: unknown): x is Receipt =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as Receipt).receipt === "string";

/** The inputs and receipts of one backup file's text; a torn line (a write cut short) costs only that line. */
export function parseBackup(text: string): {
  inputs: OwnerInput[];
  receipts: Receipt[];
} {
  const inputs: OwnerInput[] = [];
  const receipts: Receipt[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    if (isReceipt(v)) receipts.push(v);
    else if (isInput(v)) inputs.push(v);
  }
  return { inputs, receipts };
}

/** The window's backup folder on this machine. */
export function backupDir(
  o: {
    env?: Record<string, string | undefined>;
    platform?: Platform;
    home?: string;
  } = {},
): string {
  const p = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
  return joinPath(p, herdrHomeDir({ ...p, env: o.env }), ...BACKUP_PARTS);
}

/** A part file's place: by day, then part ("2026-12-21.jsonl" before "2026-12-21-2.jsonl"), as the window names them. */
export function partKey(name: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.jsonl$/.exec(name);
  return m === null
    ? name
    : `${m[1]}#${String(Number(m[2] ?? 1)).padStart(6, "0")}`;
}

/**
 * Every input and receipt in the backup folder, oldest file first. A folder that is missing or cannot be read holds
 * none: what the first-write file holds must still be kept and sent when the backup is what broke.
 */
export function readBackup(dir: string): {
  inputs: OwnerInput[];
  receipts: Receipt[];
} {
  const all = { inputs: [] as OwnerInput[], receipts: [] as Receipt[] };
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return all;
  }
  for (const f of names
    .filter((n) => n.endsWith(".jsonl"))
    .sort((a, b) => partKey(a).localeCompare(partKey(b)))) {
    let text = "";
    try {
      text = readFileSync(
        joinPath({ platform: process.platform as Platform }, dir, f),
        "utf8",
      );
    } catch {
      continue;
    }
    const r = parseBackup(text);
    all.inputs.push(...r.inputs);
    all.receipts.push(...r.receipts);
  }
  return all;
}

/** The inputs and receipts of the first-write file; none when there is no file. */
export function readFirst(dir: string): ReturnType<typeof parseBackup> {
  const file = joinPath(
    { platform: process.platform as Platform },
    dir,
    FIRST_FILE,
  );
  if (!existsSync(file)) return { inputs: [], receipts: [] };
  return parseBackup(readFileSync(file, "utf8"));
}

/**
 * Appends one input or receipt line to the first-write file and waits for the disk. It reads only the file's last
 * byte: a torn line (a write cut short) must not swallow this one. Returns the input's id.
 */
export function writeFirst(dir: string, v: unknown): string {
  if (!isReceipt(v) && !isInput(v))
    throw new Error("first takes one input or receipt as JSON");
  refuseRealWrite(dir, "the owner's real inputs");
  mkdirSync(dir, { recursive: true });
  const file = joinPath(
    { platform: process.platform as Platform },
    dir,
    FIRST_FILE,
  );
  const fd = openSync(file, "a+");
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    if (size > 0) readSync(fd, last, 0, 1, size - 1);
    const lead = size > 0 && last[0] !== 10 ? "\n" : "";
    writeFileSync(fd, `${lead}${JSON.stringify(v)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return isReceipt(v) ? v.receipt : v.id;
}

/** The backup's inputs, then those only the first-write file holds (the backup step failed for them). */
function keptInputs(dir: string, firstDir: string | undefined): OwnerInput[] {
  const all = readBackup(dir).inputs;
  if (firstDir === undefined) return all;
  const have = new Set(all.map((x) => x.id));
  for (const x of readFirst(firstDir).inputs)
    if (!have.has(x.id)) {
      have.add(x.id);
      all.push(x);
    }
  return all;
}

/** The ledger the redundancy goes in: the FleetCommand spacedock's (the plan home), else the first one registered. */
export function ledgerRootFor(fleetHome: string): string | undefined {
  const list = readSpacedockRegistry(fleetHome).filter(
    (s) => typeof s.path === "string" && existsSync(s.path),
  );
  return (list.find((s) => s.name.toLowerCase() === "fleetcommand") ?? list[0])
    ?.path;
}

/** The second machine: the setting's Starfleet Command machine (the Mac), else the plan home; never this machine. */
export function copySectorFor(
  s: Pick<
    FleetSettings,
    "starfleet_command_sector" | "plan_home_sector"
  > | null,
  here: string,
): string | undefined {
  const same = (a: string) => a.toLowerCase() === here.toLowerCase();
  for (const c of [s?.starfleet_command_sector, s?.plan_home_sector])
    if (typeof c === "string" && c !== "" && !same(c)) return c;
  return undefined;
}

function ledgerInputs(root: string): Map<string, OwnerInput> {
  const out = new Map<string, OwnerInput>();
  const file = ledgerPath(root);
  if (!existsSync(file)) return out;
  for (const r of readLedger(file).records) {
    if (r.kind !== OWNER_INPUT_KIND) continue;
    const d = r.data as unknown;
    if (isInput(d) && !out.has(d.id)) out.set(d.id, d);
  }
  return out;
}

function readCopyFile(dir: string): OwnerInput[] {
  const file = joinPath(
    { platform: process.platform as Platform },
    dir,
    COPY_FILE,
  );
  if (!existsSync(file)) return [];
  return parseBackup(readFileSync(file, "utf8")).inputs;
}

/**
 * Every owner input this machine holds, from the backup, the first writes, another machine's copies and the ledger of
 * `root`, to tell whether words are the owner's (task P21.SS2.SH1.T2). A proof window's are left out as everywhere. What
 * cannot be read is left out too: it proves nothing. So is one that is not certain to have been typed by a person
 * (task P30.SS2.SH1.T19).
 */
export function inputsHere(o: {
  root: string;
  env?: Record<string, string | undefined>;
  platform?: Platform;
  home?: string;
}): OwnerInput[] {
  const env = o.env ?? process.env;
  const fleetHome = getFleetHome({ env, home: o.home });
  const dir = backupDir({ ...o, env });
  const copies = joinPath(
    { platform: process.platform as Platform },
    fleetHome,
    COPY_DIR,
  );
  const out: OwnerInput[] = [];
  for (const read of [
    () => readBackup(dir).inputs,
    () => readFirst(copies).inputs,
    () => readCopyFile(copies),
    () => [...ledgerInputs(o.root).values()],
  ])
    try {
      out.push(...read());
    } catch {
      // the other copies still tell
    }
  const place = { dir, env, fleetHome, root: o.root };
  let typed = new Set<string>();
  try {
    typed = typedIds(readFirst(copies).receipts);
  } catch {
    // what is not certain stays out
  }
  return out.filter((x) => !keptOutAsProof(x, place) && !notCertain(x, typed));
}

const typedIds = (receipts: Receipt[]): Set<string> =>
  new Set(receipts.filter((r) => r.step === TYPED_STEP).map((r) => r.receipt));
const notCertain = (x: OwnerInput, typed: Set<string>): boolean =>
  x.certain === false && !typed.has(x.id);

/**
 * The second machine's side: appends each input whose id the copy does not hold yet, reads the file back, and returns
 * every input the copy now holds.
 */
export async function receiveOwnerInputs(
  dir: string,
  inputs: Record<string, unknown>[],
): Promise<OwnerInput[]> {
  refuseRealWrite(dir, "the owner's real inputs");
  mkdirSync(dir, { recursive: true });
  const file = joinPath(
    { platform: process.platform as Platform },
    dir,
    COPY_FILE,
  );
  const held = new Set(readCopyFile(dir).map((x) => x.id));
  const add = inputs.filter(isInput).filter((x) => {
    if (held.has(x.id)) return false;
    held.add(x.id);
    return true;
  });
  if (add.length > 0) {
    // A torn last line (a write cut short) must not swallow the first new one.
    let lead = "";
    try {
      const old = readFileSync(file, "utf8");
      if (old !== "" && !old.endsWith("\n")) lead = "\n";
    } catch {}
    await appendFile(
      file,
      lead + add.map((x) => `${JSON.stringify(x)}\n`).join(""),
    );
  }
  return readCopyFile(dir);
}

export interface KeepResult {
  id: string;
  /** "ok" once the ledger holds it (read back), else why not. */
  ledger: string;
  /** "ok" once the second machine holds it (read back there), else why not. */
  copy: string;
  /** A proof window's input, kept out of both (task P30.SS1.SH1.T21). */
  proof?: boolean;
}

export interface KeepOptions {
  dir: string;
  /** Where the first-write file is; its inputs are kept too. */
  firstDir?: string;
  root: string | undefined;
  /** Only these inputs (default: every input in the backup). */
  ids?: string[];
  /** Sends inputs to the second machine; resolves to every input it holds afterwards. */
  copy: (inputs: OwnerInput[]) => Promise<{ id: string }[]>;
  lockTimeoutMs?: number;
  /** Whether an input is a proof window's and stays out (`keptOutAsProof`); none by default. */
  keptOut?: (x: OwnerInput) => boolean;
}

/** Where an input is read or written, for the rule below. */
export interface InputPlace {
  /** The window's backup folder. */
  dir?: string;
  env?: Record<string, string | undefined>;
  fleetHome: string;
  root?: string;
  /** The local folder standing in for the second machine. */
  copyDir?: string;
}

/** Whether a proof window is at work here: its backup folder, or this program's own home or core, is temporary. */
const atProof = (w: InputPlace): boolean =>
  temporaryFolder(w.dir) || (w.env !== undefined && fromProofWindow(w.env));

/** A try-out wholly in temporary folders: nothing the owner reads is in it. */
const throwaway = (w: InputPlace): boolean =>
  temporaryFolder(w.fleetHome) &&
  (w.root === undefined || temporaryFolder(w.root)) &&
  (w.copyDir === undefined || temporaryFolder(w.copyDir));

/**
 * Task P30.SS1.SH1.T21: an input of any kind from a proof window is not the Fleet Admiral's words. The window marks
 * each one `proof: true`, so one already in a file is known wherever it is read. It is kept, and read back, only in a
 * try-out wholly in temporary folders.
 */
export function keptOutAsProof(
  x: Record<string, unknown>,
  w: InputPlace,
): boolean {
  return (x.proof === true || atProof(w)) && !throwaway(w);
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Brings the ledger copy and the second machine's copy up to the backup; each input says how each copy stands. */
export async function keepOwnerInputs(o: KeepOptions): Promise<KeepResult[]> {
  const want = o.ids === undefined ? null : new Set(o.ids);
  const asked = keptInputs(o.dir, o.firstDir).filter(
    (x) => want === null || want.has(x.id),
  );
  const out = (x: OwnerInput) => o.keptOut?.(x) === true;
  const inputs = asked.filter((x) => !out(x));
  // Answered "ok" so the proof window does not try them again for ever; `proof` says they were not stored.
  const skipped: KeepResult[] = asked
    .filter(out)
    .map((x) => ({ id: x.id, ledger: "ok", copy: "ok", proof: true }));
  const res = new Map<string, KeepResult>(
    inputs.map((x) => [
      x.id,
      { id: x.id, ledger: "not written", copy: "not copied" },
    ]),
  );
  // The redundancy: the ledger, one record per input it does not hold yet, then read back.
  if (o.root === undefined)
    for (const r of res.values())
      r.ledger = "no spacedock is registered on this machine";
  else {
    let had = new Map<string, OwnerInput>();
    try {
      had = ledgerInputs(o.root);
    } catch (e) {
      for (const r of res.values())
        r.ledger = `the ledger could not be read: ${why(e)}`;
    }
    for (const x of inputs) {
      if (had.has(x.id)) continue;
      try {
        await appendEvent(
          o.root,
          { kind: OWNER_INPUT_KIND, actor: "admiral", data: { ...x } },
          { lockTimeoutMs: o.lockTimeoutMs ?? 10_000 },
        );
        had.set(x.id, x);
      } catch (e) {
        (res.get(x.id) as KeepResult).ledger =
          `the ledger write failed: ${why(e)}`;
      }
    }
    try {
      const back = ledgerInputs(o.root);
      for (const r of res.values()) if (back.has(r.id)) r.ledger = "ok";
    } catch (e) {
      for (const r of res.values())
        if (r.ledger === "not written")
          r.ledger = `the ledger could not be read back: ${why(e)}`;
    }
  }
  // The contingency: the second machine, which answers with what it holds.
  if (inputs.length > 0) {
    try {
      const held = new Set((await o.copy(inputs)).map((x) => x.id));
      for (const r of res.values())
        r.copy = held.has(r.id) ? "ok" : "the second machine did not keep it";
    } catch (e) {
      for (const r of res.values()) r.copy = why(e);
    }
  }
  return [...res.values(), ...skipped];
}

export interface ListRow {
  id: string;
  at: string;
  kind: string;
  to: string | null;
  where: string | null;
  text: string;
  backup: boolean;
  ledger: boolean | null;
  /** null when the second machine could not be read. */
  copy: boolean | null;
  /** When its reader had it (the window's receipt), else null. */
  delivered: string | null;
  /** Only when it cannot be told that a person typed it. */
  certain?: false;
  input: OwnerInput;
}

/** Every input from all three copies, oldest first; `since` an ISO time (or a day) to leave older ones out. */
export async function listOwnerInputs(o: {
  dir: string;
  firstDir?: string;
  root: string | undefined;
  since?: string;
  readCopy: () => Promise<OwnerInput[]>;
  /** Inputs left out of the list: a proof window's (`keptOutAsProof`). */
  keptOut?: (x: OwnerInput) => boolean;
}): Promise<ListRow[]> {
  const b = readBackup(o.dir);
  let led: Map<string, OwnerInput> | null = null;
  try {
    led = o.root === undefined ? null : ledgerInputs(o.root);
  } catch {
    led = null;
  }
  let cp: OwnerInput[] | null = null;
  try {
    cp = await o.readCopy();
  } catch {
    cp = null;
  }
  const cpIds = cp === null ? null : new Set(cp.map((x) => x.id));
  const all = new Map<string, OwnerInput>();
  const first =
    o.firstDir === undefined
      ? { inputs: [], receipts: [] }
      : readFirst(o.firstDir);
  for (const x of [
    ...b.inputs,
    ...first.inputs,
    ...(led?.values() ?? []),
    ...(cp ?? []),
  ])
    if (!all.has(x.id) && o.keptOut?.(x) !== true) all.set(x.id, x);
  const inBackup = new Set(b.inputs.map((x) => x.id));
  const delivered = new Map<string, string>();
  for (const r of [...b.receipts, ...first.receipts])
    if (r.step === "delivered" && !delivered.has(r.receipt))
      delivered.set(r.receipt, r.at);
  const typed = typedIds([...b.receipts, ...first.receipts]);
  const since = o.since === undefined ? null : Date.parse(o.since);
  return [...all.values()]
    .filter(
      (x) => since === null || Number.isNaN(since) || Date.parse(x.at) >= since,
    )
    .sort((a, b2) => a.at.localeCompare(b2.at))
    .map((x) => ({
      id: x.id,
      at: x.at,
      kind: x.kind,
      to: typeof x.to === "string" ? x.to : null,
      where:
        typeof x.where === "string"
          ? x.where
          : typeof x.project === "string"
            ? x.project
            : null,
      text: x.text,
      backup: inBackup.has(x.id),
      ledger: led === null ? null : led.has(x.id),
      copy: cpIds === null ? null : cpIds.has(x.id),
      delivered: delivered.get(x.id) ?? null,
      ...(notCertain(x, typed) ? { certain: false as const } : {}),
      input: x,
    }));
}

// ---------------------------------------------------------------------------
// Command line

export const OWNER_INPUTS_USAGE = [
  "Usage: fleetctl owner-inputs [--since <today|yesterday|ISO time>] [--json]",
  "       fleetctl owner-inputs keep [--id <id>]... [--json]",
  "       fleetctl owner-inputs first --line <one input as JSON> | --missing   (--missing lists what the backup lacks)",
  "       fleetctl owner-inputs receive --b64 <base64 JSON list>",
  "       fleetctl owner-inputs held [--json]",
  "(--dir <backup folder>, --root <spacedock> and --copy-sector <machine> name other places than the defaults)",
];

export interface OwnerInputsCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  env?: Record<string, string | undefined>;
  /** Runs fleetctl on another machine and gives its standard output (tests pass a fake). */
  runOn?: (sector: string, args: string[]) => Promise<string>;
  now?: () => Date;
}

/** `--since today|yesterday|<day>|<ISO time>` as an ISO time. */
export function sinceTime(v: string, now: Date): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (v === "today") return day(now).toISOString();
  if (v === "yesterday")
    return new Date(day(now).getTime() - 86_400_000).toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split("-").map(Number) as [number, number, number];
    return new Date(y, m - 1, d).toISOString();
  }
  const t = Date.parse(v);
  if (Number.isNaN(t))
    throw new Error(
      `--since takes today, yesterday, a day (2026-12-21) or a time, not "${v}"`,
    );
  return new Date(t).toISOString();
}

async function defaultRunOn(sector: string, args: string[]): Promise<string> {
  const { runInFleet } = await import("./fleets.ts");
  const chunks: Uint8Array[] = [];
  const errs: string[] = [];
  const code = await runInFleet(sector, args, {
    out: (l) => chunks.push(new TextEncoder().encode(`${l}\n`)),
    err: (l) => errs.push(l),
    writeOut: (b) => chunks.push(b),
    writeErr: (b) => errs.push(new TextDecoder().decode(b)),
    commandTimeout: 60,
  });
  if (code !== 0)
    throw new Error(
      `${sector}: ${errs.join(" ").trim() || `fleetctl exited ${code}`}`,
    );
  return Buffer.concat(chunks).toString("utf8");
}

/** The JSON list a `receive` or `held` printed (its last line). */
function heldFrom(text: string): OwnerInput[] {
  const line = text.trim().split("\n").pop() ?? "";
  const v = JSON.parse(line) as { held?: unknown; host?: string };
  if (
    typeof v.host === "string" &&
    v.host.toLowerCase() === hostname().toLowerCase()
  )
    throw new Error(
      `the second machine (${v.host}) is this machine; set starfleet_command_sector or plan_home_sector to another machine`,
    );
  if (!Array.isArray(v.held)) return [];
  // `receive` answers with ids, `held` with whole inputs.
  return v.held
    .map((x) =>
      typeof x === "string"
        ? ({ id: x, at: "", kind: "", text: "" } as OwnerInput)
        : x,
    )
    .filter(isInput);
}

export async function runOwnerInputsCommand(
  args: string[],
  o: OwnerInputsCommandOptions,
): Promise<number> {
  const env = o.env ?? process.env;
  const flags = new Map<string, string[]>();
  const pos: string[] = [];
  let json = false;
  let missing = false;
  try {
    for (let i = 0; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--json") json = true;
      else if (a === "--missing") missing = true;
      else if (
        [
          "--since",
          "--dir",
          "--root",
          "--copy-sector",
          "--id",
          "--b64",
          "--line",
        ].includes(a)
      ) {
        const v = args[++i];
        if (v === undefined) throw new Error(`${a} needs a value`);
        flags.set(a, [...(flags.get(a) ?? []), v]);
      } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
      else pos.push(a);
    }
    const one = (k: string) => flags.get(k)?.[0];
    const fleetHome = getFleetHome({ env });
    const copyDirLocal = env[COPY_DIR_ENV];
    const verb = pos[0];
    const ownCopyDir = joinPath(
      { platform: process.platform as Platform },
      fleetHome,
      COPY_DIR,
    );
    if (verb === "first") {
      const place = { dir: one("--dir"), env, fleetHome };
      if (!missing) {
        const line = one("--line");
        if (line === undefined) throw new Error(OWNER_INPUTS_USAGE[2]);
        const v = JSON.parse(line) as OwnerInput & Receipt;
        // Answered as written, so the proof window goes on; `proof` says it was not.
        if (keptOutAsProof(v, place)) {
          o.out(JSON.stringify({ first: v.id ?? v.receipt, proof: true }));
          return 0;
        }
        o.out(JSON.stringify({ first: writeFirst(ownCopyDir, v) }));
        return 0;
      }
      const backed = readBackup(one("--dir") ?? backupDir({ env }));
      const have = new Set(backed.inputs.map((x) => x.id));
      const first = readFirst(ownCopyDir);
      // A proof window on a real home gets none of the owner's inputs (it would send them again), and his own window
      // none of a proof's.
      const inputs = first.inputs.filter(
        (x) => !have.has(x.id) && !keptOutAsProof(x, place),
      );
      // A receipt the backup could not take counts for an input it does hold: without it the input is sent again.
      const step = (r: Receipt) => `${r.receipt} ${r.step}`;
      const backedSteps = new Set(backed.receipts.map(step));
      o.out(
        JSON.stringify({
          inputs,
          receipts: first.receipts.filter((r) => !backedSteps.has(step(r))),
        }),
      );
      return 0;
    }
    if (verb === "receive") {
      const b64 = one("--b64");
      if (b64 === undefined) throw new Error(OWNER_INPUTS_USAGE[3] as string);
      const list = JSON.parse(
        Buffer.from(b64, "base64").toString("utf8"),
      ) as Record<string, unknown>[];
      const sent = (Array.isArray(list) ? list : []).filter(
        (x) => !keptOutAsProof(x, { fleetHome, copyDir: copyDirLocal }),
      );
      const ids = new Set(sent.map((x) => x.id));
      const held = await receiveOwnerInputs(copyDirLocal ?? ownCopyDir, sent);
      // Only the ids of what was sent, read back from the copy.
      o.out(
        JSON.stringify({
          host: hostname(),
          held: held.filter((x) => ids.has(x.id)).map((x) => x.id),
        }),
      );
      return 0;
    }
    if (verb === "held") {
      o.out(
        JSON.stringify({
          host: hostname(),
          held: readCopyFile(copyDirLocal ?? ownCopyDir),
        }),
      );
      return 0;
    }
    const dir = one("--dir") ?? backupDir({ env });
    const root = one("--root") ?? ledgerRootFor(fleetHome);
    const place: InputPlace = {
      dir,
      env,
      fleetHome,
      root,
      copyDir: copyDirLocal,
    };
    let settings: FleetSettings | null = null;
    try {
      settings = readFleetSettings(fleetHome);
    } catch {}
    const { thisSector } = await import("./fleet-home.ts");
    const sector =
      one("--copy-sector") ?? copySectorFor(settings, thisSector({ env }));
    const runOn = o.runOn ?? defaultRunOn;
    const copy = async (inputs: OwnerInput[]): Promise<{ id: string }[]> => {
      if (copyDirLocal !== undefined)
        return receiveOwnerInputs(copyDirLocal, inputs);
      if (sector === undefined)
        throw new Error(
          "no second machine: set starfleet_command_sector or plan_home_sector",
        );
      // A try-out in temporary folders keeps its inputs, but never on a real second machine.
      if (o.runOn === undefined && atProof(place))
        throw new Error(
          `a proof window's inputs are not copied to ${sector}; set ${COPY_DIR_ENV}`,
        );
      // What the second machine confirmed before is noted here, so only the rest travels.
      const note = joinPath(
        { platform: process.platform as Platform },
        ownCopyDir,
        `copied-to-${sector.replace(/[^A-Za-z0-9._-]/g, "_")}.txt`,
      );
      const known = new Set(
        existsSync(note) ? readFileSync(note, "utf8").split("\n") : [],
      );
      const send = inputs.filter((x) => !known.has(x.id));
      // In batches, so no one command line grows past what a machine takes.
      for (let i = 0; i < send.length; ) {
        const batch: OwnerInput[] = [];
        let size = 0;
        while (i < send.length && (batch.length === 0 || size < 48_000)) {
          const x = send[i++] as OwnerInput;
          batch.push(x);
          size += JSON.stringify(x).length;
        }
        const b64 = Buffer.from(JSON.stringify(batch), "utf8").toString(
          "base64",
        );
        const held = heldFrom(
          await runOn(sector, ["owner-inputs", "receive", "--b64", b64]),
        ).map((x) => x.id);
        mkdirSync(ownCopyDir, { recursive: true });
        if (held.length > 0)
          await appendFile(note, held.map((id) => `${id}\n`).join(""));
        for (const id of held) known.add(id);
      }
      return inputs.filter((x) => known.has(x.id));
    };
    const readCopy = async (): Promise<OwnerInput[]> => {
      if (copyDirLocal !== undefined) return readCopyFile(copyDirLocal);
      if (sector === undefined) throw new Error("no second machine");
      return heldFrom(await runOn(sector, ["owner-inputs", "held"]));
    };
    if (verb === "keep") {
      const r = await keepOwnerInputs({
        dir,
        firstDir: ownCopyDir,
        root,
        ids: flags.get("--id"),
        copy,
        keptOut: (x) => keptOutAsProof(x, place),
      });
      if (json) o.out(JSON.stringify(r));
      else
        for (const x of r)
          o.out(
            x.proof
              ? `${x.id}  a proof window's input: not stored`
              : `${x.id}  ledger: ${x.ledger}  copy (${sector ?? "none"}): ${x.copy}`,
          );
      // With --json the answer is in the list (the window reads each input's state from it).
      if (json) return 0;
      return r.every((x) => x.ledger === "ok" && x.copy === "ok") ? 0 : 2;
    }
    if (verb !== undefined)
      throw new Error(`unknown verb ${verb}\n${OWNER_INPUTS_USAGE.join("\n")}`);
    const since = one("--since");
    const rows = await listOwnerInputs({
      dir,
      firstDir: ownCopyDir,
      root,
      since:
        since === undefined
          ? undefined
          : sinceTime(since, (o.now ?? (() => new Date()))()),
      readCopy,
      // A list only reads: what is marked a proof's is left out, wherever the list is asked for.
      keptOut: (x) =>
        x.proof === true &&
        keptOutAsProof(x, { fleetHome, root, copyDir: copyDirLocal }),
    });
    if (json) {
      o.out(
        JSON.stringify(
          rows.map(({ input: _i, ...r }) => r),
          null,
          2,
        ),
      );
      return 0;
    }
    if (rows.length === 0) o.out("no owner inputs");
    const mark = (v: boolean | null) => (v === null ? "?" : v ? "✓" : "✗");
    for (const r of rows) {
      o.out(
        `${r.at}  ${r.kind}${r.to ? ` → ${r.to}` : ""}${r.where ? ` (${r.where})` : ""}  [${r.id}]${r.certain === false ? "  not certain that a person typed it" : ""}`,
      );
      o.out(
        `  backup ${mark(r.backup)}  ledger ${mark(r.ledger)}  copy ${mark(r.copy)}  ${r.delivered ? `delivered ${r.delivered}` : "not yet delivered"}`,
      );
      for (const l of r.text.split("\n")) o.out(`  | ${l}`);
    }
    o.out(
      `${rows.length} input${rows.length === 1 ? "" : "s"}; ledger: ${root ?? "none"}; copy: ${copyDirLocal ?? sector ?? "none"}`,
    );
    return 0;
  } catch (e) {
    o.err(`fleetctl owner-inputs: ${why(e)}`);
    return 1;
  }
}
