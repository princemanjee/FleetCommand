// Task P10.SS1.SH1.T91: the Mailbox's done and snoozed marks are one set for the fleet, kept in the plan home's
// `<fleet home>/mailbox.json`; another machine's FleetView reads and writes them with `fleetctl --fleet <home>
// mailbox marks|mark`. The file keeps the shape FleetView writes, and the bell (`notify`) is never changed.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { changeMarks, readMarks } from "../src/mailbox-marks.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fleetctl-marks-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const run = async (args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const prev = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    if (prev === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = prev;
  }
};

describe("fleetctl mailbox marks|mark (task P10.SS1.SH1.T91)", () => {
  test("no file is no marks", () => {
    expect(readMarks({ fleetHome: home })).toEqual({
      done: [],
      snooze: {},
      notify: true,
    });
  });

  test("done, open, snooze and unsnooze, as the file FleetView reads", async () => {
    expect((await run(["mailbox", "mark", "a", "b", "--done"])).code).toBe(0);
    expect((await run(["mailbox", "mark", "b", "--open"])).code).toBe(0);
    expect(
      (await run(["mailbox", "mark", "c", "--snooze", "2099-01-01T09:00:00Z"]))
        .code,
    ).toBe(0);
    const r = await run(["mailbox", "marks", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({
      done: ["a"],
      snooze: { c: "2099-01-01T09:00:00.000Z" },
      notify: true,
    });
    const file = JSON.parse(readFileSync(join(home, "mailbox.json"), "utf8"));
    expect(file.done).toEqual(["a"]);
    await run(["mailbox", "mark", "c", "--unsnooze"]);
    expect(readMarks({ fleetHome: home }).snooze).toEqual({});
  });

  test("the bell stays as this machine set it, and a past snooze is dropped", () => {
    writeFileSync(
      join(home, "mailbox.json"),
      JSON.stringify({
        done: ["x"],
        notify: false,
        snooze: { old: "2000-01-01T00:00:00Z" },
      }),
    );
    const m = changeMarks(["y"], { kind: "done" }, { fleetHome: home });
    expect(m).toEqual({ done: ["x", "y"], notify: false, snooze: {} });
  });

  test("a wrong call says how to call it", async () => {
    const r = await run(["mailbox", "mark", "a"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--done | --open");
    expect(
      (await run(["mailbox", "mark", "a", "--snooze", "soon"])).err,
    ).toContain("--snooze needs an ISO time");
  });
});
