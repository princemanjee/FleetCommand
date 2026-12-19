// Task P10.SS1.SH1.T157: each Linux container's FleetCommand copy raised its own "The manuals changed: publish the
// docs update?" decision (P3.SS1.SH1.T2.D14, D16 on fc-fedora) at every `fleetctl bearings`, and the Mac its own,
// though only the plan home publishes. Only the plan home raises it now; a container never does. Throwaway
// repositories and fleet homes in a temp folder.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  CONTAINER_KEEPER,
  isFleetContainer,
  NO_CONTAINER_CHECK_ENV,
} from "../src/container-self.ts";
import {
  raisesDocsDecision,
  syncDocsDecision,
  writePublished,
} from "../src/docs-publish.ts";
import { thisSector } from "../src/fleet-home.ts";
import { runBearingsCommand } from "../src/hold.ts";
import { setPlanHome } from "../src/plan-home.ts";
import { requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-plan-home-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(dir: string, rel: string, text: string, subject: string) {
  const file = join(dir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  git(dir, ["add", rel]);
  git(dir, ["commit", "-q", "-m", subject]);
}

let n = 0;
/** A FleetCommand-like repository with one manuals change since its first publish. */
function repo(): string {
  const dir = join(base, `repo${++n}`);
  mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "t@example.invalid"]);
  git(dir, ["config", "user.name", "t"]);
  commit(
    dir,
    "package.json",
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo" } })}\n`,
    "init",
  );
  commission(dir);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  writePublished(dir, git(dir, ["rev-parse", "HEAD"]));
  commit(dir, "docs/manuals/user/README.md", "# User\n", "docs: user manual");
  return dir;
}

const docsHolds = (dir: string) =>
  requirePlan(dir).items.filter((i) =>
    i.hold?.source?.startsWith("docs-publish:"),
  );

async function bearings(dir: string) {
  const err: string[] = [];
  expect(
    await runBearingsCommand(["--root", dir, "--json"], {
      out: () => {},
      err: (l) => err.push(l),
    }),
  ).toBe(0);
  expect(err).toEqual([]);
}

describe("only the plan home raises the docs update decision", () => {
  test("a container never raises it; a real machine does when it is the plan home or none is set", () => {
    const o = { fleetHome, isContainer: () => false };
    setPlanHome(undefined, { fleetHome });
    expect(raisesDocsDecision(o)).toBe(true); // no plan home: every machine is its own, as before
    setPlanHome(thisSector({ fleetHome }), { fleetHome });
    expect(raisesDocsDecision(o)).toBe(true);
    setPlanHome("windows-elsewhere", { fleetHome });
    expect(raisesDocsDecision(o)).toBe(false);
    // A container has no plan home of its own, which would make it its own home: it still never raises it.
    setPlanHome(undefined, { fleetHome });
    expect(raisesDocsDecision({ fleetHome, isContainer: () => true })).toBe(
      false,
    );
  });

  test("a container is known by fleet-install; the test preload leaves the check out", () => {
    expect(CONTAINER_KEEPER).toBe("/usr/local/bin/fleet-install");
    const has = (p: string) => p === CONTAINER_KEEPER;
    expect(isFleetContainer({}, has)).toBe(true);
    expect(isFleetContainer({}, () => false)).toBe(false);
    expect(isFleetContainer({ [NO_CONTAINER_CHECK_ENV]: "1" }, has)).toBe(
      false,
    );
    expect(process.env[NO_CONTAINER_CHECK_ENV]).toBe("1");
  });

  test("syncDocsDecision raises nothing where it does not raise", async () => {
    const dir = repo();
    const r = await syncDocsDecision(dir, { raises: false });
    expect(r.outcome).toBe("none");
    expect(docsHolds(dir)).toEqual([]);
    expect((await syncDocsDecision(dir, { raises: true })).outcome).toBe(
      "opened",
    );
    expect(docsHolds(dir)).toHaveLength(1);
  });

  test("fleetctl bearings on a machine that is not the plan home raises no decision; on the plan home it does", async () => {
    const elsewhere = repo();
    setPlanHome("windows-elsewhere", { fleetHome });
    await bearings(elsewhere);
    await bearings(elsewhere);
    expect(docsHolds(elsewhere)).toEqual([]);

    const home = repo();
    setPlanHome(thisSector({ fleetHome }), { fleetHome });
    await bearings(home);
    await bearings(home);
    expect(docsHolds(home)).toHaveLength(1);
    setPlanHome(undefined, { fleetHome });
  });
});
