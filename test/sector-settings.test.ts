// `fleetctl sector set-name` and `fleetctl sector pair` (ADR 0003): the Sector name and the paired
// Sectors are checked against herdr-core's machine list and written to settings.json atomically.
// Every test uses a fake core and a throwaway fleet home; none starts or reaches a real core, and
// none opens a window. The same command in PowerShell and zsh: bun test test/sector-settings.test.ts
import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HcTransport } from "../src/herdr/client.ts";
import {
  HcCoreNotRunningError,
  type HcSession,
} from "../src/herdr/transport.ts";
import { readFleetSettings } from "../src/fleet-home.ts";
import { runSectorCommand } from "../src/sector.ts";
import { refusePairedNames, refuseSectorName } from "../src/sector-names.ts";

const CORE_MACHINES = {
  machines: [
    {
      host: "mac",
      id: "abc",
      name: "mac-studio",
      state: "connected",
      target: "me@mac.local",
      version: "0.1.21",
    },
    {
      host: "pc",
      id: "def",
      name: "pc-2",
      state: "connected",
      target: "me@pc.local",
      version: "0.1.21",
    },
  ],
};

function coreWith(machines: unknown = CORE_MACHINES): {
  connect: () => Promise<HcSession>;
  calls: string[];
} {
  const calls: string[] = [];
  const transport: HcTransport = {
    request: async (method) => {
      calls.push(method);
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list") return machines;
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, p) => transport.request(m, (p ?? {}) as object),
    close: () => {},
  };
  return { connect: async () => session, calls };
}

function noCore(): { connect: () => Promise<HcSession>; calls: string[] } {
  return {
    calls: [],
    connect: async () => {
      throw new HcCoreNotRunningError("the test endpoint");
    },
  };
}

function run(
  args: string[],
  home: string,
  core: { connect: () => Promise<HcSession> },
) {
  const out: string[] = [];
  const err: string[] = [];
  return runSectorCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fleetHome: home,
    connect: core.connect,
  }).then((code) => ({ code, out, err }));
}

function withHome(
  settings: Record<string, unknown> | string,
  fn: (home: string) => Promise<void>,
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "fc-sector-settings-"));
  const text =
    typeof settings === "string"
      ? settings
      : `${JSON.stringify(settings, null, 2)}\n`;
  writeFileSync(join(home, "settings.json"), text);
  return fn(home).finally(() => rmSync(home, { recursive: true, force: true }));
}

const LOCAL = { schema_version: 1, fleet_name: "fc-test", sector: "fc-test" };

describe("the name rules", () => {
  test("a Sector name must be valid and not another machine herdr-core knows", () => {
    expect(refuseSectorName("fc-ubuntu", ["mac-studio"])).toBeNull();
    expect(refuseSectorName("MAC-STUDIO", ["mac-studio"])).toMatch(
      /already a machine/,
    );
    expect(refuseSectorName("a b", [])).toMatch(/not a valid Sector name/);
    expect(refuseSectorName("-x", [])).toMatch(/not a valid Sector name/);
  });

  test("paired names are this Sector or a machine herdr-core knows, at least two", () => {
    const core = ["mac-studio", "pc-2"];
    expect(
      refusePairedNames(["fc-test", "mac-studio"], "fc-test", core),
    ).toBeNull();
    expect(
      refusePairedNames(["mac-studio", "mac-studio"], "fc-test", core),
    ).toMatch(/at least two/);
    expect(refusePairedNames(["mac-studio", "nope"], "fc-test", core)).toMatch(
      /nope is not a machine herdr-core knows/,
    );
    expect(refusePairedNames(["a b", "pc-2"], "fc-test", core)).toMatch(
      /not a valid Sector name/,
    );
  });
});

describe("fleetctl sector set-name", () => {
  test("with no name it shows the current Sector and needs no core", () =>
    withHome(LOCAL, async (home) => {
      const core = noCore();
      const r = await run(["set-name"], home, core);
      expect(r.code).toBe(0);
      expect(r.out).toEqual(["fc-test  (set in the fleet settings)"]);
      expect(core.calls).toEqual([]);
    }));

  test("with no name and no setting it shows the default for this system", () =>
    withHome({ schema_version: 1, fleet_name: "fc-test" }, async (home) => {
      const r = await run(["set-name", "--json"], home, coreWith());
      expect(r.code).toBe(0);
      const v = JSON.parse(r.out[0] as string);
      expect(v.sector_set).toBe(false);
      expect(typeof v.sector).toBe("string");
    }));

  test("a new name is written, other settings are kept, and no temporary file is left", () =>
    withHome(
      { ...LOCAL, editor: "nvim", kept_by_another_version: { a: 1 } },
      async (home) => {
        const r = await run(["set-name", "fc-ubuntu"], home, coreWith());
        expect(r.code).toBe(0);
        expect(r.out).toEqual(["sector set to fc-ubuntu (was fc-test)"]);
        const raw = JSON.parse(
          readFileSync(join(home, "settings.json"), "utf8"),
        );
        expect(raw.sector).toBe("fc-ubuntu");
        expect(raw.editor).toBe("nvim");
        expect(raw.kept_by_another_version).toEqual({ a: 1 });
        expect(readFleetSettings(home)?.sector).toBe("fc-ubuntu");
        expect(readdirSync(home).filter((f) => f.endsWith(".tmp"))).toEqual([]);
      },
    ));

  test("a name herdr-core already gives another machine is refused and the file is unchanged", () =>
    withHome(LOCAL, async (home) => {
      const before = readFileSync(join(home, "settings.json"), "utf8");
      const r = await run(["set-name", "pc-2"], home, coreWith());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(
        /^fleetctl sector set-name: refused: pc-2 is already/,
      );
      expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(before);
    }));

  test("an invalid name is refused", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(["set-name", "bad name"], home, coreWith());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(/not a valid Sector name/);
    }));

  test("no core running refuses and names the command", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(["set-name", "fc-ubuntu"], home, noCore());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(/^fleetctl sector set-name: core_not_running:/);
      expect(readFleetSettings(home)?.sector).toBe("fc-test");
    }));

  test("a settings file that is not a JSON object is left alone", () =>
    withHome("[1, 2]\n", async (home) => {
      const r = await run(["set-name", "fc-ubuntu"], home, coreWith());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(/does not hold a JSON object/);
      expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(
        "[1, 2]\n",
      );
    }));

  test("--json prints the result and the refusal as JSON", () =>
    withHome(LOCAL, async (home) => {
      const ok = await run(
        ["set-name", "fc-ubuntu", "--json"],
        home,
        coreWith(),
      );
      expect(JSON.parse(ok.out[0] as string)).toMatchObject({
        sector: "fc-ubuntu",
        was: "fc-test",
      });
      const no = await run(["set-name", "pc-2", "--json"], home, coreWith());
      expect(no.code).toBe(1);
      expect(JSON.parse(no.err[0] as string).error.kind).toBe("refused");
    }));

  test("two names are a usage error", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(["set-name", "a", "b"], home, coreWith());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(/^Usage: fleetctl sector set-name/);
    }));
});

describe("fleetctl sector pair", () => {
  test("with no names it shows the paired Sectors and the default", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(["pair"], home, noCore());
      expect(r.code).toBe(0);
      expect(r.out).toEqual(["windows, macos  (default windows, macos)"]);
    }));

  test("the names are written as paired_sectors and read back", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(
        ["pair", "fc-test", "mac-studio", "mac-studio"],
        home,
        coreWith(),
      );
      expect(r.code).toBe(0);
      expect(r.out).toEqual(["paired Sectors set to fc-test, mac-studio"]);
      expect(readFleetSettings(home)?.paired_sectors).toEqual([
        "fc-test",
        "mac-studio",
      ]);
      expect(readdirSync(home).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    }));

  test("a name herdr-core does not know is refused and nothing is written", () =>
    withHome(LOCAL, async (home) => {
      const before = readFileSync(join(home, "settings.json"), "utf8");
      const r = await run(["pair", "mac-studio", "nope"], home, coreWith());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(
        /^fleetctl sector pair: refused: nope is not a machine/,
      );
      expect(readFileSync(join(home, "settings.json"), "utf8")).toBe(before);
    }));

  test("one name is refused: a pair needs two Sectors", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(["pair", "mac-studio"], home, coreWith());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(/at least two/);
    }));

  test("an unknown option is refused", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(
        ["pair", "--all", "mac-studio", "pc-2"],
        home,
        coreWith(),
      );
      expect(r.code).toBe(1);
      expect(r.err[0]).toBe("unknown option --all");
    }));

  test("no core running refuses and names the command", () =>
    withHome(LOCAL, async (home) => {
      const r = await run(["pair", "mac-studio", "pc-2"], home, noCore());
      expect(r.code).toBe(1);
      expect(r.err[0]).toMatch(/^fleetctl sector pair: core_not_running:/);
      expect(readFleetSettings(home)?.paired_sectors).toBeUndefined();
    }));
});

describe("set-name warns when the paired list names the old name", () => {
  test("renaming a machine that the paired list names says so", () =>
    withHome(
      { ...LOCAL, paired_sectors: ["fc-test", "mac-studio"] },
      async (home) => {
        const r = await run(["set-name", "fc-ubuntu"], home, coreWith());
        expect(r.code).toBe(0);
        expect(r.out[0]).toBe(
          "sector set to fc-ubuntu (was fc-test); paired Sectors still name fc-test: run fleetctl sector pair to list fc-ubuntu instead",
        );
      },
    ));
});
