// Task P10.SS1.SH1.T109: `fleetctl screen check` could not check the ROG: its pages took 14 minutes, past the
// 600 s a `--fleet` call may run. The check draws every page for every fleet choice (110 draws for 10 fleets) and
// the window keeps a read only 4 s, so each draw read the whole fleet again (`screen fleet`, 15 s on the Mac, 21 s
// on the ROG; `screen fleet --snapshots`, 29 s and 38 s; `screen assimilations`, 17 s and 19 s). Now:
//   - the check's host keeps each read's answer for the whole check (keyed by fleetctl's words, however the
//     program was named), so only the first fleet choice waits for the fleet;
//   - `screen fleet --snapshots` reads every fleet's snapshots at once, not one fleet after another;
//   - `screen assimilations` asks every other machine at once, and runs only `rea --version` here.
// No real machine is touched.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { runScreenAssimilations } from "../src/assimilations.ts";
import { runScreenFleet } from "../src/screen-fleet.ts";

setDefaultTimeout(180_000);

// biome-ignore lint/suspicious/noExplicitAny: JSON from the child program
type Any = any;
async function draw(keep: "keep" | "no-keep"): Promise<Any> {
  const p = Bun.spawn(
    [process.execPath, join(import.meta.dir, "t109-keep-reads-child.ts"), keep],
    { stdout: "pipe", stderr: "pipe", cwd: join(import.meta.dir, "..") },
  );
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  expect(code, err).toBe(0);
  return JSON.parse(out);
}
const sameWords = (calls: string[][]) => {
  const n = new Map<string, number>();
  for (const c of calls) n.set(c.join(" "), (n.get(c.join(" ")) ?? 0) + 1);
  return [...n].filter(([, k]) => k > 1).map(([w]) => w);
};

describe("T109: the screen check reads the fleet once, not once per page and fleet choice", () => {
  test("every read runs once for the whole check, and the pages show what they showed before", async () => {
    const [kept, fresh] = await Promise.all([draw("keep"), draw("no-keep")]);
    // Without kept answers the pages read again for each fleet choice (the Tasks page's spacedock, task and agent
    // lists here; on a real fleet `screen fleet` too, once its refresh falls due). `hc ls` is herdr-core's own live
    // list (what runs now), not a fleetctl read: it is not kept.
    const fleetctlRepeats = (r: Any) =>
      sameWords(r.calls).filter((w) => !w.startsWith("ls --all"));
    expect(fleetctlRepeats(fresh)).toEqual(
      expect.arrayContaining(["spacedock ls --json", "agent ls --json"]),
    );
    // With them no fleetctl read is made twice.
    expect(fleetctlRepeats(kept)).toEqual([]);
    // Each page shows the same for every choice either way.
    const shown = (r: Any) =>
      r.pages.map(
        (p: Any) =>
          `${p.page} ${p.choice} ${JSON.stringify(p.counts)} ${p.rows.join(",")}`,
      );
    expect(shown(kept)).toEqual(shown(fresh));
    expect(kept.pages.length).toBe(fresh.pages.length);
  });
});

const fleet = (name: string, local = false) => ({
  name,
  displayName: name,
  label: name,
  local,
  version: "1",
  reachable: true,
  compatible: true,
});
const later = <T>(ms: number, v: T) =>
  new Promise<T>((r) => setTimeout(() => r(v), ms));

describe("T109: whole-fleet reads ask every machine at once", () => {
  test("screen fleet --snapshots reads the fleets' snapshots side by side, keyed as before", async () => {
    const lines: string[] = [];
    let open = 0;
    let most = 0;
    const t0 = Date.now();
    const code = await runScreenFleet(
      ["--snapshots", "--json"],
      {
        run: async (_a, out) => {
          out("[]");
          return 0;
        },
        out: (l) => lines.push(l),
        err: () => {},
      },
      {
        listing: async () =>
          ({
            fleets: [
              fleet("local", true),
              fleet("mac"),
              fleet("rog"),
              fleet("pc"),
            ],
            unreachable: [],
            // biome-ignore lint/suspicious/noExplicitAny: a stand-in listing
          }) as any,
        run: async (f, args) => {
          if (args[0] === "spacedock")
            return {
              code: 0,
              stdout: JSON.stringify([
                { name: `${f}-dock`, path: `/${f}/dock` },
              ]),
              stderr: "",
            };
          if (args[0] === "screen" && args[1] === "snapshot") {
            open++;
            most = Math.max(most, open);
            const r = await later(400, {
              code: 0,
              stdout: JSON.stringify({ plan: [{ id: `${f}-T1` }] }),
              stderr: "",
            });
            open--;
            return r;
          }
          return { code: 0, stdout: "[]", stderr: "" };
        },
        close: () => {},
      },
    );
    expect(code).toBe(0);
    // Three machines' snapshots at once: about one snapshot's time, not three.
    expect(most).toBe(3);
    expect(Date.now() - t0).toBeLessThan(1100);
    const j = JSON.parse(lines.join("\n"));
    expect(Object.keys(j.snapshots)).toEqual(["local", "mac", "rog", "pc"]);
    expect(j.snapshots.rog["/rog/dock"].plan[0].id).toBe("rog-T1");
    expect(j.snapshots.pc["/pc/dock"].plan[0].id).toBe("pc-T1");
  });

  test("screen assimilations asks the other machines at once and runs only `rea --version` here", async () => {
    const ran: string[] = [];
    let open = 0;
    let most = 0;
    const lines: string[] = [];
    const names = ["mac", "rog", "pc"];
    const t0 = Date.now();
    const code = await runScreenAssimilations(["--json"], {
      out: (l) => lines.push(l),
      err: () => {},
      rea: (cmd, args) => {
        ran.push([cmd, ...args].join(" "));
        return cmd === "rea" && args[0] === "--version"
          ? { status: 0, stdout: "rea 6.5.0\n", stderr: "" }
          : null;
      },
      others: async () => {
        // Asked at once, as the command's own `others` now does.
        const answers = await Promise.all(
          names.map(async (n) => {
            open++;
            most = Math.max(most, open);
            const r = await later(400, {
              code: 0,
              stdout: JSON.stringify({
                rea: { installed: n === "mac" },
                assimilations: [{ id: `${n}-A1`, fleet: "local" }],
              }),
              stderr: "",
            });
            open--;
            return r;
          }),
        );
        return {
          names,
          run: async (n: string) =>
            answers[names.indexOf(n)] ?? { code: 1, stdout: "", stderr: "" },
        };
      },
    });
    expect(code).toBe(0);
    expect(most).toBe(3);
    expect(Date.now() - t0).toBeLessThan(1100);
    expect(ran).toEqual(["rea --version"]);
    const j = JSON.parse(lines.join("\n"));
    expect(j.rea).toEqual({
      installed: true,
      version: "6.5.0",
      pinned: "6.5.0",
    });
    expect(j.assimilations.map((a: Any) => `${a.fleet}:${a.id}`)).toEqual([
      "mac:mac-A1",
      "rog:rog-A1",
      "pc:pc-A1",
    ]);
  });
});
