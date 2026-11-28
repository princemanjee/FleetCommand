// Ticket 37b: a cheap model suggests options for a decision that has none.
// A fake OpenAI-compatible server stands in for oMLX; nothing real is reached.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureOptions,
  parseSuggested,
  suggestOptions,
} from "../src/decision-options.ts";
import { addProvider } from "../src/providers.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";

const store = new Map<string, string>();
const backend: SecretBackend = {
  set: async (k, v) => void store.set(k.name, v),
  get: async (k) => store.get(k.name) ?? null,
  remove: async (k) => store.delete(k.name),
};
let tmp: string;
let server: Server;
let port: number;
let reply: string | number = "";
let listed: string[] = ["other"];
const seen: { model?: string; auth?: string }[] = [];

const GOOD = JSON.stringify([
  { text: "Ship now", recommended: true, reason: "Fastest" },
  { text: "Wait a week", recommended: false, reason: "Safer" },
  { text: "Drop it", recommended: false, reason: "Cheapest" },
]);

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "fc-dopt-"));
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models")
        return void res.end(
          JSON.stringify({ data: listed.map((id) => ({ id })) }),
        );
      seen.push({
        model: JSON.parse(body || "{}").model,
        auth: req.headers.authorization,
      });
      if (typeof reply === "number") {
        res.statusCode = reply;
        return void res.end("{}");
      }
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  await storeSecret("k", "secret-1", { home: tmp, fleetHome: tmp, backend });
  addProvider(
    { name: "omlx", server: `http://127.0.0.1:${port}/v1`, key: "k" },
    { fleetHome: tmp },
  );
});
afterAll(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});
const deps = () => ({ fleetHome: tmp, secrets: { fleetHome: tmp, backend } });

describe("parseSuggested", () => {
  test("accepts 2 to 4 options and marks them suggested", () => {
    const o = parseSuggested(`Here:\n\`\`\`json\n${GOOD}\n\`\`\``);
    expect(o?.length).toBe(3);
    expect(o?.every((x) => x.suggested === true)).toBe(true);
  });
  test("forces exactly one recommended when none is", () => {
    const o = parseSuggested(
      JSON.stringify([
        { text: "a", recommended: false, reason: "x" },
        { text: "b", recommended: false, reason: "y" },
      ]),
    );
    expect(o?.filter((x) => x.recommended).length).toBe(1);
  });
  test("rejects too few, no reason, or junk; trims to 4", () => {
    expect(parseSuggested("nope")).toBeNull();
    expect(
      parseSuggested(
        JSON.stringify([{ text: "a", recommended: true, reason: "r" }]),
      ),
    ).toBeNull();
    expect(
      parseSuggested(
        JSON.stringify([
          { text: "a", recommended: true, reason: "" },
          { text: "b", recommended: false, reason: "r" },
        ]),
      ),
    ).toBeNull();
    const six = Array.from({ length: 6 }, (_, i) => ({
      text: `o${i}`,
      recommended: i === 0,
      reason: "r",
    }));
    expect(parseSuggested(JSON.stringify(six))?.length).toBe(4);
  });
});

describe("suggestOptions", () => {
  test("asks the first model the oMLX server lists, with the key (P8.SS1.SH1.T57)", async () => {
    reply = GOOD;
    seen.length = 0;
    listed = ["served-now", "another"];
    const o = await suggestOptions("Ship or wait?", deps());
    expect(o?.length).toBe(3);
    expect(seen[0]).toEqual({ model: "served-now", auth: "Bearer secret-1" });
    listed = ["other"];
  });
  test("names no model in code: whatever the server lists is what is asked", async () => {
    reply = GOOD;
    seen.length = 0;
    listed = ["other"];
    expect((await suggestOptions("Ship or wait?", deps()))?.length).toBe(3);
    expect(seen.map((x) => x.model)).toEqual(["other"]);
    const src = readFileSync(
      join(import.meta.dir, "..", "src", "decision-options.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/Huihui|FREE_MODEL/);
  });
  test("returns null when the model gives junk or errors", async () => {
    reply = "I cannot";
    expect(await suggestOptions("q", deps())).toBeNull();
    reply = 500;
    expect(await suggestOptions("q", deps())).toBeNull();
  });
  test("returns null with no provider configured", async () => {
    expect(
      await suggestOptions("q", { fleetHome: join(tmp, "none") }),
    ).toBeNull();
  });
});

describe("ensureOptions", () => {
  const own = [
    { text: "a", recommended: true, reason: "r" },
    { text: "b", recommended: false, reason: "r" },
  ];
  test("keeps agent options and asks no model", async () => {
    seen.length = 0;
    const r = await ensureOptions({ prompt: "q", options: own }, deps());
    expect(r.options).toEqual(own);
    expect(seen.length).toBe(0);
  });
  test("fills in suggestions when fewer than 2", async () => {
    reply = GOOD;
    const r = await ensureOptions({ prompt: "q", options: [own[0]!] }, deps());
    expect(r.options.length).toBe(3);
    expect(r.options.every((o) => (o as { suggested?: true }).suggested)).toBe(
      true,
    );
  });
  test("leaves options empty when no model answers", async () => {
    reply = 500;
    const r = await ensureOptions({ prompt: "q", options: [] }, deps());
    expect(r.options).toEqual([]);
  });
});
