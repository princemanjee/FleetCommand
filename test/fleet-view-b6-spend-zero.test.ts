// P10.SS1.SH1.T7, bug B6: "the dashboard is broken and shows 0 values". Since T80 the PC reads
// `fleetctl spend panel` (the starfleet-admin key is set) and Claude Code launches on its own login, so the
// panel reads 0 requests through StarFleet Command while the session logs hold that day's real use (~$788 on
// 29 Nov). The Dashboard's Spend today tile and the money strip (today, week, month) said "$0" because the
// session-log estimate was read only for fleets whose panel failed. Usage that bypassed a gateway that was
// read now counts too: the number is the gateway's dollars plus the log estimate of what went round it.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const zero = { requests: 0, input: 0, output: 0, cost_usd: 0 };
// The PC's panel on 29 Nov 2026 (fleetctl spend panel --json), trimmed.
const panel = {
  day: "2026-11-29",
  total: zero,
  week: { since: "2026-11-23", until: "2026-11-29", total: zero },
  month: { since: "2026-11-01", until: "2026-11-29", total: zero },
  agents: [
    {
      agent: "claude",
      log_tokens: 738238,
      log_cost_usd: 787.9301,
      gateway_tokens: 0,
      outside_tokens: 738238,
      outside_gateway: true,
    },
    {
      agent: "codex",
      log_tokens: 0,
      log_cost_usd: 0,
      gateway_tokens: 0,
      outside_tokens: 0,
      outside_gateway: false,
    },
  ],
};
const usage = {
  days: [
    {
      day: "2026-11-02",
      agents: { claude: { input: 5, output: 5, costUsd: 1000 } },
    },
    {
      day: "2026-11-25",
      agents: { claude: { input: 5, output: 5, costUsd: 200 } },
    },
    {
      day: "2026-11-29",
      agents: { claude: { input: 400000, output: 338238, costUsd: 787.9301 } },
    },
  ],
};

describe("B6: spend through StarFleet Command is 0 but the logs are not (P10.SS1.SH1.T7)", () => {
  let spend: Mod;
  beforeAll(async () => {
    resetSharedStore();
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
  });
  const state = () => {
    const out = [spend.outsideUsage(usage, panel.agents)];
    return {
      panel,
      err: null,
      logs: null,
      outside: spend.logSpend(out, "2026-11-29"),
      outsideWeek: spend.logSpend(out, "2026-11-29", "2026-11-23"),
      outsideMonth: spend.logSpend(out, "2026-11-29", "2026-11-01"),
    };
  };

  it("the Spend today tile is the log estimate, not $0", () => {
    const t = spend.spendTile(state());
    expect(t.value).not.toBe("$0");
    expect(t.value).toBe("~$788");
    expect(t.sub).toContain("session logs");
    expect(t.sub).toContain("0 requests through StarFleet Command");
    expect(t.tone).toBe("ok");
  });

  it("the money strip's week and month are not $0 either", () => {
    const st = state();
    expect(spend.spendWeek(st).value).toBe("~$988");
    expect(spend.spendMonth(st).value).toBe("~$1988");
    expect(spend.moneyLine(st, { hist: null })).toStartWith(
      "~$788 TODAY · ~$988 THIS WEEK · ~$1988 THIS MONTH",
    );
  });

  it("gateway dollars and the bypassing logs add up; a routed agent's logs are not counted twice", () => {
    const routed = [
      { agent: "claude", gateway_tokens: 0 },
      { agent: "codex", gateway_tokens: 900 },
    ];
    const u = {
      days: [
        {
          day: "2026-11-29",
          agents: {
            claude: { input: 1, output: 1, costUsd: 3 },
            codex: { input: 1, output: 1, costUsd: 50 },
          },
        },
      ],
    };
    const outside = spend.logSpend(
      [spend.outsideUsage(u, routed)],
      "2026-11-29",
    );
    expect(outside.costUsd).toBe(3);
    const t = spend.spendTile({
      panel: { total: { requests: 4, cost_usd: 2 } },
      err: null,
      outside,
    });
    expect(t.value).toBe("~$5.00");
    expect(t.sub).toContain("4 requests through StarFleet Command");
  });

  it("nothing in the logs and nothing through the gateway is still a plain $0", () => {
    const t = spend.spendTile({
      panel: { total: zero },
      err: null,
      outside: spend.logSpend([], "2026-11-29"),
    });
    expect(t.value).toBe("$0");
    expect(t.tone).toBe("dim");
  });
});

describe("B6: a read stranded by a mod reload does not stop the spend being read again (P10.SS1.SH1.T7)", () => {
  it("a read older than READ_STALE is not busy; true from an older build is not busy for ever", async () => {
    const spend = await import(
      pathToFileURL(joinPath(p, dir, "spendview.js")).href
    );
    const now = 1_000_000_000;
    expect(spend.readBusy({ loading: now - 1000 }, now)).toBe(true);
    expect(spend.readBusy({ loading: now - spend.READ_STALE - 1 }, now)).toBe(
      false,
    );
    expect(spend.readBusy({ loading: 0 }, now)).toBe(false);
    // An older build left `loading: true` on globalThis: Number(true) is 1, long ago.
    expect(spend.readBusy({ loading: true }, now)).toBe(false);
  });
});
