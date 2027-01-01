// Task P30.SS1.SH1.T82: what is saved about a stuck agent holds no secret, and normal sentences stay whole. Every
// secret here is made up and built from parts.
// The same command everywhere: bun test --timeout 120000 test/stuck-secrets.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ownerOnly,
  savedWords,
  saveWork,
  withoutSecrets,
} from "../src/stuck.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-stuck-secrets-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const REMOVED = "[secret removed]";
/** A made-up password: no part of it may be left. */
const PW = `${"hunt"}${"er2"}`;
const b64 = (s: string) => Buffer.from(s).toString("base64");
const b64url = (s: string) => Buffer.from(s).toString("base64url");
const JWT = [
  b64url('{"alg":"HS256","typ":"JWT"}'),
  b64url('{"sub":"made-up","n":12345}'),
  b64url("made up signature of nobody 42"),
].join(".");
const BLOB = b64("made up bytes, 0123456789, of no key at all");

/** Each form with the texts that must be gone. */
const FORMS: Array<[name: string, text: string, gone?: string[]]> = [
  [
    "cookie header",
    `curl -H 'Cookie: sid=${PW}; theme=${PW}x' https://x.example`,
  ],
  ["cookie header on a screen", `> cookie: sid=${PW}; b=${PW}`],
  ["set-cookie", `< Set-Cookie: sid=${PW}; Path=/; HttpOnly`],
  ["curl -b", `curl -b 'sid=${PW}' https://x.example`],
  ["curl --cookie", `curl --cookie sid=${PW} https://x.example`],
  ["JWT", `got ${JWT} back`, JWT.split(".")],
  ["JWT cut by the screen", `got ${JWT.slice(0, 60)}`, [JWT.slice(0, 20)]],
  ["JSON password", `{"user":"me","password":"${PW}"}`],
  ["JSON password with spaces", `  "password" : "${PW} ${PW}",`],
  [
    "JSON password in a shell string",
    `curl -d "{\\"password\\": \\"${PW}\\"}" x`,
  ],
  ["JSON number", `{"password": 90817263}`, ["90817263"]],
  ["JSON apiKey", `{"apiKey": "${PW}"}`],
  ["--pass", `deploy --pass ${PW}`],
  ["--pass=", `deploy --pass=${PW}`],
  ["--passphrase", `gpg --batch --passphrase ${PW} -d a.gpg`],
  ["--passphrase, quoted", `gpg --passphrase '${PW} ${PW}' -d a.gpg`],
  ["a quote that never closes", `gpg --passphrase "${PW} ${PW}`],
  ["an escaped quote", `sh -c "gpg --passphrase \\"${PW} ${PW}\\" -d a"`],
  ["curl --user", `curl --user a:${PW} https://x.example`],
  ["curl --user=", `curl --user=a:${PW} https://x.example`],
  ["curl --user, quoted", `curl --user "a:${PW} ${PW}" https://x.example`],
  ["curl -u, quoted", `curl -u 'a:${PW} ${PW}' https://x.example`],
  ["curl -u joined", `curl -sS -ua:${PW} https://x.example`],
  ["curl --proxy-user", `curl --proxy-user a:${PW} https://x.example`],
  ["redis-cli -a", `redis-cli -h db -a ${PW} ping`],
  ["mongosh -p", `mongosh -u root -p ${PW} --host db`],
  ["mongodump -p", `mongodump -u root -p '${PW}'`],
  ["7z -p", `7z x -p${PW} a.7z`],
  ["7zz -p", `7zz a -p"${PW} ${PW}" a.7z src`],
  ["openssl", `openssl enc -d -pass pass:${PW} -in a`],
  ["access_token", `GET https://x.example/a?b=1&access_token=${PW}&c=2`],
  ["access_token alone", `https://x.example/#access_token=${PW}`],
  ["--authkey", `tailscale up --authkey ${PW}`],
  ["STRIPEKEY=", `STRIPEKEY=${PW} run`],
  ["TOKENID=", `TOKENID=${PW} run`],
  ["a login of another kind", `Authorization: Custom ${PW}`],
  ["a login with short names", `docker login -u a --config x -p=${PW} r`],
  ["setx", `setx API_TOKEN ${PW}`],
  ["setx /M", `setx /M DB_PASSWORD "${PW} ${PW}"`],
  ["setx, /M last", `setx API_TOKEN ${PW} /M`],
  ["net use, after the user", `net use z: \\\\host\\share /user:me ${PW}`],
  ["net use, before the user", `net use z: \\\\host\\share ${PW} /user:me`],
  [
    "net use, a user with a space",
    `net use \\\\host\\share /user:"a b" "${PW} ${PW}" /persistent:no`,
  ],
  ["net use in cmd /c", `cmd /c "net use * \\\\host\\share /user:me ${PW}"`],
  ["net user", `net user somebody ${PW} /add`],
  ["SecureString", `ConvertTo-SecureString "${PW}" -AsPlainText -Force`],
  ["SecureString, bare", `(ConvertTo-SecureString ${PW} -AsPlainText)`],
  [
    "SecureString -String",
    `ConvertTo-SecureString -AsPlainText -Force -String '${PW} ${PW}'`,
  ],
  ["SecureString -String:", `ConvertTo-SecureString -String:"${PW}" -Force`],
  ["piped", `"${PW}" | ConvertTo-SecureString -AsPlainText`],
  [
    "piped, -Force",
    `"${PW} ${PW}" | ConvertTo-SecureString -AsPlainText -Force`,
  ],
  ["piped, single quotes", `'${PW}' | ConvertTo-SecureString -AsPlainText`],
  [
    "piped, after a prompt",
    `PS C:\\> $s = "${PW}"|ConvertTo-SecureString -Force`,
  ],
  [
    "piped, the pipe last",
    `("${PW}" |\n  ConvertTo-SecureString -AsPlainText)`,
  ],
  [
    "echo to docker",
    `echo ${PW} | docker login -u me --password-stdin r.example`,
  ],
  [
    "echo to docker, quoted",
    `echo -n "${PW} ${PW}" | docker login --password-stdin`,
  ],
  ["echo in cmd", `echo ${PW}| docker login -u me --password-stdin`],
  ["echo in sh -c", `sh -c "echo ${PW} | docker login --password-stdin"`],
  [
    "echo through tr",
    `echo ${PW} | tr -d '\\n' | podman login --password-stdin`,
  ],
  [
    "printf to helm",
    `printf '%s' '${PW}' | helm registry login --password-stdin`,
  ],
  ["Write-Output", `Write-Output "${PW}" | docker login --password-stdin`],
  ["echo to gh", `echo ${PW} | gh auth login --with-token`],
  ["echo to sudo", `echo ${PW} | sudo -S reboot`],
  // Task P30.SS2.SH5.T1: these two worked and nothing held them to it.
  ["echo to chpasswd", `echo "somebody:${PW}" | chpasswd`],
  ["printf to chpasswd", `printf '%s\\n' 'somebody:${PW}' | chpasswd`],
  ["echo to secret set", `echo ${PW} | gh secret set DEPLOY_TOKEN`],
  ["printf to secret set", `printf '%s' "${PW}" | fleetctl secret set deploy`],
  ["echo to gpg", `echo ${PW} | gpg --batch --passphrase-fd 0 -d a.gpg`],
  ["a here-string", `docker login --password-stdin <<< "${PW}"`],
  ["DB_PW=", `DB_PW=${PW} bun test`],
  ["PGPASSWORD=", `PGPASSWORD=${PW} psql`],
  ["client_secret:", `client_secret: ${PW}`],
  ["client_secret: among others", `client_id: a, client_secret: ${PW}, b: c`],
  ["password: on its own line", "  password: swordfish", ["swordfish"]],
  ["password =", `password = "${PW}"`],
  ["X-Api-Key", `curl -H "X-Api-Key: ${PW}" https://x.example`],
  ["basic login", `Authorization: Basic ${b64(`a:${PW}`)}`, [b64(`a:${PW}`)]],
  ["base64", `echo ${b64(`a:${PW}xy`)} | base64 -d`, [b64(`a:${PW}xy`)]],
  ["base64, long", `data ${BLOB} end`, [BLOB, BLOB.slice(0, 12)]],
  ["address", `psql postgres://me:${PW}@db/shop`],
  [
    "address, odd password",
    `psql postgres://me:${PW}/x@y@db/shop`,
    [PW, "x@y"],
  ],
];

describe("each form of a secret", () => {
  for (const [name, text, gone = [PW]] of FORMS)
    test(name, () => {
      const said = withoutSecrets(text);
      for (const g of gone) expect(said).not.toContain(g);
      expect(said).toContain(REMOVED);
      // Once removed it stays as it is: the saved screen is read and cleaned again.
      expect(withoutSecrets(said)).toBe(said);
    });

  test("what stands round a secret stays", () => {
    expect(withoutSecrets(`redis-cli -h db -a ${PW} ping`)).toBe(
      `redis-cli -h db -a ${REMOVED} ping`,
    );
    expect(withoutSecrets(`https://x.example/?access_token=${PW}&c=2`)).toBe(
      `https://x.example/?access_token=${REMOVED}&c=2`,
    );
    expect(withoutSecrets(`curl --user a:${PW} https://x.example`)).toBe(
      `curl --user a:${REMOVED} https://x.example`,
    );
    expect(withoutSecrets(`{"password":"${PW}","n":1}`)).toBe(
      `{"password":"${REMOVED}","n":1}`,
    );
  });
});

describe("a secret wrapped over two screen lines", () => {
  const LONG = `${"Zk"}${"swordfishswordfishswordfish"}${"9q"}`;
  /** A screen as a terminal of `cols` columns shows `text`: broken in the middle of a word. */
  const wrap = (text: string, cols: number, left = "", right = "") => {
    const w = cols - left.length - right.length;
    const out: string[] = [];
    for (let i = 0; i < text.length; i += w)
      out.push(`${left}${text.slice(i, i + w).padEnd(right ? w : 0)}${right}`);
    return out.join("\n");
  };
  const lines = (s: string) => s.split("\n").length;

  for (const [name, command] of [
    ["a flag", `deploy --to production --region somewhere --password ${LONG}`],
    ["a joined flag", `mysql -h database.example --user root -p${LONG} shop`],
    ["an assignment", `cd /srv/app/current && ./start now DB_PW=${LONG} run`],
    ["an address", `psql postgres://me-and-somebody-else:${LONG}@db/shop`],
    ["a JWT", `echo the answer of the server was this: ${JWT} and more`],
  ] as const)
    for (const [box, left, right] of [
      ["plain", "", ""],
      ["indented", "  ", ""],
      ["in a box", "│ ", " │"],
    ] as const)
      test(`${name}, ${box}: at every width`, () => {
        for (let cols = 44; cols < 80; cols++) {
          const screen = wrap(command, cols, left, right);
          const said = withoutSecrets(screen);
          const flat = said.replace(/[│\s]+/g, "");
          for (const part of name === "a JWT"
            ? (JWT.match(/.{12}/g) ?? [])
            : ["Zksword", "fishsword", "fish9q", "dfish"])
            expect([cols, flat.includes(part)]).toEqual([cols, false]);
          expect(lines(said)).toBe(lines(screen));
        }
      });

  test("a flag at the end of a line and its value on the next", () => {
    for (const s of [
      `deploy --to production --password\n  ${PW}`,
      `│ deploy --to production --region somewhere --password │\n│ ${PW} │`,
    ])
      expect(withoutSecrets(s)).not.toContain(PW);
  });

  test("the lines of a private key, its head scrolled away", () => {
    const line = b64("made up bytes of no key, 0123456789 abcdefgh ABCDEF");
    const said = withoutSecrets(
      `${line}\n${line}\nq9Zx\n${"-----END PRIVATE "}${"KEY-----"}\ndone`,
    );
    expect(said).not.toContain(line);
    expect(said).not.toContain("q9Zx");
    expect(said).toContain("done");
  });

  test("a short line above another one takes nothing from it", () => {
    expect(
      withoutSecrets(
        `deploy --key=${PW}\nRunning the tests, which takes some time here`,
      ),
    ).toContain("Running the tests");
  });
});

describe("normal text stays whole", () => {
  for (const s of [
    "Use --password to set it, then restart.",
    "The --token flag is required.",
    "Pass --key and --cert together.",
    "The secret: keep it short.",
    "Token: the parser reads one at a time.",
    "Password: required",
    "The password is wrong; ask for a new one.",
    "Authorization: required for every call",
    "Cookie: the header is missing",
    "bearer tokens are checked in the parser",
    "After login the app runs with -p 3000",
    "docker login works, then docker run -p 80:80 web",
    "docker run -u 1000:1000 web",
    "curl -u https://x.example/a:b",
    "max_tokens=4096",
    "bun test --pass-with-no-tests src/stuck.ts",
    "12 pass, 0 fail; pass=12 fail=0",
    "sort --key-name title",
    "primary keys: id, name",
    "hotkey=F5 monkey=1",
    '{"key": "name", "tokens": 512}',
    "docker login --password-stdin r.example",
    "7z x -p a.7z",
    "mysql is up, so run cargo test -p core",
    "http://localhost:4873/@scope/name",
    "git push -u origin fleet/cmd/P30.SS1.SH1.T82",
    "merged 56488e1556488e1556488e1556488e1556488e15 into main",
    "session 2ba3d882-e0a2-43b7-9c1d-d4c5d2b29b1d",
    "image sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "src/fleet/spacedock/createSupervisorRuntimeForTests.ts:120",
    "PWD=/srv/app bun test",
    "if (isEnabled == true) return a==b;",
    "fleetctl report blocked 'no login' --key guard-refused",
    "Usage: fleetctl report <state> <line> [--key <slug>] [--secret <name>]",
    'result: ok ? "pass" : "fail"',
    "used 41000 tokens: 85% of the week",
    "tokens: 12.5%, 512 left",
    "net use z: \\\\host\\share /user:me *",
    "net use z: \\\\host\\share",
    "net use z: /delete",
    "net user somebody /delete",
    "net user somebody *",
    "setx EDITOR vim",
    "setx /M PATH C:\\tools",
    "ConvertTo-SecureString $pw -AsPlainText -Force",
    "ConvertTo-SecureString is missing",
    "Get-Content file.txt | ConvertTo-SecureString",
    'Get-Content "file.txt" | ConvertTo-SecureString',
    "$env:PW | ConvertTo-SecureString",
    '"$env:PW" | ConvertTo-SecureString -AsPlainText -Force',
    "cat file.txt | docker login -u me --password-stdin",
    'echo "$PW" | docker login -u me --password-stdin',
    "echo hello world | tee log.txt",
    "echo done; cat file.txt | docker login --password-stdin",
    "| name | what it does | ConvertTo-SecureString |",
    "The Task is stuck: no output for 40 min, so the First Mate was told.",
    "│ Running the tests of the parser, one file at a time │\n│ and nothing else │",
  ])
    test(s.slice(0, 60), () => expect(withoutSecrets(s)).toBe(s));
});

test("a screen of 200 lines is cleaned in no time, odd ones too", () => {
  for (const line of [
    `mysql login ${"-p ".repeat(60)}`,
    `${"a".repeat(200)}`,
    `"${"\\".repeat(150)}`,
    `${"password".repeat(20)}`,
    `${"://a:".repeat(40)}`,
  ]) {
    const t = performance.now();
    withoutSecrets(Array(200).fill(line).join("\n"));
    expect(performance.now() - t).toBeLessThan(1500);
  }
});

describe("the copy of the work", () => {
  let n = 0;
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const repo = (files: Record<string, string | Buffer>): string => {
    const dir = join(base, `r${n++}`);
    mkdirSync(dir);
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "stuck@example.invalid");
    git(dir, "config", "user.name", "stuck");
    put(dir, files);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", "init");
    return dir;
  };
  const put = (dir: string, files: Record<string, string | Buffer>) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
  };
  const save = async (berth: string) => {
    const dir = join(base, `saved${n++}`);
    const s = await saveWork({
      berth,
      task: "T",
      dir,
      visibility: () => "public",
    });
    if (s.how !== "folder") throw new Error(JSON.stringify(s));
    return s;
  };
  const key = `${"-----BEGIN PRIVATE "}${"KEY-----"}\nabc\n`;

  test("untracked files with secrets, or that are no text for certain, are named and not copied", async () => {
    const berth = repo({ "a.txt": "a\n" });
    const bad: Record<string, string | Buffer> = {
      "notes.txt": `db is postgres://me:${PW}@db/shop\n`,
      "ado.txt": `Server=db;User Id=me;Password=${PW};\n`,
      "api.txt": `API_TOKEN=${PW}\n`,
      "api.ts": `export const API_TOKEN = "${PW}";\n`,
      "conf.yaml": `db:\n  password: swordfish\n`,
      "conf.json": `{"client_secret": "${PW}"}\n`,
      "jwt.md": `it said ${JWT}\n`,
      "utf16.txt": Buffer.from(`\ufeff${key}`, "utf16le"),
      "utf16-no-mark.txt": Buffer.from(key, "utf16le"),
      "latin.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
      "late.txt": `${"a line of text\n".repeat(120_000)}API_TOKEN=${PW}\n`,
    };
    const good: Record<string, string> = {
      "code.ts":
        "const token = parser.next();\nfunction f(password: string) { return key; }\n",
      "ok.md": "The password: required. Use --token to set one.\n",
      "bom.txt": "\ufeffplain text, café\n",
    };
    put(berth, { ...bad, ...good });
    const s = await save(berth);
    expect(s.leftOut.map((x) => x.split(" (")[0]).sort()).toEqual(
      Object.keys(bad).sort(),
    );
    expect(readdirSync(join(s.dir, "untracked")).sort()).toEqual(
      Object.keys(good).sort(),
    );
    const list = readFileSync(join(s.dir, "left-out.txt"), "utf8");
    expect(list).toContain("utf16.txt (it cannot be read as text)");
    expect(list).toContain("api.txt (it may hold a secret)");
    expect(list).not.toContain(PW);
    expect(savedWords(s)).toContain("Not in that copy: ");
  });

  test("a tracked file with a secret stays out of the patch, on the old side too", async () => {
    const berth = repo({
      "was.txt": `API_TOKEN=${PW}\n`,
      "gone.txt": `API_TOKEN=${PW}\n`,
      "now.txt": "a\n",
      "fine.txt": "a\n",
    });
    put(berth, {
      "was.txt": "clean\n",
      "now.txt": `DB_PW=${PW}\n`,
      "fine.txt": "b\n",
    });
    rmSync(join(berth, "gone.txt"));
    const s = await save(berth);
    expect(s.leftOut.map((x) => x.split(" (")[0]).sort()).toEqual([
      "gone.txt",
      "now.txt",
      "was.txt",
    ]);
    const patch = readFileSync(join(s.dir, "changes.patch"), "utf8");
    expect(patch).not.toContain(PW);
    expect(patch).toContain("fine.txt");
  });

  test.skipIf(process.platform === "win32")(
    "only the owner can open the folder",
    async () => {
      const berth = repo({});
      put(berth, { "a.txt": "a\n" });
      const s = await save(berth);
      expect(statSync(s.dir).mode & 0o777).toBe(0o700);
    },
  );

  test("Windows: SYSTEM and Administrators are taken off the folder by name, unless this user is one", async () => {
    const SYSTEM = "S-1-5-18";
    const ADMINS = "S-1-5-32-544";
    for (const [me, others] of [
      ["S-1-5-21-1-2-3-1001", [`*${SYSTEM}`, `*${ADMINS}`]],
      [SYSTEM, [`*${ADMINS}`]],
    ] as const) {
      const calls: string[][] = [];
      const run = async (_program: string, args: string[]) => {
        calls.push(args);
        return `"a user","${me}"`;
      };
      await ownerOnly("d", run, "win32");
      expect(calls.slice(1)).toEqual([
        ["d", "/inheritance:r", "/grant:r", `*${me}:(OI)(CI)(F)`],
        ["d", "/remove:g", ...others],
      ]);
    }
  });

  // An administrator's session on some machines keeps SYSTEM and Administrators after inheritance is taken
  // off (task P32.SS1.SH2.T42): this fails there unless the program takes them out by name.
  test.skipIf(process.platform !== "win32")(
    "Windows: the rights of the folder and of what is in it name the owner only",
    async () => {
      const berth = repo({});
      put(berth, { "a.txt": "a\n" });
      const s = await save(berth);
      const file = join(s.dir, "untracked", "a.txt");
      expect(existsSync(file)).toBe(true);
      const ps = (script: string) => {
        const r = spawnSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          { encoding: "utf8", windowsHide: true },
        );
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim().split(/\r?\n/).filter(Boolean);
      };
      const [me] = ps(
        "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      );
      for (const path of [s.dir, join(s.dir, "untracked"), file]) {
        const sids = ps(
          `(Get-Acl -LiteralPath '${path.replaceAll("'", "''")}').GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value }`,
        );
        expect([path, [...new Set(sids)]]).toEqual([path, [me as string]]);
      }
    },
  );
});
