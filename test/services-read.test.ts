// A service's definition read from its containers, services that are programs on any system, and containers that join a
// fleet (task P27.SS1.SH2.T3). Docker's answers are made up, and so are the programs: none is started or stopped.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  containerProblem,
  type Runner,
  type ServiceDef,
} from "../src/mac-services.ts";
import { createArgs } from "../src/services-boxes.ts";
import { addressOf, type Facts, whyNot } from "../src/services-facts.ts";
import { joinFleet, leaveFleet, machinesOf } from "../src/services-join.ts";
import {
  programHere,
  startService,
  stopService,
} from "../src/services-program.ts";
import {
  holdsSecret,
  isSecret,
  ownPath,
  readServicesHere,
} from "../src/services-read.ts";

const RANDOM = "a1B2c3D4e5".repeat(3);

describe("which settings are secrets", () => {
  it("by the name, by the look of the value, and when in doubt", () => {
    for (const [k, v] of [
      ["DB_PASSWORD", "x"],
      ["API_KEY", "x"],
      ["JWT_EXP", "3600"],
      ["DATABASE", `postgres://u:${"p".repeat(4)}@db/x`],
      ["ODD", RANDOM],
      ["CERT", "two\nlines"],
    ] as const)
      expect([k, isSecret(k, v)]).toEqual([k, true]);
    for (const [k, v] of [
      ["MODE", "quiet"],
      ["SITE", "https://example.com/a/b?x=1"],
      ["PORT", "5432"],
      ["PASSWORD", ""],
      ["LIST", "one,two,three-and-four"],
    ] as const)
      expect([k, isSecret(k, v)]).toEqual([k, false]);
  });
  it("a command that takes its password from a setting holds none", () => {
    expect(
      holdsSecret('eval "echo $(cat ~/a.yml)" && run --token $TOKEN'),
    ).toBe(false);
    expect(holdsSecret("pg_isready -U postgres -h localhost")).toBe(false);
    expect(holdsSecret(`run --token ${"t".repeat(5)}`)).toBe(true);
  });
});

/** One container as `docker inspect` gives it. */
const seen = (name: string, o: { [k: string]: object } = {}) => ({
  Name: `/${name}`,
  Image: "sha256:1",
  State: { Status: "running", ExitCode: 0 },
  Config: { Image: "a:1", ...o.Config },
  HostConfig: { RestartPolicy: { Name: "always" }, ...o.HostConfig },
  Mounts: o.Mounts ?? [],
  NetworkSettings: o.NetworkSettings ?? {},
});
const read = async (boxes: object[], from: ServiceDef["read_from"] = {}) => {
  const kept: string[] = [];
  const [r] = await readServicesHere(
    { services: [{ name: "x", from }], store: false },
    {
      docker: async (a) => ({
        code: 0,
        err: "",
        out:
          a[0] === "ps"
            ? "1 2"
            : JSON.stringify(
                a[0] === "image"
                  ? [{ Id: "1", Config: { Entrypoint: ["go"], Cmd: ["a"] } }]
                  : boxes,
              ),
      }),
      keep: async (n) => {
        kept.push(n);
      },
      isFile: (p) => p.endsWith(".pem"),
    },
  );
  expect(kept).toEqual([]); // `store` was not asked for
  return r;
};

describe("a definition read from a container", () => {
  it("has what differs from the image, and Docker makes the same again from it", async () => {
    const r = await read(
      [
        seen("one", {
          Config: {
            Image: "a:1",
            Entrypoint: ["sh", "-c", "work"],
            Cmd: null,
            User: "root",
            WorkingDir: "/work",
            StopTimeout: 0,
            Hostname: "one-host",
            Env: ["HUB=http://host.docker.internal:9/x"],
            Healthcheck: { Test: ["CMD", "ask", "it's"], Interval: 5e9 },
          } as object,
          HostConfig: {
            RestartPolicy: { Name: "always" },
            PortBindings: {
              "80/tcp": [{ HostIp: "127.0.0.1", HostPort: "8080" }],
              "53/udp": [{ HostIp: "0.0.0.0", HostPort: "53" }],
            },
            Memory: 64 * 1024 ** 2,
            ShmSize: 2 * 1024 ** 3,
            CapAdd: ["NET_RAW"],
            NanoCpus: 1.5e9,
          },
          Mounts: [
            {
              Type: "bind",
              Source: "/host_mnt/srv/ca.pem",
              Destination: "/etc/ca.pem",
              RW: false,
            },
          ],
        }),
      ],
      { containers: ["one"] },
    );
    const [c] = r?.containers ?? [];
    if (!c) throw new Error("no container was read");
    expect(c).toMatchObject({
      name: "one",
      ports: ["127.0.0.1:8080:80", "53:53/udp"],
      volumes: [
        {
          name: "/srv/ca.pem",
          path: "/etc/ca.pem",
          place: "fleet",
          read_only: true,
          file: true,
        },
      ],
      memory_mb: 64,
      shm_mb: 2048,
      extra_hosts: ["host.docker.internal:host-gateway"],
    });
    expect(
      containerProblem({ name: "x", what: "", probe: {}, containers: [c] }),
    ).toBeUndefined();
    const args = createArgs("x", c, {
      names: { "/srv/ca.pem": "C:\\fh\\ca.pem" },
    });
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after("--volume")).toBe("C:\\fh\\ca.pem:/etc/ca.pem:ro");
    expect(after("--health-cmd")).toBe("'ask' 'it'\\''s'");
    expect(after("--health-interval")).toBe("5000ms");
    expect(after("--entrypoint")).toBe("sh");
    expect(["--workdir", "--stop-timeout", "--cpus"].map(after)).toEqual([
      "/work",
      "0",
      "1.5",
    ]);
    expect(args.slice(args.indexOf("a:1"))).toEqual(["a:1", "-c", "work"]);
  });

  it("what a definition cannot say is named, never left out in silence", async () => {
    for (const [o, says] of [
      [{ Sysctls: { "net.x": "1" } }, "kernel settings"],
      [{ ReadonlyRootfs: true }, "a read-only file system"],
      [{ Tmpfs: { "/x": "" } }, "a folder in memory"],
      [{ Devices: [{}] }, "a device of its machine"],
    ] as const) {
      const r = await read([seen("one", { HostConfig: o })], {
        containers: ["one"],
      });
      expect(r?.problem).toContain(says);
      expect(r?.problem).toContain("start it by hand on the other machine");
    }
  });

  it("an image without a name gets one from its number", async () => {
    const image = `sha256:${"0f".repeat(32)}`;
    const box = { ...seen("One", { Config: { Image: image } }), Image: image };
    const r = await read([box], { containers: ["One"] });
    expect(r?.unnamed).toEqual({
      "fleetcommand/from-one:0f0f0f0f0f0f": image,
    });
  });

  it("Docker Desktop's own way to a folder is taken back to the machine's", () => {
    expect(ownPath("/host_mnt/srv/x")).toBe("/srv/x");
    expect(ownPath("/run/desktop/mnt/host/c/fh/x")).toBe("C:\\fh\\x");
    expect(ownPath("/srv/x")).toBe("/srv/x");
  });

  it("an error of Docker is told without a word of what it printed", async () => {
    const all = readServicesHere(
      { services: [{ name: "x", from: {} }], store: false },
      {
        docker: async () => ({ code: 1, out: RANDOM, err: RANDOM }),
        keep: async () => {},
      },
    );
    await expect(all).rejects.toThrow("start Docker there and try again");
    await expect(all).rejects.not.toThrow(RANDOM);
  });
});

const lobby: ServiceDef = {
  name: "lobby",
  what: "a program",
  probe: { http: "http://127.0.0.1:8060/health", codes: [200] },
  start: ["/bin/sh", "~/lobby/start.sh"],
  requires: [
    { path: "~/lobby/start.sh", todo: "copy the folder ~/lobby there" },
    { program: "python3", todo: "install Python 3 there" },
    { env: "LOBBY_CERT", todo: "set LOBBY_CERT there" },
  ],
};
const facts = (o: Partial<Facts> = {}): Facts => ({
  host: "pc",
  sector: "windows",
  os: "Windows",
  free_memory_mb: 8000,
  free_disk_mb: 50_000,
  docker: { installed: false, running: false },
  containers: [],
  programs: { "/bin/sh": true, python3: true },
  ports: {},
  secrets: {},
  paths: { "~/lobby/start.sh": true },
  env: { LOBBY_CERT: true },
  ...o,
});

describe("a program on Windows", () => {
  it("can run there when all it needs is there, else the page says what to do", () => {
    expect(whyNot(lobby, "pc", facts())).toBeUndefined();
    expect(whyNot(lobby, "pc", facts({ paths: {}, env: {} }))).toBe(
      "~/lobby/start.sh, LOBBY_CERT are not there; copy the folder ~/lobby there; set LOBBY_CERT there",
    );
    expect(
      whyNot(lobby, "pc", facts({ programs: { python3: true } })),
    ).toContain("install Git for Windows there");
  });

  it("a name is found on the PATH only, and a path that is not there is no program", () => {
    expect(programHere("no-such-program-x")).toBeUndefined();
    expect(programHere("~/no/such/file")).toBeUndefined();
    expect(programHere(process.execPath)).toBe(process.execPath);
  });

  /** A machine whose lobby answers while `up`. */
  const machine = (up: boolean, netstat = "") => {
    const m = { up, calls: [] as string[] };
    const run: Runner = (a) => {
      m.calls.push(a.join(" "));
      if (a[0] === "curl") return { code: 0, stdout: m.up ? "200" : "000" };
      if (a[0] === "netstat") return { code: 0, stdout: netstat };
      if (a[0] === "lsof") return { code: 0, stdout: "77\n" };
      if (a[0] === "taskkill" || a[0] === "kill") m.up = false;
      if (a[0] === "launchctl") return { code: 113, stdout: "" };
      return { code: 0, stdout: "" };
    };
    return { m, run };
  };

  it("is started on its own, with its output in the fleet home", () => {
    const home = mkdtempSync(join(tmpdir(), "svc-prog-"));
    const { run } = machine(false);
    const got: [string[], string][] = [];
    const said = startService(
      { ...lobby, start: [process.execPath, "x"] },
      home,
      {
        run,
        platform: "win32",
        detach: (argv, log) => {
          got.push([argv, log]);
          return 5;
        },
      },
    );
    expect(said).toContain("started it (exit 0)");
    expect(got).toEqual([
      [[process.execPath, "x"], join(home, "services", "logs", "lobby.log")],
    ]);
  });

  it("stops the program that listens on its port, and no other", () => {
    const { m, run } = machine(
      true,
      [
        "  Proto  Local Address   Foreign Address  State      PID",
        "  TCP    0.0.0.0:8060    0.0.0.0:0        ABHÖREN    41",
        "  TCP    127.0.0.1:80601 0.0.0.0:0        LISTENING  42",
        "  TCP    10.1.1.1:5000   10.1.1.2:8060    ESTABLISHED 43",
      ].join("\r\n"),
    );
    const ended: number[] = [];
    expect(
      stopService(lobby, {
        run,
        platform: "win32",
        end: (pid) => {
          ended.push(pid);
          m.up = false;
        },
      }),
    ).toBe("stopped");
    // Task P30.SS2.SH1.T13: the program and its tree are ended by processTreeEnd, never by `taskkill /T`.
    expect(ended).toEqual([41]);
    expect(m.calls.filter((c) => c.startsWith("taskkill"))).toEqual([]);
  });

  it("on a Mac its launch agent is taken out first, by its own name when it has one", () => {
    const { m, run } = machine(true);
    stopService(
      { ...lobby, agent: "local.lobby" },
      {
        run,
        platform: "darwin",
        uid: 5,
      },
    );
    expect(m.calls[0]).toBe("launchctl bootout gui/5/local.lobby");
    expect(m.calls).toContain("kill 77");
  });

  it("says so when it goes on answering and nobody is seen on its port", () => {
    const { run } = machine(true);
    expect(() => stopService(lobby, { run, platform: "win32" })).toThrow(
      "stop it by hand",
    );
  });
});

describe("this machine's address for the others", () => {
  const at = (address: string, internal = false) => [
    { address, family: "IPv4", internal } as never,
  ];
  it("is the private network's, never Docker's own", () => {
    expect(
      addressOf({
        lo: at("127.0.0.1", true),
        docker0: at("172.17.0.1"),
        en0: at("192.168.0.9"),
        utun4: at("100.64.0.7"),
      }),
    ).toBe("100.64.0.7");
    expect(addressOf({ en0: at("192.168.0.9") })).toBe("192.168.0.9");
    expect(addressOf({ en0: at("203.0.113.9") })).toBeUndefined();
  });
});

describe("containers that join a machine's fleet", () => {
  const boxes = [
    { name: "lin-a", image: "a", ports: ["2221:22"] },
    { name: "page", image: "b", ports: ["8095:8080"] },
  ];
  const make = () => {
    const have = new Set(["lin-a"]);
    const calls: string[] = [];
    const run: Runner = (a) => {
      calls.push(a.join(" "));
      if (a[0] === "ssh-keyscan")
        return {
          code: 0,
          stdout: `# comment\n[127.0.0.1]:2221 ssh-ed25519 ${"A".repeat(20)}\n`,
        };
      if (a[2] === "ls")
        return {
          code: 0,
          stdout: JSON.stringify({
            machines: [...have].map((name) => ({ name })),
          }),
        };
      if (a[2] === "rm") have.delete(a[3] as string);
      if (a[2] === "add") have.add(a[5] as string);
      return { code: 0, stdout: "" };
    };
    return { have, calls, run };
  };

  it("only those with a way to their port 22, with their key, in place of an older one of that name", async () => {
    const { have, calls, run } = make();
    const home = mkdtempSync(join(tmpdir(), "svc-join-"));
    const machines = machinesOf(boxes);
    expect(machines).toEqual([{ name: "lin-a", port: 2221 }]);
    await joinFleet({ user: "fleet", machines }, { run, home });
    expect(calls).toContain("hc machine rm lin-a --json");
    expect(calls.at(-1)).toBe(
      "hc machine add fleet@127.0.0.1:2221 --name lin-a --json",
    );
    expect(readFileSync(join(home, ".ssh", "known_hosts"), "utf8")).toBe(
      `[127.0.0.1]:2221 ssh-ed25519 ${"A".repeat(20)}\n`,
    );
    expect(leaveFleet(["lin-a", "never-there"], { run })).toEqual(["lin-a"]);
    expect(have.size).toBe(0);
  });

  it("one that never answers on its port is an error, and nothing is added", async () => {
    const home = mkdtempSync(join(tmpdir(), "svc-join-"));
    const { calls, run } = make();
    const quiet: Runner = (a, t) =>
      a[0] === "ssh-keyscan" ? { code: 1, stdout: "" } : run(a, t);
    await expect(
      joinFleet(
        { user: "fleet", machines: [{ name: "lin-a", port: 2221 }] },
        { run: quiet, home, tries: 2, sleep: async () => {} },
      ),
    ).rejects.toThrow("does not answer on its SSH port 2221");
    expect(calls.join("\n")).not.toContain("machine add");
    expect(existsSync(join(home, ".ssh"))).toBe(false);
  });
});
