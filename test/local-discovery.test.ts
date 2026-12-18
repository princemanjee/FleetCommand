// Plan task P18.SS3.SH1.T1: local model discovery. Which machines are probed (the Mac and the
// ROG, never the PC) and what is found on the known ports, with a scripted herdr-core exec and
// fetch: nothing here reaches a real machine or server. The same command on macOS and Windows:
// bun test test/local-discovery.test.ts
import { describe, expect, test } from "bun:test";
import {
  discoverLocalModels,
  KNOWN_LOCAL_SERVERS,
  type MachineRole,
  machineRole,
  probeTargets,
} from "../src/local-discovery.ts";
import type { ExecFn } from "../src/providers.ts";

const models = (...ids: string[]) =>
  JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) });

describe("machineRole", () => {
  const table: [Parameters<typeof machineRole>[0], MachineRole][] = [
    [{ name: "macos" }, "mac"],
    [{ name: "mac-studio" }, "mac"],
    [{ name: "studio", host: "Mac-Studio.local" }, "mac"],
    [{ name: "here", platform: "darwin" }, "mac"],
    [{ name: "rog" }, "rog"],
    [{ name: "windows", host: "LAPTOP-TP0NNL4L", platform: "win32" }, "rog"],
    [{ name: "prince-rog-laptop" }, "rog"],
    [{ name: "prince-desktop" }, "pc"],
    [{ name: "windows" }, "pc"],
    [{ name: "windows", host: "PRINCE-DESKTOP", platform: "win32" }, "pc"],
    [{ name: "anything", platform: "win32" }, "pc"],
    [{ name: "fc-fedora" }, "other"],
  ];
  for (const [m, role] of table)
    test(`${JSON.stringify(m)} is ${role}`, () => {
      expect(machineRole(m)).toBe(role);
    });
});

describe("probeTargets", () => {
  test("from the PC: the Mac and the ROG, never the PC itself", () => {
    const r = probeTargets(
      { sector: "windows", host: "PRINCE-DESKTOP", platform: "win32" },
      [
        { name: "mac-studio", host: "Mac-Studio.local" },
        { name: "rog", host: "LAPTOP-TP0NNL4L" },
        { name: "fc-fedora", host: "fc-fedora" },
      ],
    );
    expect(r.targets).toEqual([
      { sector: "mac-studio", role: "mac", local: false },
      { sector: "rog", role: "rog", local: false },
    ]);
    expect(r.skipped).toEqual([
      { sector: "windows", why: "the PC serves no local models" },
      { sector: "fc-fedora", why: "not the Mac or the ROG" },
    ]);
  });

  test("from the Mac: itself, and the PC named by the other machines is left out", () => {
    const r = probeTargets(
      { sector: "macos", host: "Mac-Studio.local", platform: "darwin" },
      [{ name: "prince-desktop", host: "PRINCE-DESKTOP" }],
    );
    expect(r.targets).toEqual([{ sector: "macos", role: "mac", local: true }]);
    expect(r.skipped.map((s) => s.sector)).toEqual(["prince-desktop"]);
  });
});

describe("discoverLocalModels", () => {
  test("from the PC: curl runs on the Mac and the ROG through herdr-core, nothing on the PC", async () => {
    const calls: { on: string; url: string }[] = [];
    const exec: ExecFn = async (on, argv) => {
      const url = argv[argv.length - 1] as string;
      calls.push({ on, url });
      if (on === "mac-studio" && url === "http://127.0.0.1:8000/v1/models")
        return { code: 0, stdout: `${models("qwen3-coder")}\n200` };
      if (on === "mac-studio" && url === "http://127.0.0.1:11434/v1/models")
        return { code: 0, stdout: `${models("llama3.2", "phi4")}\n200` };
      // LM Studio answering with no model loaded is not a server to list.
      if (on === "mac-studio" && url === "http://127.0.0.1:1234/v1/models")
        return { code: 0, stdout: `${models()}\n200` };
      // Something else on 8080 that is not a model server.
      if (on === "rog" && url === "http://127.0.0.1:8080/v1/models")
        return { code: 0, stdout: "<html>not found</html>\n404" };
      return { code: 7, stdout: "" };
    };
    let localFetches = 0;
    const r = await discoverLocalModels(
      {},
      {
        here: { sector: "windows", host: "PRINCE-DESKTOP", platform: "win32" },
        machines: async () => [
          { name: "mac-studio", host: "Mac-Studio.local" },
          { name: "rog", host: "LAPTOP-TP0NNL4L" },
          { name: "prince-desktop", host: "PRINCE-DESKTOP" },
        ],
        exec,
        fetch: (async () => {
          localFetches++;
          throw new Error("the PC must not be probed");
        }) as unknown as typeof fetch,
      },
    );
    expect(r.found).toEqual([
      {
        sector: "mac-studio",
        role: "mac",
        kind: "omlx",
        port: 8000,
        server: "http://127.0.0.1:8000/v1",
        models: ["qwen3-coder"],
      },
      {
        sector: "mac-studio",
        role: "mac",
        kind: "ollama",
        port: 11434,
        server: "http://127.0.0.1:11434/v1",
        models: ["llama3.2", "phi4"],
      },
    ]);
    expect(r.probed).toEqual(["mac-studio", "rog"]);
    expect(localFetches).toBe(0);
    expect([...new Set(calls.map((c) => c.on))]).toEqual(["mac-studio", "rog"]);
    // Every known port on each probed machine, on its loopback address only.
    expect(calls.length).toBe(2 * KNOWN_LOCAL_SERVERS.length);
    for (const c of calls) expect(c.url).toStartWith("http://127.0.0.1:");
  });

  test("a server that asks for a key is found with no models; a 401 that is not an API is not", async () => {
    const exec: ExecFn = async (_on, argv) => {
      const url = argv[argv.length - 1] as string;
      if (url.includes(":8000/"))
        return {
          code: 0,
          stdout: `${JSON.stringify({ error: { message: "API key required" } })}\n401`,
        };
      if (url.includes(":8080/"))
        return { code: 0, stdout: "<html>login</html>\n401" };
      return { code: 7, stdout: "" };
    };
    const r = await discoverLocalModels(
      {},
      {
        here: { sector: "windows", host: "PRINCE-DESKTOP", platform: "win32" },
        machines: async () => [{ name: "mac-studio" }],
        exec,
      },
    );
    expect(r.found).toEqual([
      {
        sector: "mac-studio",
        role: "mac",
        kind: "omlx",
        port: 8000,
        server: "http://127.0.0.1:8000/v1",
        models: [],
        needsKey: true,
      },
    ]);
  });

  test("on the Mac: its own ports with a plain request; a herdr-core that does not answer is no machines", async () => {
    const asked: string[] = [];
    const r = await discoverLocalModels(
      {},
      {
        here: { sector: "macos", platform: "darwin" },
        machines: async () => {
          throw new Error("no core");
        },
        exec: async () => {
          throw new Error("no other machine to reach");
        },
        fetch: (async (url: string) => {
          asked.push(url);
          return url.includes(":11434/")
            ? new Response(models("qwen3-coder:30b"), { status: 200 })
            : Promise.reject(new Error("refused"));
        }) as unknown as typeof fetch,
      },
    );
    expect(r.found.map((f) => [f.sector, f.kind, f.models])).toEqual([
      ["macos", "ollama", ["qwen3-coder:30b"]],
    ]);
    expect(asked.length).toBe(KNOWN_LOCAL_SERVERS.length);
  });
});
