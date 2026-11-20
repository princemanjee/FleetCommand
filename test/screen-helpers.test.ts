// Plan task 77: the helpers the fleet-view screens call. The same on macOS and Windows:
// bun test test/screen-helpers.test.ts
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readActivity,
  runScreenCommand,
  writeTree,
} from "../src/screen-helpers.ts";

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "fc-screen-"));
}

function hdr(text: string, tag: string): any[] {
  return text
    .split("\n")
    .filter((l) => l.startsWith(tag))
    .map((l) => JSON.parse(l.slice(6)));
}

test("readActivity returns only appended bytes and matches a project folder", () => {
  const home = scratch();
  try {
    const project = join(home, "proj", "one");
    const esc = project.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase();
    const dir = join(home, ".claude", "projects", esc);
    mkdirSync(dir, { recursive: true });
    const log = join(dir, "s1.jsonl");
    writeFileSync(log, '{"a":1}\n{"a":2}\n');
    const req = {
      cap: 1 << 20,
      projects: [{ slug: "one", dir: project }],
      known: [] as any[],
    };
    const first = readActivity(req, { home });
    expect(hdr(first, "@@HVD")[0].slug).toBe("one");
    const a = hdr(first, "@@HVA")[0];
    expect(a.off).toBe(0);
    expect(a.next).toBe(16);
    expect(first).toContain('{"a":2}\n');
    expect(hdr(first, "@@HVE")[0].more).toBe(false);
    // Nothing new: no chunk for the known file.
    req.known = [{ p: a.p, off: a.next, prov: "claude", slug: "one" }];
    expect(hdr(readActivity(req, { home }), "@@HVA")).toEqual([]);
    // Appended complete line: only the new bytes.
    appendFileSync(log, '":1}\n{"b":3}\n');
    const third = readActivity(req, { home });
    expect(hdr(third, "@@HVA")[0].off).toBe(16);
    expect(third).toContain('{"b":3}');
    expect(third).not.toContain('{"a":1}');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("readActivity reports an unseen Codex rollout with its folder", () => {
  const home = scratch();
  try {
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const dir = join(
      home,
      ".codex",
      "sessions",
      String(now.getFullYear()),
      p(now.getMonth() + 1),
      p(now.getDate()),
    );
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "rollout-1.jsonl");
    writeFileSync(
      file,
      `${JSON.stringify({ payload: { cwd: join(home, "w") } })}\n`,
    );
    const text = readActivity({ cap: 1000, projects: [] }, { home });
    const c = hdr(text, "@@HVC")[0];
    expect(c.p).toBe(file);
    expect(c.cwd).toBe(join(home, "w"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("screen activity and write-tree run through the command", () => {
  const dir = scratch();
  try {
    const req = join(dir, "req.json");
    const resp = join(dir, "resp.txt");
    writeFileSync(req, JSON.stringify({ cap: 100, projects: [] }));
    const lines: string[] = [];
    expect(
      runScreenCommand(
        ["activity", req, resp],
        (l) => lines.push(l),
        (l) => lines.push(l),
      ),
    ).toBe(0);
    expect(readFileSync(resp, "utf8")).toContain("@@HVE");
    const bundle = join(dir, "b.json");
    writeFileSync(bundle, JSON.stringify({ "a/b.txt": "hi", "c.txt": "yo" }));
    const root = join(dir, "out");
    expect(
      runScreenCommand(
        ["write-tree", bundle, root],
        (l) => lines.push(l),
        (l) => lines.push(l),
      ),
    ).toBe(0);
    expect(readFileSync(join(root, "a", "b.txt"), "utf8")).toBe("hi");
    expect(readdirSync(root).sort()).toEqual(["a", "c.txt"]);
    expect(() => writeTree({ "../x.txt": "no" }, root)).toThrow();
    expect(
      runScreenCommand(
        ["nope"],
        () => {},
        (l) => lines.push(l),
      ),
    ).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the mod's JavaScript has no PowerShell", () => {
  const mod = join(import.meta.dir, "..", "mods", "fleet-view");
  const bad = readdirSync(mod)
    .filter((f) => f.endsWith(".js"))
    .filter((f) => /powershell/i.test(readFileSync(join(mod, f), "utf8")));
  expect(bad).toEqual([]);
});
