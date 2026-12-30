// Task P30.SS2.SH4.T18: the reader takes the slashed zero behind a sign for the letter Q ("+Q vs previous 7d" on the
// dashboard, whole run of 29 Dec 2026), so the text was "not in the picture" and its cut was not checked.
import { expect, test } from "bun:test";
import { readerOf } from "../dev/window-check-read.ts";
import { textsInPicture } from "../src/window-check-proof.ts";

const WORDS = "+0 vs previous 7d · 2 more done, no date recorded";

/** A reader that answers a picture with these lines, placed as the Mac's reader placed them. */
const saying = (texts: string[]) => {
  const lines = texts.map((text, i) => ({
    text,
    x: 1217,
    y: 405 + i * 17,
    w: i === 0 ? 237 : 91,
    h: 13,
    sure: 1,
  }));
  const answer = `console.log(JSON.stringify({file: process.argv.at(-1), width: 1900, height: 986, lines: ${JSON.stringify(lines)}}))`;
  return readerOf([process.execPath, "-e", answer], 1);
};

const read = async (texts: string[]) => {
  const r = (await saying(texts).read(["a.png"])).get("a.png");
  if (!r) throw new Error("no answer");
  return r;
};

test("a zero behind a sign that was read as Q is a zero again", async () => {
  const r = await read([
    "+Q vs previous 7d • 2 more done, no",
    "date recorded",
  ]);
  expect(r.lines[0]?.text).toBe("+0 vs previous 7d • 2 more done, no");
  const t = textsInPicture(r, [WORDS]);
  expect([t.unseen, t.cut, t.covered]).toEqual([[], [], []]);
});

test("a Q that is no zero stays a Q", async () => {
  const kept = ["Q4 plan", "Press Q to quit", "+Qwen", "$Q9", "FAQ-Q and A-Q"];
  const r = await read(kept);
  expect(r.lines.map((l) => l.text)).toEqual(kept);
});
