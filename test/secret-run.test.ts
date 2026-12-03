import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretKey } from "../spikes/secret-store/secret-store.ts";
import { main } from "../src/cli.ts";
import {
  askpassEnv,
  childInvocation,
  createAskpass,
  defaultEnvName,
  runApiWithSecret,
  runGitWithSecret,
  runWithSecrets,
} from "../src/secret-run.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-srun-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
process.env.FLEET_HOME = join(base, "fleet-home");

class FakeBackend implements SecretBackend {
  values = new Map<string, string>();
  async set(key: SecretKey, value: string) {
    this.values.set(key.name, value);
  }
  async get(key: SecretKey) {
    return this.values.get(key.name) ?? null;
  }
  async remove(key: SecretKey) {
    return this.values.delete(key.name);
  }
}

const TOKEN = `tok${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
const backend = new FakeBackend();
await storeSecret("scratch-token", TOKEN, { backend });

function capture() {
  const r = { out: "", err: "", lines: [] as string[] };
  return {
    r,
    o: {
      out: (l: string) => {
        r.out += `${l}\n`;
      },
      err: (l: string) => {
        r.err += `${l}\n`;
      },
      writeOut: (c: string) => {
        r.out += c;
      },
      writeErr: (c: string) => {
        r.err += c;
      },
      backend,
    },
  };
}

describe("fleetctl run", () => {
  test("hands the value over in the environment and masks it in output", async () => {
    const { r, o } = capture();
    const code = await runWithSecrets(
      [
        "--secret",
        "scratch-token=MY_TOKEN",
        "--",
        process.execPath,
        "-e",
        "console.log(process.env.MY_TOKEN === process.argv[1] ? 'same' : 'different'); console.log(process.env.MY_TOKEN)",
        TOKEN.slice(0, 0) + "x",
      ],
      o,
    );
    expect(code).toBe(0);
    expect(r.out).toContain("different");
    expect(r.out).not.toContain(TOKEN);
    expect(r.out).toContain("***");
  });

  test("uses a default variable name and passes the exit code on", async () => {
    expect(defaultEnvName("scratch-token")).toBe("FLEET_SECRET_SCRATCH_TOKEN");
    const { o } = capture();
    const code = await runWithSecrets(
      [
        "--secret",
        "scratch-token",
        process.execPath,
        "-e",
        "process.exit(process.env.FLEET_SECRET_SCRATCH_TOKEN ? 7 : 0)",
      ],
      o,
    );
    expect(code).toBe(7);
  });

  test("refuses an unknown secret and a missing program", async () => {
    const a = capture();
    expect(await runWithSecrets(["--secret", "nope", "--", "x"], a.o)).toBe(1);
    expect(a.r.err).toContain("no secret nope");
    const b = capture();
    expect(await runWithSecrets(["--secret", "scratch-token"], b.o)).toBe(1);
    expect(b.r.err).toContain("Usage");
    expect(b.r.err).not.toContain(TOKEN);
  });
});

describe("fleetctl api", () => {
  test("sends the value as a bearer header against a local server", async () => {
    let seen = "";
    const server: Server = createServer((req, res) => {
      seen = String(req.headers.authorization);
      res.end(`echo ${seen}`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const { r, o } = capture();
      const code = await runApiWithSecret(
        [`http://127.0.0.1:${port}/x`, "--secret", "scratch-token"],
        o,
      );
      expect(code).toBe(0);
      expect(seen).toBe(`Bearer ${TOKEN}`);
      expect(r.out).not.toContain(TOKEN);
      expect(r.out).toContain("***");
    } finally {
      server.close();
    }
  });
});

describe("askpass helper", () => {
  test("holds no secret and prints what the environment holds", () => {
    const h = createAskpass();
    try {
      expect(readFileSync(h.path, "utf8")).not.toContain(TOKEN);
      const env = askpassEnv(h.path, TOKEN, "bot");
      expect(JSON.stringify(Object.keys(env))).toContain("GIT_ASKPASS");
      if (process.platform !== "win32") {
        const run = (prompt: string) =>
          execFileSync(h.path, [prompt], {
            env: { ...process.env, ...env },
            encoding: "utf8",
          }).trim();
        expect(run("Username for 'http://x': ")).toBe("bot");
        expect(run("Password for 'http://bot@x': ")).toBe(TOKEN);
      }
    } finally {
      h.cleanup();
    }
    expect(existsSync(h.path)).toBe(false);
  });
});

/** Serve a bare repository over smart HTTP, with basic auth on the token. */
function gitServer(root: string, delayMs: number): Promise<Server> {
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? "";
    const given = Buffer.from(auth.replace(/^Basic /, ""), "base64").toString();
    if (given.split(":")[1] !== TOKEN) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="scratch"' });
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://x");
    const cgi = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        REQUEST_METHOD: req.method ?? "GET",
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        CONTENT_LENGTH: req.headers["content-length"] ?? "",
        REMOTE_USER: "bot",
        REMOTE_ADDR: "127.0.0.1",
      },
    });
    req.pipe(cgi.stdin);
    const chunks: Buffer[] = [];
    cgi.stdout.on("data", (c: Buffer) => chunks.push(c));
    cgi.on("close", () => {
      const all = Buffer.concat(chunks);
      const sep = all.indexOf("\r\n\r\n");
      const head = all.subarray(0, sep).toString().split("\r\n");
      let status = 200;
      const headers: Record<string, string> = {};
      for (const h of head) {
        const c = h.indexOf(":");
        if (h.toLowerCase().startsWith("status:"))
          status = Number.parseInt(h.slice(7).trim(), 10);
        else headers[h.slice(0, c)] = h.slice(c + 1).trim();
      }
      setTimeout(() => {
        res.writeHead(status, headers);
        res.end(all.subarray(sep + 4));
      }, delayMs);
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

function processList(): string {
  if (process.platform === "win32")
    return spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }",
      ],
      { encoding: "utf8" },
    ).stdout;
  if (process.platform === "linux") {
    // Read /proc, as `ps` does: some images (Fedora, Rocky) have no `ps`.
    const lines: string[] = [];
    for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n)))
      try {
        lines.push(
          readFileSync(`/proc/${pid}/cmdline`, "utf8")
            .split("\0")
            .join(" ")
            .trim(),
        );
      } catch {
        // the process ended while the list was read
      }
    return `${lines.join("\n")}\n`;
  }
  return spawnSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" })
    .stdout;
}

describe("fleetctl git", () => {
  test("clones a private scratch repository and the token never shows in the process list", async () => {
    const git = (cwd: string, ...a: string[]) =>
      execFileSync("git", a, { cwd, encoding: "utf8" });
    const work = join(base, "work");
    mkdirSync(work);
    git(work, "init", "-q", "-b", "main");
    git(work, "config", "user.email", "t@example.com");
    git(work, "config", "user.name", "t");
    git(work, "config", "core.autocrlf", "false");
    writeFileSync(join(work, "a.txt"), "private\n");
    git(work, "add", "a.txt");
    git(work, "commit", "-q", "-m", "one");
    const served = join(base, "served");
    mkdirSync(served);
    git(base, "clone", "-q", "--bare", work, join(served, "private.git"));

    const server = await gitServer(served, 700);
    const port = (server.address() as { port: number }).port;
    try {
      const dest = join(base, "clone");
      const { r, o } = capture();
      const done = runGitWithSecret(
        [
          "--secret",
          "scratch-token",
          "--",
          // Windows git would otherwise check the file out with CRLF.
          "-c",
          "core.autocrlf=false",
          "clone",
          `http://127.0.0.1:${port}/private.git`,
          dest,
        ],
        o,
      );
      let listing = "";
      let finished = false;
      void done.then(() => {
        finished = true;
      });
      while (!finished) {
        listing += processList();
        await new Promise((res) => setTimeout(res, 100));
      }
      expect(await done).toBe(0);
      expect(readFileSync(join(dest, "a.txt"), "utf8")).toBe("private\n");
      expect(listing).toContain("private.git");
      expect(listing).not.toContain(TOKEN);
      expect(r.out + r.err).not.toContain(TOKEN);
      expect(readdirSync(join(dest, ".git")).length).toBeGreaterThan(0);
      expect(readFileSync(join(dest, ".git", "config"), "utf8")).not.toContain(
        TOKEN,
      );
    } finally {
      server.close();
    }
  }, 60000);

  test("the command is wired into the command line", async () => {
    const lines: string[] = [];
    const code = await main(
      ["git"],
      (l) => lines.push(l),
      (l) => lines.push(l),
    );
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("fleetctl git");
  });
});

describe("secret output masking and program start (B9, B10)", () => {
  test("a value printed in two pieces is masked", async () => {
    const { r, o } = capture();
    const code = await runWithSecrets(
      [
        "--secret",
        "scratch-token=MY_TOKEN",
        "--",
        process.execPath,
        "-e",
        `process.stdout.write(${JSON.stringify(TOKEN.slice(0, 5))});setTimeout(()=>process.stdout.write(${JSON.stringify(TOKEN.slice(5))}+"\\nx"+process.env.MY_TOKEN+"\\n"),300)`,
      ],
      o,
    );
    expect(code).toBe(0);
    expect(r.out).not.toContain(TOKEN);
    expect(r.out).toBe("***\nx***\n");
  });

  test("held text that is not a value is still written at the end", async () => {
    const { r, o } = capture();
    await runWithSecrets(
      [
        "--secret",
        "scratch-token=MY_TOKEN",
        "--",
        process.execPath,
        "-e",
        `process.stderr.write(${JSON.stringify(TOKEN.slice(0, 4))})`,
      ],
      o,
    );
    expect(r.err).toBe(TOKEN.slice(0, 4));
  });

  test("a .cmd target is started through cmd.exe on Windows", () => {
    const inv = childInvocation("C:\\t\\shim.cmd", ["a b"], "win32", {});
    expect(inv.command.toLowerCase()).toContain("cmd");
    expect(inv.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(inv.windowsVerbatimArguments).toBe(true);
  });

  test("a failure to start is reported, not thrown", async () => {
    const { r, o } = capture();
    const code = await runWithSecrets(
      ["--secret", "scratch-token", "--", "bad\0name"],
      o,
    );
    expect(code).toBe(127);
    expect(r.err).toContain("bad");
  });
});
