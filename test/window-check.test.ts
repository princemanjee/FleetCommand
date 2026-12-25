// Task P30.SS2.SH1.T1 (ticket G1): what `fleetctl window check` holds against each page, and its report.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { osSecretBackendFor } from "../src/secret-store.ts";
import {
  runWindowCheckEntry,
  WINDOW_CHECK_SOURCE_ONLY,
} from "../src/window-check-entry.ts";
import { standInHost } from "../src/window-check-host.ts";
import {
  type Capture,
  judgePage,
  judgeRun,
  NOT_JUDGED,
  type PageSpec,
  type Part,
  renderReport,
} from "../src/window-check.ts";

const chrome = (): Part[] => [
  { part: "lcars-top", words: ["FLEETCOMMAND"], drawing: false },
  { part: "header", words: ["Bugs", "First Mate"], drawing: false },
  { part: "sidebar", words: ["SPACEDOCKS", "sample-shop"], drawing: false },
  { part: "chat", words: ["Chat", "Team chat"], drawing: false },
  {
    part: "status",
    words: ["sample-shop", "4 agents · 3 working", "CPU 12%", "2/2 online"],
    drawing: false,
  },
  {
    part: "lcars-bottom",
    words: ["03 WORKING", "01 NEED YOU", "02 MACHINES"],
    drawing: false,
  },
];
const cap = (second: number, page: string[], more: Partial<Capture> = {}) =>
  ({
    second,
    picture: `bugs-${second}s.png`,
    parts: [...chrome(), { part: "view bugs", words: page, drawing: false }],
    cut: [],
    ...more,
  }) as Capture;
const spec: PageSpec = {
  id: "bugs",
  title: "Bugs",
  go: "fleet-view.bugs",
  none: [{ text: /No bugs reported yet/, truth: "bugs" }],
  expect: [{ what: "bugs reported", find: /^(\d+) reported$/, truth: "bugs" }],
};
const truth = { bugs: 2, agents: 4, working: 3, needYou: 1, machines: 2 };
const good = ["Bugs", "2 reported", "The cart total is wrong"];
const rules = (page: Capture[], s = spec, t: Record<string, number> = truth) =>
  judgePage(s, page, t).map((f) => f.rule);

describe("window check: what fails a page", () => {
  test("a page that drew what the fleet has passes", () => {
    expect(
      judgePage(spec, [cap(1, good), cap(3, good), cap(10, good)], truth),
    ).toEqual([]);
  });

  test("a part whose draw was cut off, by the count or by a draw that never ended", () => {
    expect(
      rules([cap(1, good), cap(3, good, { cut: ["chat"] }), cap(10, good)]),
    ).toEqual(["interrupted"]);
    const c = cap(10, good);
    (c.parts[3] as Part).drawing = true;
    const f = judgePage(spec, [cap(1, good), cap(3, good), c], truth);
    expect(f.map((x) => [x.rule, x.part])).toEqual([["interrupted", "chat"]]);
  });

  test("a part that says it could not read something, or shows a command that failed", () => {
    const said = [
      ...good,
      "Spend could not be read",
      "sample-pc: fleetctl spend panel --json exited 1",
    ];
    const f = judgePage(
      spec,
      [cap(1, good), cap(3, said), cap(10, said)],
      truth,
    );
    expect(f.map((x) => [x.rule, x.second, x.text])).toEqual([
      [
        "failed",
        10,
        'the page (bugs) says "Spend could not be read", "sample-pc: fleetctl spend panel --json exited 1"',
      ],
    ]);
    // said for a moment while the page loads, and gone at the limit: not a fault
    expect(rules([cap(1, said), cap(3, good), cap(10, good)])).toEqual([]);
  });

  test('"Updating…" anywhere in the window', () => {
    const c = cap(3, good);
    (c.parts[1] as Part).words = ["Updating…"];
    expect(rules([cap(1, good), c, cap(10, good)])).toEqual(["updating"]);
  });

  test("a page with nothing but a loading line after 3 seconds, or any loading line after 10", () => {
    expect(
      rules([
        cap(1, ["Reading this page…"]),
        cap(3, ["Reading this page…"]),
        cap(10, good),
      ]),
    ).toEqual(["loading"]);
    expect(
      rules([cap(1, good), cap(3, good), cap(10, [...good, "Loading bugs…"])]),
    ).toEqual(["loading"]);
    // grey bars and no words after 3 seconds, or little but a title beside the loading line
    const grey = judgePage(
      spec,
      [cap(1, []), cap(3, []), cap(10, good)],
      truth,
    );
    expect(grey.map((x) => [x.rule, x.second, x.text])).toEqual([
      ["loading", 3, "the page shows no words after 3 seconds (grey bars)"],
    ]);
    expect(
      rules([cap(3, ["Tasks and agents", "Reading fleetctl…"]), cap(10, good)]),
    ).toEqual(["loading"]);
    // slow at 3 seconds and still not whole at 10: both are said, and a lone "…" is named by its label
    const slow = judgePage(
      spec,
      [
        cap(3, []),
        cap(10, [
          ...good,
          "Dollars wasted",
          "…",
          "reading the failure log",
          "Checking…",
        ]),
      ],
      truth,
    );
    expect(slow.map((x) => [x.second, x.text])).toEqual([
      [3, "the page shows no words after 3 seconds (grey bars)"],
      [
        10,
        'the page (bugs) still says "Dollars wasted …", "Checking…" after 10 seconds',
      ],
    ]);
    // a loading line in the status bar at the limit counts too, and names the part
    const c = cap(10, good);
    (c.parts[4] as Part).words = ["agents: reading…"];
    expect(
      judgePage(spec, [cap(1, good), cap(3, good), c], truth).map((x) => [
        x.rule,
        x.part,
      ]),
    ).toEqual([["loading", "status"]]);
    // a loading line at 1 second is no fault, and a text cut short with "…" is no loading line
    expect(
      rules([
        cap(1, ["Reading this page…"]),
        cap(3, good),
        cap(10, [...good, "Add a cart summary to the pay…"]),
      ]),
    ).toEqual([]);
  });

  test('"none" when the throwaway fleet has some', () => {
    const none = ["Bugs", "0 reported", "No bugs reported yet"];
    expect(rules([cap(1, none), cap(3, none), cap(10, none)])).toEqual([
      "none",
      "count",
    ]);
    // with no bugs in the fleet the same words are right
    expect(
      rules([cap(1, none), cap(3, none), cap(10, none)], spec, {
        ...truth,
        bugs: 0,
      }),
    ).toEqual([]);
  });

  test("a count that differs from fleetctl, or is not shown at all", () => {
    const five = ["Bugs", "5 reported"];
    const f = judgePage(
      spec,
      [cap(1, five), cap(3, five), cap(10, five)],
      truth,
    );
    expect(f.map((x) => x.rule)).toEqual(["count"]);
    expect(f[0]?.text).toContain("5");
    expect(f[0]?.text).toContain("2");
    const gone = ["Bugs", "The cart total is wrong"];
    expect(rules([cap(1, gone), cap(3, gone), cap(10, gone)])).toEqual([
      "count",
    ]);
  });

  test("a tile's number is the word under its label; with no value from fleetctl the page must agree with the frame", () => {
    const dash: PageSpec = {
      id: "dashboard",
      title: "Dashboard",
      go: "fleet-view.dashboard",
      expect: [
        {
          what: "the Agents working tile",
          under: "Agents working",
          find: /^(\d+)$/,
          truth: "working",
        },
        {
          what: "the Needs you tile",
          under: "Needs you",
          find: /^(\d+)$/,
          truth: "needYou",
        },
      ],
    };
    const page = ["Needs you", "4", "Agents working", "2", "of 4 running"];
    const f = judgePage(dash, [cap(10, page)], {
      working: 3,
      agents: 4,
      machines: 2,
    });
    expect(f.map((x) => x.text)).toEqual([
      "the Agents working tile: the window says 2, and fleetctl says 3",
      "the Needs you tile: the page says 4, and the bottom line says 1",
    ]);
  });

  test("the same count in two places of the window must agree with fleetctl", () => {
    const c = cap(10, good);
    (c.parts[5] as Part).words = ["07 WORKING", "01 NEED YOU", "02 MACHINES"];
    const f = judgePage(spec, [cap(1, good), cap(3, good), c], truth);
    expect(f.map((x) => [x.rule, x.part])).toEqual([["count", "lcars-bottom"]]);
  });

  test("two places that disagree fail also when fleetctl's value is not known, and a count that is gone is said", () => {
    const c = cap(10, good);
    (c.parts[5] as Part).words = ["03 WORKING", "01 NEED YOU", "01 MACHINES"];
    const f = judgePage(spec, [c], { bugs: 2 });
    expect(f.map((x) => [x.rule, x.part])).toEqual([["count", "status"]]);
    expect(f[0]?.text).toBe(
      "machines: the bottom line says 1, the status bar says 2",
    );
    const d = cap(10, good);
    (d.parts[5] as Part).words = ["01 NEED YOU", "02 MACHINES"];
    expect(judgePage(spec, [d], truth).map((x) => x.text)).toEqual([
      "working agents: not shown in the bottom line",
    ]);
  });

  test("a fault of the frame is one row of its own, with the pages it was seen on; a page's row holds its own faults", () => {
    const frameBad = (page: string[]) => {
      const c = cap(10, page);
      (c.parts[4] as Part).words = [
        "4 agents · 3 working",
        "CPU –",
        "2/2 online",
      ];
      return c;
    };
    const none = ["Bugs", "0 reported", "No bugs reported yet"];
    const map: PageSpec = { id: "map", title: "Map", go: "fleet-view.map" };
    const { rows } = judgeRun(
      [
        { spec, captures: [frameBad(none)] },
        { spec: map, captures: [frameBad(["3 agents"])] },
        {
          spec: { ...map, id: "topology", title: "Topology" },
          captures: [cap(10, ["x"])],
        },
      ],
      truth,
    );
    expect(rows.map((r) => [r.spec.id, r.findings.map((f) => f.rule)])).toEqual(
      [
        ["frame", ["no value"]],
        ["bugs", ["none", "count"]],
        ["map", []],
        ["topology", []],
      ],
    );
    expect(rows[0]?.findings[0]?.text).toBe(
      'the status bar shows "CPU –" after 10 seconds (on 2 of 3 pages: Bugs, Map)',
    );
    expect(rows.map((r) => r.frame)).toEqual([undefined, 1, 1, 0]);
  });

  test("a part of the window that is missing or shows a value as a dash", () => {
    const c = cap(10, good);
    c.parts = c.parts.filter((p) => p.part !== "chat");
    (c.parts[3] as Part).words = [
      "sample-shop",
      "4 agents · 3 working",
      "CPU –",
      "2/2 online",
    ];
    const f = judgePage(spec, [cap(1, good), cap(3, good), c], truth);
    expect(f.map((x) => [x.rule, x.part])).toEqual([
      ["missing", "chat"],
      ["no value", "status"],
    ]);
  });

  test("every value shown as a dash is named, also a dash standing alone under its label; what the throwaway fleet cannot have is not judged", () => {
    const c = cap(10, [...good, "Since 19 Dec 2026", "—", "Network", "–"]);
    (c.parts[4] as Part).words = [
      "sample-shop",
      "4 agents · 3 working",
      "2/2 online",
      "Claude –",
      "Codex –",
    ];
    const f = judgePage(spec, [c], truth);
    expect(f.map((x) => [x.rule, x.part, x.text])).toEqual([
      [
        "no value",
        "view bugs",
        'the page (bugs) shows a dash for a value after 10 seconds: "Since 19 Dec 2026", "Network"',
      ],
    ]);
    expect(NOT_JUDGED.map((n) => n.why).join(" ")).toContain("login");
  });

  test("a chat the page's layout hides is not missing, unless the page is one that shows it", () => {
    const c = cap(10, good);
    c.parts = c.parts.filter((p) => p.part !== "chat");
    c.hidden = ["chat"];
    expect(judgePage(spec, [c], truth)).toEqual([]);
    const f = judgePage({ ...spec, chat: true }, [c], truth);
    expect(f.map((x) => [x.rule, x.part, x.text])).toEqual([
      ["missing", "chat", "the chat is hidden on a page that shows it"],
    ]);
  });
});

describe("window check: a secret store of its own", () => {
  test("with FLEET_WINDOW_CHECK_SECRETS the values go to that file on every platform, never to the system's store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-wc-secrets-"));
    try {
      const file = join(dir, "values.json");
      for (const platform of ["darwin", "win32", "linux"] as const) {
        const b = osSecretBackendFor(platform, {
          FLEET_WINDOW_CHECK_SECRETS: file,
        });
        const key = { service: "fleetcommand", name: `made-up-${platform}` };
        await b.set(key, "not-a-real-value");
        expect(await b.get(key)).toBe("not-a-real-value");
      }
      expect(existsSync(file)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("window check: the command", () => {
  test("the driver is loaded from the dev folder of a source checkout; without one the command says so", async () => {
    const lines: string[] = [];
    const io = {
      out: (l: string) => lines.push(l),
      err: (l: string) => lines.push(l),
    };
    const dir = mkdtempSync(join(tmpdir(), "fc-wc-entry-"));
    try {
      // a compiled fleetctl has no dev folder beside it
      expect(
        await runWindowCheckEntry([], io, join(dir, "window-check.ts")),
      ).toBe(1);
      expect(lines).toEqual([WINDOW_CHECK_SOURCE_ONLY]);
      expect(WINDOW_CHECK_SOURCE_ONLY).toContain("bun src/cli.ts window check");
      // the real driver is there in this checkout, and answers wrong usage without opening anything
      lines.length = 0;
      expect(await runWindowCheckEntry(["--no-such-option"], io)).toBe(2);
      expect(lines.join("\n")).toContain("Usage: bun src/cli.ts window check");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("window check: this computer's name is in no picture", () => {
  test("with FLEET_WINDOW_CHECK_HOST fleetctl calls this computer by the stand-in name; without it nothing changes", () => {
    const real = hostname();
    const undo = standInHost({});
    expect(hostname()).toBe(real);
    undo();
    const back = standInHost({ FLEET_WINDOW_CHECK_HOST: "sample-mac" });
    try {
      // code all over fleetctl imports `hostname` by name from node:os: that import must give the stand-in
      expect(hostname()).toBe("sample-mac");
    } finally {
      back();
    }
    expect(hostname()).toBe(real);
  });

  test("a capture whose words held this computer's name has no picture, and the page is red", () => {
    const c = cap(10, good, {
      picture: "",
      withheld: "this computer's name was on the page",
    });
    const f = judgePage(spec, [c], truth);
    expect(f.map((x) => [x.rule, x.text])).toEqual([
      [
        "private",
        "the picture after 10 seconds is withheld: this computer's name was on the page",
      ],
    ]);
    const html = renderReport({
      at: "2026-12-25T10:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth,
      pages: [{ spec, captures: [c], findings: f }],
    });
    expect(html).toContain("Picture withheld");
    expect(html).not.toContain('src=""');
  });
});

describe("window check: the report", () => {
  test("one row for each page, green or red, with its pictures and every part's words", () => {
    const bad = ["Bugs", "0 reported", "No bugs reported yet"];
    const caps = [cap(1, bad), cap(3, bad), cap(10, bad)];
    const html = renderReport({
      at: "2026-12-25T10:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth,
      pages: [
        { spec, captures: caps, findings: judgePage(spec, caps, truth) },
        {
          spec: { id: "map", title: "Map", go: "fleet-view.go:map" },
          captures: [cap(10, ["3 agents <here>"])],
          findings: [],
        },
      ],
    });
    expect(html).toContain('id="page-bugs"');
    expect(html).toContain('class="row red"');
    expect(html).toContain('class="row green"');
    expect(html).toContain('src="bugs-10s.png"');
    expect(html).toContain("No bugs reported yet");
    expect(html).toContain("status bar");
    expect(html).toContain("1 of 2 rows red");
    // words from the window are text, never markup
    expect(html).toContain("3 agents &lt;here&gt;");
    expect(html).not.toContain("<here>");
  });
});
