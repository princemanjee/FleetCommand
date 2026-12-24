// Task P10.SS1.SH1.T157: each Linux container's FleetCommand copy raised its own "The manuals changed: publish the
// docs update?" decision (P3.SS1.SH1.T2.D14, D16 on fc-fedora) at every `fleetctl bearings`, and the Mac its own,
// though only the plan home publishes. Only the plan home raises it now; a container never does. Throwaway
// repositories and fleet homes in a temp folder.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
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
  afterDocsAnswer,
  PUBLISH_OPTION,
  raisesDocsDecision,
  syncDocsDecision,
  writePublished,
} from "../src/docs-publish.ts";
import { thisSector } from "../src/fleet-home.ts";
import { answerHold, runBearingsCommand } from "../src/hold.ts";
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
  // These tests are about the question; the charter switch turns the automatic publish off (task P10.SS1.SH1.T153).
  appendFileSync(
    join(dir, ".fleet", "ops.toml"),
    "\n[docs]\nauto_publish = false\n",
  );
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

// Task P10.SS1.SH1.T175: on 19 Dec the Projects page still showed four container cards (fc-debian, fc-fedora,
// fc-rocky, fc-ubuntu), each "Waiting on you: The manuals changed: publish the docs update?": questions raised
// before T157 stayed open in the containers' own plans. A container now closes its open docs question as a copy of
// the plan home's at every bearings, and an answer on a copy that is not the plan home never publishes.
describe("a container closes the docs questions it raised before", () => {
  test("syncDocsDecision on a container closes its open docs question; it does not come back", async () => {
    const dir = repo();
    const opened = await syncDocsDecision(dir, { raises: true });
    expect(opened.outcome).toBe("opened");
    const r = await syncDocsDecision(dir, { raises: false, container: true });
    expect(r.outcome).toBe("closed");
    expect(r.closed).toEqual([opened.id as string]);
    const [h] = docsHolds(dir);
    expect(h?.status).toBe("done");
    expect(h?.hold?.state).toBe("answered");
    expect(h?.hold?.answer?.by).toBe("first-mate");
    expect(h?.hold?.answer?.chosen).toEqual([]);
    expect(h?.hold?.answer?.words).toContain("closed as a copy");
    expect(h?.hold?.answer?.words).toContain("plan home");
    // Its standing Task waits in the backlog, not blocked on the owner.
    const origin = requirePlan(dir).items.find((i) => i.id === h?.hold?.origin);
    expect(origin?.status).toBe("backlog");
    // Again: nothing to close, nothing raised, though the change is still unpublished.
    const again = await syncDocsDecision(dir, {
      raises: false,
      container: true,
    });
    expect(again.outcome).toBe("none");
    expect(docsHolds(dir).filter((i) => i.hold?.state !== "answered")).toEqual(
      [],
    );
  });

  test("a real machine that is not the plan home leaves the open question alone: it may be the home's own, synced in", async () => {
    const dir = repo();
    await syncDocsDecision(dir, { raises: true });
    const r = await syncDocsDecision(dir, { raises: false, container: false });
    expect(r.outcome).toBe("none");
    expect(docsHolds(dir)[0]?.hold?.state).toBe("open");
  });

  test("an answer to publish on a copy that is not the plan home publishes nothing", async () => {
    const dir = repo();
    const opened = await syncDocsDecision(dir, { raises: true });
    const id = opened.id as string;
    await answerHold(dir, { id, option: PUBLISH_OPTION, words: "publish" });
    let started = 0;
    const publish = () => {
      started++;
      return { log: "x" };
    };
    const line = await afterDocsAnswer(dir, id, { publish, raises: false });
    expect(started).toBe(0);
    expect(line).toContain("only the plan home publishes");
    // On the plan home the same answer starts the one publish.
    await afterDocsAnswer(dir, id, { publish, raises: true });
    expect(started).toBe(1);
  });
});
