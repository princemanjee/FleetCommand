import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import {
  archiveName,
  CHECKSUMS,
  PUBLISHED_TARGETS,
} from "../scripts/publish-release.ts";

// The new-machine installers are read, never run: running one would change this machine.

const root = join(import.meta.dir, "..");
const mac = readFileSync(join(root, "scripts", "new-machine.sh"), "utf8");
const win = readFileSync(join(root, "scripts", "new-machine.ps1"), "utf8");
const checksums = CHECKSUMS.split("/").pop() as string;

function published(prefix: string): string {
  const t = PUBLISHED_TARGETS.find((x) => x.target.startsWith(prefix));
  if (t === undefined) throw new Error(`no published target ${prefix}`);
  return archiveName(t.file);
}

test("the Mac installer downloads the published macOS archive and its checksums", () => {
  expect(mac).toContain(published("bun-darwin"));
  expect(mac).toContain(checksums);
  expect(mac).toContain("gh release download");
  expect(mac).toContain("shasum -a 256 -c");
});

test("the Mac installer makes the unpacked binary executable before it runs it", () => {
  const binary = '"$rel/fleetctl-macos-arm64"';
  const chmod = mac.indexOf(`chmod +x ${binary}`);
  expect(chmod).toBeGreaterThan(-1);
  expect(chmod).toBeLessThan(mac.indexOf(`${binary} upgrade`));
});

test("the Windows installer downloads the published Windows archive and its checksums", () => {
  expect(win).toContain(published("bun-windows"));
  expect(win).toContain(checksums);
  expect(win).toContain("gh release download");
  expect(win).toContain("Get-FileHash");
});

test("both installers offer the download and keep the clone for contributors", () => {
  expect(mac).toContain("--download");
  expect(mac).toContain("--clone");
  expect(mac).toContain("git clone");
  expect(mac).toContain("bun run upgrade");
  expect(win).toMatch(/\[switch\]\$Download/);
  expect(win).toMatch(/\[switch\]\$Clone/);
  expect(win).toContain("git clone");
  expect(win).toContain("bun run upgrade");
});

test("the Windows installer parses as PowerShell", () => {
  const pwsh = spawnSync(
    "pwsh",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:INSTALLER,[ref]$null,[ref]$e); $e | ForEach-Object { $_.Message }; exit $e.Count",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        INSTALLER: join(root, "scripts", "new-machine.ps1"),
      },
    },
  );
  if (pwsh.error !== undefined) return; // no PowerShell on this machine
  expect(pwsh.stdout.trim()).toBe("");
  expect(pwsh.status).toBe(0);
});

test("neither installer holds a control character other than tab, newline or carriage return", () => {
  // A "\f" typed into a path once became a form-feed byte and broke the Windows path.
  for (const [name, text] of [
    ["new-machine.sh", mac],
    ["new-machine.ps1", win],
  ] as const) {
    const bad = [...text].filter((c) => {
      const code = c.charCodeAt(0);
      return (
        (code < 32 && c !== "\t" && c !== "\n" && c !== "\r") || code === 127
      );
    });
    expect({ name, bad }).toEqual({ name, bad: [] });
  }
});
