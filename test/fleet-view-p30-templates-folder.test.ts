// Plan task P30.SS2.SH4.T1 (ticket F1): Agents > Templates, "This project" saves in that project. The page waits
// for the project's folder (straight after a start the projects are not read yet); with none found it says why and
// sends nothing, never a call that would write in FleetView's own folder. A fake fleetctl records every call.
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );

let V: Mod;
let BV: Mod;
let B: Mod;
let lib: Mod;
beforeAll(async () => {
  lib = await load("lib.js");
  B = await load("buildermodel.js");
  BV = await load("builderview.js");
  V = await load("templatesview.js");
});

// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const state = (name: string) => (globalThis as any)[name];
const FOLDER = "/work/proj";
let listed: Array<{ name: string; path: string }> = [];
let calls: string[][] = [];

const show = {
  slug: "builder",
  title: "Builder agent",
  source: "built-in",
  path: "agents/templates/builder.toml",
  fields: { role: "builds", class: "claude-code", effort: "medium" },
  check: { ok: true, problems: [] },
  skills: [],
  load: {},
};

beforeEach(() => {
  resetSharedStore();
  lib.clearSpacedockCache();
  listed = [{ name: "Proj", path: FOLDER }];
  calls = [];
  setExecHandler(async (_command, args = []) => {
    const all = args.map(String);
    const at = all.findIndex((w) =>
      ["--fleet", "agent", "spacedock"].includes(w),
    );
    const words = at < 0 ? all : all.slice(at);
    calls.push(words);
    const text = words.join(" ");
    const out = text.includes("spacedock ls")
      ? JSON.stringify(listed)
      : text.includes("template list")
        ? JSON.stringify({ templates: [{ slug: "builder" }] })
        : text.includes("template show")
          ? JSON.stringify(show)
          : text.includes("template set")
            ? `Template builder updated in ${FOLDER}/.fleet/agents/builder.toml`
            : "[]";
    return { code: 0, stdout: out, stderr: "" };
  });
  startState();
});

/**
 * Both pages' state as after a start, on the objects the pages hold. Where bun shares modules between the files of one
 * run, an earlier file leaves its own behind: its text boxes then write their empty values over the draft set here.
 */
function startState() {
  Object.assign(state("__fvTemplates"), {
    slug: null,
    root: "",
    fleet: "local",
    folderErr: "",
    rows: [],
    listErr: "",
    listAt: 0,
    busy: false,
    sel: null,
    show: null,
    showErr: "",
    showBusy: false,
    draft: null,
    orig: null,
    scope: "project",
    saving: false,
    result: null,
    refusal: null,
    refusedBy: undefined,
    inputs: {},
    ask: 0,
    first: null,
  });
  Object.assign(state("__fvBuilder"), {
    open: false,
    way: "page",
    draft: B.blankDraft(),
    scope: "project",
    inputs: {},
    ask: 0,
    step: 0,
    drafting: false,
    draftErr: "",
    drafted: null,
    kits: null,
    kitErr: "",
    kitBusy: false,
    preview: null,
    pvKey: "",
    pvWanted: "",
    pvBusy: false,
    pvAt: 0,
    root: "",
    rows: [],
    saving: false,
    saved: null,
    saveErr: "",
    usedOn: null,
    useErr: "",
    using: false,
    fleet: "local",
    slug: null,
  });
}

const open = async (slug: string) => {
  sharedStore.set("mp.view", { kind: "templates", slug });
  await V.loadTemplates({ force: true });
};
const change = () => {
  state("__fvTemplates").draft.effort = "high";
};
const sent = (verb: string) =>
  calls.filter((c) => c.join(" ").includes(`template ${verb}`));
const rootOf = (c: string[]) => c[c.indexOf("--root") + 1];

describe("This project saves in that project", () => {
  it("waits for a folder that is not read yet, and saves there", async () => {
    await open("local:Proj");
    change();
    await V.saveTemplate();
    expect(sent("set").map(rootOf)).toEqual([FOLDER]);
    for (const c of [...sent("list"), ...sent("show")])
      expect(rootOf(c)).toBe(FOLDER);
    expect(state("__fvTemplates").result.line).toBe(
      `Saved to this project: ${FOLDER}/.fleet/agents/builder.toml`,
    );
  });

  it("says why and sends nothing when the folder cannot be found", async () => {
    listed = [];
    await open("local:Proj");
    change();
    await V.saveTemplate();
    expect(sent("set")).toEqual([]);
    expect(state("__fvTemplates").refusal.join(" ")).toContain(
      "the folder of Proj on this computer could not be found",
    );
  });

  it("asks again at Save, so a folder found later is used", async () => {
    listed = [];
    await open("local:Proj");
    change();
    listed = [{ name: "Proj", path: FOLDER }];
    lib.resetReads();
    await V.saveTemplate();
    expect(sent("set").map(rootOf)).toEqual([FOLDER]);
  });

  it("refuses for a terminal space, which has no project folder", async () => {
    await open("herdr-fleet-hq");
    change();
    await V.saveTemplate();
    expect(sent("set")).toEqual([]);
    expect(state("__fvTemplates").refusal.join(" ")).toContain("has no folder");
  });

  it("saves on the machine that holds the project", async () => {
    await open("pc:Proj");
    change();
    await V.saveTemplate();
    for (const c of [...sent("list"), ...sent("show"), ...sent("set")])
      expect(c.slice(0, 2)).toEqual(["--fleet", "pc"]);
    expect(sent("set").map(rootOf)).toEqual([FOLDER]);
  });

  it("waits for the projects before saying there is none", async () => {
    listed = [];
    setTimeout(() => {
      listed = [{ name: "Proj", path: FOLDER }];
      lib.resetReads();
      state("__fvStoreReset")?.(); // the kept fleet answer too, as a new one arriving
    }, 100);
    await V.loadTemplates({ force: true });
    expect(state("__fvTemplates").slug).toBe("local:Proj");
    expect(state("__fvTemplates").root).toBe(FOLDER);
  });

  const saveWithNoFolder = async () => {
    listed = [];
    const S = state("__fvBuilder");
    BV.openBuilder({ slug: "local:Proj", root: "", rows: [] });
    Object.assign(S.draft, { slug: "helper", role: "helps", done: "helped" });
    S.preview = { ok: true, problems: [], refused: "" };
    S.pvKey = JSON.stringify(B.newCall(S.draft, { dryRun: true, root: "" }));
    expect(B.saveBlockers(S.draft, S.preview)).toEqual([]);
    await BV.saveAgent();
    expect(sent("new")).toEqual([]);
    expect(S.saveErr).toContain("could not be found");
  };

  it(
    "the New agent builder does not save for a project with no folder",
    saveWithNoFolder,
  );

  it("and says so too after another file's builder left its boxes behind", async () => {
    const box = { value: () => "", set_value: () => {} };
    const inputs = { slug: box, title: box, role: box, model: box, done: box };
    Object.assign(state("__fvBuilder"), { open: true, saving: true, inputs });
    startState();
    await saveWithNoFolder();
  });
});
