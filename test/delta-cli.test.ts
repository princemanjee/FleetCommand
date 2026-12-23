// fleetctl delta (task P30.SS1.SH1.T15). Nothing here starts Docker or reaches another machine: the program runner and the
// Mac's answer are stand-ins, and the master runs in this process.
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeltaCommandOptions, runDeltaCommand } from "../src/delta-cli.ts";
import { readDeltaJoin, writeDeltaJoin } from "../src/delta-machine.ts";
import { DeltaMaster, sha256, tokensFrom } from "../src/delta-master.ts";
import { createDeltaWatch, shared } from "../src/delta-watch.ts";
import { readSecret, type SecretBackend } from "../src/secret-store.ts";
import { embeddedText } from "../scripts/embed-delta-master.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
});

function rig(over: Partial<DeltaCommandOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), "fleetctl-deltacli-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const kept = new Map<string, string>();
  const backend = {
    set: async (k: unknown, v: string) => void kept.set(JSON.stringify(k), v),
    get: async (k: unknown) => kept.get(JSON.stringify(k)) ?? null,
    remove: async (k: unknown) => kept.delete(JSON.stringify(k)),
  } as unknown as SecretBackend;
  const out: string[] = [];
  const err: string[] = [];
  const calls: { args: string[]; env: Record<string, string> }[] = [];
  const o: DeltaCommandOptions = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    platform: "darwin",
    run: (_cmd, args, env) => {
      calls.push({ args, env: env ?? {} });
      return { code: 0, stdout: "", stderr: "" };
    },
    tailscaleIp: () => "100.64.0.9",
    secrets: { backend, fleetHome: home, platform: "linux" },
    fleetName: () => "pc",
    container: false,
    ...over,
  };
  return { home, o, out, err, calls };
}

test("up refuses off the Mac and starts nothing", async () => {
  const r = rig({ platform: "win32" });
  expect(await runDeltaCommand(["up"], r.o)).toBe(1);
  expect(r.err[0]).toContain("Docker runs on the Mac only");
  expect(r.calls).toHaveLength(0);
});

test("up writes the master's program, which runs with nothing beside it, and starts it on this Mac and Tailscale only", async () => {
  const r = rig();
  expect(await runDeltaCommand(["up"], r.o)).toBe(0);
  const server = join(r.home, "delta-store", "server");
  expect(r.calls[0]?.args.slice(0, 3)).toEqual([
    "compose",
    "-p",
    "fleet-delta-store",
  ]);
  expect(r.calls[0]?.env).toMatchObject({
    DELTA_SERVER_DIR: server,
    DELTA_HOST_PORT: "4310",
    DELTA_TS_IP: "100.64.0.9",
  });
  expect(readFileSync(join(server, "tokens.json"), "utf8").trim()).toBe("{}");
  // It needs nothing beside it, as in the container.
  const p = Bun.spawn(["bun", join(server, "delta-master-main.ts")], {
    cwd: server,
    env: {
      ...process.env,
      DELTA_DIR: join(r.home, "data"),
      DELTA_TOKENS: join(server, "tokens.json"),
      DELTA_PORT: "0",
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const first = await p.stdout.getReader().read();
  p.kill();
  await p.exited;
  expect(new TextDecoder().decode(first.value)).toContain(
    "delta master: listening on",
  );
  const compose = readFileSync(
    join(import.meta.dir, "../containers/delta-store/docker-compose.yml"),
    "utf8",
  );
  expect(compose).not.toMatch(/"\d+:4310"|0\.0\.0\.0/);
});

test("the master fleetctl carries is the one in the sources", () => {
  // bun scripts/embed-delta-master.ts writes it again.
  expect(
    readFileSync(
      join(import.meta.dir, "../src/delta-master-embedded.ts"),
      "utf8",
    ).replace(/\r\n/g, "\n"),
  ).toBe(embeddedText());
});

test("join keeps the password here, sends the Mac only its hash, and a container reads through its host", async () => {
  const mac = rig();
  const pc = rig({
    platform: "win32",
    remote: async (_hub, args) => {
      const code = await runDeltaCommand(args.slice(1), mac.o);
      return { code, out: mac.out.splice(0), err: mac.err.splice(0) };
    },
  });
  expect(await runDeltaCommand(["join"], pc.o)).toBe(0);
  const pw = await readSecret("delta-sync", pc.o.secrets);
  const tokens = tokensFrom(
    join(mac.home, "delta-store", "server", "tokens.json"),
  )();
  expect(tokens).toEqual({ pc: sha256(pw) });
  expect(readDeltaJoin(pc.home)).toMatchObject({
    machine: "pc",
    host: "100.64.0.9",
    port: 4310,
  });
  expect(pc.out.join("\n")).not.toContain(pw);
  const box = rig({ platform: "linux", container: true, remote: pc.o.remote });
  expect(await runDeltaCommand(["join", "--name", "box"], box.o)).toBe(0);
  expect(readDeltaJoin(box.home)?.host).toBe("host.docker.internal");
  expect(await runDeltaCommand(["join"], mac.o)).toBe(0);
  expect(readDeltaJoin(mac.home)?.host).toBe("127.0.0.1");
});

test("before a join every command says so, and the watcher's side does nothing", async () => {
  const r = rig();
  for (const c of ["status", "check", "get", "put", "conflicts"])
    expect(await runDeltaCommand([c], r.o)).toBe(1);
  expect(r.err.every((l) => l.includes("has not joined the delta sync"))).toBe(
    true,
  );
  const w = createDeltaWatch({ fleetHome: r.home, feed: {} });
  w.pass();
  await w.close();
  expect(existsSync(join(r.home, "delta"))).toBe(false);
});

test("the watcher's side starts after a join and feeds; put, get, status, check and conflicts work beside it", async () => {
  const r = rig();
  const master = new DeltaMaster({
    dir: join(r.home, "master"),
    port: 0,
    hostname: "127.0.0.1",
    tokens: () => ({ pc: sha256("pw") }),
  });
  const port = master.listen();
  cleanups.push(() => master.stop());
  const dock = join(r.home, "Dock");
  mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(dock, ".fleet", "ledger", "plan.json"),
    JSON.stringify({ version: 1, items: [{ id: "P1", title: "E" }] }),
  );
  const w = createDeltaWatch({
    fleetHome: r.home,
    password: async () => "pw",
    feed: { spacedocks: () => [{ name: "Dock", path: dock }] },
  });
  writeDeltaJoin(r.home, {
    machine: "pc",
    host: "127.0.0.1",
    port,
    joinedAt: "",
  });
  const timer = setInterval(() => w.pass(), 20);
  cleanups.push(async () => {
    clearInterval(timer);
    await w.close();
  });
  const until = async (ok: () => boolean) => {
    const end = Date.now() + 8000;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`waited too long: ${ok}`);
      await Bun.sleep(10);
    }
  };
  const key = "pc.Dock.P1";
  await until(() => master.copy.fields("task", key)?.title === "E");
  expect(
    await runDeltaCommand(["put", "task", key, "status=doing", "n=3"], r.o),
  ).toBe(0);
  await until(() => master.copy.fields("task", key)?.status === "doing");
  expect(await runDeltaCommand(["get", "task", key, "--json"], r.o)).toBe(0);
  expect(JSON.parse(r.out.at(-1) as string)).toMatchObject({
    title: "E",
    status: "doing",
    n: 3,
  });
  expect(await runDeltaCommand(["check"], r.o)).toBe(0);
  expect(r.out.at(-1)).toContain("the same as the master");
  expect(await runDeltaCommand(["status"], r.o)).toBe(0);
  expect(r.out.join("\n")).toContain(`connected to 127.0.0.1:${port}`);

  // Another machine wrote over the owner's answer while neither had seen the other's.
  const words = (at: number, id: string, desc: string, owner?: true) => ({
    type: "task.put",
    key,
    set: { desc },
    at,
    id,
    base: 0,
    ...(owner ? { owner } : {}),
  });
  const t = Date.now();
  master.take([words(t, "rog~a:1", "the owner's", true)], "rog~a");
  master.take([words(t + 1, "mac~b:1", "newer")], "mac~b");
  // Told to machines on their next check.
  await runDeltaCommand(["check"], r.o);
  await runDeltaCommand(["conflicts", "--json"], r.o);
  const open = JSON.parse(r.out.at(-1) as string);
  expect(open).toHaveLength(1);
  expect(open[0].text).toBe("the owner's");
  expect(await runDeltaCommand(["conflicts", "--use", open[0].id], r.o)).toBe(
    0,
  );
  await until(
    () =>
      master.copy.fields("task", key)?.desc === "the owner's" &&
      master.copy.fields("ownerinput", open[0].key)?.status === "sent",
  );
  // Dealt with, and still kept.
  expect(master.copy.fields("ownerinput", open[0].key)?.text).toBe(
    "the owner's",
  );
}, 20_000);

test("two feeds asking at once start one read", async () => {
  let reads = 0;
  let now = 0;
  const f = shared(
    async () => ++reads,
    100,
    () => now,
  );
  expect(await Promise.all([f(), f()])).toEqual([1, 1]);
  now = 100;
  expect(await f()).toBe(2);
});
