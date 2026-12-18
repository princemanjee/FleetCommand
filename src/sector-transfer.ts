// `fleetctl sector push|pull` (plan task P19.SS3.SH1.T3): move one large file between Sectors in
// checked pieces that resume after a break. It reuses the memory backup's chunk and hash code
// (`hashFile`, `readChunk`, `CHUNK_BYTES` in src/memory-backup.ts) and its way of reaching the
// other Sector: that Sector's own fleetctl, run through herdr-core's machine exec, one chunk of at
// most 4 MiB per call.
//
//   push <sector> <local> <remote>   the other Sector's `sector recv` takes the pieces
//   pull <sector> <remote> <local>   the other Sector's `sector send` gives the pieces (base64)
//
// The receiving side keeps the bytes taken so far in `<target>.fc-part` with `<target>.fc-part.json`
// (the file's sha256 and size). A later run whose file has the same sha256 goes on from the bytes
// there; a part that disagrees with the file starts again. Every piece is checked at the end: the
// whole file's sha256 must equal the sender's before the part replaces the target.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import type { HcClient } from "./herdr/client.ts";
import { CHUNK_BYTES, hashFile, readChunk } from "./memory-backup.ts";
import { execOnSector } from "./sector.ts";

export class TransferError extends Error {}

export const TRANSFER_USAGE =
  "Usage: fleetctl sector push <sector> <local-file> <remote-path> [--json] | sector pull <sector> <remote-path> <local-file> [--json]";

const SHA = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// The receiving half (what `sector recv` runs on the destination)

export interface PartState {
  /** Bytes already held of the file with this sha256 (0: nothing). */
  have: number;
  /** The finished file's sha256 when the target is already that file. */
  done: boolean;
}

const partOf = (target: string) => `${resolve(target)}.fc-part`;
const metaOf = (target: string) => `${partOf(target)}.json`;

export function receiveState(
  target: string,
  sha256: string,
  total: number,
): PartState {
  const t = resolve(target);
  if (existsSync(t) && statSync(t).size === total && hashFile(t) === sha256)
    return { have: total, done: true };
  const part = partOf(t);
  if (!existsSync(part) || !existsSync(metaOf(t)))
    return { have: 0, done: false };
  try {
    const m = JSON.parse(readFileSync(metaOf(t), "utf8")) as {
      sha256: string;
      total: number;
    };
    if (m.sha256 === sha256 && m.total === total)
      return { have: Math.min(statSync(part).size, total), done: false };
  } catch {
    /* a broken note is as good as none */
  }
  return { have: 0, done: false };
}

/** Take one piece. Returns true when it was the last and the checked file is in place. */
export function receivePiece(
  target: string,
  h: { offset: number; total: number; sha256: string },
  data: Buffer,
): boolean {
  if (!SHA.test(h.sha256)) throw new TransferError("a piece needs the sha256");
  const t = resolve(target);
  const part = partOf(t);
  mkdirSync(dirname(t), { recursive: true });
  if (h.offset === 0) {
    writeFileSync(part, data);
    writeFileSync(
      metaOf(t),
      JSON.stringify({ sha256: h.sha256, total: h.total }),
    );
  } else {
    const st = receiveState(t, h.sha256, h.total);
    if (st.done) return true;
    const size = existsSync(part) ? statSync(part).size : -1;
    // A piece whose first send was cut after the bytes landed: drop what is past the offset.
    if (size > h.offset && st.have > 0) truncateSync(part, h.offset);
    else if (st.have !== h.offset || size !== h.offset)
      throw new TransferError(
        `offset mismatch: have ${st.have}, piece starts at ${h.offset}`,
      );
    appendFileSync(part, data);
  }
  if (h.offset + data.length < h.total) return false;
  if (statSync(part).size !== h.total || hashFile(part) !== h.sha256) {
    unlinkSync(part);
    unlinkSync(metaOf(t));
    throw new TransferError(
      "checksum mismatch: the file did not arrive whole, send it again",
    );
  }
  renameSync(part, t);
  unlinkSync(metaOf(t));
  return true;
}

// ---------------------------------------------------------------------------
// The sending half of `sector pull` (what `sector send` runs on the source)

export function sendInfo(file: string): { size: number; sha256: string } {
  const f = resolve(file);
  if (!existsSync(f) || !statSync(f).isFile())
    throw new TransferError(`no such file: ${file}`);
  return { size: statSync(f).size, sha256: hashFile(f) };
}

export function sendPiece(
  file: string,
  offset: number,
  length: number,
): Buffer {
  return readChunk(resolve(file), offset, length);
}

// ---------------------------------------------------------------------------
// Where a transfer goes and where it comes from

/** The far end of a push: takes pieces. */
export interface PushTarget {
  state(sha256: string, total: number): Promise<PartState>;
  piece(
    h: { offset: number; total: number; sha256: string },
    data: Buffer,
  ): Promise<void>;
}

/** The far end of a pull: gives pieces. */
export interface PullSource {
  info(): Promise<{ size: number; sha256: string }>;
  piece(offset: number, length: number): Promise<Buffer>;
}

export interface TransferResult {
  bytes: number;
  total: number;
  sha256: string;
  /** Bytes that were already there from an earlier, broken run. */
  resumed_from: number;
  pieces: number;
}

export interface TransferOptions {
  chunkBytes?: number;
  /** Tries per piece before the transfer stops (a broken one is resumed by running it again). */
  retries?: number;
  onProgress?: (done: number, total: number) => void;
}

async function tried<T>(n: number, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i + 1 >= n || /checksum mismatch|no such file/.test(String(e)))
        throw e;
    }
  }
}

export async function pushFile(
  local: string,
  target: PushTarget,
  o: TransferOptions = {},
): Promise<TransferResult> {
  const f = resolve(local);
  if (!existsSync(f) || !statSync(f).isFile())
    throw new TransferError(`no such file: ${local}`);
  const total = statSync(f).size;
  const sha256 = hashFile(f);
  const chunk = o.chunkBytes ?? CHUNK_BYTES;
  const st = await target.state(sha256, total);
  if (st.done)
    return { bytes: 0, total, sha256, resumed_from: total, pieces: 0 };
  let offset = st.have < total ? st.have : 0;
  const resumed_from = offset;
  let bytes = 0;
  let pieces = 0;
  do {
    const data = readChunk(f, offset, Math.min(chunk, total - offset));
    await tried(o.retries ?? 3, () =>
      target.piece({ offset, total, sha256 }, data),
    );
    bytes += data.length;
    offset += data.length;
    pieces++;
    o.onProgress?.(offset, total);
  } while (offset < total);
  return { bytes, total, sha256, resumed_from, pieces };
}

export async function pullFile(
  source: PullSource,
  local: string,
  o: TransferOptions = {},
): Promise<TransferResult> {
  const { size: total, sha256 } = await source.info();
  const chunk = o.chunkBytes ?? CHUNK_BYTES;
  const st = receiveState(local, sha256, total);
  if (st.done)
    return { bytes: 0, total, sha256, resumed_from: total, pieces: 0 };
  let offset = st.have < total ? st.have : 0;
  const resumed_from = offset;
  let bytes = 0;
  let pieces = 0;
  do {
    const want = Math.min(chunk, total - offset);
    const data = await tried(o.retries ?? 3, () => source.piece(offset, want));
    if (data.length === 0 && want > 0)
      throw new TransferError("the source sent an empty piece");
    receivePiece(local, { offset, total, sha256 }, data);
    bytes += data.length;
    offset += data.length;
    pieces++;
    o.onProgress?.(offset, total);
  } while (offset < total);
  return { bytes, total, sha256, resumed_from, pieces };
}

// ---------------------------------------------------------------------------
// Through herdr-core: the other Sector's own fleetctl does its half

function runner(
  client: Pick<HcClient, "call">,
  sector: string,
  program: string,
  timeout = 300,
) {
  return async (args: string[], input?: Buffer): Promise<string> => {
    const r = await execOnSector(
      client as HcClient,
      [program, "sector", ...args],
      {
        on: sector,
        timeout,
        input,
      },
    );
    if (r.timedOut) throw new TransferError(`${sector} did not answer in time`);
    if (r.code !== 0)
      throw new TransferError(
        `${sector}: ${Buffer.from(r.stderr).toString("utf8").trim() || `fleetctl exited ${r.code}`}`,
      );
    return Buffer.from(r.stdout).toString("utf8").trim();
  };
}

function lastJson(sector: string, out: string): Record<string, unknown> {
  try {
    return JSON.parse(out.split(/\r?\n/).pop() ?? "") as Record<
      string,
      unknown
    >;
  } catch {
    throw new TransferError(`${sector} answered something other than JSON`);
  }
}

export function sectorPushTarget(
  client: Pick<HcClient, "call">,
  sector: string,
  remote: string,
  program = "fleetctl",
): PushTarget {
  const run = runner(client, sector, program);
  return {
    state: async (sha256, total) => {
      const j = lastJson(
        sector,
        await run([
          "recv",
          "state",
          "--path",
          remote,
          "--sha256",
          sha256,
          "--total",
          String(total),
        ]),
      );
      return { have: Number(j.have ?? 0), done: j.done === true };
    },
    piece: async (h, data) => {
      await run(
        [
          "recv",
          "piece",
          "--path",
          remote,
          "--offset",
          String(h.offset),
          "--total",
          String(h.total),
          "--sha256",
          h.sha256,
        ],
        data,
      );
    },
  };
}

export function sectorPullSource(
  client: Pick<HcClient, "call">,
  sector: string,
  remote: string,
  program = "fleetctl",
): PullSource {
  const run = runner(client, sector, program);
  return {
    info: async () => {
      const j = lastJson(sector, await run(["send", "info", "--path", remote]));
      return { size: Number(j.size), sha256: String(j.sha256) };
    },
    piece: async (offset, length) =>
      Buffer.from(
        await run([
          "send",
          "piece",
          "--path",
          remote,
          "--offset",
          String(offset),
          "--length",
          String(length),
        ]),
        "base64",
      ),
  };
}

// ---------------------------------------------------------------------------
// The command line

export interface TransferCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Standard input for `recv piece`; default: this process's. */
  stdin?: () => Promise<Buffer>;
  /** Tests: stand-in far ends instead of herdr-core. */
  pushTarget?: PushTarget;
  pullSource?: PullSource;
  /** How to reach the core (default: connectHc); see src/sector.ts. */
  withClient?: (
    json: boolean,
    fn: (client: HcClient) => Promise<number>,
    name: string,
  ) => Promise<number>;
  program?: string;
  chunkBytes?: number;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  const v = i < 0 ? undefined : args[i + 1];
  return v === undefined || v.startsWith("--") ? undefined : v;
}

async function readStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

function whole(name: string, v: string | undefined): number {
  const n = Number(v);
  if (v === undefined || !Number.isInteger(n) || n < 0)
    throw new TransferError(`${name} needs a whole number`);
  return n;
}

/** `sector recv|send`: the far end's half, run by the other Sector's fleetctl. JSON on one line. */
async function farEnd(
  verb: "recv" | "send",
  args: string[],
  o: TransferCommandOptions,
): Promise<number> {
  const sub = args[0];
  const path = flag(args, "--path");
  if (path === undefined) throw new TransferError("--path is needed");
  if (verb === "recv" && sub === "state") {
    o.out(
      JSON.stringify(
        receiveState(
          path,
          flag(args, "--sha256") ?? "",
          whole("--total", flag(args, "--total")),
        ),
      ),
    );
    return 0;
  }
  if (verb === "recv" && sub === "piece") {
    const data = await (o.stdin ?? readStdin)();
    const done = receivePiece(
      path,
      {
        offset: whole("--offset", flag(args, "--offset")),
        total: whole("--total", flag(args, "--total")),
        sha256: flag(args, "--sha256") ?? "",
      },
      data,
    );
    o.out(JSON.stringify({ ok: true, done, bytes: data.length }));
    return 0;
  }
  if (verb === "send" && sub === "info") {
    o.out(JSON.stringify(sendInfo(path)));
    return 0;
  }
  if (verb === "send" && sub === "piece") {
    o.out(
      sendPiece(
        path,
        whole("--offset", flag(args, "--offset")),
        whole("--length", flag(args, "--length")),
      ).toString("base64"),
    );
    return 0;
  }
  o.err(TRANSFER_USAGE);
  return 1;
}

export async function runTransferCommand(
  verb: "push" | "pull" | "recv" | "send",
  args: string[],
  o: TransferCommandOptions,
): Promise<number> {
  try {
    if (verb === "recv" || verb === "send") return await farEnd(verb, args, o);
    const json = args.includes("--json");
    const pos = args.filter((a) => a !== "--json");
    if (pos.length !== 3 || pos.some((a) => a.startsWith("--"))) {
      o.err(TRANSFER_USAGE);
      return 1;
    }
    const [sector, a, b] = pos as [string, string, string];
    const report = (r: TransferResult): number => {
      if (json) o.out(JSON.stringify({ sector, ...r, ok: true }));
      else
        o.out(
          r.pieces === 0
            ? `${verb}: already there, ${r.total} bytes, sha256 ${r.sha256}`
            : `${verb}: ${r.total} bytes in ${r.pieces} piece(s)${r.resumed_from ? ` (resumed from byte ${r.resumed_from})` : ""}, sha256 ${r.sha256} matches`,
        );
      return 0;
    };
    const go = async (client?: HcClient): Promise<number> => {
      const topts = { chunkBytes: o.chunkBytes };
      if (verb === "push")
        return report(
          await pushFile(
            a,
            o.pushTarget ??
              sectorPushTarget(client as HcClient, sector, b, o.program),
            topts,
          ),
        );
      return report(
        await pullFile(
          o.pullSource ??
            sectorPullSource(client as HcClient, sector, a, o.program),
          b,
          topts,
        ),
      );
    };
    if (o.pushTarget !== undefined || o.pullSource !== undefined)
      return await go();
    if (o.withClient === undefined)
      throw new TransferError("no way to reach the core");
    return await o.withClient(json, go, `sector ${verb}`);
  } catch (e) {
    o.err(
      `fleetctl sector ${verb}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
}
