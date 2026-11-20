// Plan task 49: wake classification rules. Each row below is a case taken from firstmate's
// classifier and its tests (fm-classify-lib.sh, fm-classify-corr-token, fm-watch-triage,
// fm-watch-triage-pause); the `from` column names the case. The rules are pure, so the
// same command gives the same result on macOS and Windows:   bun test test/wake.test.ts
import { describe, expect, test } from "bun:test";
import {
  classifyWake,
  statusIsCaptainRelevant,
  statusLineAtEpoch,
  statusLineVerb,
  statusPauseIsOverdue,
  statusPausedUntil,
  statusPrefixUnrecognized,
  type TaskState,
  type WakeAction,
  type WakeEvent,
  type WakeReason,
} from "../src/wake.ts";

const C1 = "c44897ee2db4326b";
const C2 = "7ab3e5dd13c9a993";
const NOW = 1788576000; // 2026-09-05T02:40:00Z
const iso = (epoch: number): string =>
  new Date(epoch * 1000).toISOString().replace(".000Z", "Z");

type Row = [
  from: string,
  event: WakeEvent,
  state: TaskState,
  action: WakeAction,
  reason: WakeReason,
];

const status = (line: string): WakeEvent => ({ type: "status", line });
const stale = (line?: string): WakeEvent => ({ type: "stale", line });
const signal = (line?: string): WakeEvent => ({ type: "signal", line });

describe("status lines", () => {
  const rows: Row[] = [
    ["done is terminal", status("done: shipped"), {}, "wake", "terminal-verb"],
    [
      "needs-decision is terminal",
      status("needs-decision [key=api-shape]: pick REST or RPC"),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "blocked is terminal",
      status("blocked: no key at all"),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "failed is terminal",
      status("failed: tests red"),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "working is routine",
      status("working: rebuilding"),
      {},
      "absorb",
      "routine",
    ],
    [
      "working prose never becomes relevant by a token",
      status("working: rebased onto merged #76"),
      {},
      "absorb",
      "routine",
    ],
    ["note is routine", status("note: halfway"), {}, "absorb", "routine"],
    [
      "resolved closes, absorbed",
      status("resolved [key=api-shape]: went with REST"),
      {},
      "absorb",
      "routine",
    ],
    [
      "captain-held transfer absorbed",
      status("captain-held [key=x]: tracked as a hold"),
      {},
      "absorb",
      "captain-held",
    ],
    [
      "prose with no verb is routine",
      status("still compiling the thing"),
      {},
      "absorb",
      "routine",
    ],
    ["blank line is routine", status(""), {}, "absorb", "routine"],
    ["legacy bare merged", status("merged"), {}, "wake", "legacy-token"],
    [
      "legacy bare PR ready",
      status("PR ready for review"),
      {},
      "wake",
      "legacy-token",
    ],
    ["legacy checks green", status("checks green"), {}, "wake", "legacy-token"],
    [
      "legacy ready in branch",
      status("ready in branch fleet/cmd/t1"),
      {},
      "wake",
      "legacy-token",
    ],
    [
      "legacy token is case-insensitive",
      status("Checks Green"),
      {},
      "wake",
      "legacy-token",
    ],
    [
      "unknown parked: prefix surfaces as itself",
      status("parked: waiting on a thing"),
      {},
      "wake",
      "unrecognized-prefix",
    ],
    [
      "unknown holding: prefix surfaces",
      status("holding: for review"),
      {},
      "wake",
      "unrecognized-prefix",
    ],
    [
      "known verb with bare corr= is a bad declaration",
      status("resolved corr= [key=victim]: x"),
      {},
      "wake",
      "unrecognized-prefix",
    ],
    [
      "known verb with a short token is a bad declaration",
      status("needs-decision corr=deadbeef [key=k]: x"),
      {},
      "wake",
      "unrecognized-prefix",
    ],
    [
      "a token ahead of the verb is a bad declaration",
      status(`corr=${C1} blocked: x`),
      {},
      "wake",
      "unrecognized-prefix",
    ],
    // corr token fold (fm-classify-corr-token)
    [
      "token between verb and key: opener",
      status(`needs-decision corr=${C1} [key=texte-du-mur]: propose`),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "token after the key",
      status(`needs-decision [key=after] corr=${C1}: x`),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "token and no key",
      status(`blocked corr=${C1}: x`),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "two tokens on one line",
      status(`needs-decision corr=${C1} corr=${C2} [key=twice]: x`),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "bracketed helper token",
      status(`needs-decision [corr=${C1}]: x`),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "tokened resolved still absorbed",
      status(`resolved corr=${C1} [key=k]: done`),
      {},
      "absorb",
      "routine",
    ],
    [
      "tokened captain-held",
      status(`captain-held corr=${C2} [key=k]: x`),
      {},
      "absorb",
      "captain-held",
    ],
    // time stamp in the head must not decide anything
    [
      "a stamp before the colon is ignored",
      status("done [at=1788576000]: shipped"),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "a malformed stamp is ignored",
      status("blocked [at=<epoch>]: x"),
      {},
      "wake",
      "terminal-verb",
    ],
    [
      "a stamped working line stays routine",
      status("working [at=1788576000]: merged things"),
      {},
      "absorb",
      "routine",
    ],
  ];
  test.each(rows)("%s", (_from, event, state, action, reason) => {
    expect(classifyWake(event, state)).toEqual({ action, reason });
  });

  // Prose and malformed tokens never become transitions (the takeover firstmate's strict
  // parse exists to stop): none of these reads as the verb `resolved`.
  const impostors = [
    "resolved the corr= issue yesterday [key=victim]",
    "resolved corr= [key=victim]",
    "resolved corr=deadbeef [key=victim]",
    "resolved corr=abcdef0123456789ab [key=victim]",
    "resolved corr=ZZZZbeefdeadbeef [key=victim]",
    "resolved xcorr=c44897ee2db4326b [key=victim]",
    "resolved corr=c44897ee2db4326 [key=victim]",
    "resolved anything=whatever [key=victim]",
    "resolved and then corr=c44897ee2db4326b happened [key=victim]",
  ];
  test.each(impostors)("impostor %s is not the verb resolved", (line) => {
    expect(statusLineVerb(`${line}: free text`)).not.toBe("resolved");
  });
});

describe("prefix and verb parsing", () => {
  test.each([
    ["working: x", "working"],
    ["needs-decision [key=a]: x", "needs-decision"],
    [`resolved corr=${C1} [key=a]: x`, "resolved"],
    [`resolved [key=a] corr=${C1}: x`, "resolved"],
    ["  done  : x", "done"],
    ["no colon here", "no colon here"],
  ])("verb of %s", (line, verb) => {
    expect(statusLineVerb(line)).toBe(verb);
  });

  test.each([
    ["parked: waiting", true],
    ["holding: x", true],
    ["Reason: because", false], // a label, not a declaration
    ["e.g.: this", false],
    ["see https://example.test/a: later", false], // a URL
    ["meeting at 10:30 today", false], // a clock time
    ["working: fine", false],
    ["resolved the corr= issue: no", false], // prose that starts with a known verb
    ["done something: x", false],
    ["parked:no-space", false], // the colon must be followed by space or end
    ["parked:", true],
  ])("prefix unrecognized: %s", (line, expected) => {
    expect(statusPrefixUnrecognized(line)).toBe(expected);
  });

  test.each([
    ["done: x", true],
    ["working: ready in branch", false],
    ["paused: waiting for merged PR", false],
    ["resolved: merged", false],
    ["captain-held: merged", false],
    ["", false],
    ["note: merged", true], // a note is not an excluded verb, so a token still counts
  ])("captain relevant: %s", (line, expected) => {
    expect(statusIsCaptainRelevant(line)).toBe(expected);
  });

  test("time stamp reading", () => {
    expect(statusLineAtEpoch("working [at=1788576000]: x")).toBe(NOW);
    expect(statusLineAtEpoch("working [at=01788576000]: x")).toBeUndefined();
    expect(statusLineAtEpoch("working [at=1]  [at=2]: x")).toBeUndefined();
    expect(statusLineAtEpoch("working [at=1234567890123]: x")).toBeUndefined();
    expect(statusLineAtEpoch("working: x")).toBeUndefined();
  });
});

describe("signals (an agent ended its turn with no new verb)", () => {
  const rows: Row[] = [
    [
      "provably working is absorbed",
      signal("working: x"),
      { crew: "working" },
      "absorb",
      "working-proof",
    ],
    [
      "no proof wakes",
      signal("working: x"),
      { crew: "none" },
      "wake",
      "no-proof",
    ],
    ["no state at all wakes", signal(), {}, "wake", "no-proof"],
    [
      "a paused crew is not proof of work",
      signal("paused: ci"),
      { crew: "paused" },
      "wake",
      "no-proof",
    ],
    [
      "a terminal last line wakes as itself",
      signal("done: shipped"),
      {},
      "wake",
      "terminal-verb",
    ],
  ];
  test.each(rows)("%s", (_from, event, state, action, reason) => {
    expect(classifyWake(event, state)).toEqual({ action, reason });
  });
});

describe("stale panes", () => {
  const rows: Row[] = [
    [
      "provably working is absorbed",
      stale("working: x"),
      { crew: "working" },
      "absorb",
      "working-proof",
    ],
    [
      "proof of work beats an old terminal line",
      stale("done: shipped"),
      { crew: "working" },
      "absorb",
      "working-proof",
    ],
    [
      "a terminal last line wakes",
      stale("done: shipped"),
      {},
      "wake",
      "stale-terminal",
    ],
    [
      "blocked last line wakes",
      stale("blocked: x"),
      {},
      "wake",
      "stale-terminal",
    ],
    [
      "not provably working and not terminal: escalate",
      stale("working: x"),
      { crew: "none" },
      "escalate",
      "no-proof",
    ],
    ["no status at all: escalate", stale(), {}, "escalate", "no-proof"],
    [
      "a declared pause is absorbed on first sight",
      stale("paused: waiting for CI"),
      { crew: "paused", nowEpoch: NOW, sinceSurfacedSeconds: 0 },
      "absorb",
      "declared-pause",
    ],
    [
      "a pause is read from the line too",
      stale("paused: waiting for CI"),
      { nowEpoch: NOW },
      "absorb",
      "declared-pause",
    ],
    [
      "a pause is rechecked at the cadence",
      stale("paused: waiting for CI"),
      { crew: "paused", sinceSurfacedSeconds: 14400 },
      "wake",
      "pause-recheck",
    ],
    [
      "a pause is quiet just short of the cadence",
      stale("paused: waiting for CI"),
      { crew: "paused", sinceSurfacedSeconds: 14399 },
      "absorb",
      "declared-pause",
    ],
    [
      "a custom cadence applies",
      stale("paused: x"),
      { crew: "paused", resurfaceSeconds: 60, sinceSurfacedSeconds: 60 },
      "wake",
      "pause-recheck",
    ],
    [
      "a near-future until stays quiet",
      stale(`paused: ci until ${iso(NOW + 600)}`),
      { nowEpoch: NOW, sinceSurfacedSeconds: 0 },
      "absorb",
      "declared-pause",
    ],
    [
      "an until that passed is rechecked at once",
      stale(`paused: ci until ${iso(NOW - 60)}`),
      { nowEpoch: NOW, sinceSurfacedSeconds: 0 },
      "wake",
      "pause-recheck",
    ],
    [
      "a wrong-year until is bounded by the cadence",
      stale("paused: ci until 2099-01-01T00:00Z"),
      { nowEpoch: NOW, sinceSurfacedSeconds: 14400 },
      "wake",
      "pause-recheck",
    ],
    [
      "a captain-held pane is absorbed",
      stale("captain-held [key=k]: x"),
      { nowEpoch: NOW, sinceSurfacedSeconds: 0 },
      "absorb",
      "captain-held",
    ],
    [
      "a captain-held pane is rechecked at the cadence",
      stale("captain-held [key=k]: x"),
      { sinceSurfacedSeconds: 14400 },
      "wake",
      "pause-recheck",
    ],
    [
      "a captain-held pane is never rechecked while the captain is away",
      stale("captain-held [key=k]: x"),
      { away: true, sinceSurfacedSeconds: 99999 },
      "absorb",
      "captain-held",
    ],
    [
      "a paused pane IS rechecked while the captain is away",
      stale("paused: x"),
      { away: true, sinceSurfacedSeconds: 14400 },
      "wake",
      "pause-recheck",
    ],
  ];
  test.each(rows)("%s", (_from, event, state, action, reason) => {
    expect(classifyWake(event, state)).toEqual({ action, reason });
  });
});

describe("pause ceiling", () => {
  const line = (until?: string) =>
    `paused: ci${until ? ` until ${until}` : ""}`;
  const rows: [string, string, number, TaskState, boolean][] = [
    [
      "a dated pause past its ceiling",
      line(iso(NOW - 14401)),
      0,
      { pauseCeiling: true },
      true,
    ],
    [
      "a dated pause exactly at the ceiling",
      line(iso(NOW - 14400)),
      0,
      { pauseCeiling: true },
      false,
    ],
    [
      "a dated pause inside the ceiling",
      line(iso(NOW - 100)),
      0,
      { pauseCeiling: true },
      false,
    ],
    [
      "without the ceiling flag nothing is overdue",
      line(iso(NOW - 99999)),
      0,
      {},
      false,
    ],
    [
      "an undated pause past the bound",
      line(),
      86401,
      { pauseCeiling: true },
      true,
    ],
    [
      "an undated pause at the bound",
      line(),
      86400,
      { pauseCeiling: true },
      false,
    ],
    [
      "a zero bound is rejected for the default",
      line(),
      100,
      { pauseCeiling: true, undatedMaxSeconds: 0 },
      false,
    ],
    [
      "a custom undated bound",
      line(),
      101,
      { pauseCeiling: true, undatedMaxSeconds: 100 },
      true,
    ],
    [
      "a malformed dated pause is not undated-overdue",
      "paused: ci until tomorrow",
      999999,
      { pauseCeiling: true },
      false,
    ],
    [
      "a non-pause is never overdue",
      "working: ci",
      999999,
      { pauseCeiling: true },
      false,
    ],
  ];
  test.each(rows)("%s", (_name, text, age, opts, overdue) => {
    expect(statusPauseIsOverdue(text, age, NOW, opts)).toBe(overdue);
  });

  test("an overdue pause escalates into a decision", () => {
    const d = classifyWake(stale(line(iso(NOW - 20000))), {
      crew: "paused",
      nowEpoch: NOW,
      pauseCeiling: true,
    });
    expect(d).toEqual({ action: "escalate", reason: "pause-overdue" });
  });

  test("the undated age comes from the pause's own stamp", () => {
    const text = `paused [at=${NOW - 90000}]: ci`;
    const d = classifyWake(stale(text), {
      nowEpoch: NOW,
      lineAgeSeconds: 5, // the file was touched recently; the stamp says otherwise
      pauseCeiling: true,
    });
    expect(d).toEqual({ action: "escalate", reason: "pause-overdue" });
  });

  test("without the ceiling an old pause keeps the plain recheck", () => {
    const d = classifyWake(stale(line(iso(NOW - 99999))), {
      nowEpoch: NOW,
      sinceSurfacedSeconds: 0,
    });
    expect(d).toEqual({ action: "wake", reason: "pause-recheck" });
  });

  test("a fresh pause status line is absorbed, an overdue one is not", () => {
    expect(
      classifyWake(status(line(iso(NOW + 60))), { nowEpoch: NOW }),
    ).toEqual({
      action: "absorb",
      reason: "declared-pause",
    });
    expect(
      classifyWake(status(line(iso(NOW - 99999))), {
        nowEpoch: NOW,
        pauseCeiling: true,
      }),
    ).toEqual({ action: "escalate", reason: "pause-overdue" });
  });
});

describe("paused until", () => {
  test.each([
    ["paused: ci until 2026-09-05T02:40Z", NOW],
    ["paused: ci UNTIL 2026-09-05T02:40:00Z", NOW],
    [
      "paused: ci until 2026-09-05T02:40Z then until 2026-09-05T03:40Z",
      NOW + 3600,
    ],
    ["paused: ci until 2026-13-05T02:40Z", undefined],
    ["paused: ci until 2026-02-30T02:40Z", undefined],
    ["paused: ci until soon", undefined],
    ["paused: ci", undefined],
    ["working: ci until 2026-09-05T02:40Z", undefined], // only a pause names a time
  ])("%s", (line, expected) => {
    expect(statusPausedUntil(line)).toBe(expected);
  });
});
