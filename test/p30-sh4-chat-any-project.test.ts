// Task P30.SS2.SH4.T17: the owner, 29 Dec, "why are the chat window smissing messages again??". The window stood on the
// project mempalace, and the chat whose pill said First Mate listed mempalace's empty chat. While the pill is the First
// Mate or the Orchestrator the lines are FleetCommand's, whatever project is open, and no line of one conversation is
// drawn in the other.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  setHomes,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );

const ASKED = "Where are we?";
const TOLD = "All ships are on course.";
const TEAM = "mempalace team line";
const FM = [ASKED, TOLD];

let tmp = "";
let lib: Any;
let chatMod: Any;
let undo: () => void = () => {};
const slugs: Record<string, string> = {};
const prevHome = process.env.FLEET_HOME;

const freshChat = () => {
  let input = "";
  const c: Any = Object.create(chatMod.Chat.prototype);
  Object.assign(c, {
    project: null,
    events: [],
    sent: [],
    tab: "chat",
    filter: null,
    pair: null,
    fmTo: null,
    draft: "",
    scroll: { scroll_to_item: () => {} },
    input: {
      set_value: (v: string) => {
        input = v;
      },
      value: () => input,
      focus: () => {},
    },
  });
  return c;
};
const cx: Any = {
  notify() {},
  spawn: (f: (cx: unknown) => Promise<unknown>) =>
    Promise.resolve().then(() => f(cx)),
  timer: { after: () => {}, every: () => ({ cancel() {} }) },
};
const texts = (c: Any): string[] => c.visible().map((e: Any) => e.text);
const open = (name: string) => sharedStore.set("mp.project", slugs[name]);
const mate = () => ({ name: "first-mate", address: "t7", machine: null });
const orchestrator = () => ({
  name: "orchestrator",
  address: "t8",
  machine: null,
  role: "orchestrator",
});
/** The window on the project `name`, its lines read. */
async function on(name: string, c: Any = freshChat()) {
  open(name);
  await c.reload(cx);
  return c;
}

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-p30-sh4-t17-")));
  process.env.FLEET_HOME = joinPath(p, tmp, "home");
  const repos = ["FleetCommand", "mempalace"].map((name) => ({
    name,
    path: joinPath(p, tmp, name),
  }));
  for (const r of repos) {
    spawnSync("git", ["init", "-q", r.path]);
    await commission(r.path);
  }
  const [fc, mp] = repos.map((r) => r.path) as [string, string];
  await say(fc, "ty", "first-mate", ASKED);
  await say(fc, "first-mate", "admiral", TOLD);
  await say(mp, "ty", "all", TEAM);
  lib = await load("lib.js");
  chatMod = await load("chat.js");
  undo = keepModState();
  setHomes({
    home: joinPath(p, tmp, "user-home"),
    appHome: joinPath(p, tmp, "app-home"),
  });
  const fh = lib.fleetHome();
  mkdirSync(fh, { recursive: true });
  writeFileSync(joinPath(p, fh, "spacedocks.json"), JSON.stringify(repos));
  lib.clearSpacedockCache();
  resetSharedStore();
  const V = getVersion();
  setExecHandler(async (_c, args = []) => {
    const ok = (o: unknown) => ({
      code: 0,
      stdout: JSON.stringify(o),
      stderr: "",
    });
    if (args[0] === "fleet")
      return ok({
        fleets: [
          {
            name: "local",
            local: true,
            version: V,
            reachable: true,
            compatible: true,
          },
        ],
      });
    if (args[0] === "spacedock") return ok(repos);
    return ok([]);
  });
  for (const s of (await lib.listSpacedockGroups()).flatMap(
    (x: Any) => x.spacedocks,
  ))
    slugs[s.name] = s.slug;
});
beforeEach(() => {
  sharedStore.delete("mp.fmTalk");
  sharedStore.delete("mp.view");
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  setHomes({ home: null, appHome: null });
  undo();
  rmSync(tmp, { recursive: true, force: true });
});

describe("T17: the pill is the First Mate and another project is open", () => {
  it("choosing the First Mate on another project lists FleetCommand's lines", async () => {
    const c = await on("mempalace");
    expect(texts(c)).toEqual([TEAM]);
    c.writeTo("first-mate", cx);
    // Before the next read: no line of the project's chat under the First Mate's pill.
    expect(texts(c)).toEqual([]);
    await c.reload(cx);
    expect(c.project.name).toBe("mempalace");
    expect(texts(c)).toEqual(FM);
  });

  it("× goes back to the open project's team chat, and so does choosing the team", async () => {
    for (const leave of ["x", "team"]) {
      const c = await on("mempalace");
      c.writeTo("first-mate", cx);
      await c.reload(cx);
      if (leave === "x") c.leaveFirstMate();
      else c.writeTo("team", cx);
      expect(c.firstMateHome()).toBe(false);
      expect(c.fmLeft).toBeFalsy();
      expect(texts(c)).toEqual([]);
      await c.reload(cx);
      expect(texts(c)).toEqual([TEAM]);
    }
  });

  it("the Orchestrator, then the First Mate again: the conversation stays", async () => {
    const c = await on("mempalace");
    c.writeTo("orchestrator", cx);
    await c.reload(cx);
    expect(texts(c)).toEqual(FM);
    c.writeTo("first-mate", cx);
    expect(texts(c)).toEqual(FM);
  });

  it("× on the Orchestrator's pill with a project open does not lock the pill out", async () => {
    const c = await on("mempalace");
    c.fmTo = orchestrator();
    c.leaveFirstMate();
    expect(c.fmLeft).toBeFalsy();
  });

  it("a change of project keeps the conversation", async () => {
    const c = await on("FleetCommand");
    c.fmTo = mate();
    await c.reload(cx);
    expect(texts(c)).toEqual(FM);
    await on("mempalace", c);
    expect(texts(c)).toEqual(FM);
    await on("FleetCommand", c);
    expect(texts(c)).toEqual(FM);
  });

  it("after a restart of the window on another project", async () => {
    open("mempalace");
    const c = freshChat();
    c.fmTo = mate();
    await c.reload(cx);
    expect(texts(c)).toEqual(FM);
  });

  it("a team line of the project that is still on its way is not drawn in the conversation, nor after", async () => {
    const c = await on("mempalace");
    c.sent = [
      {
        ...lib.sentLine([], "all", "on its way"),
        of: c.project.slug,
      },
    ];
    expect(texts(c)).toEqual([TEAM, "on its way"]);
    c.writeTo("first-mate", cx);
    await c.reload(cx);
    expect(texts(c)).toEqual(FM);
    await on("FleetCommand", c);
    c.leaveFirstMate();
    await c.reload(cx);
    expect(texts(c)).not.toContain("on its way");
  });

  it("a line to the First Mate is kept in FleetCommand, not in the open project", async () => {
    const c = await on("mempalace");
    c.fmTo = mate();
    expect(await c.firstMateSlug()).toBe(slugs.FleetCommand);
    await c.reload(cx);
    expect(c.firstMateSlugNow()).toBe(slugs.FleetCommand);
  });
});
