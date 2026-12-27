// Finds Herdr's "This view could not be re-rendered" in a picture of the window (task P30.SS1.SH1.T64), in any part of it: the
// host draws a dark red line, two pixels high, along the top of the part it could not draw. The words are not read.
import { inflateSync } from "node:zlib";

/** The line's colour in the proofs' light theme, and how far from it a pixel may be. */
export const BROKEN_RED: [number, number, number] = [163, 74, 68];
const NEAR = 10;
/** Shorter than the narrowest part of the window, longer than any mark of this colour a page draws. */
const LEAST = 40;

/** An 8-bit RGB or RGBA picture: its size and one pixel's colour. */
export function readPng(file: Uint8Array) {
  const buf = Buffer.from(file);
  let width = 0;
  let height = 0;
  let bpp = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const n = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + n);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bpp = data[9] === 6 ? 4 : 3;
      if (data[8] !== 8 || (data[9] !== 6 && data[9] !== 2) || data[12] !== 0)
        throw new Error("only plain 8-bit RGB and RGBA pictures are read");
    } else if (type === "IDAT") idat.push(data);
    at += n + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1);
    const filter = raw[from];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= bpp ? (px[i - bpp] as number) : 0;
      const b = y > 0 ? (px[i - stride] as number) : 0;
      const c = x >= bpp && y > 0 ? (px[i - stride - bpp] as number) : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [
          Math.abs(p - a),
          Math.abs(p - b),
          Math.abs(p - c),
        ];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[i] = ((raw[from + 1 + x] as number) + add) & 255;
    }
  }
  return {
    width,
    height,
    at: (x: number, y: number) => {
      const i = y * stride + x * bpp;
      return [px[i], px[i + 1], px[i + 2]] as [number, number, number];
    },
  };
}

/** Where a part of the window says it could not be drawn: each such line's left end, top and length. */
export function brokenViews(file: Uint8Array) {
  const p = readPng(file);
  const red = (x: number, y: number) =>
    p.at(x, y).every((v, i) => Math.abs(v - (BROKEN_RED[i] as number)) <= NEAR);
  const found: { x: number; y: number; w: number }[] = [];
  for (let y = 0; y + 1 < p.height; y++)
    for (let x = 0; x < p.width; x++) {
      if (!red(x, y) || !red(x, y + 1)) continue;
      const from = x;
      while (x < p.width && red(x, y) && red(x, y + 1)) x++;
      if (x - from < LEAST) continue;
      const last = found.at(-1);
      if (!last || last.x !== from || y - last.y > 3)
        found.push({ x: from, y, w: x - from });
    }
  return found;
}
