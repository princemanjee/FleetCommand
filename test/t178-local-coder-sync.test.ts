// Task P10.SS1.SH1.T178: `route local-coder` makes OmniRoute's local-coder combo spread workers
// over oMLX and Ollama (round-robin, not priority), gives each local connection a request
// timeout that fits a 64k prompt (providerSpecificData.timeoutMs), and swaps a combo member whose
// model its server no longer serves. A stand-in OmniRoute (a fetch function) stands in; nothing
// here touches the real service. The same command on macOS and Windows:
//   bun test test/t178-local-coder-sync.test.ts
import { describe, expect, test } from "bun:test";
import {
  closestModel,
  LOCAL_CODER_COMBO,
  syncLocalCoder,
} from "../src/local-coder-sync.ts";

interface Call {
  method: string;
  path: string;
  body?: any;
}

function standIn(state: { combo: any; conns: any[] }) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const method = init.method ?? "GET";
    const body =
      init.body === undefined ? undefined : JSON.parse(String(init.body));
    calls.push({ method, path, body });
    const json = (v: unknown) =>
      new Response(JSON.stringify(v), { status: 200 });
    if (path === "/api/providers" && method === "GET")
      return json({ connections: state.conns });
    if (path === "/api/combos" && method === "GET")
      return json({ combos: [state.combo] });
    if (path.startsWith("/api/providers/") && method === "PUT") {
      const c = state.conns.find((x) => path.endsWith(x.id));
      c.providerSpecificData = body.providerSpecificData;
      return json({ connection: c });
    }
    if (path.startsWith("/api/combos/") && method === "PUT") {
      state.combo = { ...state.combo, ...body };
      return json(state.combo);
    }
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const fresh = (): { combo: any; conns: any[] } => ({
  combo: {
    id: "c1",
    name: LOCAL_CODER_COMBO,
    strategy: "priority",
    models: [
      { model: "ollama-local/qwen3-coder:30b-64k", providerId: "ollama-local" },
      { model: "omlx/Qwen3.8-27B-Uncensored-oQ4e-mtp", providerId: "omlx" },
    ],
  },
  conns: [
    {
      id: "o1",
      provider: "ollama-local",
      providerSpecificData: { baseUrl: "http://127.0.0.1:11434/v1" },
    },
    {
      id: "m1",
      provider: "openai-compatible-chat-omlx",
      providerSpecificData: {
        prefix: "omlx",
        baseUrl: "http://127.0.0.1:8000/v1",
      },
    },
    { id: "a1", provider: "antigravity", providerSpecificData: {} },
  ],
});

const serves = async (base: string) =>
  base.includes("11434")
    ? ["qwen3-coder:30b-64k"]
    : ["Qwen4-35B-A3B-MLX-4bit-Abliterated", "Qwen4-35B-A3B-oQ4e-mtp"];

describe("closestModel", () => {
  test("takes the model that shares most of the missing one's start and end", () => {
    expect(
      closestModel("Qwen3.8-27B-Uncensored-oQ4e-mtp", [
        "GigaChat4-37B-Abliterated-MLX-4bit",
        "Qwen4-35B-A3B-MLX-4bit-Abliterated",
        "Qwen4-35B-A3B-oQ4e-mtp",
      ]),
    ).toBe("Qwen4-35B-A3B-oQ4e-mtp");
  });
  test("none when the server serves nothing", () => {
    expect(closestModel("x", [])).toBeUndefined();
  });
});

describe("syncLocalCoder", () => {
  test("a dry run says what it would change and changes nothing", async () => {
    const s = fresh();
    const { f, calls } = standIn(s);
    const r = await syncLocalCoder({
      url: "https://x",
      token: "t",
      fetch: f,
      dryRun: true,
      listModels: serves,
    });
    expect(r.changes.length).toBe(3);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("sets the timeout on the local connections only, spreads and repairs the combo", async () => {
    const s = fresh();
    const { f } = standIn(s);
    const r = await syncLocalCoder({
      url: "https://x",
      token: "t",
      fetch: f,
      listModels: serves,
      timeoutMs: 600_000,
    });
    expect(r.problems).toEqual([]);
    expect(s.conns[0]?.providerSpecificData).toEqual({
      baseUrl: "http://127.0.0.1:11434/v1",
      timeoutMs: 600_000,
    });
    expect(s.conns[1]?.providerSpecificData.timeoutMs).toBe(600_000);
    expect(s.conns[1]?.providerSpecificData.prefix).toBe("omlx");
    expect(s.conns[2]?.providerSpecificData).toEqual({});
    expect(s.combo.strategy).toBe("round-robin");
    expect(s.combo.models).toEqual([
      "ollama-local/qwen3-coder:30b-64k",
      "omlx/Qwen4-35B-A3B-oQ4e-mtp",
    ]);
  });

  test("a second run changes nothing", async () => {
    const s = fresh();
    const { f, calls } = standIn(s);
    const o = { url: "https://x", token: "t", fetch: f, listModels: serves };
    await syncLocalCoder(o);
    const before = calls.length;
    const r = await syncLocalCoder(o);
    expect(r.changes).toEqual([]);
    expect(calls.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("a combo member whose server cannot be read is kept, with a problem noted", async () => {
    const s = fresh();
    const { f } = standIn(s);
    const r = await syncLocalCoder({
      url: "https://x",
      token: "t",
      fetch: f,
      listModels: async () => {
        throw new Error("down");
      },
    });
    expect(s.combo.models).toEqual([
      "ollama-local/qwen3-coder:30b-64k",
      "omlx/Qwen3.8-27B-Uncensored-oQ4e-mtp",
    ]);
    expect(r.problems.length).toBeGreaterThan(0);
  });
});
