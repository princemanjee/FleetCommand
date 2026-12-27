// `fleetctl preview <task> <port> [--stop]` (task P19.SS3.SH1.T2). The forward is a real detached
// process: a stand-in ssh (test/fixtures/fake-ssh-forward.ts) that honours `-L` the way ssh does,
// in front of a real HTTP server standing in for the dev server on the other Sector. Everything
// lives in a temporary fleet home; no real ssh, core, plan or browser is touched.
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PreviewDeps,
  previewFile,
  previewSshArgv,
  runPreviewCommand,
  spawnDetachedForward,
} from "../src/preview.ts";
import { processTreeEnd } from "../src/proc.ts";
import { type Noted, noteProcess, stillRuns } from "./same-process.ts";

const tmp = mkdtempSync(join(tmpdir(), "fleet-preview-"));
const FAKE = join(import.meta.dir, "fixtures", "fake-ssh-forward.ts");
const started: Noted[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const p of started.splice(0)) if (stillRuns(p)) processTreeEnd(p.pid);
  for (const s of servers.splice(0)) s.close();
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function devServer(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer((_req, res) => res.end("hello from the PC"));
    servers.push(s);
    s.listen(0, "127.0.0.1", () =>
      resolve((s.address() as { port: number }).port),
    );
  });
}

function deps(home: string, extra: Partial<PreviewDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const spawned: string[][] = [];
  const d: PreviewDeps = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fleetHome: home,
    here: "mac",
    taskSector: () => "pc",
    sshHost: async (s) => s,
    // Every process the command starts goes through here; the real ssh is swapped for the stand-in.
    spawnForward: (argv, log) => {
      spawned.push(argv);
      const child = spawnDetachedForward(
        [process.execPath, FAKE, ...argv.slice(1)],
        log,
      );
      started.push(noteProcess(child.pid));
      return child;
    },
    ...extra,
  };
  return { d, out, err, spawned };
}

test("the forward is ssh -N -L on loopback, BatchMode, gone when it cannot bind", () => {
  expect(previewSshArgv("pc", 5173, 3000)).toEqual([
    "ssh",
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-L",
    "127.0.0.1:5173:127.0.0.1:3000",
    "--",
    "pc",
  ]);
});

test("a dev server on another Sector is reachable at the printed URL; --stop closes it", async () => {
  const home = join(tmp, "a");
  const port = await devServer();
  const { d, out, spawned } = deps(home);
  expect(await runPreviewCommand(["T1", String(port)], d)).toBe(0);
  const url = out[0] as string;
  expect(url).toMatch(/^http:\/\/localhost:\d+\/$/);
  // The port is taken here (the stand-in dev server shares this machine), so another was chosen.
  expect(url).not.toBe(`http://localhost:${port}/`);
  expect(await (await fetch(url)).text()).toBe("hello from the PC");
  // Only ssh was started: no browser, no opener.
  expect(spawned.length).toBe(1);
  expect(spawned[0]?.[0]).toBe("ssh");
  const rec = JSON.parse(readFileSync(previewFile(home, "T1", port), "utf8"));
  expect(rec.sector).toBe("pc");
  expect(rec.url).toBe(url);

  // Asking again prints the same URL and starts nothing.
  out.length = 0;
  expect(await runPreviewCommand(["T1", String(port)], d)).toBe(0);
  expect(out).toEqual([url]);
  expect(spawned.length).toBe(1);

  out.length = 0;
  expect(await runPreviewCommand(["T1", String(port), "--stop"], d)).toBe(0);
  expect(out[0]).toContain("stopped");
  expect(existsSync(previewFile(home, "T1", port))).toBe(false);
  expect(started.map((p) => p.pid)).toEqual([rec.pid]);
  expect(started.filter(stillRuns)).toEqual([]);
  // Awaited here, not with `expect(fetch(url)).rejects`: Bun 1.4.2 on Windows runs its event loop
  // inside that matcher, and after this refused fetch the next listen then crashed Bun or looped
  // without end in about 4 of 10 runs (task P30.SS1.SH1.T111).
  const closed = await fetch(url).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(closed).toBeInstanceOf(Error);
});

test("a refused ssh says why, leaves no record and no process", async () => {
  const home = join(tmp, "b");
  const port = await devServer();
  const { d, err } = deps(home, {
    sshHost: async () => "refuse",
    timeoutMs: 5000,
  });
  expect(await runPreviewCommand(["T1", String(port)], d)).toBe(1);
  expect(err.join("\n")).toContain("Permission denied");
  expect(existsSync(previewFile(home, "T1", port))).toBe(false);
});

test("a task on this machine needs no forward", async () => {
  const { d, out, spawned } = deps(join(tmp, "c"), { taskSector: () => "Mac" });
  expect(await runPreviewCommand(["T1", "3000"], d)).toBe(0);
  expect(out).toEqual(["http://localhost:3000/"]);
  expect(spawned.length).toBe(0);
});

test("--on names the Sector; a task with none recorded is refused", async () => {
  const none = deps(join(tmp, "d"), { taskSector: () => undefined });
  expect(await runPreviewCommand(["T1", "3000"], none.d)).toBe(1);
  expect(none.err[0]).toContain("--on");
  const onHere = deps(join(tmp, "d"), { taskSector: () => undefined });
  expect(await runPreviewCommand(["T1", "3000", "--on", "mac"], onHere.d)).toBe(
    0,
  );
  expect(onHere.out).toEqual(["http://localhost:3000/"]);
});

test("bad arguments and a --stop with nothing open", async () => {
  const { d, err } = deps(join(tmp, "e"));
  expect(await runPreviewCommand(["T1"], d)).toBe(2);
  expect(await runPreviewCommand(["T1", "99999"], d)).toBe(2);
  expect(await runPreviewCommand(["T1", "80", "--bogus"], d)).toBe(2);
  expect(await runPreviewCommand(["T1", "3000", "--stop"], d)).toBe(1);
  expect(err.at(-1)).toContain("no preview");
});

test("the command opens nothing by itself: no browser opener in its source", () => {
  const src = readFileSync(
    join(import.meta.dir, "..", "src", "preview.ts"),
    "utf8",
  );
  for (const opener of [
    '"open"',
    '"xdg-open"',
    '"explorer"',
    '"start"',
    '"cmd"',
    "Bun.openInEditor",
  ])
    expect(src).not.toContain(opener);
});
