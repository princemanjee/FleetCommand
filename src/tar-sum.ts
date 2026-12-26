// What is in a tar stream, without unpacking it (task P27.SS1.SH2.T1): how many files, how many bytes, and one checksum
// over every entry's path, kind, size and content. Two copies of the same data have the same sum, whatever the order
// and the times in them. Reads ustar with PAX and GNU long names, which is what Docker writes.
import { createHash, type Hash } from "node:crypto";

export interface TarSum {
  files: number;
  bytes: number;
  sum: string;
}

interface Entry {
  path: string;
  type: string;
  size: number;
  link: string;
  owner: string;
}

const text = (b: Buffer, from: number, length: number) => {
  const s = b.subarray(from, from + length);
  const end = s.indexOf(0);
  return s.subarray(0, end < 0 ? length : end).toString("utf8");
};

/** A number field: octal, or base-256 when its first bit is set. */
function number(b: Buffer, from: number, length: number): number {
  if (((b[from] as number) & 0x80) === 0)
    return Number.parseInt(text(b, from, length).trim() || "0", 8);
  let n = 0;
  for (let i = from + 1; i < from + length; i++) n = n * 256 + (b[i] as number);
  return n;
}

/** A PAX header's `<length> <key>=<value>\n` records; the length counts bytes. */
function pax(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; at < b.length; ) {
    const space = b.indexOf(0x20, at);
    const length = Number(b.subarray(at, space).toString("latin1"));
    if (space < 0 || !(length > 0)) break;
    const line = b.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = line.indexOf("=");
    out[line.slice(0, eq)] = line.slice(eq + 1);
    at += length;
  }
  return out;
}

export class TarReader {
  private head = Buffer.alloc(0);
  private left = 0;
  private pad = 0;
  private entry: Entry | undefined;
  private hash: Hash | undefined;
  private long: Buffer[] | undefined;
  private next: Partial<Entry> = {};
  private ended = false;
  private files = 0;
  private bytes = 0;
  private readonly lines: string[] = [];
  /** The first entry's kind: `5` for a folder. */
  first = "";

  /** `owners`: owner and rights count too. `count`: only count, without a checksum. */
  constructor(private readonly o: { owners?: boolean; count?: boolean } = {}) {}

  get size(): number {
    return this.bytes;
  }

  push(chunk: Buffer): void {
    for (let at = 0; at < chunk.length && !this.ended; ) {
      if (this.left > 0) {
        const part = chunk.subarray(at, at + this.left);
        at += part.length;
        this.left -= part.length;
        this.long?.push(Buffer.from(part));
        this.hash?.update(part);
        if (this.left === 0) this.close();
      } else if (this.pad > 0) {
        const n = Math.min(this.pad, chunk.length - at);
        at += n;
        this.pad -= n;
      } else {
        const part = chunk.subarray(at, at + 512 - this.head.length);
        at += part.length;
        this.head = Buffer.concat([this.head, part]);
        if (this.head.length === 512) this.open();
      }
    }
  }

  private open(): void {
    const b = this.head;
    this.head = Buffer.alloc(0);
    if (b.every((x) => x === 0)) {
      this.ended = true;
      return;
    }
    let sum = 0;
    for (let i = 0; i < 512; i++)
      sum += i >= 148 && i < 156 ? 32 : (b[i] as number);
    if (sum !== number(b, 148, 8)) throw new Error("the copy is damaged");
    const type = String.fromCharCode(b[156] || 48);
    const prefix = text(b, 257, 5) === "ustar" ? text(b, 345, 155) : "";
    const name = text(b, 0, 100);
    this.entry = {
      path: prefix ? `${prefix}/${name}` : name,
      type,
      size: number(b, 124, 12),
      link: text(b, 157, 100),
      owner: `${(number(b, 100, 8) & 0o7777).toString(8)} ${number(b, 108, 8)}:${number(b, 116, 8)}`,
    };
    if ("xgLK".includes(type)) this.long = [];
    else {
      Object.assign(this.entry, this.next);
      this.next = {};
      if (type === "0" && !this.o.count) this.hash = createHash("sha256");
      // Only a file has content; a link's or a folder's size says nothing.
      if (type !== "0") this.entry.size = 0;
    }
    this.left = this.entry.size;
    this.pad = (512 - (this.left % 512)) % 512;
    if (this.left === 0) this.close();
  }

  private close(): void {
    const e = this.entry as Entry;
    if (this.long) {
      const b = Buffer.concat(this.long);
      this.long = undefined;
      if (e.type === "L") this.next.path = text(b, 0, b.length);
      else if (e.type === "K") this.next.link = text(b, 0, b.length);
      else if (e.type === "x") {
        const r = pax(b);
        if (r.path !== undefined) this.next.path = r.path;
        if (r.linkpath !== undefined) this.next.link = r.linkpath;
        if (r.size !== undefined) this.next.size = Number(r.size);
      }
      return;
    }
    this.first ||= e.type;
    if (e.type !== "5") this.files++;
    this.bytes += e.size;
    if (this.o.count) return;
    this.lines.push(
      JSON.stringify([
        e.path.replace(/^\.\//, "").replace(/\/$/, ""),
        e.type,
        e.size,
        this.hash?.digest("hex") ?? e.link,
        ...(this.o.owners ? [e.owner] : []),
      ]),
    );
    this.hash = undefined;
  }

  /** What was in it. Throws when the stream ended before the archive did. */
  end(): TarSum {
    if (!this.ended) throw new Error("the copy ended too early");
    const h = createHash("sha256");
    for (const l of this.lines.sort()) h.update(`${l}\n`);
    return { files: this.files, bytes: this.bytes, sum: h.digest("hex") };
  }
}
