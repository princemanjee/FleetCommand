// A Mac worker's agy runs in the owner's desktop session, where his Keychain sign-in is readable (task P10.SS1.SH1.T229).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  hopPlist,
  OWNER_SESSION_PREFIX,
  type OwnerSessionDeps,
  readJob,
  runOwnerSession,
} from "../src/owner-session.ts";

const PRINT_RUNNING = [
  "gui/501/x = {",
  "\tactive count = 1",
  "\tstate = running",
  "\truns = 1",
  "\tpid = 900",
  "\tlast exit code = (never exited)",
  "\tendpoints = {",
  "\t\tstate = active",
  "\t}",
  "}",
].join("\n");
const printDone = (code: number) =>
  PRINT_RUNNING.replace("state = running", "state = not running")
    .replace("\tpid = 900\n", "")
    .replace("(never exited)", String(code));

interface World extends OwnerSessionDeps {
  ran: string[][];
  written: Map<string, string>;
  errs: string[];
  handlers: Map<string, () => void>;
  direct: string[][];
}

function world(o: {
  keychainHere?: boolean;
  bootstrap?: number;
  prints?: string[];
  list?: string;
  tty?: string | null;
  alive?: (pid: number) => boolean;
  env?: Record<string, string>;
}): World {
  const ran: string[][] = [];
  const written = new Map<string, string>();
  const errs: string[] = [];
  const handlers = new Map<string, () => void>();
  const direct: string[][] = [];
  const prints = [...(o.prints ?? [printDone(0)])];
  return {
    platform: "darwin",
    uid: 501,
    home: "/Users/owner",
    pid: 4242,
    cwd: "/berth",
    env: o.env ?? {
      PATH: "/usr/bin:/Users/owner/.local/bin",
      TERM: "xterm-256color",
    },
    tempDir: "/tmp/fc",
    run: (argv) => {
      ran.push(argv);
      if (argv[0] === "security")
        return { status: o.keychainHere === true ? 0 : 36, out: "" };
      if (argv[1] === "bootstrap") return { status: o.bootstrap ?? 0, out: "" };
      if (argv[1] === "list") return { status: 0, out: o.list ?? "" };
      if (argv[1] === "print") {
        const p = prints.length > 1 ? prints.shift() : prints[0];
        return p === undefined
          ? { status: 113, out: "" }
          : { status: 0, out: p };
      }
      return { status: 0, out: "" };
    },
    tty: () => (o.tty === undefined ? "/dev/ttys042" : o.tty),
    which: (p) => (p.startsWith("/") ? p : `/Users/owner/.local/bin/${p}`),
    alive: o.alive ?? (() => false),
    writeFile: (p, t) => {
      written.set(p, t);
    },
    removeFile: (p) => {
      written.delete(p);
    },
    sleep: async () => {},
    onSignal: (sig, fn) => {
      handlers.set(sig, fn);
    },
    spawnDirect: async (argv) => {
      direct.push(argv);
      return 0;
    },
    err: (l) => {
      errs.push(l);
    },
    ran,
    written,
    errs,
    handlers,
    direct,
  };
}

describe("the job's description", () => {
  test("runs the program on the worker's terminal, in its folder, with its environment, escaped", () => {
    const xml = hopPlist({
      label: "local.fleetcommand.owner-session.1",
      argv: ["/bin/agy", "-i", 'brief with <tags> & "quotes"'],
      cwd: "/berth",
      env: { PATH: "/bin", TERM: "xterm-256color" },
      tty: "/dev/ttys042",
    });
    expect(xml).toContain(
      "<string>local.fleetcommand.owner-session.1</string>",
    );
    expect(xml).toContain("brief with &lt;tags&gt; &amp; &quot;quotes&quot;");
    expect(xml).toContain(
      "<key>StandardInPath</key><string>/dev/ttys042</string>",
    );
    expect(xml).toContain(
      "<key>StandardOutPath</key><string>/dev/ttys042</string>",
    );
    expect(xml).toContain(
      "<key>StandardErrorPath</key><string>/dev/ttys042</string>",
    );
    expect(xml).toContain("<key>WorkingDirectory</key><string>/berth</string>");
    expect(xml).toContain("<key>TERM</key><string>xterm-256color</string>");
    // Run once: never started again by launchd.
    expect(xml).not.toContain("KeepAlive");
  });

  test("reads launchd's state and exit code from the top level only", () => {
    expect(readJob(PRINT_RUNNING)).toEqual({ running: true, runs: 1 });
    expect(readJob(printDone(3))).toEqual({
      running: false,
      runs: 1,
      exitCode: 3,
    });
  });
});

describe("runOwnerSession", () => {
  test("where this session reads the Keychain, the program runs here as it is", async () => {
    const w = world({ keychainHere: true });
    expect(await runOwnerSession(["agy", "-i", "go"], w)).toBe(0);
    expect(w.direct).toEqual([["/Users/owner/.local/bin/agy", "-i", "go"]]);
    expect(w.ran.some((a) => a[1] === "bootstrap")).toBe(false);
  });

  test("off the Mac, the program runs here as it is", async () => {
    const w = { ...world({}), platform: "win32" as const };
    expect(await runOwnerSession(["agy"], w)).toBe(0);
    expect(w.direct).toEqual([["/Users/owner/.local/bin/agy"]]);
  });

  test("a program that is not installed: 127, nothing started", async () => {
    const w = world({});
    w.which = () => null;
    expect(await runOwnerSession(["agy"], w)).toBe(127);
    expect(w.direct).toEqual([]);
    expect(w.ran.some((a) => a[1] === "bootstrap")).toBe(false);
  });

  test("error 36 here: started in the owner's GUI domain on this terminal, its exit code passed back, the job removed", async () => {
    const w = world({ prints: [PRINT_RUNNING, PRINT_RUNNING, printDone(5)] });
    const code = await runOwnerSession(["agy", "-i", "the brief"], w);
    expect(code).toBe(5);
    const label = `${OWNER_SESSION_PREFIX}4242`;
    const boot = w.ran.find((a) => a[1] === "bootstrap") ?? [];
    expect(boot.slice(0, 3)).toEqual(["launchctl", "bootstrap", "gui/501"]);
    const plist = [...w.ran]
      .filter((a) => a[1] === "bootstrap")
      .map((a) => a[3] as string)[0] as string;
    expect(plist).toBe(join("/tmp/fc", `${label}.plist`));
    expect(w.ran).toContainEqual(["launchctl", "bootout", `gui/501/${label}`]);
    // The description was written, then removed.
    expect(w.written.size).toBe(0);
    expect(w.direct).toEqual([]);
  });

  test("the program is named by its full path, found on this PATH", async () => {
    let xml = "";
    const w = world({});
    const write = w.writeFile;
    w.writeFile = (p, t) => {
      xml = t;
      write(p, t);
    };
    await runOwnerSession(["agy", "-i", "x"], w);
    expect(xml).toContain("<string>/Users/owner/.local/bin/agy</string>");
  });

  test("nobody at the desktop: fails at once with the reason, starts nothing else and opens nothing", async () => {
    const w = world({ bootstrap: 5 });
    const code = await runOwnerSession(["agy"], w);
    expect(code).toBe(1);
    expect(w.errs.join("\n")).toMatch(/desktop session/);
    expect(w.ran.filter((a) => a[1] === "print")).toEqual([]);
  });

  test("no terminal: refused", async () => {
    const w = world({ tty: null });
    expect(await runOwnerSession(["agy"], w)).toBe(1);
    expect(w.ran.some((a) => a[1] === "bootstrap")).toBe(false);
  });

  test("a resize and an interrupt go to the program; a hang-up ends its job", async () => {
    const w = world({ prints: [PRINT_RUNNING] });
    // The job never ends by itself: the hang-up must end the wait.
    let polls = 0;
    w.sleep = async () => {
      polls++;
      if (polls === 2) {
        w.handlers.get("SIGWINCH")?.();
        w.handlers.get("SIGINT")?.();
      }
      if (polls === 3) w.handlers.get("SIGHUP")?.();
    };
    const code = await runOwnerSession(["agy"], w);
    const label = `gui/501/${OWNER_SESSION_PREFIX}4242`;
    expect(w.ran).toContainEqual(["launchctl", "kill", "SIGWINCH", label]);
    expect(w.ran).toContainEqual(["launchctl", "kill", "SIGINT", label]);
    expect(w.ran).toContainEqual(["launchctl", "bootout", label]);
    expect(code).toBe(129);
  });

  test("a job left by a hop that died is removed; a live one is left alone", async () => {
    const w = world({
      list: [
        "PID\tStatus\tLabel",
        `-\t0\t${OWNER_SESSION_PREFIX}111`,
        `77\t0\t${OWNER_SESSION_PREFIX}222`,
        "-\t0\tcom.other.job",
      ].join("\n"),
      alive: (pid) => pid === 222,
    });
    await runOwnerSession(["agy"], w);
    expect(w.ran).toContainEqual([
      "launchctl",
      "bootout",
      `gui/501/${OWNER_SESSION_PREFIX}111`,
    ]);
    expect(w.ran).not.toContainEqual([
      "launchctl",
      "bootout",
      `gui/501/${OWNER_SESSION_PREFIX}222`,
    ]);
  });

  test("the job's environment drops the hop's own session markers", async () => {
    let xml = "";
    const w = world({
      env: {
        PATH: "/bin",
        SECURITYSESSIONID: "186a5",
        XPC_SERVICE_NAME: "0",
        KEEP: "yes",
      },
    });
    w.writeFile = (_p, t) => {
      xml = t;
    };
    await runOwnerSession(["agy"], w);
    expect(xml).toContain("<key>KEEP</key>");
    expect(xml).not.toContain("SECURITYSESSIONID");
    expect(xml).not.toContain("XPC_SERVICE_NAME");
  });
});
