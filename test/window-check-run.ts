// A stand-in for one run of `fleetctl window check` (task P30.SS2.SH1.T5): it writes the report the check writes, with
// pictures, and goes through the same `recordRun` the check goes through. No window is opened.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOOKS } from "../src/window-check.ts";
import { RULES } from "../src/window-check-buttons.ts";
import { PAGE_LINES } from "../src/window-check-list.ts";
import { recordRun } from "../src/window-check-result.ts";

export interface MadeRun {
  /** The pages visited; every page when left out. */
  pages?: string[];
  /** The looks after the first; both when left out. */
  looks?: string[];
  /** Findings of a row, by its id (`mailbox`, `mailbox@dark`, `frame`). */
  findings?: Record<
    string,
    { part: string; text: string; level?: "unproven" }[]
  >;
  /** Whether a button of a page is pressed; all when left out. */
  press?: (page: string, name: string) => boolean;
  /** Rows without a picture. */
  noPicture?: string[];
  /** Pictures the check withheld. */
  withheld?: string[];
  argv?: string[];
  machine?: string;
  /** Done in the checkout while the check runs. */
  during?: (checkout: string) => void;
  /** The check's exit code; 0 when left out. */
  code?: number;
  /** The run ends without a report. */
  dies?: boolean;
  home?: string;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** Write the check's report and pictures into `out`. */
export function writeReport(out: string, m: MadeRun): void {
  const ids = m.pages ?? PAGE_LINES.map((l) => l.page);
  const rows = [
    ...new Set(["frame", ...ids]),
    ...(m.looks ?? LOOKS.map((l) => l.id)).flatMap((k) =>
      ["frame", ...ids.filter((i) => i !== "frame")].map((i) => `${i}@${k}`),
    ),
  ];
  // With some pages only, the check presses nothing of the frame (dev/window-check.ts).
  const pressed = new Set(
    m.pages === undefined ? ids : ids.filter((i) => i !== "frame"),
  );
  const pages = rows.map((id) => {
    const picture = `${id}-10s.png`;
    const frame = id.startsWith("frame");
    const shot = !frame && !m.noPicture?.includes(id);
    if (shot) writeFileSync(join(out, picture), `picture of ${id}`);
    return {
      spec: { id, title: PAGE_LINES.find((l) => l.page === id)?.title ?? id },
      captures: shot
        ? [
            { second: 1, picture: "early.png" },
            {
              second: 10,
              picture,
              ...(m.withheld?.includes(id) ? { withheld: "a name" } : {}),
            },
          ]
        : [],
      findings: m.findings?.[id] ?? [],
      ...(pressed.has(id)
        ? {
            buttons: {
              pressed: RULES.filter(
                (r) =>
                  r.page === id &&
                  r.skip === undefined &&
                  (m.press?.(id, r.name) ?? true),
              ).map((rule) => ({ rule })),
            },
          }
        : {}),
    };
  });
  writeFileSync(join(out, "report.json"), JSON.stringify({ pages }));
}

/** Run the stand-in check on a checkout that is there already. */
export async function checkIn(checkout: string, m: MadeRun = {}) {
  const out = mkdtempSync(join(tmpdir(), "fleetctl-wcheck-"));
  return recordRun(
    {
      checkout,
      argv: m.argv ?? (m.pages ? ["--page", m.pages.join(",")] : []),
      out,
    },
    async () => {
      m.during?.(checkout);
      if (m.dies) return m.code ?? 1;
      writeReport(out, m);
      return m.code ?? 0;
    },
    { machine: m.machine ?? "mac", home: m.home },
  );
}

let trees = 0;
/** Run the stand-in check on the head of `branch`, in a checkout of its own. */
export async function checkBranch(
  repo: string,
  m: MadeRun = {},
  branch = "fleet/cmd/T1",
) {
  const tree = `${repo}-check${trees++}`;
  mkdirSync(join(repo, ".fleet"), { recursive: true });
  git(repo, "worktree", "add", "-q", "--detach", tree, branch);
  try {
    return await checkIn(tree, m);
  } finally {
    git(repo, "worktree", "remove", "--force", tree);
  }
}
