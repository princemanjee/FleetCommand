// Task P33.SS1.SH2.T3 proof, try-it steps 2 and 3: a ticket is split by command while an agent is at work on it.
//   bun dev/p33-split-at-work.ts room|limit
// A private herdr-core, a throwaway fleet home, home folder and project. `claude` on its PATH is the stand-in below, so the
// real fleetctl commands and the real Director start no real agent. Like the real program it keeps its conversation in a
// session file, and on `--resume <id> --fork-session` it begins with the lines of that session's file.
// "room": three agents may run. "limit": one may. Prints one line for each thing looked at and `RESULT PASS` or `RESULT FAIL`.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";

const SELF = resolve(import.meta.path);
const folderOf = (home: string, cwd: string) =>
  join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));

/** The stand-in `claude`. */
function standIn(args: string[]): void {
  const after = (f: string) => args[args.indexOf(f) + 1] as string;
  const answer = args.includes("--version")
    ? "2.1.334 (Claude Code)"
    : args.includes("--help")
      ? "--resume --fork-session --session-id --model --effort --allowedTools --permission-mode --settings --mcp-config --append-system-prompt"
      : args[0] === "auth"
        ? '{"loggedIn":true,"authMethod":"stand-in"}'
        : undefined;
  if (answer !== undefined) {
    console.log(answer);
    return;
  }
  const dir = folderOf(homedir(), process.cwd());
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${after("--session-id")}.jsonl`);
  if (args.includes("--resume"))
    writeFileSync(file, readFileSync(join(dir, `${after("--resume")}.jsonl`)));
  let n = 0;
  const keep = (type: string, text: string) => {
    const id = `${process.pid}_${++n}`;
    const message = { id: `msg_${id}`, content: [{ type: "text", text }] };
    const timestamp = new Date().toISOString();
    appendFileSync(
      file,
      `${JSON.stringify({ type, uuid: `${type}-${id}`, timestamp, message })}\n`,
    );
  };
  const osc = (s: string) => process.stdout.write(`\x1b]7501;${s}\x07`);
  process.stdout.write("stand-in claude ready\n");
  osc("state=idle");
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  let typed = "";
  process.stdin.on("data", (chunk: string) => {
    typed += chunk;
    if (!/[\r\n]$/.test(chunk)) return;
    const words = typed.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "");
    typed = "";
    if (words.trim() === "") return;
    keep("user", words.trim());
    osc("state=working");
    setTimeout(() => {
      keep("assistant", "Noted.");
      osc("state=done");
    }, 300);
  });
  setInterval(() => {}, 1000);
}

const SHIP = "P1.SS1.SH1";
const T = (k: number) => `${SHIP}.T${k}`;
const DESC =
  "Build the pier, its rail and its lamp.\nTry it:\n1. Run `bun test test/pier.test.ts`\n2. Run `bun test test/rail.test.ts`\n3. Run `bun test test/lamp.test.ts`\nFiles: src/pier.ts, src/rail.ts, src/lamp.ts";

interface Item {
  id: string;
  title: string;
  desc: string;
  status: string;
  authorized?: { waits?: string };
}

/** A project whose charter lets `cap` agents run, a ticket with an agent at work on it, and its split into three. */
async function proof(cap: number): Promise<boolean> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-p33a-")));
  const [home, fleetHome, bin, repo] = ["user", "fleet", "bin", "harbour"].map(
    (d) => {
      mkdirSync(join(root, d));
      return join(root, d);
    },
  ) as [string, string, string, string];
  for (const p of ["claude", "agy"]) {
    writeFileSync(
      join(bin, p),
      `#!/bin/sh\nexec "${process.execPath}" "${SELF}" stand-in "$@"\n`,
    );
    chmodSync(join(bin, p), 0o755);
  }
  const platform = process.platform as Platform;
  const hc = resolveProgram("hc", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  Object.assign(process.env, {
    HOME: home,
    FLEET_HOME: fleetHome,
    PATH: `${bin}:${process.env.PATH}`,
  });
  const { startCore } = await import("./dev-gate.ts");
  const { thisSector } = await import("../src/fleet-home.ts");
  const { acceptItem } = await import("../src/plan-store.ts");
  const core = startCore(hc, fleetHome);
  let good = true;
  const say = (ok: boolean, what: string) => {
    good &&= ok;
    console.log(`${ok ? "ok     " : "FAILED "} ${what}`);
  };
  const run = (program: string, args: string[], cwd = repo) => {
    const r = spawnSync(program, args, {
      cwd,
      env: core.env,
      encoding: "utf8",
      timeout: 120_000,
    });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const fleetctl = (...a: string[]) => run(process.execPath, [cli, ...a]);
  const must = (r: ReturnType<typeof run>) => {
    if (r.code !== 0) throw new Error(`${r.code}: ${r.err || r.out}`);
    return r.out;
  };
  const git = (cwd: string, ...a: string[]) => must(run("git", a, cwd));
  const copyOf = (k: number) =>
    join(repo, ".fleet", "spacedock", `cmd-${T(k)}`);
  const talksOf = (k: number): string[] => {
    const dir = folderOf(home, copyOf(k));
    return existsSync(dir)
      ? readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"))
      : [];
  };
  const of = (id: string) =>
    (JSON.parse(must(fleetctl("plan", "ls", "--json"))) as Item[]).find(
      (i) => i.id === id,
    );
  const until = async (what: () => boolean) => {
    for (let i = 0; i < 40 && !what(); i++) await Bun.sleep(250);
    return what();
  };

  try {
    const origin = join(root, "origin.git");
    git(root, "init", "-q", "--bare", origin);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "proof@example.invalid");
    git(repo, "config", "user.name", "proof");
    writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "start");
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-q", "origin", "main");
    must(fleetctl("commission", repo));
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `schema_version = 1\nname = "harbour"\n\n[director]\nstart = false\nclasses = ["claude-code"]\n\n[director.caps]\nclaude-code = ${cap}\n\n[[director.machines]]\nname = "${thisSector()}"\nmax_cloud = 9\nmax_local = 0\n`,
    );
    must(fleetctl("plan", "init"));
    for (const [level, title, parent] of [
      ["epic", "Harbour"],
      ["feature", "Moorings", "P1"],
      ["sprint", "First pier", "P1.SS1"],
    ] as const)
      must(
        fleetctl(
          ...["plan", "add", "--level", level, "--title", title],
          ...(parent === undefined ? [] : ["--parent", parent]),
        ),
      );
    for (const [title, desc] of [
      ["Built before", "Try it: 1. Run `bun test test/x.test.ts`\nFiles: x.ts"],
      ["The whole pier", DESC],
    ] as const)
      must(
        fleetctl(
          ...["task", "add", "--title", title, "--desc", desc],
          ...["--parent", SHIP, "--agent", "builder"],
        ),
      );
    await acceptItem(repo, T(1), "stand-in: a running project");

    const started = JSON.parse(
      must(fleetctl("dispatch", T(2), "--no-window", "--json")),
    ) as { address: string };
    must(run(hc, ["send", started.address, "Remember the word ALPHA."]));
    if (!(await until(() => talksOf(2).some((t) => t.includes("ALPHA")))))
      throw new Error("the stand-in agent did not take its line");
    const berth = copyOf(2);
    writeFileSync(join(berth, "pier.txt"), "a start\n");
    git(berth, "add", "pier.txt");
    git(berth, "commit", "-qm", "a start on the pier");
    const pushed = git(berth, "rev-parse", "HEAD");
    git(berth, "push", "-q", "origin", "HEAD");
    writeFileSync(join(berth, "later.txt"), "not pushed\n");

    const was = of(T(2));
    const split = (more: object) => {
      const file = join(root, "split.json");
      writeFileSync(
        file,
        JSON.stringify({
          was: { title: was?.title, desc: was?.desc, status: was?.status },
          tickets: [
            { title: "Pier", steps: [1], files: ["src/pier.ts"], stays: true },
            { title: "Rail", steps: [2], files: ["src/rail.ts"] },
            { title: "Lamp", steps: [3], files: ["src/lamp.ts"] },
          ],
          ...more,
        }),
      );
      return fleetctl("task", "split", T(2), "--file", file);
    };
    console.log(must(fleetctl("task", "split", T(2), "--check")));
    const no = split({});
    say(
      no.code === 1 && /not pushed yet/.test(no.err) && of(T(3)) === undefined,
      "work that is not pushed is said before the save, and nothing is saved",
    );
    const r = split({ start_as_said: true });
    console.log(r.out, r.err);
    say(r.code === 0, "the split is saved");
    say(of(T(2))?.title === "Pier", "the agent at work keeps one piece");
    const inbox = must(fleetctl("inbox", "list", T(2)));
    console.log(inbox);
    say(
      inbox.includes(T(3)) && inbox.includes(T(4)),
      "its inbox says which pieces are not its own any more",
    );
    say(
      existsSync(join(berth, "later.txt")) &&
        git(berth, "rev-parse", "HEAD") === pushed,
      "its work is as it was",
    );
    const onCopy = (k: number) =>
      until(() =>
        talksOf(k).some(
          (t) =>
            t.includes("Remember the word ALPHA.") &&
            t.includes(`You are the agent of ${T(k)}`) &&
            t.includes("Not yours"),
        ),
      );
    if (cap > 1) {
      for (const k of [3, 4]) {
        say(
          of(T(k))?.status === "doing" &&
            git(copyOf(k), "rev-parse", "HEAD") === pushed,
          `${T(k)} has its own agent, in its own copy from ${pushed.slice(0, 7)}`,
        );
        say(
          await onCopy(k),
          `${T(k)}'s conversation holds the first agent's messages, then what is its own`,
        );
      }
      return good;
    }
    for (const k of [3, 4]) {
      const waits = of(T(k))?.authorized?.waits;
      say(
        !existsSync(copyOf(k)) && waits !== undefined,
        `${T(k)} has no agent yet and waits for: ${waits}`,
      );
    }
    // Room again: the first agent is through, and one of the two starts, still on the copy.
    must(run(hc, ["kill", started.address]));
    await acceptItem(repo, T(2), "stand-in: accepted");
    const pass = fleetctl("director", "pass");
    if (pass.code !== 0) console.log(pass.out, pass.err);
    say(
      (await onCopy(3)) && !existsSync(copyOf(4)),
      `with room again ${T(3)} starts on the copy; ${T(4)} waits for: ${of(T(4))?.authorized?.waits}`,
    );
  } catch (e) {
    say(false, String(e));
  } finally {
    core.stop();
    rmSync(root, { recursive: true, force: true });
  }
  return good;
}

if (process.argv[2] === "stand-in") standIn(process.argv.slice(3));
else {
  const caps: Record<string, number> = { room: 3, limit: 1 };
  const cap = caps[process.argv[2] ?? ""];
  if (cap === undefined) throw new Error("say: room or limit");
  const good = await proof(cap);
  console.log(good ? "RESULT PASS" : "RESULT FAIL");
  process.exit(good ? 0 : 1);
}
