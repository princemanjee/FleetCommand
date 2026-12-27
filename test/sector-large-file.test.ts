// Task P30.SS1.SH1.T108: herdr-core gives a large file in pieces and refuses one write over 8 MB. A shared plan over
// 6.1 MB came back cut and was taken for a damaged one, so no other machine synced its plan. These tests put a core
// that cuts and refuses like the real one between two folders: every byte arrives, both ways.
// The check, the same on macOS and Windows: bun test test/sector-large-file.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sectorSide } from "../src/fleet-sync.ts";
import {
  createHcClient,
  HcRpcError,
  type HcTransport,
} from "../src/herdr/client.ts";
import { openSocketSession } from "../src/herdr/transport.ts";
import { runImportCommand } from "../src/import-firstmate.ts";
import { homeBasePath, syncWithHome } from "../src/plan-home.ts";
import { SHARED_PLAN_REL, sharedPlanPath } from "../src/plan-share.ts";
import { type Plan, serializePlan } from "../src/plan-store.ts";
import { readUnreadable } from "../src/plan-unreadable.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-large-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const folder = (): string => {
  const d = join(base, `d${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

const MB = 1_000_000;
const OS = process.platform === "win32" ? "Windows" : "macOS";
const PLAN = SHARED_PLAN_REL;
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

const rpc = (kind: string, message: string) =>
  new HcRpcError({ code: -32602, message, data: { kind } });

interface Core {
  transport: HcTransport;
  calls: { method: string; params: Record<string, unknown> }[];
}

/** A core that works on this machine's disk with the real one's limits; `onRead` runs before each read. */
function cuttingCore(
  o: { readBytes?: number; onRead?: (call: number) => void } = {},
): Core {
  const calls: Core["calls"] = [];
  let reads = 0;
  const transport: HcTransport = {
    request: async (method, raw) => {
      const p = raw as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === "file.read") {
        o.onRead?.(++reads);
        const file = p.path as string;
        if (!existsSync(file)) throw rpc("not_found", `no file ${file}`);
        const lines = readFileSync(file, "utf8").match(/[^\n]*\n|[^\n]+$/g);
        const all: string[] = lines ?? [];
        const first = (p.offset as number | null) ?? 1;
        if (first > Math.max(all.length, 1))
          throw rpc(
            "invalid_params",
            `offset ${first}: the file has ${all.length} lines`,
          );
        const cap = o.readBytes ?? 6.12 * MB;
        const got: string[] = [];
        let size = 0;
        for (const l of all.slice(first - 1)) {
          size += Buffer.byteLength(l);
          if (got.length > 0 && size > cap) break;
          got.push(l);
        }
        return {
          first,
          last: first + got.length - 1,
          lines: all.length,
          text: got.join(""),
        };
      }
      if (method === "file.write") {
        const data = Buffer.from(p.data as string, "base64");
        if (data.length > 8 * 1024 * 1024)
          throw rpc("invalid_params", "at most 8 MB per write");
        mkdirSync(dirname(p.path as string), { recursive: true });
        writeFileSync(p.path as string, data);
        return { bytes: data.length, path: p.path };
      }
      if (method === "machine.exec") {
        const argv = p.argv as string[];
        const input = Buffer.from((p.input as string | null) ?? "", "base64");
        if (input.length > 8 * 1024 * 1024)
          throw rpc("invalid_params", "at most 8 MB of input");
        // That machine's fleetctl is this checkout's, not the one installed here.
        const r = Bun.spawnSync(
          argv[1] === "plan" ? [process.execPath, CLI, ...argv.slice(1)] : argv,
          { windowsHide: true, stdin: input },
        );
        return {
          code: r.exitCode,
          signal: null,
          ms: 1,
          stdout: r.stdout.toString("base64"),
          stderr: r.stderr.toString("base64"),
          timed_out: false,
          truncated: false,
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { transport, calls };
}

const sideOf = (core: Core, path: string) =>
  sectorSide(createHcClient(core.transport), {
    name: "other",
    target: "other",
    os: OS,
    path,
  });

/** A valid plan of about `bytes`, with text that is not plain ASCII, whose Tasks start at `from`. */
function bigPlan(bytes: number, from = 1): Plan {
  const plan: Plan = {
    title: "Large",
    project: "large",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "P",
        status: "todo",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "SS",
        status: "todo",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "SH",
        status: "todo",
        desc: "",
      },
    ],
  };
  const description = `é → "quoted" \\ ${"words ".repeat(1600)}`;
  for (let i = from, size = 0; size < bytes; i++) {
    plan.items.push({
      id: `P1.SS1.SH1.T${i}`,
      level: "task",
      parent: "P1.SS1.SH1",
      title: `Task ${i}`,
      status: "todo",
      desc: description,
      ref: i,
      after: [],
    });
    size += Buffer.byteLength(description) + 100;
  }
  return plan;
}

function put(root: string, rel: string, text: string): void {
  const f = join(root, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, text);
}

describe("T108: reading a file the core gives in pieces", () => {
  test("the pieces are joined exactly: line ends, no last line end, text that is not ASCII", async () => {
    const root = folder();
    const text = "a\r\né→\n\n  b\r\nlast, no line end";
    put(root, "notes.txt", text);
    const core = cuttingCore({ readBytes: 6 });
    expect(await sideOf(core, root).read("notes.txt")).toBe(text);
    expect(core.calls.length).toBeGreaterThan(2);
  });

  test("an empty file, and a small one in a single call", async () => {
    const root = folder();
    put(root, "empty.txt", "");
    put(root, "small.txt", "x\n");
    const core = cuttingCore();
    const side = sideOf(core, root);
    expect(await side.read("empty.txt")).toBe("");
    expect(await side.read("small.txt")).toBe("x\n");
    expect(core.calls.length).toBe(2);
  });

  test("a file that changed between two calls is read again from the start", async () => {
    const root = folder();
    const next = `{\n"a": 1,\n"b": 2,\n"c": 3,\n"d": 4\n}\n`;
    for (const old of [`{\n"a": 0,\n"b": 0\n}\n`, `${next}\n\n\n\n`]) {
      put(root, PLAN, old);
      const core = cuttingCore({
        readBytes: 12,
        onRead: (call) => {
          if (call === 2) put(root, PLAN, next);
        },
      });
      const side = sideOf(core, root);
      expect(await side.read(PLAN)).toBe(next);
      expect(side.failed?.(PLAN)).toBeUndefined();
    }
  });

  test("the same count of lines but a copy that does not parse is read again too", async () => {
    const root = folder();
    put(root, PLAN, `{\n"a": [\n1\n]\n}\n`);
    const next = `[\n"a", "b"\n,\n1\n]\n`;
    const core = cuttingCore({
      readBytes: 8,
      onRead: (call) => {
        if (call === 2) put(root, PLAN, next);
      },
    });
    expect(await sideOf(core, root).read(PLAN)).toBe(next);
  });

  test("a file that changes on every try is a read that failed: neither plan is changed, none is called damaged", async () => {
    const here = folder();
    const there = folder();
    mkdirSync(join(here, ".fleet", "ledger"), { recursive: true });
    const mine = serializePlan(bigPlan(1000));
    put(here, PLAN, mine);
    let last = "";
    const core = cuttingCore({
      readBytes: 200,
      onRead: (call) => {
        last = `${serializePlan(bigPlan(1000))}${"\n".repeat(call)}`;
        put(there, PLAN, last);
      },
    });
    const r = await syncWithHome(here, sideOf(core, there), {
      machine: "me",
      homeName: "other",
    });
    // A read that failed is a home that is away for now (task P30.SS1.SH1.T76), not a damaged plan.
    expect(r.plan).toBe("away");
    expect(r.line).toContain("could not be read (");
    expect(r.line).toContain("changed while it was read");
    expect(r.line).not.toContain("exists but cannot be read as a plan");
    expect(readFileSync(sharedPlanPath(here), "utf8")).toBe(mine);
    expect(readFileSync(join(there, PLAN), "utf8")).toBe(last);
    expect(readUnreadable(here).map((x) => x.where)).toEqual(["home-away"]);
    expect(core.calls.every((c) => c.method === "file.read")).toBe(true);
  });

  test("a damaged file that came in one call is still reported as damaged", async () => {
    const here = folder();
    const there = folder();
    mkdirSync(join(here, ".fleet", "ledger"), { recursive: true });
    put(here, PLAN, serializePlan(bigPlan(1000)));
    put(there, PLAN, `{ "title": `);
    const r = await syncWithHome(here, sideOf(cuttingCore(), there), {
      machine: "me",
      homeName: "other",
    });
    expect(r.line).toContain("exists but cannot be read as a plan");
  });

  test("import firstmate --on reads a long backlog whole", async () => {
    const home = folder();
    const rows = Array.from(
      { length: 40 },
      (_, i) => `- p${i} - project ${i} (added 2026-01-01)`,
    );
    put(home, "data/projects.md", `${rows.join("\n")}\n`);
    put(home, "data/backlog.md", "## Queued\n");
    const run = async (readBytes: number) => {
      const out: string[] = [];
      const core = cuttingCore({ readBytes });
      const request = core.transport.request;
      const code = await runImportCommand(
        ["firstmate", home, "--on", "other", "--dry-run", "--json"],
        {
          out: (l: string) => out.push(l),
          err: (l: string) => out.push(l),
          connect: async () => ({
            request: async (m: string, p?: Record<string, unknown>) =>
              m === "hello" ? { generation: 1 } : request(m, p ?? {}),
            close: () => {},
          }),
        } as never,
      );
      return { code, out: out.join("\n") };
    };
    const whole = await run(MB);
    expect(whole.code).toBe(0);
    expect(whole.out).toContain("p39");
    expect(await run(100)).toEqual(whole);
  });
});

describe("T108: the connection", () => {
  test("a letter cut in two by the network arrives whole", async () => {
    const path =
      process.platform === "win32"
        ? `\\\\.\\pipe\\fc-t108-${process.pid}`
        : join(base, "s.sock");
    const text = "é→😀";
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", async () => {
        const reply = Buffer.from(
          `${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { text } })}\n`,
        );
        for (const byte of reply) {
          socket.write(Buffer.from([byte]));
          await Bun.sleep(1);
        }
      });
    });
    await new Promise<void>((done) => server.listen(path, done));
    const session = await openSocketSession(path);
    try {
      expect(await session.request("file.read", { path: "x" })).toEqual({
        text,
      });
    } finally {
      session.close();
      server.close();
    }
  });
});

describe("T108: writing a file larger than one write takes", () => {
  test("a new file and one that is replaced; nothing else is left in the folder", async () => {
    const root = join(folder(), "it's a folder");
    const core = cuttingCore();
    const side = sideOf(core, root);
    for (const letter of ["é", "→"]) {
      const text = `${letter.repeat(99)}\r\n`.repeat(60_000);
      expect(Buffer.byteLength(text)).toBeGreaterThan(8 * 1024 * 1024);
      await side.write(PLAN, text);
      expect(readFileSync(join(root, PLAN), "utf8") === text).toBe(true);
      expect(readdirSync(dirname(join(root, PLAN)))).toEqual(["plan.json"]);
    }
  }, 60_000);

  test("a small file is one write, as before", async () => {
    const root = folder();
    const core = cuttingCore();
    await sideOf(core, root).write("a.json", "{}\n");
    expect(core.calls.map((c) => c.method)).toEqual(["file.write"]);
  });

  test("a part that is refused leaves the old file and no parts", async () => {
    const root = folder();
    put(root, PLAN, "old\n");
    const core = cuttingCore();
    const request = core.transport.request;
    let writes = 0;
    core.transport.request = async (m, p) => {
      if (m === "file.write" && ++writes === 2)
        throw rpc("io", "the disk is full");
      return request(m, p);
    };
    await expect(
      sideOf(core, root).write(PLAN, "x".repeat(9 * MB)),
    ).rejects.toThrow("the disk is full");
    expect(readFileSync(join(root, PLAN), "utf8")).toBe("old\n");
    expect(readdirSync(dirname(join(root, PLAN)))).toEqual(["plan.json"]);
  }, 60_000);
});

describe("T108: a plan of 15 MB between two homes", () => {
  test("each side's new Tasks reach the other and both hold the same bytes", async () => {
    const here = folder();
    const there = folder();
    mkdirSync(join(here, ".fleet", "ledger"), { recursive: true });
    mkdirSync(join(there, ".git")); // that machine's fleetctl finds its checkout
    const agreed = bigPlan(15 * MB);
    const extra = (id: number): Plan => ({
      ...agreed,
      items: [...agreed.items, ...bigPlan(1, id).items.slice(3)],
    });
    put(here, PLAN, serializePlan(extra(8001)));
    put(there, PLAN, serializePlan(extra(9001)));
    writeFileSync(homeBasePath(here), serializePlan(agreed));
    const r = await syncWithHome(here, sideOf(cuttingCore(), there), {
      machine: "me",
      homeName: "other",
    });
    expect([r.plan, r.line]).toEqual(["merged", "merged with other's plan"]);
    const a = readFileSync(join(here, PLAN));
    const b = readFileSync(join(there, PLAN));
    expect(a.length).toBeGreaterThan(15 * MB);
    expect(a.equals(b)).toBe(true);
    // It went over as a file, checked and written there by `plan swap`; that file is gone.
    expect(
      readdirSync(join(there, ".fleet", "ledger")).filter((f) =>
        f.startsWith("plan.sent-"),
      ),
    ).toEqual([]);
    const ids = (JSON.parse(a.toString("utf8")) as Plan).items.map((i) => i.id);
    expect(ids.length).toBe(agreed.items.length + 2);
    expect(ids).toContain("P1.SS1.SH1.T8001");
    expect(ids).toContain("P1.SS1.SH1.T9001");
  }, 120_000);
});
