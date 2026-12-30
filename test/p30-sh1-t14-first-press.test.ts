// P30.SS2.SH1.T14: a press on a page not drawn again yet is not lost. Each case draws a control once, as the window
// keeps it until its next draw, and presses it twice on that one drawing.
import { beforeAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { childrenOf, idOf, opsOf } from "../src/screen-check-host.ts";
import {
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const T: Any = new Proxy({}, { get: () => "#000000" });

const spawned: Promise<unknown>[] = [];
const cx: Any = {
  notify: () => {},
  stop_propagation: () => {},
  spawn: (fn: Any) => {
    spawned.push(Promise.resolve(fn(cx)));
    return { is_done: () => false };
  },
  timer: { after: () => {}, every: () => {} },
};

const find = (x: unknown, fits: (id: string) => boolean): unknown => {
  if (typeof x !== "function") return null;
  if (fits(idOf(x))) return x;
  for (const c of childrenOf(x)) {
    const hit = find(c, fits);
    if (hit) return hit;
  }
  return null;
};
/** Runs the click of the control with this id, as it stands in this drawing. */
const press = (tree: unknown, id: string | ((id: string) => boolean)) => {
  const hit = find(tree, typeof id === "string" ? (x) => x === id : id);
  const click = opsOf(hit).find(([n]) => n === "on_click");
  if (!click) throw new Error(`nothing to press: ${id}`);
  (click[1][0] as Any)({}, cx);
};

beforeAll(() => setRecordElements(true));

describe("choose another one, then this one again", () => {
  it("a row of choices (form.js)", async () => {
    const { segmented } = await load("form.js");
    const picked: string[] = [];
    const choices = [
      ["a", "A"],
      ["b", "B"],
    ];
    const row = segmented(T, "seg", choices, "a", (_cx: Any, v: string) =>
      picked.push(v),
    );
    press(row, "seg-a"); // the one already chosen: nothing
    press(row, "seg-b");
    press(row, "seg-a");
    expect(picked).toEqual(["b", "a"]);
  });

  it("an Assimilation on the map (mapview.js)", async () => {
    const map = await load("mapview.js");
    const S = (globalThis as Any).__fvMap;
    S.assim = {
      assimilations: ["one", "two"].map((id) => ({
        id,
        project: "p",
        fleet: "local",
        title: id,
        state: "open",
      })),
    };
    S.assimSel = null;
    const draw = () =>
      map.reaSector(T, { ox: 0, oy: 0, iw: 1000, ih: 800 } as Any);
    press(draw(), "mp-map-cube-0");
    const first = S.assimSel;
    const drawn = draw(); // the first one is drawn as chosen
    press(drawn, "mp-map-cube-1");
    press(drawn, "mp-map-cube-0");
    expect(S.assimSel).toBe(first);
  });

  it("a pull request in the list (prs.js)", async () => {
    const prs = await load("prs.js");
    setExecHandler(async () => ({
      code: 0,
      stdout: JSON.stringify(
        ["T1", "T2"].map((item) => ({ item, url: `https://x/${item}` })),
      ),
      stderr: "",
    }));
    const p = { slug: "local:press", name: "press", fleet: "local" };
    prs.loadPrs(cx, p);
    await Promise.all(spawned);
    press(prs.prList(T, p), "mp-pr-T1");
    const drawn = prs.prList(T, p); // T1 is drawn as open
    press(drawn, "mp-pr-T2");
    press(drawn, "mp-pr-T1");
    // An open one stands in a box of its own, with its details under it; a closed one is its own line.
    expect(childrenOf(prs.prList(T, p)).map(idOf)).toEqual(["", "mp-pr-T2"]);
  });

  it("the sandbox, On then Off (sandboxpick.js)", async () => {
    const box = await load("sandboxpick.js");
    const asked: string[] = [];
    let value = "off";
    setExecHandler(async (_cmd, args) => {
      const a = args ?? [];
      const want = a[a.indexOf("sandbox") + 1] ?? "";
      if (want === "on" || want === "off") {
        asked.push(want);
        value = want;
      }
      return {
        code: 0,
        stdout: JSON.stringify({ sandbox: value, available: true }),
        stderr: "",
      };
    });
    sharedStore.set(box.SANDBOX_KEY, { value: "off", available: true });
    const card = box.sandboxCard(T);
    press(card, "mp-set-sandbox-on");
    press(card, "mp-set-sandbox-off");
    await box.sandboxSettled();
    expect(asked).toEqual(["on", "off"]);
  });
});

describe("a fast double press", () => {
  it("a switch in a form ends where it began (form.js)", async () => {
    const form = await load("form.js");
    const f = new form.Form();
    f.p = { kind: "vm-add" };
    f.values = { sudo: false };
    f.data = { projects: [], machines: [], secrets: [] };
    f.inputs = {};
    f.spec = {
      title: "New Machine",
      submit: "Add",
      fields: [{ key: "sudo", label: "Sudo", type: "switch" }],
    };
    const drawn = f.render();
    press(drawn, "mp-f-sw-sudo");
    press(drawn, "mp-f-sw-sudo");
    expect(f.values.sudo).toBe(false);
  });

  it("a mail's check mark ends where it began (mailbox.js)", async () => {
    const mb = await load("mailbox.js");
    mb.forgetMailbox();
    sharedStore.set(
      mb.MAILBOX_SAVED_KEY,
      mb.compactMailbox(
        {
          items: [
            {
              id: "local:x:r1",
              legacy: "local:x:r1",
              slug: "local:x",
              kind: "ask",
              auto: false,
              from: "a",
              text: "May I?",
              ts: new Date().toISOString(),
              proj: { slug: "local:x", name: "x", fleet: "local", agents: [] },
            },
          ],
          doneIds: new Set(),
          snooze: {},
        },
        new Date(),
      ),
    );
    const idle = { ...cx, spawn: () => ({ is_done: () => false }) };
    const ws = { navMark: (el: unknown) => el };
    const draw = () => mb.mailboxView(ws, T, idle);
    const isCheck = (id: string) => id.endsWith("-chk");
    // The list shows what needs the owner: marked done it leaves the list, marked open again it is back.
    const drawn = draw();
    press(drawn, isCheck);
    expect(find(draw(), isCheck)).toBeNull();
    press(drawn, isCheck);
    expect(find(draw(), isCheck)).not.toBeNull();
  });
});
