// Task P30.SS2.SH1.T14: the side list of a project's Plan page was stopped in one draw of the whole check. Its parts are
// built here for three spacedocks like the made-up fleet's, and each part's time and element calls are printed. A time
// in bun is not a time in the window: what counts is which part is the largest.
import { afterAll, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mock: Any = await import("./herdr-mod-mock.ts");
const bar: Any = await import(
  new URL("../mods/fleet-view/sidebar.js", import.meta.url).href
);
const restore = mock.keepModState();
afterAll(restore);

const t = new Proxy({}, { get: () => "#000000" });
const cx = {
  spawn: () => {},
  notify: () => {},
  timer: { after: () => {}, every: () => {} },
};

const agent = (name: string) => ({
  name,
  role: "commander",
  app: "claude-code",
  model: "opus",
  effort: "high",
});
const projects = () =>
  [
    ["sample-shop", 5],
    ["sample-docs", 1],
    ["sample-site", 1],
  ].map(([slug, n]) => ({
    slug,
    key: slug,
    name: slug,
    path: `/made-up/${slug}`,
    machines: [],
    agents: Array.from({ length: n as number }, (_, i) =>
      agent(`cmd-P1.SS1.SH1.T${i + 1}`),
    ),
  }));

/** How many calls were made on the elements of a built tree. */
function calls(el: Any): number {
  if (Array.isArray(el)) return el.reduce((n, c) => n + calls(c), 0);
  if (!el?.__ops) return 0;
  return el.__ops.reduce(
    (n: number, [name, args]: [string, Any[]]) =>
      n +
      1 +
      (name === "child" || name === "children" ? calls(args.flat()) : 0),
    0,
  );
}

test("the side list's parts on a project's Plan page", () => {
  const view = { kind: "project", slug: "sample-shop", tab: "plan" };
  mock.sharedStore.set("mp.view", view);
  const side = new bar.Sidebar();
  Object.assign(side, {
    projects: projects(),
    machines: [],
    detail: {},
    expanded: new Set(),
    q: "",
    listsRead: true,
  });
  const parts: { part: string; ms: number; calls: number }[] = [];
  const time = <T>(part: string, make: () => T): T => {
    const from = performance.now();
    const made = make();
    parts.push({ part, ms: performance.now() - from, calls: calls(made) });
    return made;
  };
  mock.setRecordElements(true);
  time("the mode icons (activityBar)", () => side.activityBar(t, view));
  let group: Any;
  time("working out the rows (build)", () => {
    group = side.build(t, view, "projects");
  });
  time("working out the rows a second time", () => {
    side.build(t, view, "projects");
  });
  time("drawing the rows (row)", () =>
    group.rows.map((n: Any) => side.row(t, n)),
  );
  time("the limits line (limitsLine)", () => side.limitsLine(t));
  const whole = time("a second whole draw (render)", () => side.render(cx));
  mock.setRecordElements(false);
  console.log(
    parts
      .map((p) => `${p.ms.toFixed(2)} ms  ${p.calls} calls  ${p.part}`)
      .join("\n"),
  );
  expect(group.rows.length).toBeGreaterThanOrEqual(4);
  expect(calls(whole)).toBeGreaterThan(0);
});
