// Task P32.SS1.SH2.T64: on a Mac a proof's hidden window runs from a copy of the app that has an identifier of its own,
// so a click on the icon opens the owner's window; and no hidden window stays after its run. No window is opened here:
// `open` and `ps` are stand-ins, and the app that is copied is a small made-up one.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openProofWindow, WINDOW_MARK } from "../dev/proof-window.ts";

const dir = mkdtempSync(join(tmpdir(), "pw-own-"));
const tmpWas = process.env.TMPDIR;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const bundle = join(dir, "Herdr.app");
const app = join(bundle, "Contents", "MacOS", "Herdr");
const plist = join(bundle, "Contents", "Info.plist");

/** The stand-in `open` and `ps`; every other program (cp, plutil, codesign) is the real one. */
function standIns(
  processes: { pid: number; exe: string; env: string }[] = [],
  refuse?: string,
) {
  const opened: string[][] = [];
  const run = (cmd: string, args: string[], options?: object) => {
    const ok = (stdout: string) => ({ status: 0, stdout, stderr: "" });
    if (cmd === refuse) return { status: 1, stdout: "", stderr: "refused" };
    if (cmd === "open") {
      opened.push(args);
      return ok("");
    }
    if (cmd === "sleep") return ok("");
    if (cmd === "ps" && args.includes("-axo"))
      return ok(processes.map((p) => `${p.pid} ${p.exe}`).join("\n"));
    if (cmd === "ps") {
      const p = processes.find((x) => String(x.pid) === args.at(-1));
      return ok(p ? `${p.exe} ${p.env}` : "");
    }
    return spawnSync(cmd, args, { encoding: "utf8", ...options });
  };
  return { opened, run: run as unknown as typeof spawnSync };
}

const helper = { file: "/x/helper.dylib", isIn: () => true };

const openWith = (run: typeof spawnSync) =>
  openProofWindow({
    app,
    env: {},
    name: "t64",
    platform: "darwin",
    spawnSync: run,
    helper,
  });

const identifier = (file: string) =>
  spawnSync("plutil", ["-extract", "CFBundleIdentifier", "raw", file], {
    encoding: "utf8",
  }).stdout.trim();

describe.skipIf(process.platform !== "darwin")("a hidden Mac window", () => {
  beforeAll(() => {
    process.env.TMPDIR = join(dir, "tmp");
    mkdirSync(join(dir, "tmp"));
    mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Herdr</string>
<key>CFBundleIdentifier</key><string>dev.herdr.app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>9.9.9</string>
</dict></plist>`,
    );
    writeFileSync(join(dir, "main.c"), "int main(void) { return 0; }");
    expect(spawnSync("clang", ["-o", app, join(dir, "main.c")]).status).toBe(0);
    expect(
      spawnSync("codesign", ["--force", "--sign", "-", bundle]).status,
    ).toBe(0);
  }, 60_000);
  afterAll(() => {
    process.env.TMPDIR = tmpWas;
  });

  test("runs from a copy with an identifier of its own; the installed app is not changed", () => {
    const before = [readFileSync(plist), readFileSync(app)];
    const { opened, run } = standIns();
    openWith(run).close();
    const args = opened[0] as string[];
    const copy = args[args.indexOf("-a") + 1] as string;
    expect(args).not.toContain(bundle);
    expect(copy).toEndWith("/Herdr.app");
    expect(copy).toContain("/fleetctl-proof-window/app-9.9.9-");
    expect(identifier(join(copy, "Contents", "Info.plist"))).toBe(
      "dev.herdr.app.proof-window",
    );
    expect(spawnSync("codesign", ["--verify", copy]).status).toBe(0);
    expect([readFileSync(plist), readFileSync(app)]).toEqual(before);

    // Made once: the next window of the same version takes the same copy.
    const again = standIns([], "cp");
    openWith(again.run).close();
    expect(again.opened[0]).toContain(copy);

    // A copy the temp folder's clean-up took a part of is made again.
    rmSync(join(copy, "Contents", "Info.plist"));
    openWith(standIns().run).close();
    expect(existsSync(join(copy, "Contents", "Info.plist"))).toBe(true);
  }, 60_000);

  test("where no copy can be made, the reason is said and nothing is opened", () => {
    rmSync(join(dir, "tmp"), { recursive: true, force: true });
    const { opened, run } = standIns([], "codesign");
    expect(() => openWith(run)).toThrow("refused");
    expect(opened).toEqual([]);
  }, 60_000);

  test("a window an ended run left is closed; one of a running run, or without the mark, is not", () => {
    const COPY =
      "/t/fleetctl-proof-window/app-1-a/Herdr.app/Contents/MacOS/Herdr";
    const ENDED = 900001;
    const of = (run: number) => `HOME=/x ${WINDOW_MARK}=run-${run}-wc-abc`;
    const { run } = standIns([
      { pid: 71, exe: COPY, env: of(ENDED) },
      { pid: 72, exe: COPY, env: of(process.ppid) },
      { pid: 73, exe: COPY, env: "HOME=/x" },
      // A terminal inside a proof's window inherits the mark; it is no window.
      { pid: 74, exe: "/bin/zsh", env: of(ENDED) },
      // The owner's app is never ended, whatever its environment says.
      { pid: 75, exe: app, env: of(ENDED) },
    ]);
    const ended = new Set<number>();
    const kill = process.kill;
    process.kill = ((pid: number, signal?: string | number) => {
      if (pid === process.ppid) return true;
      if (pid === ENDED || ended.has(pid))
        throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      if (signal !== 0) ended.add(pid);
      return true;
    }) as typeof process.kill;
    try {
      openWith(run).close();
    } finally {
      process.kill = kill;
    }
    expect([...ended]).toEqual([71]);
  }, 60_000);

  // A run of its own, with stand-ins: what it asked of the window is kept in a file.
  const runThat = async (ending: string, windows = 1) => {
    const asked = join(dir, `asked-${ending}-${windows}`);
    const script = join(dir, `run-${ending}-${windows}.ts`);
    writeFileSync(
      script,
      `import { appendFileSync } from "node:fs";
import { openProofWindow } from ${JSON.stringify(resolve(import.meta.dir, "../dev/proof-window.ts"))};
for (let i = 0; i < ${windows}; i++) openProofWindow({
  app: ${JSON.stringify(app)}, env: {}, name: "t64-" + i, platform: "darwin",
  appCopy: (b) => b,
  helper: { file: "/x/helper.dylib", isIn: () => true },
  spawnSync: ((cmd, args) => {
    if (cmd === ${JSON.stringify(app)}) appendFileSync(${JSON.stringify(asked)}, args.join(" ") + "\\n");
    return { status: 0, stdout: "", stderr: "" };
  }) as any,
});
console.log("open");
if (${JSON.stringify(ending)} === "fails") throw new Error("the proof failed");
if (${JSON.stringify(ending)} === "stopped") setInterval(() => {}, 1000);
`,
    );
    const kid = spawn(process.execPath, [script], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const over = new Promise<NodeJS.Signals | null>((done) =>
      kid.on("exit", (_code, signal) => done(signal)),
    );
    if (ending === "stopped")
      kid.stdout?.once("data", () => kid.kill("SIGTERM"));
    // A run that ignores its stop is ended here, so the case fails and leaves nothing behind.
    const deadline = setTimeout(() => kid.kill("SIGKILL"), 10_000);
    const signal = await over;
    clearTimeout(deadline);
    return {
      signal,
      asked: existsSync(asked) ? readFileSync(asked, "utf8") : "",
    };
  };

  test("the run closes its window at its end, also when it fails or is stopped", async () => {
    expect((await runThat("ends")).asked).toBe("do app.quit\n");
    expect((await runThat("fails")).asked).toBe("do app.quit\n");
    // Stopped, it still dies of the signal it was given.
    expect(await runThat("stopped")).toEqual({
      signal: "SIGTERM",
      asked: "do app.quit\n",
    });
  }, 60_000);

  test("a run with two windows that is stopped closes both and dies of the signal", async () => {
    expect(await runThat("stopped", 2)).toEqual({
      signal: "SIGTERM",
      asked: "do app.quit\ndo app.quit\n",
    });
  }, 60_000);
});
