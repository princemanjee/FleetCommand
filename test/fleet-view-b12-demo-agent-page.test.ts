// Bug B12 (P10.SS1.SH1.T16, mirrored as P2.SS1.SH1.T4): with demo mode on, a demo agent's page sent real fleetctl
// commands. Start ran `fleetctl watch reset-restarts`, the risk buttons and the Auto-restart switch ran
// `fleetctl agent set --risk / --autorestart`, and the machine access and sudo switches ran `agent set --machines
// --sudo`. The page is rendered through FleetView's stub harness (herdr-mod-mock, element recording on), each
// control's click handler is called, and every program the mod would start is caught: demo mode must start none.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  hcThrough,
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  runCalls,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
// Every element in the tree whose id is `id`.
function byId(root: unknown, id: string, seen = new Set<unknown>()): unknown[] {
  if (!root || typeof root !== "function" || seen.has(root)) return [];
  seen.add(root);
  const out: unknown[] = [];
  for (const [n, a] of ops(root)) {
    if (n === "id" && a[0] === id) out.push(root);
    if (n === "child") out.push(...byId(a[0], id, seen));
    if (n === "children")
      for (const c of (a[0] as unknown[]) ?? []) out.push(...byId(c, id, seen));
  }
  return out;
}
const clickOf = (e: unknown) =>
  ops(e).find(([n]) => n === "on_click")?.[1][0] as
    | ((ev: unknown, cx: unknown) => void)
    | undefined;

const theme = new Proxy({} as Record<string, string>, {
  get: () => "#808080",
});
const cx = {
  notify: () => {},
  stop_propagation: () => {},
  spawn: (fn: (c: unknown) => unknown) => fn(cx),
  timer: { after: (_ms: number, fn: () => void) => fn() },
};

const programs: string[][] = [];
const settle = () => new Promise((r) => setTimeout(r, 50));

describe("demo mode: a demo agent's page changes nothing outside the screen (B12)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let ws: any, lib: any, demo: any;
  beforeAll(async () => {
    lib = await load("lib.js");
    demo = await load("demo.js");
    ws = await load("workspace.js");
    setRecordElements(true);
  });
  afterAll(() => {
    setRecordElements(false);
    resetSharedStore();
  });
  beforeEach(() => {
    programs.length = 0;
    hcThrough.length = 0;
    runCalls.length = 0;
    resetSharedStore();
    sharedStore.set("mp.demo", true);
    setExecHandler(
      async (command, args) => {
        programs.push([command, ...(args ?? [])]);
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );
  });

  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  async function page(project: any, name: string) {
    const machines = await lib.loadMachines();
    const w = Object.create(ws.Workspace.prototype);
    Object.assign(w, {
      machines,
      projects: [],
      events: [],
      width: 1200,
      contentW: () => 1100,
      reload: () => {},
    });
    const p = structuredClone(project);
    return { el: w.agentPage(theme, p, name), w, p };
  }
  const click = (root: unknown, id: string) => {
    const [el] = byId(root, id);
    expect(el).toBeDefined();
    const fn = clickOf(el);
    expect(fn).toBeDefined();
    fn?.({}, cx);
  };

  for (const which of ["architect", "infra-scout"]) {
    it(`loose agent ${which}: Start, risk, Auto-restart and machine access start no program`, async () => {
      const proj = demo.DEMO_LOOSE.find(
        (x: { agents: Array<{ name: string }> }) => x.agents[0]?.name === which,
      );
      const { el } = await page(proj, which);
      click(el, "mp-ag-start");
      for (const r of ["careful", "balanced", "autonomous"]) {
        const seg = byId(el, `mp-ag-risk-${r}`)[0];
        clickOf(seg)?.({}, cx);
      }
      click(el, "mp-ag-auto-sw");
      click(el, "mp-ag-acc-on-0");
      click(el, "mp-ag-acc-su-0");
      await settle();
      expect(programs).toEqual([]);
      expect(hcThrough).toEqual([]);
    });
  }

  it("project agent deploy-agent: risk, Auto-restart and machine access start no program", async () => {
    const proj = await lib.loadProject(demo.DEMO_PROJECT.slug);
    const name = "deploy-agent";
    const { el } = await page(proj, name);
    for (const r of ["careful", "balanced", "autonomous"])
      clickOf(byId(el, `mp-ag-risk-${r}`)[0])?.({}, cx);
    click(el, "mp-ag-auto-sw");
    click(el, "mp-ag-acc-on-0");
    click(el, "mp-ag-acc-su-0");
    await settle();
    expect(programs).toEqual([]);
    expect(hcThrough).toEqual([]);
  });

  it("the changes show on the demo page: risk and Auto-restart are kept in memory", async () => {
    const proj = demo.DEMO_LOOSE[0];
    const { el, p } = await page(proj, "architect");
    const before = p.agents[0].autorestart === true;
    click(el, "mp-ag-auto-sw");
    clickOf(byId(el, "mp-ag-risk-autonomous")[0])?.({}, cx);
    await settle();
    expect(p.agents[0].autorestart).toBe(!before);
    expect(p.agents[0].risk).toBe("autonomous");
    expect(programs).toEqual([]);
  });

  it("Start dispatches nothing in demo mode, even for an agent with a Task", async () => {
    const proj = structuredClone(demo.DEMO_LOOSE[0]);
    proj.tasks = [
      {
        id: "P1.SS1.SH1.T1",
        title: "Review",
        status: "todo",
        agent: "architect",
      },
    ];
    expect(lib.startAgent(proj, proj.agents[0])).toBe(false);
    await settle();
    expect(programs).toEqual([]);
  });
});
