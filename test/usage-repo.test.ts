// T120: `fleetctl usage --repo <path>` counts only the sessions that ran in that repo and its berths.
// Run: bun test test/usage-repo.test.ts
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReportQuery } from "../src/report-cli.ts";

let home: string;
const ts = new Date().toISOString();
const line = (cwd: string, id: string, out: number) =>
  `${JSON.stringify({
    type: "assistant",
    cwd,
    timestamp: ts,
    message: {
      id,
      model: "claude-sonnet-5-5",
      usage: {
        input_tokens: 10,
        output_tokens: out,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  })}\n`;

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "fc-usage-repo-")));
  const logs = join(home, ".claude", "projects", "p");
  mkdirSync(logs, { recursive: true });
  const a = join(home, "A");
  const b = join(home, "B");
  writeFileSync(
    join(logs, "1.jsonl"),
    line(a, "m1", 100) + line(join(a, ".fleet", "spacedock", "T1"), "m2", 200),
  );
  writeFileSync(join(logs, "2.jsonl"), line(b, "m3", 7000));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const run = async (...args: string[]) => {
  const out: string[] = [];
  const code = await runReportQuery("usage", [...args, "--json"], {
    out: (l) => out.push(l),
    err: () => {},
    home,
  });
  return { code, j: JSON.parse(out.join("\n")) };
};

test("--repo counts only that repo and its berths", async () => {
  const all = await run();
  const a = await run("--repo", join(home, "A"));
  const b = await run("--repo", join(home, "B"));
  expect(all.j.total.output).toBe(7300);
  expect(a.j.total.output).toBe(300);
  expect(a.j.total.sessions).toBe(1);
  expect(b.j.total.output).toBe(7000);
});

test("--under still narrows inside --repo's choice", async () => {
  const r = await run("--repo", join(home, "A"), "--under", join(home, "B"));
  expect(r.j.total.output).toBe(7000);
});

test("--no-fleet-home leaves out the First Mate's sessions under <repo>/.fleet/home", async () => {
  const c = join(home, "C");
  const logs = join(home, ".claude", "projects", "q");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "3.jsonl"), line(c, "m4", 40));
  writeFileSync(
    join(logs, "4.jsonl"),
    line(join(c, ".fleet", "home"), "m5", 5000),
  );
  const withMate = await run("--repo", c);
  const without = await run("--repo", c, "--no-fleet-home");
  expect(withMate.j.total.output).toBe(5040);
  expect(without.j.total.output).toBe(40);
  expect(without.j.total.sessions).toBe(1);
});
