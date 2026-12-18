import { afterAll, describe, expect, test } from "bun:test";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGitHidden } from "../src/git-run.ts";
import { withEnvLine } from "../src/secret-request.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import { runSecretCli } from "../src/secret-sync.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-secret-req-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const VALUE = "s3cr3t-VALUE-9f2a/with space";

function store(): SecretBackend {
  const m = new Map<string, string>();
  const k = (key: { service: string; name: string }) =>
    `${key.service}/${key.name}`;
  return {
    set: async (key, v) => void m.set(k(key), v),
    get: async (key) => m.get(k(key)) ?? null,
    remove: async (key) => m.delete(k(key)),
  };
}

function berth(): string {
  const dir = join(base, `berth-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir);
  expect(runGitHidden(dir, ["init", "-q"]).code).toBe(0);
  return dir;
}

async function cli(
  args: string[],
  extra: { cwd?: string; stdin?: string; backend?: SecretBackend; fh: string },
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSecretCli(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: extra.cwd,
    fleetHome: extra.fh,
    backend: extra.backend,
    noSync: true,
    stdin: async () => extra.stdin ?? "",
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function allFiles(dir: string): string[] {
  const r: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) r.push(...allFiles(p));
    else r.push(p);
  }
  return r;
}

describe("secret requests", () => {
  test("request, answer by entering, .env written and ignored, value nowhere else", async () => {
    const fh = join(base, "fh1");
    mkdirSync(fh);
    const b = berth();
    const req = await cli(["request", "stripe-key"], { cwd: b, fh });
    expect(req.code).toBe(0);
    expect(runGitHidden(b, ["check-ignore", "-q", ".env"]).code).toBe(0);
    const list = await cli(["requests", "--json"], { fh });
    const [r] = JSON.parse(list.out);
    expect(r.state).toBe("open");
    expect(r.env).toBe("FLEET_SECRET_STRIPE_KEY");

    const ans = await cli(["answer", r.id, "-"], { stdin: `${VALUE}\n`, fh });
    expect(ans.code).toBe(0);
    expect(readFileSync(join(b, ".env"), "utf8")).toBe(
      `FLEET_SECRET_STRIPE_KEY="${VALUE}"\n`,
    );
    expect(runGitHidden(b, ["status", "--porcelain"]).out).not.toContain(
      ".env",
    );
    // The value is in the .env only: not in the request file, the fleet home, or anything printed.
    expect(ans.out + ans.err + req.out + list.out).not.toContain(VALUE);
    for (const f of allFiles(fh))
      expect(readFileSync(f, "utf8")).not.toContain(VALUE);
    const done = JSON.parse((await cli(["requests", "--json"], { fh })).out)[0];
    expect(done.state).toBe("answered");
    expect(done.via).toBe("entered");
    // A second answer is refused.
    expect((await cli(["answer", r.id, "-"], { stdin: "x", fh })).code).toBe(1);
  });

  test("answer with a stored secret; --env names the variable; existing line replaced", async () => {
    const fh = join(base, "fh2");
    mkdirSync(fh);
    const backend = store();
    const b = berth();
    writeFileSync(join(b, ".env"), "A=1\nTOKEN=old\n");
    expect((await cli(["set", "gh", VALUE], { fh, backend })).code).toBe(0);
    await cli(["request", "gh", "--env", "TOKEN"], { cwd: b, fh });
    const [r] = JSON.parse((await cli(["requests", "--json"], { fh })).out);
    const ans = await cli(["answer", r.id, "--use", "gh"], { fh, backend });
    expect(ans.code).toBe(0);
    expect(readFileSync(join(b, ".env"), "utf8")).toBe(
      `A=1\nTOKEN="${VALUE}"\n`,
    );
    expect(ans.out + ans.err).not.toContain(VALUE);
  });

  test("a repeated open request is one card; outside git is refused; --value-file is deleted", async () => {
    const fh = join(base, "fh3");
    mkdirSync(fh);
    const b = berth();
    await cli(["request", "k"], { cwd: b, fh });
    await cli(["request", "k"], { cwd: b, fh });
    const list = JSON.parse((await cli(["requests", "--json"], { fh })).out);
    expect(list.length).toBe(1);
    const nogit = mkdtempSync(join(base, "nogit-"));
    expect((await cli(["request", "k"], { cwd: nogit, fh })).code).toBe(1);
    const vf = join(base, "val.txt");
    writeFileSync(vf, `${VALUE}\n`);
    expect(
      (await cli(["answer", list[0].id, "--value-file", vf], { fh })).code,
    ).toBe(0);
    expect(existsSync(vf)).toBe(false);
  });

  test("the ledger and reports of a berth never hold the value", async () => {
    const fh = join(base, "fh4");
    mkdirSync(fh);
    const b = berth();
    await cli(["request", "k"], { cwd: b, fh });
    const [r] = JSON.parse((await cli(["requests", "--json"], { fh })).out);
    await cli(["answer", r.id, "-"], { stdin: VALUE, fh });
    // Everything except the ignored .env, in the berth and the fleet home, is free of the value.
    for (const f of [...allFiles(b), ...allFiles(fh)].filter(
      (f) => !f.endsWith(`${join(b, ".env")}`),
    ))
      expect(readFileSync(f, "utf8")).not.toContain(VALUE);
  });

  test("withEnvLine quotes and refuses line breaks", () => {
    expect(withEnvLine("", "A", "plain")).toBe("A=plain\n");
    expect(withEnvLine("A=1\n", "A", 'q"x')).toBe('A="q\\"x"\n');
    expect(() => withEnvLine("", "A", "a\nb")).toThrow();
  });
});
