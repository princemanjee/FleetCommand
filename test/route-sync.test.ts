// Plan task 83: rank routes and key provisioning. A fake StarFleet Command on a
// local port stands in for OmniRoute and a fake value store for the operating
// system's; nothing here touches a real service or secret store. The same
// command on macOS and Windows: bun test test/route-sync.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import type { Discovery } from "../src/local-discovery.ts";
import { addItem } from "../src/plan-store.ts";
import type { ExecFn } from "../src/providers.ts";
import { runRouteCommand } from "../src/route.ts";
import { keySecretName, syncRoutes } from "../src/route-sync.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-rsync-")));
const home = join(base, "home");
mkdirSync(home);
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

class FakeBackend implements SecretBackend {
  values = new Map<string, string>();
  async set(k: { service: string; name: string }, v: string) {
    this.values.set(`${k.service}/${k.name}`, v);
  }
  async get(k: { service: string; name: string }) {
    return this.values.get(`${k.service}/${k.name}`) ?? null;
  }
  async remove(k: { service: string; name: string }) {
    return this.values.delete(`${k.service}/${k.name}`);
  }
}

interface Fake {
  url: string;
  combos: Map<string, { id: string; name: string; models: string[] }>;
  keys: Map<
    string,
    { id: string; name: string; key: string; allowedModels: string[] }
  >;
  calls: string[];
  nodes: Map<string, Record<string, unknown>>;
}

function fakeService(): Promise<Fake> {
  const f: Fake = {
    url: "",
    combos: new Map(),
    keys: new Map(),
    calls: [],
    nodes: new Map(),
  };
  let n = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const path = req.url ?? "";
      f.calls.push(`${req.method} ${path}`);
      const send = (code: number, v: unknown) => {
        res.statusCode = code;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(v));
      };
      const data = body === "" ? {} : JSON.parse(body);
      const id = path.split("/")[3];
      if (path === "/api/combos" && req.method === "GET")
        return send(200, { combos: [...f.combos.values()] });
      if (path === "/api/keys" && req.method === "GET")
        return send(200, {
          keys: [...f.keys.values()].map(({ key: _k, ...rest }) => rest),
        });
      if (path === "/api/provider-nodes" && req.method === "GET")
        return send(200, { nodes: [...f.nodes.values()] });
      if (path === "/api/provider-nodes" && req.method === "POST") {
        const node = { id: `n${++n}`, ...data };
        f.nodes.set(node.id, node);
        return send(201, node);
      }
      if (path === "/api/combos" && req.method === "POST") {
        const c = { id: `c${++n}`, ...data };
        f.combos.set(c.id, c);
        return send(201, c);
      }
      if (path === "/api/keys" && req.method === "POST") {
        const k = { id: `k${++n}`, key: `sk-fake-${n}-secretvalue`, ...data };
        f.keys.set(k.id, k);
        return send(201, k);
      }
      if (id !== undefined && req.method === "PUT") {
        const t = path.startsWith("/api/combos") ? f.combos : f.keys;
        const cur = t.get(id);
        if (cur === undefined) return send(404, {});
        Object.assign(cur, data);
        return send(200, cur);
      }
      send(404, {});
    });
  });
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      f.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      resolve(f);
    }),
  );
}

let n = 0;
async function repoWithShips(routes: string[]): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  appendFileSync(
    join(dir, ".fleet", "ops.toml"),
    `\n[routes]\n${routes.join("\n")}\n`,
  );
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  for (const s of ["s1", "s2"]) {
    await addItem(dir, { level: "sprint", id: s, parent: "SS1", title: s });
    await addItem(dir, { level: "task", id: `${s}t`, parent: s, title: "T" });
  }
  return dir;
}

// Discovery kept off every real machine: this one is the PC (never probed) and no other is known.
const NO_MACHINES = {
  here: { sector: "windows", platform: "win32" },
  machines: async () => [],
};

const ROUTES = [
  'first_mate = "fm-model"',
  'captain = "cap-model"',
  'commander = "cmd-model, cmd-fallback"',
  'lieutenant = "lt-model"',
];

describe("route sync", () => {
  test("creates the combos and one key per Ship and rank, then reports no changes", async () => {
    const repo = await repoWithShips(ROUTES);
    process.env.FLEET_HOME = home;
    await launchShip(repo, "s1");
    await launchShip(repo, "s2");
    const svc = await fakeService();
    const backend = new FakeBackend();
    const o = { root: repo, url: svc.url, home, backend };

    const dry = await syncRoutes({ ...o, dryRun: true });
    expect(dry.changes.length).toBe(3 + 6);
    expect(svc.combos.size).toBe(0);
    expect(backend.values.size).toBe(0);

    const first = await syncRoutes(o);
    expect(first.problems).toEqual([]);
    expect(first.changes.length).toBe(9);
    expect([...svc.combos.values()].map((c) => c.name).sort()).toEqual([
      "fleet-captain",
      "fleet-commander",
      "fleet-lieutenant",
    ]);
    const cmd = [...svc.combos.values()].find(
      (c) => c.name === "fleet-commander",
    );
    expect(cmd?.models).toEqual(["cmd-model", "cmd-fallback"]);
    expect(svc.keys.size).toBe(6);
    for (const k of svc.keys.values()) {
      const rank = k.name.split("-").pop();
      expect(k.allowedModels).toEqual([`fleet-${rank}`]);
      expect(
        backend.values.get(
          `fleetctl/${keySecretName(k.name.split("-")[1] as string, rank as "captain")}`,
        ),
      ).toBe(k.key);
    }

    const again = await syncRoutes({ ...o, dryRun: true });
    expect(again.changes).toEqual([]);
    const second = await syncRoutes(o);
    expect(second.changes).toEqual([]);
    expect(svc.keys.size).toBe(6);

    // no key value anywhere in the fleet home or the repository's .fleet
    const needle = [...svc.keys.values()][0]?.key as string;
    const scan = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== ".git") scan(p);
        } else expect(readFileSync(p, "utf8")).not.toContain(needle);
      }
    };
    scan(home);
    scan(join(repo, ".fleet"));
  });

  test("repairs a changed combo and a key allowed too much", async () => {
    const repo = await repoWithShips(ROUTES);
    await launchShip(repo, "s1");
    const svc = await fakeService();
    const o = { root: repo, url: svc.url, home, backend: new FakeBackend() };
    await syncRoutes(o);
    const c = [...svc.combos.values()][0];
    if (c) c.models = ["other"];
    const k = [...svc.keys.values()][0];
    if (k) k.allowedModels = ["fleet-captain", "fleet-commander"];
    const fix = await syncRoutes({ ...o, dryRun: true });
    expect(fix.changes.map((x) => x.action)).toEqual(["update", "update"]);
    await syncRoutes(o);
    expect((await syncRoutes({ ...o, dryRun: true })).changes).toEqual([]);
  });

  test("a rank with no route is reported, and the command exits 1 on it", async () => {
    const repo = await repoWithShips(['captain = "cap-model"']);
    await launchShip(repo, "s1");
    const svc = await fakeService();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runRouteCommand(
      ["sync", "--dry-run", "--root", repo, "--url", svc.url],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home,
        discover: NO_MACHINES,
      },
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("no route for commander");
    expect(out.join("\n")).toContain("would create combo fleet-captain");
  });

  test("an unreachable service is an error, not a crash", async () => {
    const repo = await repoWithShips(ROUTES);
    const err: string[] = [];
    const code = await runRouteCommand(
      ["sync", "--root", repo, "--url", "http://127.0.0.1:1"],
      { out: () => {}, err: (l) => err.push(l), home, discover: NO_MACHINES },
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("route sync");
  });
});

// P18.SS3.SH1.T1: what discovery finds on the Mac is listed and registered with StarFleet
// Command, and the combos (the fixed routes) are what the charter alone makes.
describe("route sync with local model discovery", () => {
  const found = (): Discovery => ({
    probed: ["mac-studio", "rog"],
    skipped: [{ sector: "windows", why: "the PC serves no local models" }],
    found: [
      {
        sector: "mac-studio",
        role: "mac",
        kind: "ollama",
        port: 11434,
        server: "http://127.0.0.1:11434/v1",
        models: ["qwen3-coder:30b", "llama3.2"],
      },
      {
        sector: "mac-studio",
        role: "mac",
        kind: "omlx",
        port: 8000,
        server: "http://127.0.0.1:8000/v1",
        models: ["qwen3-coder"],
      },
      {
        sector: "rog",
        role: "rog",
        kind: "ollama",
        port: 11434,
        server: "http://127.0.0.1:11434/v1",
        models: ["phi4"],
      },
    ],
  });

  test("lists the Mac's models, registers the new server once and leaves the rest as they are", async () => {
    const repo = await repoWithShips(ROUTES);
    await launchShip(repo, "s1");
    const plain = await fakeService();
    const svc = await fakeService();
    // oMLX is already a provider of StarFleet Command (the route OpenCode uses); it is kept.
    const omlx = {
      id: "pre",
      prefix: "omlx",
      baseUrl: "http://127.0.0.1:8000/v1",
    };
    svc.nodes.set("pre", { ...omlx });
    const backend = new FakeBackend();
    const o = {
      root: repo,
      home,
      sector: "mac-studio",
      discover: async () => found(),
    };

    await syncRoutes({
      root: repo,
      home,
      url: plain.url,
      backend: new FakeBackend(),
    });
    const dry = await syncRoutes({ ...o, url: svc.url, backend, dryRun: true });
    expect(dry.local?.map((l) => [l.sector, l.kind, l.state])).toEqual([
      ["mac-studio", "ollama", "would register"],
      ["mac-studio", "omlx", "present"],
      ["rog", "ollama", "not registered"],
    ]);
    expect(svc.nodes.size).toBe(1);

    const r = await syncRoutes({ ...o, url: svc.url, backend });
    expect(r.problems).toEqual([]);
    expect(r.local?.[0]?.models).toEqual(["qwen3-coder:30b", "llama3.2"]);
    expect(r.local?.[0]?.state).toBe("registered");
    expect(r.local?.[1]?.note).toBe("oMLX runs only through OpenCode");
    expect(r.local?.[2]?.note).toContain("runs on mac-studio");
    expect(r.notProbed).toEqual([
      { sector: "windows", why: "the PC serves no local models" },
    ]);
    const made = [...svc.nodes.values()].filter((x) => x.id !== "pre");
    expect(made).toEqual([
      {
        id: expect.any(String),
        name: "ollama on mac-studio",
        prefix: "ollama",
        type: "openai-compatible",
        apiType: "chat",
        baseUrl: "http://127.0.0.1:11434/v1",
        providerIdSuffix: "fleet-ollama",
      },
    ]);
    expect(svc.nodes.get("pre")).toEqual(omlx);
    expect(
      svc.calls.filter((c) => c.startsWith("PUT /api/provider-nodes")),
    ).toEqual([]);

    // The fixed routes: the same combos as a sync with no discovery at all.
    const combos = (f: Fake) =>
      [...f.combos.values()].map((c) => [c.name, c.models]).sort();
    expect(combos(svc)).toEqual(combos(plain));

    const again = await syncRoutes({
      ...o,
      url: svc.url,
      backend,
      dryRun: true,
    });
    expect(again.changes).toEqual([]);
    expect(again.local?.[0]?.state).toBe("present");
  });

  test("a server that asks for a key is listed, never registered, and its node is kept", async () => {
    const repo = await repoWithShips(ROUTES);
    const svc = await fakeService();
    svc.nodes.set("pre", { id: "pre", prefix: "omlx" });
    const r = await syncRoutes({
      root: repo,
      home,
      url: svc.url,
      sector: "mac-studio",
      backend: new FakeBackend(),
      discover: async () => ({
        probed: ["mac-studio"],
        skipped: [],
        found: [
          {
            sector: "mac-studio",
            role: "mac",
            kind: "omlx",
            port: 8000,
            server: "http://127.0.0.1:8000/v1",
            models: [],
            needsKey: true,
          },
          {
            sector: "mac-studio",
            role: "mac",
            kind: "lmstudio",
            port: 1234,
            server: "http://127.0.0.1:1234/v1",
            models: [],
            needsKey: true,
          },
        ],
      }),
    });
    expect(r.local?.map((l) => [l.kind, l.state, l.note])).toEqual([
      [
        "omlx",
        "present",
        "asks for a key, so its models are not listed; oMLX runs only through OpenCode",
      ],
      [
        "lmstudio",
        "not registered",
        "asks for a key, so its models are not listed",
      ],
    ]);
    expect(r.changes.filter((c) => c.kind === "provider")).toEqual([]);
    expect(svc.calls).not.toContain("POST /api/provider-nodes");
  });

  test("the command prints each server's models and the machines it left out", async () => {
    const repo = await repoWithShips(ROUTES);
    const svc = await fakeService();
    const out: string[] = [];
    const exec: ExecFn = async (on, argv) => {
      const url = argv[argv.length - 1] as string;
      if (on === "mac-studio" && url.includes(":11434/"))
        return {
          code: 0,
          stdout: `${JSON.stringify({ data: [{ id: "llama3.2" }] })}\n200`,
        };
      return { code: 7, stdout: "" };
    };
    const code = await runRouteCommand(
      [
        "sync",
        "--dry-run",
        "--root",
        repo,
        "--url",
        svc.url,
        "--sector",
        "mac-studio",
      ],
      {
        out: (l) => out.push(l),
        err: () => {},
        home,
        discover: {
          here: { sector: "windows", platform: "win32" },
          machines: async () => [
            { name: "mac-studio", host: "Mac-Studio.local" },
          ],
          exec,
        },
      },
    );
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(
      "would create provider ollama (http://127.0.0.1:11434/v1 on mac-studio: llama3.2)",
    );
    expect(text).toContain(
      "local ollama on mac-studio (http://127.0.0.1:11434/v1): llama3.2; would register as ollama/<model>",
    );
    expect(text).toContain(
      "not probed: windows (the PC serves no local models)",
    );
  });
});
