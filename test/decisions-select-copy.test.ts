// Task P4.SS1.SH1.T8: the owner, 10 Dec 2026: "i cant copy and paste shit from the decisois page though". Every
// decision's question, options, reasons and answer are selectable text with a right-click Copy, and the file paths
// and links in them open on a click and have a copy button. The window itself (dragging, Ctrl+C) is Herdr's
// TextView; these tests hold the page to using it and check what the page does around it.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { shownText } from "../src/screen-check-host.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const refs: Mod = await import(url("textrefs.js"));
const dec: Mod = await import(url("decisions.js"));
const sel: Mod = await import(url("selectable.js"));

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e).flatMap(([n, a]) =>
    n === "child" || n === "content"
      ? [a[0]]
      : n === "children"
        ? [...(a[0] as unknown[])]
        : [],
  );
const walk = (e: unknown, out: unknown[] = []): unknown[] => {
  if (!e || typeof e === "string" || out.includes(e)) return out;
  out.push(e);
  for (const c of kids(e)) walk(c, out);
  return out;
};
const idOf = (e: unknown) =>
  String(ops(e).find(([n]) => n === "id")?.[1][0] ?? "");
const textOf = (e: unknown) =>
  kids(e)
    .filter((c) => typeof c === "string")
    .join("");
const handler = (e: unknown, name: string, first?: string) =>
  ops(e)
    .find(([n, a]) => n === name && (!first || a[0] === first))?.[1]
    .at(-1) as (...a: unknown[]) => unknown;
const selectableTexts = (tree: unknown) =>
  walk(tree)
    .filter((e) => ops(e).some(([n]) => n === "selectable"))
    .map(textOf);

const copied: string[] = [];
const opened: string[] = [];
const cx = {
  spawn: () => {},
  notify: () => {},
  stop_propagation: () => {},
  timer: { after: () => {} },
  write_to_clipboard: (s: string) => copied.push(s),
  open_url: (s: string) => opened.push(s),
};
const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#888",
  accent: "#00aaff",
  border: "#333",
  hover: "#111",
  raised: "#1a1a1a",
  popover: "#222",
};

describe("paths and links in a decision's words", () => {
  const found = (s: string) =>
    refs.findRefs(s).map((r: { kind: string; text: string }) => r.text);

  test("finds links, absolute, home and relative paths, without the sentence's punctuation", () => {
    expect(
      found(
        "Read src/cli.ts:42, then https://example.com/a_(b). Also (see ./run.sh) and ~/notes/plan.md.",
      ),
    ).toEqual([
      "src/cli.ts:42",
      "https://example.com/a_(b)",
      "./run.sh",
      "~/notes/plan.md",
    ]);
    expect(
      found(
        'Run "C:\\Program Files\\x\\a.exe" from docs\\adr\\0001.md; /usr/local/bin and .scratch/f/spec.md#decision-1',
      ),
    ).toEqual([
      "C:\\Program Files\\x\\a.exe",
      "docs\\adr\\0001.md",
      "/usr/local/bin",
      ".scratch/f/spec.md#decision-1",
    ]);
  });

  test("ordinary words with a slash are not paths", () => {
    expect(
      found("and/or, yes/no, TCP/IP, 10/12, v1.2/3.0, Ctrl+C/Cmd+C, /ship"),
    ).toEqual([]);
  });

  test("the Markdown shows the words exactly as written", () => {
    const s =
      "  # not a heading *or* <b>bold</b> [x](y)\n- not a list\n\n1. src/a_b.ts & https://e.com/?q=1&r=2\\";
    expect(shownText(refs.toMarkdown(s))).toBe(s);
    expect(refs.toMarkdown("see src/a.ts")).toBe("see [src\\/a\\.ts](fc:0)");
  });
});

describe("what a click on a path does", () => {
  const win = { os: "windows", root: "C:\\code\\app", home: "C:\\h" };

  test("a document opens, from the decision's spacedock", () => {
    expect(refs.pathTarget("docs/a.md:12", win)).toEqual({
      action: "open",
      path: "C:\\code\\app\\docs\\a.md",
    });
    expect(refs.pathTarget("~/x.txt", win)).toEqual({
      action: "open",
      path: "C:\\h\\x.txt",
    });
    expect(refs.pathTarget("/c/code/a.md", win).path).toBe("C:\\code\\a.md");
  });

  test("a program, a script, a folder or an unknown file is shown in its folder, never run", () => {
    for (const f of [
      "a.exe",
      "run.ps1",
      "x.bat",
      "y.js",
      "z.lnk",
      "bin/tool",
      ".scratch/",
    ]) {
      expect(refs.pathTarget(f, win).action).toBe("reveal");
      expect(refs.pathTarget(f, { os: "macos", root: "/r" }).action).toBe(
        "reveal",
      );
    }
    expect(
      refs.openArgs({ action: "reveal", path: "C:\\a\\b.exe" }, "windows"),
    ).toEqual(["/select,", "C:\\a\\b.exe"]);
    expect(
      refs.openArgs({ action: "reveal", path: "/a/b.sh" }, "macos"),
    ).toEqual(["-R", "/a/b.sh"]);
  });

  test("another machine's file, a network path and the other system's path are not opened", () => {
    expect(refs.pathTarget("a.md", { ...win, fleet: "mac" }).action).toBe(
      "none",
    );
    expect(refs.pathTarget("\\\\srv\\share\\a.md", win).action).toBe("none");
    expect(refs.pathTarget("/opt/app/a.md", win).action).toBe("none");
    expect(refs.pathTarget("C:\\a.md", { os: "macos" }).action).toBe("none");
  });
});

describe("the Decisions page's words can be selected and copied", () => {
  const G = () => (globalThis as Mod).__fvDec3;
  let kept: Mod;
  beforeAll(() => setRecordElements(true));
  afterAll(() => {
    setRecordElements(false);
    Object.assign(G(), kept);
  });
  beforeEach(() => {
    resetSharedStore();
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    copied.length = 0;
    opened.length = 0;
    kept ??= { ...G() };
    const raw = dec.bearingsToRaw({
      decisions: [
        {
          spacedock: "Lantern",
          path: "/r/Lantern",
          holds: [
            {
              id: "P9.D1",
              prompt: "Ship docs/plan.md as it is?",
              choices: [
                {
                  text: "Yes, ship it",
                  recommended: true,
                  reason: "it is read",
                },
                {
                  text: "No, rewrite",
                  recommended: false,
                  reason: "see https://example.com/style",
                },
              ],
              reasons: "The review passed.",
              state: "open",
            },
          ],
        },
      ],
      answered: [
        {
          spacedock: "Lantern",
          path: "/r/Lantern",
          holds: [
            {
              id: "P9.D2",
              prompt: "Which store?",
              option: "sqlite",
              words: "no server",
              at: "2026-12-10T10:00:00Z",
            },
          ],
        },
      ],
    });
    Object.assign(G(), {
      raw,
      at: Date.now(),
      sugAt: Date.now(),
      sel: "all",
      projects: [],
      error: null,
      busy: 0,
    });
    sharedStore.set("mp.view", { kind: "decisions", at: 1 });
  });
  const page = () => dec.decisionsView({ projects: [] }, theme, cx, () => {});

  test("the question, the options, the reasons and the answer are all selectable text", () => {
    const texts = selectableTexts(page());
    for (const want of [
      "Ship docs/plan.md as it is?",
      "Yes, ship it",
      "The review passed.",
      "• No, rewrite: see https://example.com/style",
      "Which store?",
      "Decided 2026-12-10: sqlite · no server",
    ])
      expect(texts).toContain(want);
  });

  test("each path and link of a row has a copy button, and a click on a link opens it", () => {
    const all = walk(page());
    const copies = all.filter((e) => /-ref\d+-copy$/.test(idOf(e)));
    for (const c of copies) handler(c, "on_click")({}, cx);
    expect(copied).toEqual(["docs/plan.md", "https://example.com/style"]);
    const link = all.find(
      (e) =>
        textOf(e) === "https://example.com/style" && /-open$/.test(idOf(e)),
    );
    handler(link, "on_click")({}, cx);
    expect(opened).toEqual(["https://example.com/style"]);
  });

  test("a click on a link inside the words opens it", () => {
    const view = walk(page()).find((e) =>
      textOf(e).startsWith("• No, rewrite"),
    );
    handler(view, "on_link_click")("fc:0", cx);
    handler(view, "on_link_click")("https://evil.example", cx);
    expect(opened).toEqual(["https://example.com/style"]);
  });

  test("right click offers Copy: the selected words, else the whole text", () => {
    const draw = () => walk(page());
    const find = (re: RegExp) => draw().find((e) => re.test(idOf(e)));
    const wrap = find(/P9\.D1-title-w$/);
    expect(wrap).toBeDefined();
    const rightClick = () =>
      handler(
        wrap,
        "on_mouse_down",
        "right",
      )({ local_position: { x: 4, y: 5 } }, cx);

    rightClick();
    handler(find(/P9\.D1-title-m-copy$/), "on_click")({}, cx);
    expect(copied).toEqual(["Ship docs/plan.md as it is?"]);
    expect(find(/-menu$/)).toBeUndefined();

    const view = draw().find(
      (e) => textOf(e) === "Ship docs/plan.md as it is?",
    );
    handler(view, "on_selection_change")({ text: "docs/plan" }, cx);
    rightClick();
    handler(find(/P9\.D1-title-m-copy$/), "on_click")({}, cx);
    expect(copied.at(-1)).toBe("docs/plan");
    handler(view, "on_selection_change")(null, cx);
  });

  test("a file on another machine is copied, not opened", async () => {
    const calls: string[][] = [];
    setExecHandler(async (c, a) => {
      calls.push([c, ...(a ?? [])]);
      return { code: 0, stdout: "", stderr: "" };
    });
    await sel.openRef(
      { kind: "path", text: "docs/plan.md" },
      { root: "/r", fleet: "rog" },
      cx,
    );
    expect(copied).toEqual(["docs/plan.md"]);
    expect(calls).toEqual([]);
  });
});
