// Plan task 91: Subspace Conduits between Decks, against a fake hub on a local port (never the
// real archive). The same command in PowerShell and zsh: bun test test/conduit.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runMemoryCommand } from "../src/memory-cli.ts";
import { planPath } from "../src/plan-store.ts";
import { designate, localSector, startHub } from "../src/memory-alpha.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-cd-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "fleet-home");
const home = join(base, "user");
mkdirSync(home);
for (const name of ["alpha", "beta"]) {
  const repo = join(base, name);
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo, { fleetHome });
  copyFileSync(
    join(import.meta.dir, "fixtures", "plan-sample.json"),
    planPath(repo),
  );
}
const opts = { fleetHome, home, env: {} as Record<string, string | undefined> };

describe("Subspace Conduits", () => {
  test("a Conduit between Decks of two spacedocks is listed from both ends, then removed", async () => {
    const tunnels: any[] = [];
    const server = createServer((req, res) => {
      if (req.url === "/healthz") return void res.end("{}");
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        const { id, params } = JSON.parse(body);
        const a = params.arguments;
        let out: unknown = {};
        if (params.name === "mempalace_create_tunnel") {
          const t = {
            id: `t${tunnels.length + 1}`,
            source: { wing: a.source_wing, room: a.source_room },
            target: { wing: a.target_wing, room: a.target_room },
            label: a.label,
          };
          tunnels.push(t);
          out = t;
        } else if (params.name === "mempalace_list_tunnels")
          out = tunnels.filter(
            (t) => t.source.wing === a.wing || t.target.wing === a.wing,
          );
        else if (params.name === "mempalace_delete_tunnel")
          tunnels.splice(
            tunnels.findIndex((t) => t.id === a.tunnel_id),
            1,
          );
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(out) }] },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      designate(localSector() as string, opts);
      await startHub(async () => ({ address: "t1" }), { ...opts, port });
      const run = async (...a: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runMemoryCommand(a, {
          ...opts,
          out: (l) => out.push(l),
          err: (l) => err.push(l),
        });
        return { code, out: out.join("\n"), err: err.join("\n") };
      };
      const made = await run(
        "conduit",
        "create",
        "alpha-p1-ss1",
        "beta-p1-ss1",
        "--label",
        "depends on",
      );
      expect(made.err).toBe("");
      expect(made.code).toBe(0);
      expect(made.out).toContain("alpha-p1/alpha-p1-ss1");
      for (const deck of ["alpha-p1-ss1", "beta-p1-ss1"]) {
        const l = await run("conduit", "ls", deck, "--json");
        const list = JSON.parse(l.out);
        expect(list.length).toBe(1);
        expect(list[0].source.deck).toBe("alpha-p1-ss1");
        expect(list[0].target.star_sector).toBe("beta-p1");
      }
      expect(
        (await run("conduit", "create", "alpha-p1-ss1", "nope-p1-ss9")).code,
      ).toBe(1);
      expect((await run("conduit", "rm", "t1")).code).toBe(0);
      expect((await run("conduit", "ls", "beta-p1-ss1")).out).toBe(
        "no Subspace Conduits",
      );
    } finally {
      server.close();
    }
  });
});
