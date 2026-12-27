// Task P30.SS1.SH1.T44: the limits the watcher is held to, on made-up data of the size the Mac's had when it took 3 to 4 GB
// and most of a core (25 Dec 2026): a ledger of 17,000 records with a snapshot beside it, 130 inboxes, and 300 MB of
// transcripts. A real watcher process runs on a throwaway fleet home; `dev/t44-watcher-load.ts` measures a Mac's own data.
import { afterAll, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  appendEvent,
  LEDGER_SNAPSHOT_FILE,
  ledgerPath,
  makeRecord,
  readLedger,
} from "../src/ledger.ts";

/** What the task asks: under 500 MB at the peak, under 10 percent of a core on average once started. */
const PEAK_MB = 500;
const CORE_SHARE = 0.1;
/** At least this long before measuring, and until the first pass over the transcripts is in the ledger. */
const START_S = 8;
/** The longest the first pass may take; under a full parallel test run on the ROG it took longer than START_S. */
const START_LIMIT_S = 60;
const MEASURE_S = 20;
/** The `usage.tokens` records the first pass writes: 900 turns in one transcript and 20 in each of nine more. */
const FIRST_PASS_TURNS = 900 + 9 * 20;

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t44-limits-")));
let child: ChildProcess | undefined;
afterAll(() => {
  child?.kill("SIGKILL");
  rmSync(base, { recursive: true, force: true });
});

const TASKS = 130;
const task = (i: number) => `P1.SS1.SH1.T${i}`;

/** 17,000 records of the kinds a real ledger holds, and one inbox for each of 130 Tasks. */
async function makeProject(root: string, home: string): Promise<void> {
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  const lines: string[] = [];
  const add = (kind: string, data: Record<string, unknown>, actor?: string) =>
    lines.push(
      `${JSON.stringify(makeRecord({ kind, data, ...(actor ? { actor } : {}) }))}\n`,
    );
  for (let i = 1; i <= TASKS; i++) {
    const request = `req-${i}`;
    const dir = join(root, ".fleet", "ledger", "inbox", task(i), "handled");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "0001.md"),
      `from: first-mate\nsent: 2026-12-24T00:00:00.000Z\nrequest: ${request}\n\nGo on with the next step.\n`,
    );
    for (const k of ["accepted", "delivered", "completed"])
      add(`inbox.${k}`, { task: task(i), num: 1, request }, "watcher");
    add("ship.session", {
      task: task(i),
      class: "claude-code",
      session: `s-${i}`,
      berth: "",
    });
  }
  for (let i = 0; lines.length < 17_000; i++)
    add("ship.note", {
      task: task(1 + (i % TASKS)),
      line: `A step of the work, number ${i}. ${"It says what was done. ".repeat(12)}`,
    });
  writeFileSync(ledgerPath(root), lines.join(""));
  // An append writes the snapshot, as the first one past a megabyte does.
  const { mirrored } = await appendEvent(
    root,
    { kind: "ship.note", data: {} },
    { home, mirrorDir: null },
  );
  expect(mirrored).toBe(false);
}

/** 300 MB of transcripts whose turns the ledger does not hold yet, so the first pass counts them all. */
function makeTranscripts(home: string): void {
  const dir = join(home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const text = "The words of a tool's long answer. ".repeat(3_000);
  for (let i = 1; i <= 10; i++) {
    const reply = (id: number) =>
      `${JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-24T00:00:00.000Z",
        message: {
          id: `m-${i}-${id}`,
          model: "claude-opus-5-6",
          content: text,
          usage: { input_tokens: 1, output_tokens: 2 },
        },
      })}\n`;
    writeFileSync(
      join(dir, `s-${i}.jsonl`),
      Array.from({ length: i === 1 ? 900 : 20 }, (_, n) => reply(n)).join(""),
    );
  }
}

/** [resident MB, processor seconds] of a process. */
function usage(pid: number): { mb: number; cpu: number } | undefined {
  if (process.platform === "win32") {
    const r = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `$p = Get-Process -Id ${pid}; "$($p.PeakWorkingSet64) $($p.TotalProcessorTime.TotalSeconds.ToString([cultureinfo]::InvariantCulture))"`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const [bytes, cpu] = r.stdout.trim().split(" ").map(Number);
    return bytes === undefined || cpu === undefined
      ? undefined
      : { mb: bytes / 1024 / 1024, cpu };
  }
  const r = spawnSync("ps", ["-o", "rss=,time=", "-p", String(pid)], {
    encoding: "utf8",
  });
  const m = /(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)/.exec(r.stdout);
  if (m === null) return undefined;
  return {
    mb: Number(m[1]) / 1024,
    cpu: Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]),
  };
}

test(`the watcher stays under ${PEAK_MB} MB, and under ${CORE_SHARE * 100} percent of a core once started`, async () => {
  const home = join(base, "home");
  const fleetHome = join(base, "fleet");
  const root = join(base, "repo");
  await makeProject(root, home);
  makeTranscripts(home);
  mkdirSync(fleetHome, { recursive: true });
  writeFileSync(
    join(fleetHome, "spacedocks.json"),
    JSON.stringify([
      { name: "repo", path: root, registered_at: "2026-12-01T00:00:00.000Z" },
    ]),
  );
  // The ledger has been followed to its end, as on a machine that has run for weeks.
  const ledger = ledgerPath(root);
  mkdirSync(join(fleetHome, "watcher"), { recursive: true });
  writeFileSync(
    join(fleetHome, "watcher", "position.json"),
    JSON.stringify({ [ledger]: statSync(ledger).size }),
  );
  expect(
    statSync(join(root, ".fleet", "ledger", LEDGER_SNAPSHOT_FILE)).size,
  ).toBeGreaterThan(5_000_000);

  const entry = join(base, "entry.ts");
  const src = join(import.meta.dir, "..", "src", "watcher.ts");
  writeFileSync(
    entry,
    `import { runWatcher } from ${JSON.stringify(src)};
await runWatcher({ fleetHome: ${JSON.stringify(fleetHome)}, connect: null, liveFeed: null, deltaSync: null, log: (l) => console.error(l) });
`,
  );
  let said = "";
  child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      FLEET_HOME: fleetHome,
      FLEETCTL_NO_ICON: "1",
      FLEETCTL_NO_AUTOLAND: "1",
      FLEETCTL_NO_TOKENS: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr?.on("data", (d) => {
    said += d;
  });
  const pid = child.pid as number;
  let peak = 0;
  const look = async (seconds: number) => {
    const until = Date.now() + seconds * 1000;
    let last = usage(pid);
    while (Date.now() < until) {
      await sleep(process.platform === "win32" ? 2_000 : 200);
      last = usage(pid) ?? last;
      peak = Math.max(peak, last?.mb ?? 0);
    }
    if (last === undefined) throw new Error(`the watcher is gone: ${said}`);
    return last.cpu;
  };
  // "Once started" is when the first pass has written every transcript's turns, not a fixed time: on a
  // loaded machine the first pass runs past START_S and its work was counted as the watcher at rest.
  const tokenRecords = () =>
    readFileSync(ledger, "utf8").split('"usage.tokens"').length - 1;
  let started = await look(START_S);
  const startBy = Date.now() + (START_LIMIT_S - START_S) * 1000;
  while (tokenRecords() < FIRST_PASS_TURNS) {
    if (Date.now() > startBy)
      throw new Error(
        `the watcher's first pass wrote ${tokenRecords()} of ${FIRST_PASS_TURNS} usage.tokens records in ${START_LIMIT_S} s: ${said}`,
      );
    started = await look(2);
  }
  const from = Date.now();
  const spent = (await look(MEASURE_S)) - started;
  const share = spent / ((Date.now() - from) / 1000);
  console.log(
    `watcher: peak ${Math.round(peak)} MB; ${(share * 100).toFixed(1)} percent of a core once started`,
  );
  expect(child.exitCode).toBeNull();
  // It did its work meanwhile: the first pass counted every transcript.
  expect(tokenRecords()).toBe(FIRST_PASS_TURNS);
  expect(readLedger(ledger).invalid).toEqual([]);
  expect(peak).toBeLessThan(PEAK_MB);
  expect(share).toBeLessThan(CORE_SHARE);
}, 150_000);
