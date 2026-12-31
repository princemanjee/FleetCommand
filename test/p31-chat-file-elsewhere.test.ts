// Task P31.SS1.SH1.T36: the owner, 30 Dec 2026, after a click on a picture that lies on the Mac: "if a link to a file
// is on anbother machine, then download it to a local temp folder and open it in a local viewer". A click on a file of
// the chat fetches it (`fleetctl chat fetch`) from the machine it lies on and opens the copy. Two throwaway fleet homes
// stand for two machines: a stand-in core runs the other one's `chat give` for real, with a folder that only that
// machine knows as /Users/me (a Mac) or C:\Users\me (Windows). All names and files are made up.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  fetchedName,
  giveFile,
  runChatFetch,
  toHex,
} from "../src/chat-fetch.ts";
import {
  CARRY_CHUNK,
  CHAT_FILE_MAX,
  runChatCommand,
} from "../src/chat-files.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { walk } from "../src/screen-check-host.ts";
import { getVersion } from "../src/version.ts";
import {
  keepModState,
  setExecHandler,
  setHomes,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const p = { platform: process.platform as Platform };
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const { Chat } = await load("chat.js");
const refs = await load("textrefs.js");
const putBack = keepModState();
afterAll(() => putBack());

let tree = "";
let there = "";
let temp = "";
beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), "fc-p31t36-"));
  there = join(tree, "there");
  temp = join(tree, "temp");
  for (const d of [there, temp, join(tree, "home-a"), join(tree, "home-b")])
    mkdirSync(d);
});
afterEach(() => rmSync(tree, { recursive: true, force: true }));

interface Other {
  state?: string;
  /** It gives no answer although the core lists it as connected. */
  dead?: boolean;
  /** Its fleetctl is from before `chat give`. */
  old?: boolean;
  os?: "mac" | "windows";
}
const FAR = { mac: "/Users/me/", windows: "C:\\Users\\me\\" };

/** A core with these machines; each runs `fleetctl chat give` for real, in a fleet home of its own. */
function core(machines: Record<string, Other>) {
  const asked: { on: string; argv: string[] }[] = [];
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  const reply = (stdout: string, code = 0, stderr = "") => ({
    code,
    signal: null,
    ms: 1,
    stdout: b64(stdout),
    stderr: b64(stderr),
    timed_out: false,
    truncated: false,
  });
  const request = async (method: string, params?: unknown) => {
    const q = (params ?? {}) as Record<string, Any>;
    if (method === "hello") return { generation: 1 };
    if (method === "machine.list")
      return {
        machines: Object.entries(machines).map(([name, m]) => ({
          host: name,
          id: name,
          name,
          state: m.state ?? "connected",
          target: name,
        })),
      };
    if (method !== "machine.exec") throw new Error(`unexpected ${method}`);
    const m = machines[q.on] as Other;
    if (m.dead) throw new Error("no answer within 20 s");
    if (q.argv[1] === "--version") return reply(`${getVersion()}\n`);
    const argv = q.argv.slice(1) as string[];
    asked.push({ on: q.on, argv: [...argv] });
    const out: string[] = [];
    const err: string[] = [];
    const o = {
      out: (l: string) => out.push(`${l}\n`),
      err: (l: string) => err.push(`${l}\n`),
      fleetHome: join(tree, "home-b"),
    };
    if (m.old) return reply("", runChatCommand(argv.slice(1), o), err.join(""));
    // That machine's own folder is `there` on this disk; a path of another shape is refused as it would refuse it.
    const far = FAR[m.os ?? "mac"];
    const path = Buffer.from(argv[3] ?? "", "hex").toString("utf8");
    const own = path.startsWith(far);
    if (own) argv[3] = toHex(join(there, path.slice(far.length)));
    const platform = m.os === "windows" ? "win32" : "darwin";
    const code = await runChatFetch(argv.slice(1), {
      ...o,
      ...(own ? {} : { platform }),
    });
    return reply(out.join(""), code, err.join(""));
  };
  const session: HcSession = { request, close: () => {} };
  return { asked, connect: async () => session };
}
type Core = ReturnType<typeof core>;
const carried = (c: Core) => c.asked.filter((a) => a.argv.includes("--part"));

async function fleetctl(c: Core, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runChatFetch(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    connect: c.connect,
    fleetHome: join(tree, "home-a"),
    temp,
  });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}
const fetchIt = (c: Core, path: string, from?: string) =>
  fleetctl(c, [
    "fetch",
    "--hex",
    toHex(path),
    ...(from ? ["--from", from] : []),
    "--json",
  ]);

type Os = "macos" | "windows" | "linux";
/** The chat's panel, whose fleetctl is the real command on the fleet `c`; `ran`: every other program it started. */
function panel(c: Core, os: Os = "linux") {
  const ran: string[][] = [];
  const notes: string[] = [];
  const home = { macos: "/Users/x", windows: "C:/Users/x", linux: "/home/x" };
  setHomes({ home: home[os], appHome: "/srv/app" });
  setExecHandler(
    async (cmd: string, args: string[] = []) => {
      const at = args.indexOf("chat");
      if (at >= 0) return fleetctl(c, args.slice(at + 1));
      ran.push([cmd, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    { raw: true },
  );
  const chat: Any = Object.create(Chat.prototype);
  Object.assign(chat, { thumbs: new Map(), picNote: null });
  chat.fileThere = async () => false; // this machine does not have it
  const cx: Any = {
    notify: () => {
      if (chat.picNote) notes.push(chat.picNote);
    },
    stop_propagation() {},
  };
  return { chat, cx, ran, notes };
}
const named = (path: string) => ({
  name: path.split(/[\\/]/).at(-1) as string,
  path,
  size: 9,
});

describe("a click on a file that lies on another machine", () => {
  it("fetches it into a folder of its own in the temporary folder and opens it there", async () => {
    const bytes = new Uint8Array(CARRY_CHUNK + 5).map((_, i) => (i * 7) & 255);
    writeFileSync(join(there, "shot.png"), bytes);
    const c = core({ mac: {} });
    const { chat, cx, ran, notes } = panel(c);
    await chat.openFile(named("/Users/me/shot.png"), cx, "mac");
    expect(notes).toEqual(["Fetching shot.png from mac…"]);
    expect(chat.picNote).toBeNull();
    expect(ran.length).toBe(1);
    const [opener, path, ...more] = ran[0] as string[];
    expect(opener).toBe("xdg-open");
    expect(more).toEqual([]);
    expect(path?.startsWith(temp)).toBe(true);
    expect(readdirSync(dirname(path as string))).toEqual(["shot.png"]);
    expect(new Uint8Array(readFileSync(path as string))).toEqual(bytes);
    expect(carried(c).length).toBe(2);
  });

  it("a second click on the same file carries nothing and opens the same copy; a changed file is carried again", async () => {
    writeFileSync(join(there, "shot.png"), "one");
    const c = core({ mac: {} });
    const { chat, cx, ran } = panel(c);
    const f = named("/Users/me/shot.png");
    await chat.openFile(f, cx, "mac");
    await chat.openFile(f, cx, "mac");
    expect(carried(c).length).toBe(1);
    expect(ran[1]).toEqual(ran[0] as string[]);
    writeFileSync(join(there, "shot.png"), "two");
    await chat.openFile(f, cx, "mac");
    expect(carried(c).length).toBe(2);
    expect(readFileSync(ran[2]?.at(-1) as string, "utf8")).toBe("two");
  });

  it("two clicks at once fetch it once", async () => {
    writeFileSync(join(there, "shot.png"), "one");
    const c = core({ mac: {} });
    const { chat, cx, ran } = panel(c);
    const f = named("/Users/me/shot.png");
    await Promise.all([chat.openFile(f, cx, "mac"), chat.openFile(f, cx)]);
    expect(carried(c).length).toBe(1);
    expect(ran.length).toBe(1);
  });

  it("with the line's machine not known, the path's shape picks among the fleet's, and the line names it", async () => {
    writeFileSync(join(there, "shot.png"), "one");
    const c = core({ rog: { os: "windows" }, mac: {} });
    const { chat, cx, ran, notes } = panel(c);
    await chat.openFile(named("/Users/me/shot.png"), cx);
    expect(notes[0]).toBe("Fetching shot.png from the machine it lies on…");
    expect(chat.picNote).toBe("shot.png was fetched from mac.");
    expect(ran.length).toBe(1);
    expect(carried(c).map((a) => a.on)).toEqual(["mac"]);
    // The line came from a machine that has no such paths: the same.
    await chat.openFile(named("C:\\Users\\me\\shot.png"), cx, "mac");
    expect(chat.picNote).toBe("shot.png was fetched from rog.");
  });

  it("a program is fetched and not started: its folder is shown", async () => {
    const kinds =
      "exe bat cmd ps1 sh command app msi lnk scr js vbs jar reg hta com desktop url".split(
        " ",
      );
    const c = core({ mac: {} });
    for (const name of [...kinds.map((k) => `x.${k}`), "run", "a.png.EXE"]) {
      writeFileSync(join(there, name), "echo hi");
      for (const [os, show] of [
        ["macos", ["open", "-R"]],
        ["windows", ["explorer.exe", "/select,"]],
        ["linux", ["xdg-open"]],
      ] as const) {
        // The copy lies on this computer: Linux's folder is cut from its path at "/", which a Windows path has not.
        if (os === "linux" && process.platform === "win32") continue;
        const { chat, cx, ran } = panel(c, os);
        await chat.openFile(named(`/Users/me/${name}`), cx, "mac");
        expect(ran.length).toBe(1);
        expect(ran[0]?.slice(0, -1)).toEqual([...show]);
        expect(ran[0]?.at(-1)?.endsWith(name)).toBe(os !== "linux");
        expect(chat.picNote).toContain("was not started: its folder is shown");
      }
    }
  });

  it("a hostile name runs nothing: it crosses as hexadecimal and the copy's name is plain", async () => {
    const c = core({ mac: {} });
    const names = [
      "a b.png",
      "a&calc&.png",
      "it's.png",
      "$(touch x).png",
      "`id`.png",
      "a;b,c%PATH%^.png",
      ...(process.platform === "win32" ? [] : [`q"u'o.png`, "a|b>c.png"]),
    ];
    for (const name of names) {
      writeFileSync(join(there, name), name);
      const { chat, cx, ran } = panel(c);
      await chat.openFile(named(`/Users/me/${name}`), cx, "mac");
      expect(ran.length).toBe(1);
      const path = ran[0]?.at(-1) as string;
      expect(ran[0]).toEqual(["xdg-open", path]);
      expect(path.slice(temp.length)).toMatch(/^[\w \\/.()-]+\.png$/);
      expect(readFileSync(path, "utf8")).toBe(name);
    }
    for (const { argv } of c.asked)
      expect(argv.join(" ")).toMatch(
        /^chat give --hex [0-9a-f]+( --part \d+)?$/,
      );
  });

  it("a name with .. in it writes nowhere but its own folder", async () => {
    mkdirSync(join(there, "sub"));
    writeFileSync(join(there, "x.png"), "up");
    const c = core({ mac: {} });
    const r = await fetchIt(c, "/Users/me/sub/../x.png", "mac");
    const f = JSON.parse(r.stdout);
    expect(f.path.startsWith(temp)).toBe(true);
    expect(f.path).not.toContain("..");
    expect(fetchedName("/a/..")).toBe("file");
    expect(fetchedName("C:\\a\\..\\..\\con.png")).toBe("_con.png");
    expect(fetchedName(`/a/${"n".repeat(300)}.exe`)).toEndWith(".exe");
  });

  it("a network path is not asked for, here or there", async () => {
    const c = core({ mac: {} });
    for (const path of ["\\\\evil\\share\\x.png", "//evil/share/x.png"]) {
      const { chat, cx, ran } = panel(c, "windows");
      chat.fileThere = () => {
        throw new Error("asked");
      };
      await chat.openFile(named(path), cx, "mac");
      expect(chat.picNote).toContain("network path");
      expect(ran).toEqual([]);
      expect((await fetchIt(c, path, "mac")).code).toBe(1);
      expect(giveFile(path, { platform: "win32" })).toEqual({ error: "shape" });
    }
    expect(c.asked).toEqual([]);
  });
});

describe("a file that cannot be fetched: the line says why, and nothing opens", () => {
  async function lineFor(
    machines: Record<string, Other>,
    path: string,
    from: string | null,
  ) {
    const { chat, cx, ran } = panel(core(machines));
    await chat.openFile(named(path), cx, from);
    expect(ran).toEqual([]);
    expect(existsSync(join(temp, "x.png"))).toBe(false);
    return chat.picNote;
  }
  const X = "/Users/me/x.png";

  it("the machine is off", async () => {
    const off =
      "mac is off or cannot be reached, so x.png could not be fetched from there.";
    expect(await lineFor({ mac: { dead: true } }, X, "mac")).toBe(off);
    expect(await lineFor({ mac: { state: "unreachable" } }, X, null)).toBe(off);
  });

  it("the file is gone", async () => {
    expect(await lineFor({ mac: {} }, X, "mac")).toBe(
      "x.png is gone: it is not on mac.",
    );
    expect(
      await lineFor({ mac: {}, pc: { state: "unreachable" } }, X, null),
    ).toBe(
      "x.png is gone: it is not on mac. pc is off or cannot be reached, so x.png could not be fetched from there.",
    );
  });

  it("the file is over the limit", async () => {
    writeFileSync(join(there, "x.png"), "");
    truncateSync(join(there, "x.png"), CHAT_FILE_MAX + 1024 * 1024);
    expect(await lineFor({ mac: {} }, X, "mac")).toBe(
      "x.png on mac is 11.0 MB; the chat fetches files up to 10.0 MB.",
    );
  });

  it("it is a folder, or the other FleetCommand is older", async () => {
    mkdirSync(join(there, "x.png"));
    expect(await lineFor({ mac: {} }, X, "mac")).toBe(
      "x.png on mac is a folder, not a file.",
    );
    expect(await lineFor({ mac: { old: true } }, X, "mac")).toContain(
      "FleetCommand on mac is older",
    );
  });

  it("no machine has a path of that shape", async () => {
    expect(await lineFor({ rog: { os: "windows" } }, X, null)).toContain(
      "no other machine of the fleet has a path like this",
    );
  });
});

describe("a full path in a message's words", () => {
  const t = new Proxy({}, { get: () => "#888" });
  function row(text: string, from = "first-mate", src = "mac:demo") {
    const c = Object.create(Chat.prototype) as Any;
    Object.assign(c, {
      project: { slug: "demo", name: "demo", agents: [], tasks: [] },
      thumbs: new Map(),
      w: 400,
    });
    const opened: Any[] = [];
    c.openFile = (f: Any, _cx: Any, on: Any) => opened.push([f.path, on]);
    const e = {
      id: "e1",
      ts: "2026-12-30T20:05:00Z",
      type: "message",
      from,
      to: "all",
      text,
      src,
    };
    setRecordElements(true);
    try {
      const links = walk(c.item(t, e, 0, null)).flatMap((el) =>
        (el as Any).__ops.filter(([n]: [string]) => n === "on_link_click"),
      );
      return { opened, click: (url: string) => links[0][1][0](url, {}), links };
    } finally {
      setRecordElements(false);
    }
  }

  it("is a link in plain words, in an answer and in the owner's own line; a click opens that file from the line's machine", () => {
    for (const [text, from] of [
      ["The picture is /Users/me/shot.png.", "first-mate"],
      ["**Done.** See `/Users/me/shot.png`", "first-mate"],
      ["look at /Users/me/shot.png:12 please", "ty"],
    ] as const) {
      const { opened, click } = row(text, from);
      click("fc:0");
      expect(opened).toEqual([["/Users/me/shot.png", "mac"]]);
    }
    const mine = row("see /Users/me/shot.png", "first-mate", "local:demo");
    mine.click("fc:0");
    expect(mine.opened).toEqual([["/Users/me/shot.png", null]]);
  });

  it("words without one are drawn as before", () => {
    expect(row("Landed, 3/4 done").links).toEqual([]);
  });

  it("an answer keeps its shape: only paths by themselves become links", () => {
    const md = (s: string) => {
      const held = refs.holdFiles(s);
      return held ? refs.fileLinks(held.text, held.paths) : null;
    };
    expect(md("at C:\\Users\\me\\.x\\a_b.png now")).toBe(
      "at [C\\:\\\\Users\\\\me\\\\\\.x\\\\a\\_b\\.png](fc:0) now",
    );
    expect(md("run `rm /Users/me/a.png` or\n```\n/Users/me/b.png\n```")).toBe(
      null,
    );
    expect(md("[x](/Users/me/a.png) and https://a.example/b/c.png")).toBe(null);
    const table = "| /Users/me/a.png | b |";
    expect(refs.holdFiles(table).text.length).toBe(table.length);
  });
});
