// Real-machine proof of local model discovery (plan task P18.SS3.SH1.T1).
// Runs `fleetctl route sync --dry-run` with the real discovery: the Mac (and the ROG) are probed
// through the live herdr-core with read-only `GET /v1/models` requests on their loopback ports,
// and the PC is never probed. StarFleet Command is a fake on a local port and the fleet home is a
// throwaway folder under `.fleet/`, so the owner's OmniRoute and fleet home are never touched and
// nothing is registered anywhere. Usage:
//   bun dev/p18-local-discovery-proof.ts [--root <repo>] [--sector <StarFleet Command's machine>]
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { runRouteCommand } from "../src/route.ts";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const root = arg("root") ?? process.cwd();
const sector = arg("sector") ?? "macstudios-mac-studio";

// The throwaway home lives in this checkout, whatever repository the charter is read from.
const proofs = join(import.meta.dir, "..", ".fleet", "proofs");
mkdirSync(proofs, { recursive: true });
const home = mkdtempSync(join(proofs, "p18-home-"));
const calls: string[] = [];
const server = createServer((req, res) => {
  calls.push(`${req.method} ${req.url}`);
  res.setHeader("content-type", "application/json");
  const lists: Record<string, unknown> = {
    "/api/combos": { combos: [] },
    "/api/keys": { keys: [] },
    "/api/provider-nodes": { nodes: [] },
  };
  const v = req.method === "GET" ? lists[req.url ?? ""] : undefined;
  res.statusCode = v === undefined ? 404 : 200;
  res.end(JSON.stringify(v ?? {}));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const started = Date.now();
const code = await runRouteCommand(
  ["sync", "--dry-run", "--root", root, "--url", url, "--sector", sector],
  {
    out: (l) => console.log(l),
    err: (l) => console.log(`[err] ${l}`),
    home,
  },
);
console.log(
  `exit ${code} in ${Date.now() - started} ms; fake StarFleet Command saw: ${calls.join(", ")}`,
);
server.close();
rmSync(home, { recursive: true, force: true });
