// Task P30.SS1.SH1.T76: random work on one plan by three machines, checked by one rule.
//
//   bun dev/p30-t76-random-plans.ts [--mix all-new|one-old|two-old]... [--seeds 200] [--from 1] [--jobs <cores>]
//                                   [--steps 40] [--blind] [--build <commit>]
//
// The plan home is always on this build. In "one-old" the Mac, in "two-old" the Mac and the ROG run the build before this
// task (BEFORE, or the commit --build names, taken from git). Each seed is a process of its own with throwaway folders; as many run side by side as
// there are cores. A seed decides every step, and what other machines do between the read and the write of a sync.
//
// The rule, at the end, when every machine has synced with nothing else going on:
//   * every Task ever made and not removed is there under some id;
//   * no later change is undone: a text, an acceptance or a block is never one that somebody had already changed after
//     seeing it, and a Task somebody removed is not back as it was;
//   * the copies of the upgraded machines are the same; an old machine shows nothing else (it may show less).
//
// Two old machines can lose a change to each other when the second reads or writes the old file before the home has
// looked at what the first wrote: neither checks, and this build never sees it. The home looks at every plan read
// (FleetView's come all the time), so by default it looks between the two. And an old build writes over a save made on
// its own machine during its own sync, which nobody else ever sees; by default there is none. `--blind` runs without
// these two limits, to show what the old build loses by itself.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Plan, PlanItem } from "../src/plan-store.ts";
import type { OtherSide } from "../src/private-share.ts";

export const BEFORE = "734b7aa4";
const ROOT = resolve(import.meta.dir, "..");
export const MIXES = ["all-new", "one-old", "two-old"] as const;
export type Mix = (typeof MIXES)[number];

/** Windows' own tar by its full path: Git's `tar` on the PATH takes the `C:` of a path for the name of a machine. */
export const TAR =
  process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";

/** The build before this task, unpacked in `dir`; undefined when this clone does not have it. */
export function unpackBefore(dir: string, build = BEFORE): string | undefined {
  const tar = `${dir}.tar`;
  const run = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, { cwd: ROOT, windowsHide: true }).status === 0;
  mkdirSync(dir, { recursive: true });
  if (!run("git", ["archive", "-o", tar, build])) return undefined;
  if (!run(TAR, ["-xf", tar, "-C", dir])) return undefined;
  symlinkSync(
    join(ROOT, "node_modules"),
    join(dir, "node_modules"),
    "junction",
  );
  return dir;
}

type Store = typeof import("../src/plan-store.ts");
type Home = typeof import("../src/plan-home.ts");
interface Machine {
  name: string;
  dir: string;
  old: boolean;
  store: Store;
  home: Home;
}

function random(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHIP = "P1.SS1.SH1";
function firstPlan(): Plan {
  const lvl = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  const task = (n: number) => ({
    id: `${SHIP}.T${n}`,
    level: "task",
    parent: SHIP,
    title: `Task ${n}`,
    status: "review",
    desc: `first ${n}`,
    ref: n,
    after: [],
    priority: "normal",
    created: `2026-12-25T10:00:00.00${n}Z`,
  });
  return {
    title: "t",
    project: "t76",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl(SHIP, "sprint", "P1.SS1"),
      ...[1, 2, 3, 4].map(task),
    ],
  } as unknown as Plan;
}

const FIELDS = ["desc", "accepted", "blocked"] as const;
type Field = (typeof FIELDS)[number];
const told = (i: PlanItem, f: Field): string =>
  f === "desc"
    ? (i.desc ?? "")
    : f === "accepted"
      ? (i.accepted?.words ?? "")
      : (i.blocked_reason ?? "");

/** One seed; the broken rules, none when it holds. */
export async function oneSeed(
  seed: number,
  mix: Mix,
  before: string | undefined,
  o: { steps?: number; blind?: boolean; log?: (line: string) => void } = {},
): Promise<string[]> {
  delete process.env.FLEETCTL_NO_SHARED_PLAN;
  process.env.FLEETCTL_NO_HOME_SYNC = "1";
  const now = {
    store: await import("../src/plan-store.ts"),
    home: await import("../src/plan-home.ts"),
  };
  const { folderSide } = await import("../src/private-share.ts");
  const then =
    mix === "all-new"
      ? now
      : {
          store: (await import(
            join(before as string, "src", "plan-store.ts")
          )) as Store,
          home: (await import(
            join(before as string, "src", "plan-home.ts")
          )) as Home,
        };
  const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t76r-")));
  const rnd = random(seed);
  const pick = <T>(l: T[]): T => l[Math.floor(rnd() * l.length)] as T;
  const machine = (name: string, old: boolean): Machine => {
    const dir = join(base, name);
    mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(
      join(dir, ".fleet", "ledger", "plan.json"),
      `${JSON.stringify(firstPlan(), null, 1)}\n`,
    );
    return { name, dir, old, ...(old ? then : now) };
  };
  const pc = machine("pc", false);
  const mac = machine("mac", mix !== "all-new");
  const rog = machine("rog", mix === "two-old");
  const all = [pc, mac, rog];
  // T76_WATCH=<title>: with --log, where that Task stands in every file after each line, without a read of the plan.
  const watch = process.env.T76_WATCH;
  let seen = "";
  const say = o.log ?? (() => {});
  const log = (line: string) => {
    say(line);
    if (watch === undefined) return;
    const files: [string, string][] = [
      ["pc.old", join(pc.dir, ".fleet-plan", "plan.json")],
      ["pc.v2", join(pc.dir, ".fleet-plan", "v2", "plan.json")],
      ...all.map((m): [string, string] => [
        m.name,
        join(m.dir, ".fleet", "ledger", "plan.json"),
      ]),
      ...all
        .filter((m) => m.old)
        .flatMap((m): [string, string][] => [
          [`${m.name}.shared`, join(m.dir, ".fleet-plan", "plan.json")],
          [
            `${m.name}.base`,
            join(m.dir, ".fleet", "ledger", "plan.home-base.json"),
          ],
        ]),
    ];
    const is = files
      .map(([name, file]) => {
        try {
          const p = JSON.parse(readFileSync(file, "utf8")) as Plan;
          const its = p.items.filter((i) => i.title === watch);
          return `${name}: ${its.map((i) => `${i.id.split(".").pop()} ${picture(i)}`).join(" AND ") || "-"}`;
        } catch {
          return `${name}: none`;
        }
      })
      .join("\n      ");
    if (is !== seen) say(`      ${is}`);
    seen = is;
  };

  // What is known of every value: which one its writer saw before it.
  const writes = new Map<string, { value: string; saw: string }[]>(); // by "title/field"
  // The values that went with a removal: what the one who removed the Task saw, and what those came after.
  const wentWith = new Map<string, Set<string>>();
  const views = new Map<string, string[]>();
  const made = new Set([1, 2, 3, 4].map((n) => `Task ${n}`));
  const removed = new Map<string, string>(); // title -> what it was
  const cleared = new Set<string>(); // "title/field" of a rejection
  const key = (t: string, f: Field) => `${t}/${f}`;
  const picture = (i: PlanItem) =>
    FIELDS.map((f) => told(i, f)).join(" | ") + i.status;
  const tasks = (m: Machine) =>
    (m.store.readPlan(m.dir)?.items ?? []).filter((i) => i.level === "task");
  let count = 0;

  const change = async (m: Machine): Promise<void> => {
    const word = `${m.name} ${++count}`;
    const r = rnd();
    if (r < 0.3) {
      const i = await m.store.addItem(m.dir, {
        level: "task",
        parent: SHIP,
        title: word,
      });
      made.add(word);
      log(`${m.name}: add "${word}" as ${i.id}`);
      return;
    }
    const i = pick(tasks(m));
    if (i === undefined) return;
    const saw = (f: Field, value = word) => {
      const k = key(i.title, f);
      writes.set(k, [...(writes.get(k) ?? []), { value, saw: told(i, f) }]);
    };
    log(`${m.name}: ${i.id} "${i.title}" ${r.toFixed(2)} ${word}`);
    if (r < 0.65) {
      await m.store.setItem(m.dir, i.id, { desc: word });
      saw("desc");
    } else if (r < 0.78) {
      await m.store.acceptItem(m.dir, i.id, word);
      saw("accepted");
    } else if (r < 0.88) {
      await m.store.moveItem(m.dir, i.id, "block", { reason: word });
      saw("blocked");
    } else if (r < 0.94) {
      if (i.accepted === undefined) return;
      await m.store.rejectItem(m.dir, i.id);
      saw("accepted", "");
      if (i.blocked_reason) saw("blocked", "");
      // It clears a block too, one it did not see among them.
      for (const f of ["accepted", "blocked"] as const)
        cleared.add(key(i.title, f));
    } else {
      await m.store.removeItem(m.dir, i.id);
      removed.set(i.title, picture(i));
      for (const f of FIELDS) {
        const k = key(i.title, f);
        const past = wentWith.get(k) ?? new Set();
        for (let v: string | undefined = told(i, f); v; ) {
          past.add(v);
          const now: string = v;
          v = writes.get(k)?.find((w) => w.value === now)?.saw;
        }
        wentWith.set(k, past);
        views.set(k, [...(views.get(k) ?? []), told(i, f)]);
      }
    }
  };

  let lastOld: Machine | undefined;
  const look = () => {
    tasks(pc);
    lastOld = undefined;
  };
  const lookBetween = (m: Machine) => {
    if (!o.blind && m.old && lastOld !== undefined && lastOld !== m) look();
  };
  const syncing = new Set<Machine>();
  /** An old build writes over a save made on its own machine during its own sync; that change never gets here. */
  const free = (m: Machine) => o.blind || !m.old || !syncing.has(m);
  const sync = async (m: Machine, deep: number): Promise<void> => {
    const real = folderSide(pc.dir);
    const meanwhile = async () => {
      if (deep > 1) return;
      while (rnd() < 0.45)
        await act(pick(all.filter((x) => x !== m && free(x))), deep + 1);
      if (rnd() < 0.15 && free(m)) await change(m);
    };
    let reads = 0;
    const side: OtherSide = {
      ...real,
      read: async (rel) => {
        lookBetween(m);
        const text = await real.read(rel);
        if (rel.startsWith(".fleet-plan/") && reads++ < 2) await meanwhile();
        return text;
      },
      // An old build writes the file whole, whatever is there by now.
      write: async (rel, text) => {
        lookBetween(m);
        lastOld = m;
        await real.write(rel, text);
      },
    };
    log(`${m.name}: sync starts`);
    const nested = syncing.has(m);
    syncing.add(m);
    const r = await m.home.syncWithHome(m.dir, side, {
      machine: m.name,
      homeName: "pc",
    });
    if (!nested) syncing.delete(m);
    log(`${m.name}: sync ${r.plan}`);
  };
  const act = async (m: Machine, deep: number): Promise<void> => {
    if (rnd() < 0.6) return change(m);
    if (m === pc) return look();
    return sync(m, deep);
  };

  const bad: string[] = [];
  try {
    // They met once before the work starts, as in life.
    await pc.store.setItem(pc.dir, "P1", { desc: "shared" });
    for (let i = 0; i < 2; i++)
      for (const m of [mac, rog]) {
        await m.store.syncPlan(m.dir);
        await m.home.syncWithHome(m.dir, folderSide(pc.dir), {
          machine: m.name,
          homeName: "pc",
        });
        look();
        tasks(m);
      }
    for (let i = 0; i < (o.steps ?? 40); i++) await act(pick(all), 0);
    log("-- all quiet");
    for (let i = 0; i < 4; i++)
      for (const m of [mac, rog]) {
        look();
        await m.home.syncWithHome(m.dir, folderSide(pc.dir), {
          machine: m.name,
          homeName: "pc",
        });
        look();
        tasks(m);
      }

    const at = (m: Machine) => new Map(tasks(m).map((i) => [i.title, i]));
    const home = at(pc);
    for (const t of made)
      if (!home.has(t) && !removed.has(t)) bad.push(`"${t}" is lost`);
    /** Whether `w` came after what everyone who removed the Task saw. Where two texts crossed, one had lost before. */
    const sawAllOf = (k: string, w: { saw: string }) => {
      const before = new Set([w.saw]);
      for (const b of before)
        for (const x of writes.get(k) ?? [])
          if (b !== "" && x.value === b) before.add(x.saw);
      return views.get(k)?.every((v) => before.has(v)) === true;
    };
    // A Task that somebody changed without knowing it was removed is kept, with that change.
    for (const t of removed.keys())
      if (!home.has(t))
        for (const f of FIELDS) {
          const k = key(t, f);
          if (cleared.has(k)) continue; // a rejection leaves nothing to tell it by
          for (const w of writes.get(k) ?? []) {
            if (w.value === "" || wentWith.get(k)?.has(w.value)) continue;
            if (sawAllOf(k, w))
              bad.push(`"${t}" is removed with "${w.value}", never seen there`);
          }
        }
    if (home.size !== tasks(pc).length) bad.push("a Task is there twice");
    for (const [t, i] of home) {
      if (!made.has(t)) bad.push(`"${t}" was never made`);
      if (removed.get(t) === picture(i))
        bad.push(`the removal of "${t}" is undone`);
      for (const f of FIELDS) {
        const v = told(i, f);
        const past = wentWith.get(key(t, f));
        const later = (writes.get(key(t, f)) ?? []).some(
          (w) =>
            w.saw === v &&
            (past === undefined ||
              (w.value !== "" && !past.has(w.value) && sawAllOf(key(t, f), w))),
        );
        // "" is also what a rejection leaves: then it says nothing by itself.
        if (later && (v !== "" || !cleared.has(key(t, f))))
          bad.push(`"${t}": its ${f} is back at "${v}", which was changed`);
      }
    }
    for (const m of [mac, rog]) {
      const its = at(m);
      if (!m.old && its.size !== home.size)
        bad.push(`${m.name} has ${its.size} Tasks, the home ${home.size}`);
      for (const [t, i] of its) {
        const h = home.get(t);
        if (h === undefined) bad.push(`${m.name} has "${t}", the home not`);
        else if (picture(h) !== picture(i))
          bad.push(
            `${m.name}'s "${t}" is ${picture(i)}, the home's ${picture(h)}`,
          );
      }
    }
  } catch (e) {
    bad.push(`stopped: ${(e as Error).stack ?? e}`);
  }
  if (process.env.T76_KEEP) log(`kept: ${base}`);
  else rmSync(base, { recursive: true, force: true });
  return bad;
}

/** One seed in a process of its own. */
export function runSeed(
  seed: number,
  mix: Mix,
  before: string | undefined,
  more: string[] = [],
): Promise<string[]> {
  return new Promise((done) => {
    const p = spawn(
      process.execPath,
      [
        import.meta.path,
        "--one",
        String(seed),
        "--mix",
        mix,
        ...(before === undefined ? [] : ["--before", before]),
        ...more,
      ],
      { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      out += d;
    });
    p.on("close", (code) =>
      done(
        code === 0
          ? []
          : out.trim() === ""
            ? [`exit ${code}`]
            : out.trim().split("\n"),
      ),
    );
  });
}

async function main(argv: string[]): Promise<number> {
  const values = (name: string) =>
    argv.flatMap((a, i) => (a === name ? [argv[i + 1] as string] : []));
  const number = (name: string, or: number) => Number(values(name)[0] ?? or);
  const blind = argv.includes("--blind");
  const steps = number("--steps", 40);
  const one = values("--one")[0];
  const mixes = values("--mix") as Mix[];
  if (one !== undefined) {
    const bad = await oneSeed(
      Number(one),
      mixes[0] ?? "all-new",
      values("--before")[0],
      {
        steps,
        blind,
        ...(argv.includes("--log") ? { log: (l) => console.log(l) } : {}),
      },
    );
    for (const b of bad) console.log(b);
    return bad.length > 0 ? 1 : 0;
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fc-t76b-")));
  const build = values("--build")[0] ?? BEFORE;
  const before = unpackBefore(join(dir, "before"), build);
  const seeds = number("--seeds", 200);
  const from = number("--from", 1);
  const jobs = number("--jobs", availableParallelism());
  let failed = 0;
  try {
    for (const mix of mixes.length > 0 ? mixes : MIXES) {
      if (mix !== "all-new" && before === undefined) {
        console.log(`${mix}: not run, ${build} is not in this clone`);
        failed++;
        continue;
      }
      const at = Date.now();
      const todo = Array.from({ length: seeds }, (_, i) => from + i);
      const bad = new Map<number, string[]>();
      const work = async () => {
        for (let s = todo.shift(); s !== undefined; s = todo.shift()) {
          const r = await runSeed(s, mix, before, [
            "--steps",
            String(steps),
            ...(blind ? ["--blind"] : []),
          ]);
          if (r.length > 0) bad.set(s, r);
        }
      };
      await Promise.all(Array.from({ length: jobs }, work));
      failed += bad.size;
      console.log(
        `${mix}${blind ? " (blind)" : ""}: ${seeds - bad.size} of ${seeds} seeds hold (${((Date.now() - at) / 1000).toFixed(0)} s)`,
      );
      for (const s of [...bad.keys()].sort((a, b) => a - b))
        console.log(
          `  seed ${s}: ${(bad.get(s) as string[]).slice(0, 3).join("; ").slice(0, 400)}`,
        );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return failed > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
