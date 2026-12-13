// Task P4.SS1.SH1.T21: the Fleet Admiral, 13 Dec 2026: "Also i want to be able to attach files to the chat window
// mak that so.. as well as paste in images". The team chat's composer attaches files (the paperclip's picker, a drop
// on the chat) and a pasted picture; the message shows each file (a thumbnail for a picture, its name and size), and
// the First Mate gets each file's path on its own machine: a spacedock on another machine gets a copy in its fleet home
// (`fleetctl --fleet <machine> chat attach`, carried in chunks over herdr-core) and the message names that path.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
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
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CARRY_CHUNK,
  CHAT_FILE_MAX,
  chatCarryCalls,
  runChatCommand,
  safeName,
} from "../src/chat-files.ts";
import { runInFleet } from "../src/fleets.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { childrenOf, walk } from "../src/screen-check-host.ts";
import { checkText, MAX_ATTACHED_CHARS } from "../src/mailbox.ts";
import { chatNudgeText } from "../src/supervisor.ts";
import { getVersion } from "../src/version.ts";
import {
  type ExecResult,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
let att: Any;
let chatMod: Any;
beforeAll(async () => {
  att = await import(pathToFileURL(joinPath(p, modDir, "attachments.js")).href);
  chatMod = await import(pathToFileURL(joinPath(p, modDir, "chat.js")).href);
});
afterEach(() =>
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" })),
);

const tmp = () => mkdtempSync(join(tmpdir(), "fc-t21-"));
function cli(args: string[], o: Record<string, unknown> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runChatCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...o,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
// A PNG's first bytes, enough to stand for a picture.
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
]);

describe("fleetctl chat attach / paste (this machine)", () => {
  it("copies each file into <fleet home>/chat-files/<id>/ and answers with its name, size and path", () => {
    const home = tmp();
    try {
      const src = join(home, "notes.txt");
      writeFileSync(src, "hello first mate");
      const r = cli(["attach", src, "--json"], { fleetHome: join(home, "fh") });
      expect(r.code).toBe(0);
      const [f] = JSON.parse(r.out);
      expect(f).toMatchObject({ name: "notes.txt", size: 16, image: false });
      expect(f.path).toBe(join(home, "fh", "chat-files", f.id, "notes.txt"));
      expect(readFileSync(f.path, "utf8")).toBe("hello first mate");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a file over the limit with a clear sentence, and copies nothing", () => {
    const home = tmp();
    try {
      const big = join(home, "video.mp4");
      writeFileSync(big, "");
      truncateSync(big, CHAT_FILE_MAX + 1);
      const r = cli(["attach", big], { fleetHome: join(home, "fh") });
      expect(r.code).toBe(1);
      expect(r.err).toBe(
        "fleetctl chat: video.mp4 is 10.0 MB; the chat takes files up to 10.0 MB. Share a bigger file another way (a link, or a path the First Mate can reach).",
      );
      expect(existsSync(join(home, "fh", "chat-files"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a folder and a missing file", () => {
    const home = tmp();
    try {
      expect(
        cli(["attach", home], { fleetHome: join(home, "fh") }).err,
      ).toContain("is a folder");
      expect(
        cli(["attach", join(home, "nope.png")], { fleetHome: join(home, "fh") })
          .err,
      ).toContain("no such file");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps file names safe on every machine", () => {
    expect(safeName("C:\\Users\\x\\shot:1?.png")).toBe("shot_1_.png");
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("...")).toBe("file");
  });

  it("paste saves the clipboard's picture as a PNG, and says so when there is none", () => {
    const home = tmp();
    try {
      const fh = join(home, "fh");
      const r = cli(["paste", "--json"], {
        fleetHome: fh,
        readClipboard: (to: string) => {
          writeFileSync(to, PNG);
          return { ok: true };
        },
      });
      expect(r.code).toBe(0);
      const [f] = JSON.parse(r.out);
      expect(f.name).toMatch(/^screenshot-\d{8}-\d{6}\.png$/);
      expect(f.image).toBe(true);
      expect(new Uint8Array(readFileSync(f.path))).toEqual(PNG);

      const none = cli(["paste"], {
        fleetHome: fh,
        readClipboard: () => ({ ok: false }),
      });
      expect(none.code).toBe(1);
      expect(none.err).toBe("fleetctl chat: the clipboard holds no picture");
      // the empty attempt left no folder behind
      expect(readdirSync(join(fh, "chat-files"))).toEqual([f.id]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// A core whose one Sector runs `fleetctl chat attach -` for real, in a fleet home of its own.
function coreRunningChat(remoteHome: string) {
  const execs: { argv: string[]; bytes: number }[] = [];
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  const transport: HcTransport = {
    request: async (method, params) => {
      const q = params as Record<string, unknown>;
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: [
            {
              host: "mac",
              id: "mac",
              name: "mac",
              state: "connected",
              target: "mac",
            },
          ],
        };
      if (method === "machine.exec") {
        const argv = q.argv as string[];
        const reply = (stdout: string, code: number, stderr = "") => ({
          code,
          signal: null,
          ms: 1,
          stdout: b64(stdout),
          stderr: b64(stderr),
          timed_out: false,
          truncated: false,
        });
        if (argv[1] === "--version") return reply(`${getVersion()}\n`, 0);
        const input = new Uint8Array(
          Buffer.from(String(q.input ?? ""), "base64"),
        );
        execs.push({ argv, bytes: input.length });
        const r = cli(argv.slice(2), {
          fleetHome: remoteHome,
          stdin: () => input,
        });
        return reply(r.out, r.code, r.err);
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, pr) => transport.request(m, pr ?? {}),
    close: () => {},
  };
  return { execs, connect: async () => session };
}

describe("a file attached on one machine reaches the spacedock's machine (fleetctl --fleet <m> chat attach)", () => {
  it("carries a 7 MB picture in chunks on standard input and answers with the path there", async () => {
    const home = tmp();
    try {
      const local = join(home, "here");
      mkdirSync(local);
      const bytes = new Uint8Array(7 * 1024 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
      const src = join(local, "screenshot.png");
      writeFileSync(src, bytes);
      const c = coreRunningChat(join(home, "there"));
      const stdout: string[] = [];
      const code = await runInFleet(
        "mac",
        ["chat", "attach", src, "--id", "20261213-011500-0a0b0c0d", "--json"],
        {
          out: () => {},
          err: () => {},
          connect: c.connect,
          writeOut: (b: Uint8Array) => stdout.push(Buffer.from(b).toString()),
          writeErr: () => {},
        },
      );
      expect(code).toBe(0);
      expect(c.execs.length).toBe(Math.ceil(bytes.length / CARRY_CHUNK));
      // the file's bytes never ride on a command line
      expect(
        c.execs.every((e) => e.argv.includes("-") && e.bytes <= CARRY_CHUNK),
      ).toBe(true);
      const [f] = JSON.parse(stdout.join(""));
      expect(f.path).toBe(
        join(
          home,
          "there",
          "chat-files",
          "20261213-011500-0a0b0c0d",
          "screenshot.png",
        ),
      );
      expect(f.size).toBe(bytes.length);
      expect(new Uint8Array(readFileSync(f.path))).toEqual(bytes);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a file over the limit before anything is sent", () => {
    const home = tmp();
    try {
      const big = join(home, "big.bin");
      writeFileSync(big, "");
      truncateSync(big, CHAT_FILE_MAX + 1);
      const r = chatCarryCalls(["chat", "attach", big]);
      expect(r && "error" in r && r.error).toContain("up to 10.0 MB");
      expect(chatCarryCalls(["say", "all", "x"])).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the message format: one [attached] part per file, on the line", () => {
  it("round-trips words and files, with Windows and POSIX paths", () => {
    const files = [
      {
        name: "screenshot-20261213-011734.png",
        size: 211000,
        path: "C:\\Users\\princ\\.fleet\\chat-files\\20261213-011734-44c5d490\\screenshot-20261213-011734.png",
      },
      {
        name: "spec.md",
        size: 900,
        path: "/Users/m/.fleet/chat-files/20261213-011800-aabbccdd/spec.md",
      },
    ];
    const text = att.withAttachments("Look at this", files);
    expect(text).toBe(
      [
        "Look at this",
        "[attached] screenshot-20261213-011734.png (206 KB): C:\\Users\\princ\\.fleet\\chat-files\\20261213-011734-44c5d490\\screenshot-20261213-011734.png",
        "[attached] spec.md (900 B): /Users/m/.fleet/chat-files/20261213-011800-aabbccdd/spec.md",
      ].join(" "),
    );
    const back = att.splitAttachments(text);
    expect(back.text).toBe("Look at this");
    expect(back.files.map((f: Any) => [f.name, f.size, f.id, f.image])).toEqual(
      [
        [
          "screenshot-20261213-011734.png",
          "206 KB",
          "20261213-011734-44c5d490",
          true,
        ],
        ["spec.md", "900 B", "20261213-011800-aabbccdd", false],
      ],
    );
    // files alone are a message
    expect(att.withAttachments("", files.slice(1))).toBe(
      "[attached] spec.md (900 B): /Users/m/.fleet/chat-files/20261213-011800-aabbccdd/spec.md",
    );
    expect(att.splitAttachments("no files here")).toEqual({
      text: "no files here",
      files: [],
    });
  });

  it("reads a path with spaces, and leaves words that only mention [attached] alone", () => {
    const text = att.withAttachments("two", [
      {
        name: "a b.png",
        size: 10,
        path: "C:\\Users\\Prince Manjee\\.fleet\\chat-files\\20261213-011734-44c5d490\\a b.png",
      },
      {
        name: "c.txt",
        size: 10,
        path: "/home/p m/.fleet/chat-files/20261213-011734-44c5d490/c.txt",
      },
    ]);
    expect(att.splitAttachments(text).files.map((f: Any) => f.path)).toEqual([
      "C:\\Users\\Prince Manjee\\.fleet\\chat-files\\20261213-011734-44c5d490\\a b.png",
      "/home/p m/.fleet/chat-files/20261213-011734-44c5d490/c.txt",
    ]);
    expect(att.splitAttachments("what does [attached] mean?").files).toEqual(
      [],
    );
  });

  it("fleetctl say takes the files after 500 characters of words, on one line", () => {
    const words = "w".repeat(500);
    const files = Array.from({ length: 10 }, (_, i) => ({
      name: `screenshot-${i}.png`,
      size: 3_000_000,
      path: `C:\\Users\\princ\\Documents\\GitHub\\FleetCommand\\.fleet\\chat-files\\20261213-011734-44c5d490\\screenshot-${i}.png`,
    }));
    expect(() => checkText(att.withAttachments(words, files))).not.toThrow();
    expect(() => checkText(`${words}w`)).toThrow("longer than 500 characters");
    expect(() =>
      checkText(
        `${words} [attached] x (1 B): ${"p".repeat(MAX_ATTACHED_CHARS)}`,
      ),
    ).toThrow("attached files' paths");
  });

  it("the First Mate's nudge carries the paths and tells it to read them", () => {
    const text = att.withAttachments("What is wrong here?", [
      {
        name: "shot.png",
        size: 2048,
        path: "/Users/m/.fleet/chat-files/20261213-011734-44c5d490/shot.png",
      },
    ]);
    const line = chatNudgeText({
      dockName: "FleetCommand",
      dockPath: "/r",
      agent: "first-mate",
      why: "lead",
      text,
    });
    expect(line).toContain(
      "[attached] shot.png (2 KB): /Users/m/.fleet/chat-files/20261213-011734-44c5d490/shot.png",
    );
    expect(line).toContain("read each at its path (pictures too)");
    expect(
      chatNudgeText({
        dockName: "D",
        dockPath: "/r",
        agent: "a",
        why: "lead",
        text: "plain",
      }),
    ).not.toContain("[attached]");
  });
});

const T = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#777",
  accent: "#48f",
  accent_foreground: "#fff",
  border: "#333",
  surface: "#222",
  raised: "#282828",
  hover: "#333",
  input: "#444",
  background: "#111",
};
function chatWith(o: Record<string, unknown>): Any {
  const c = Object.create(chatMod.Chat.prototype);
  let draft = "";
  Object.assign(c, {
    events: [],
    sent: [],
    tab: "chat",
    filter: null,
    pair: null,
    hoverMsg: null,
    w: 380,
    draft: "",
    files: [],
    thumbs: new Map(),
    scroll: { scroll_to_item() {} },
    input: {
      value: () => draft,
      set_value: (v: string) => {
        draft = v;
      },
      focus() {},
    },
    reload() {},
    ...o,
  });
  c.typed = (v: string) => {
    draft = v;
  };
  return c;
}
function fakeCx() {
  const cx: Any = { jobs: [] as Promise<unknown>[] };
  cx.notify = () => {};
  cx.spawn = (fn: (cx: Any) => Promise<unknown>) => {
    const j = Promise.resolve().then(() => fn(cx));
    cx.jobs.push(j);
    return j;
  };
  return cx;
}
const settle = async (cx: Any) => {
  for (let n = 0; n < 20; n++) {
    const jobs = cx.jobs.splice(0);
    if (!jobs.length) return;
    await Promise.all(jobs);
  }
};
const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
const STAGED = {
  id: "20261213-011734-44c5d490",
  name: "shot.png",
  size: 2048,
  path: "/here/.fleet/chat-files/20261213-011734-44c5d490/shot.png",
  image: true,
};

describe("sending a message with files (the composer)", () => {
  it("a spacedock on this machine: the message names the staged copy's path", async () => {
    const asked: string[][] = [];
    setExecHandler(
      async (_c, args = []) => {
        asked.push([...args]);
        return ok(args.includes("say") ? "said x" : "[]");
      },
      { raw: true },
    );
    const c = chatWith({
      project: {
        slug: "local:FleetCommand",
        name: "FleetCommand",
        agents: [{ name: "first-mate" }],
      },
      files: [STAGED],
    });
    c.typed("What is wrong here?");
    const cx = fakeCx();
    c.send(cx);
    await settle(cx);
    const say = asked.find((a) => a.includes("say")) as string[];
    expect(say).toBeDefined();
    expect(say.some((a) => a.includes("--fleet"))).toBe(false);
    expect(say).toContain(
      `What is wrong here? [attached] shot.png (2 KB): ${STAGED.path}`,
    );
    expect(c.files).toEqual([]);
    expect(c.input.value()).toBe("");
  });

  it("a spacedock on another machine: the file is carried there first and the message names its path there", async () => {
    const asked: string[][] = [];
    const there =
      "C:\\Users\\princ\\.fleet\\chat-files\\20261213-011734-44c5d490\\shot.png";
    setExecHandler(
      async (_c, args = []) => {
        asked.push([...args]);
        if (args.includes("chat"))
          return ok(JSON.stringify([{ ...STAGED, path: there }]));
        return ok(args.includes("say") ? "said x" : "[]");
      },
      { raw: true },
    );
    const c = chatWith({
      project: {
        slug: "prince-desktop:FleetCommand",
        name: "FleetCommand",
        agents: [{ name: "first-mate" }],
      },
      files: [STAGED],
    });
    c.typed("");
    const cx = fakeCx();
    c.send(cx);
    await settle(cx);
    const carry = asked.find((a) => a.includes("chat")) as string[];
    expect(carry.slice(carry.indexOf("--fleet"))).toEqual([
      "--fleet",
      "prince-desktop",
      "chat",
      "attach",
      STAGED.path,
      "--id",
      STAGED.id,
      "--json",
    ]);
    const say = asked.find((a) => a.includes("say")) as string[];
    expect(say).toContain(`[attached] shot.png (2 KB): ${there}`);
    expect(asked.indexOf(carry)).toBeLessThan(asked.indexOf(say));
  });

  it("a file that does not arrive sends nothing and keeps the files and the words", async () => {
    const asked: string[][] = [];
    setExecHandler(
      async (_c, args = []) => {
        asked.push([...args]);
        return args.includes("chat")
          ? {
              code: 1,
              stdout: "",
              stderr: "fleet prince-desktop is not reachable: offline",
            }
          : ok("[]");
      },
      { raw: true },
    );
    const c = chatWith({
      project: {
        slug: "prince-desktop:FleetCommand",
        name: "FleetCommand",
        agents: [],
      },
      files: [STAGED],
    });
    c.typed("see this");
    const cx = fakeCx();
    c.send(cx);
    await settle(cx);
    expect(asked.some((a) => a.includes("say"))).toBe(false);
    expect(c.files).toEqual([STAGED]);
    expect(c.input.value()).toBe("see this");
  });

  it("a pasted picture and dropped files are staged by fleetctl; a refused file is said, the others kept", async () => {
    setExecHandler(
      async (_c, args = []) => {
        if (args.includes("paste")) return ok(JSON.stringify([STAGED]));
        if (args.some((a) => a.endsWith("big.mov")))
          return {
            code: 1,
            stdout: "",
            stderr:
              "fleetctl chat: big.mov is 40.0 MB; the chat takes files up to 10.0 MB.",
          };
        const path = args[args.indexOf("attach") + 1];
        return ok(
          JSON.stringify([
            {
              ...STAGED,
              image: false,
              name: String(path).split("/").pop(),
              path,
            },
          ]),
        );
      },
      { raw: true },
    );
    const c = chatWith({
      project: { slug: "local:FleetCommand", name: "FleetCommand", agents: [] },
    });
    const cx = fakeCx();
    c.pasteImage(cx);
    c.attachPaths(cx, ["/d/a.txt", "/d/big.mov"]);
    await settle(cx);
    expect(c.files.map((f: Any) => f.name).sort()).toEqual([
      "a.txt",
      "shot.png",
    ]);
    expect(c.staging).toBe(0);
  });
});

describe("drawing a message with files", () => {
  it("shows each file's name and size, never the raw [attached] line", () => {
    setRecordElements(true);
    try {
      const c = chatWith({
        project: {
          slug: "local:F",
          name: "F",
          agents: [{ name: "first-mate" }],
        },
      });
      const e = {
        type: "message",
        from: "ty",
        to: "all",
        ts: "2026-12-13T01:00:00Z",
        text: att.withAttachments("Look", [STAGED]),
      };
      const text = walk(c.item(T, e, 0, null, [e])).flatMap((x) =>
        childrenOf(x).filter((y) => typeof y === "string"),
      );
      expect(text).toContain("Look");
      expect(text).toContain("shot.png");
      expect(text).toContain("2 KB");
      expect(text.join(" ")).not.toContain("[attached]");
    } finally {
      setRecordElements(false);
    }
  });

  it("400 lines with files draw well inside Herdr's 50 ms", () => {
    const c = chatWith({
      project: { slug: "local:F", name: "F", agents: [{ name: "first-mate" }] },
    });
    const list = Array.from({ length: 400 }, (_, i) => ({
      type: "message",
      from: i % 2 ? "ty" : "first-mate",
      to: i % 2 ? "all" : "ty",
      ts: new Date(Date.UTC(2026, 11, 13, 0, i)).toISOString(),
      text: att.withAttachments(`line ${i}`, [
        { ...STAGED, name: `shot-${i}.png` },
        {
          name: "spec.md",
          size: 900,
          path: `/x/chat-files/${STAGED.id}/spec-${i}.md`,
        },
      ]),
    }));
    const draw = () => list.map((e, i) => c.item(T, e, i, list[i - 1], list));
    draw(); // first draw parses each text once
    const t0 = performance.now();
    draw();
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe("thumbnails (Herdr draws pictures only from its own folder)", () => {
  it("attach and paste keep a copy of each picture under --thumbs <dir>/<id>/, and none of other files", () => {
    const home = tmp();
    try {
      const pic = join(home, "a.png");
      const txt = join(home, "b.txt");
      writeFileSync(pic, PNG);
      writeFileSync(txt, "x");
      const thumbs = join(home, "app", "chat-thumbs");
      const r = cli(["attach", pic, txt, "--thumbs", thumbs, "--json"], {
        fleetHome: join(home, "fh"),
      });
      const [a] = JSON.parse(r.out);
      expect(new Uint8Array(readFileSync(join(thumbs, a.id, "a.png")))).toEqual(
        PNG,
      );
      expect(existsSync(join(thumbs, a.id, "b.txt"))).toBe(false);
      const pasted = cli(["paste", "--thumbs", thumbs, "--json"], {
        fleetHome: join(home, "fh"),
        readClipboard: (to: string) => {
          writeFileSync(to, PNG);
          return { ok: true };
        },
      });
      const [s] = JSON.parse(pasted.out);
      expect(existsSync(join(thumbs, s.id, s.name))).toBe(true);
      expect(att.thumbRel(s)).toBe(`chat-thumbs/${s.id}/${s.name}`);
      expect(att.thumbRel({ ...s, image: false })).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
