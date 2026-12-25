// Task P30.SS1.SH1.T60: whether a message to the owner was answered is worked out from an index of the conversation, not by
// reading the rest of it for each message. On the real FleetCommand conversation the Mailbox's list held the window's one
// thread for 0.4 s each time, about 15 times while a plan was opened. The answers are the ones the plain reading gives.
import { describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const counts: Any = await import(
  new URL("../mods/fleet-view/counts.js", import.meta.url).href
);
const { answeredLater, asksSomething, questionAnswer, replyThread } = counts;

// The rules as they were written before the index, read plainly.
const isOpenAsk = (q: Any) =>
  Boolean(q) && q.from !== "ty" && !q.fm && q.to === "ty" && asksSomething(q);
const alone = (x: Any) => !x?.thread || x.thread === x.id;
const approvalId = (e: Any) =>
  /^Approval #(\d+)/.exec(e?.text ?? "")?.[1] ?? e?.approvalId ?? null;
function plainHit(list: Any[], i: number, answerer: string | null) {
  const e = list[i];
  const later = list.slice(i + 1);
  if (e.type === "approval") {
    const id = approvalId(e);
    return later.find(
      (x) =>
        (id != null && x.answers === id) ||
        (id != null &&
          x.from === "ty" &&
          x.to === e.from &&
          new RegExp(`^(Approved|Rejected) #${id}\\b`).test(x.text ?? "")),
    );
  }
  const th = replyThread(e);
  return later.find((x, off) => {
    if (x.from !== "ty") return false;
    if (th != null && replyThread(x) === th && !alone(x)) return true;
    if (e.id != null && x.thread === e.id && x.id !== e.id) return true;
    if (!alone(x)) return false;
    const toTeam = Boolean(
      answerer && e.from === answerer && (!x.to || x.to === "all"),
    );
    if (x.to !== e.from && !toTeam) return false;
    return !list
      .slice(i + 1, i + 1 + off)
      .some((q) => isOpenAsk(q) && (toTeam || q.from === e.from));
  });
}
const plainSuperseded = (list: Any[], i: number) => {
  const th = replyThread(list[i]);
  return Boolean(
    th && list.slice(i + 1).some((x) => isOpenAsk(x) && replyThread(x) === th),
  );
};

// A conversation from a seed: few senders and threads, so that every rule meets every other.
function conversation(seed: number, n: number) {
  let s = seed;
  const r = (k: number) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return (s >> 8) % k;
  };
  const from = ["ty", "ty", "first-mate", "a", "b"];
  const to = ["ty", "ty", "first-mate", "a", "all", undefined];
  const text = ["done.", "Shall I go on?", "Approved #1", "Rejected #2", "ok"];
  return Array.from({ length: n }, (_, i) => {
    const e: Any = {
      id: `m${i}`,
      ts: String(i).padStart(5, "0"),
      from: from[r(5)],
      to: to[r(6)],
      type: "message",
      text: text[r(5)],
    };
    if (r(3) === 0) e.thread = `m${r(n)}`;
    if (r(6) === 0) {
      e.type = "approval";
      e.text = r(2) ? `Approval #${r(3)}: x` : "x";
      e.approvalId = `h${r(3)}`;
    }
    if (r(8) === 0) e.answers = r(2) ? String(r(3)) : `h${r(3)}`;
    if (r(10) === 0) e.fm = true;
    return e;
  });
}

describe("the index of a conversation's answers", () => {
  test("gives what reading the rest of the conversation gives", () => {
    let hits = 0;
    let replaced = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const list = conversation(seed, 40);
      for (let i = 0; i < list.length; i++) {
        const hit = plainHit(list, i, "first-mate");
        const got = questionAnswer(list, i, { answerer: "first-mate" });
        expect(got?.event ?? null).toBe(hit ?? null);
        expect(questionAnswer(list, i)?.event ?? null).toBe(
          plainHit(list, i, null) ?? null,
        );
        expect(counts.supersededInThread(list, i)).toBe(
          plainSuperseded(list, i),
        );
        if (hit) hits++;
        if (plainSuperseded(list, i)) replaced++;
      }
    }
    // The conversations do meet the rules.
    expect(hits).toBeGreaterThan(500);
    expect(replaced).toBeGreaterThan(50);
  });

  test("a line added to the same list is seen", () => {
    const list: Any[] = [
      { id: "q", from: "a", to: "ty", type: "message", text: "Shall I?" },
    ];
    expect(answeredLater(list, 0)).toBe(false);
    list.push({ id: "r", from: "ty", to: "a", type: "message", text: "Yes" });
    expect(answeredLater(list, 0)).toBe(true);
  });

  test("a long conversation is read about once, not once per message", () => {
    let reads = 0;
    const list = Array.from({ length: 3000 }, (_, i) => {
      const e: Any = { id: `m${i}`, to: "ty", type: "message", from: "a" };
      Object.defineProperty(e, "text", {
        enumerable: true,
        get: () => {
          reads++;
          return "Shall I go on?";
        },
      });
      return e;
    });
    for (let i = 0; i < list.length; i++) answeredLater(list, i);
    expect(reads).toBeLessThan(5 * list.length);
  });
});
