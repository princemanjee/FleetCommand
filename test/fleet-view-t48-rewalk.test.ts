// P8.SS1.SH1.T48: the PC re-walk of Dashboard, Spend, Machines, Agents, Mailbox and Decisions after the
// 27 Nov merges. Each case is a control that failed in his window. The same on Windows and macOS:
// bun test test/fleet-view-t48-rewalk.test.ts
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Dashboard Needs you (P8.SS1.SH1.T48)", () => {
  let dash: Mod;
  beforeAll(async () => {
    resetSharedStore();
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
  });

  // His window: tile 18 (waiting terminals not counted, V21) with "2 waiting · 12 blocked · 4 review" under
  // it, and the list tab beside it read 20.
  const rows = [
    { key: "w:a", waiting: true },
    { key: "w:b", waiting: true },
    ...Array.from({ length: 12 }, () => ({ taskId: "T", text: "Blocked · x" })),
    ...Array.from({ length: 4 }, () => ({ taskId: "T", text: "Review · x" })),
    { key: "m:1", text: "a question" },
    { key: "m:2", text: "an approval" },
  ];
  it("the tile's line counts what the tile counts and names the waiting rows apart", () => {
    expect(dash.needsSub(rows)).toBe(
      "12 blocked · 4 review · 2 asking · +2 waiting in a terminal",
    );
  });
  it("the list tab shows the tile's number, the waiting rows after a +", () => {
    expect(dash.groupCount("needs", rows)).toBe("18 +2");
    expect(dash.groupCount("needs", rows.slice(2))).toBe("18");
    expect(dash.groupCount("working", rows)).toBe("20");
  });
});

describe("Spend page (P8.SS1.SH1.T48)", () => {
  let spend: Mod;
  beforeAll(async () => {
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
  });
  it("a source with tokens and no price says so, not ~$0.0000", () => {
    expect(spend.usageCost({ log_tokens: 66000, log_cost_usd: 0 })).toBe(
      "not priced",
    );
    expect(spend.usageCost({ log_tokens: 0, log_cost_usd: 0 })).toBe("$0");
    expect(spend.usageCost({ log_tokens: 1.8e6, log_cost_usd: 1487.2 })).toBe(
      "~$1487",
    );
  });
  it("the banner names each fleet's case when they differ", () => {
    const err =
      "local: StarFleet Command is not reachable at http://127.0.0.1:20128 (x); macstudios-mac-studio: StarFleet Command is running but FleetCommand is not authorised to read usage; create a key";
    expect(spend.spendErrorTitle(err)).toBe(
      "Spend not read: this fleet StarFleet Command down, macstudios-mac-studio not authorised",
    );
    expect(
      spend.spendErrorTitle(
        "mac: FleetCommand is not authorised to read usage",
      ),
    ).toBe("Not authorised to read usage");
  });
});

describe("Machine page Network on the Mac (P8.SS1.SH1.T48)", () => {
  let status: Mod;
  beforeAll(async () => {
    status = await import(pathToFileURL(joinPath(p, dir, "status.js")).href);
  });
  // The Mac's probe printed "net 0 0" twice, so its Network tile read 0 B/s with agents busy on it. This is the
  // patched probe's real output from the Mac Studio on 27 Nov.
  const real = [
    "cpu 0 0 0 0",
    "net 28239611751 13855593979",
    "cpu 684 0 268 9046",
    "net 28239748665 13857439985",
    "MemTotal: 100663296",
    "MemAvailable: 22824848",
    "disk 971350180 408864308 535790180",
    "os macOS 27.2.1",
    "cores 28",
    "up 667557",
  ].join("\n");
  it("reads the bytes moved between the two samples", () => {
    const s = status.parseProbe(real);
    expect(s.rx).toBe(136914);
    expect(s.tx).toBe(1846006);
    expect(Math.round(s.ram)).toBe(77);
  });
  it("the probe measures netstat, never a fixed zero", () => {
    expect(status.MAC_NET).toContain("netstat -ibn");
    expect(status.MAC_NET).toContain("$(NF-4)");
  });
});

describe("Agents table Machines column (P8.SS1.SH1.T48)", () => {
  let agents: Mod;
  beforeAll(async () => {
    agents = await import(
      pathToFileURL(joinPath(p, dir, "agentsview.js")).href
    );
  });
  it("a worker with a running terminal and no machine recorded is on one machine, not 'all 0'", () => {
    const r = agents.agentMachines(
      { machines: [], term: { address: "t83" } },
      { machines: [] },
    );
    expect(r).toEqual({ machines: ["this machine"], allMachines: false });
    expect(
      agents.agentMachines(
        { machines: [], machine: "windows", term: {} },
        { machines: [] },
      ).machines,
    ).toEqual(["windows"]);
  });
  it("an agent without a terminal and no list keeps the spacedock's machines, marked all", () => {
    expect(
      agents.agentMachines({ machines: [] }, { machines: ["windows", "mac"] }),
    ).toEqual({ machines: ["windows", "mac"], allMachines: true });
    expect(
      agents.agentMachines(
        { machines: ["mac", "x"] },
        { machines: ["windows", "mac"] },
      ),
    ).toEqual({ machines: ["mac"], allMachines: false });
  });
  it("another fleet's agent with no list anywhere is on that fleet's machine (the Mac's workers still read 'all 0')", () => {
    expect(
      agents.agentMachines(
        { machines: [] },
        { machines: [], fleet: "macstudios-mac-studio" },
      ),
    ).toEqual({ machines: ["macstudios-mac-studio"], allMachines: false });
    expect(
      agents.agentMachines({ machines: [] }, { machines: [], fleet: "local" })
        .machines,
    ).toEqual(["this machine"]);
  });
});

describe("Mailbox list by command (P8.SS1.SH1.T48)", () => {
  let mb: Mod;
  beforeAll(async () => {
    mb = await import(pathToFileURL(joinPath(p, dir, "mailbox.js")).href);
  });
  it("go:mailbox@done opens Done once; a click after it is kept", () => {
    const st = { filter: "open" } as Record<string, unknown>;
    expect(mb.takeTab({ kind: "mailbox", tab: "done", at: 1 }, st)).toBe(
      "done",
    );
    st.filter = "open"; // the person clicks Open
    expect(mb.takeTab({ kind: "mailbox", tab: "done", at: 1 }, st)).toBe(
      "open",
    );
    expect(mb.takeTab({ kind: "mailbox", tab: "snoozed", at: 2 }, st)).toBe(
      "snoozed",
    );
    expect(mb.takeTab({ kind: "mailbox", at: 3 }, st)).toBe("snoozed");
  });
});
