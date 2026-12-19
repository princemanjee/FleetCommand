// Task P10.SS1.SH1.T146: the edit guard. A table of shell commands that write a file through a
// heredoc or here-string (refused) and ones that do not (let through); then real hook calls: the
// hook command dispatch writes into a berth's .claude/settings.local.json is run as Claude Code
// runs it, with Claude Code's PreToolUse JSON on standard input, and its exit code and words read.
//   bun test test/heredoc-guard.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installGuard } from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { checkHeredocWrite } from "../src/heredoc-guard.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-heredoc-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fresh = (name: string): string => {
  const d = join(base, name);
  mkdirSync(d, { recursive: true });
  return d;
};

const REPO = "C:/Code/GitHub/Proj";
const roots = { inside: [REPO, `${REPO}/.fleet/spacedock/cmd-T1`] };

// [command, refused?]
const TABLE: [string, boolean][] = [
  // ---- bash heredocs into a file: refused
  ["cat > src/a.ts <<'EOF'\nexport const a = 1;\nEOF", true],
  ["cat >src/a.ts <<EOF\nx\nEOF", true],
  ["cat <<EOF > notes.md\nhello\nEOF", true],
  ["cat >> README.md << 'EOF'\nmore\nEOF", true],
  ["cat <<-EOF >docs/x.md\n\tindented\n\tEOF", true],
  ["tee src/b.ts <<'EOF'\nx\nEOF", true],
  ["tee -a src/b.ts > /dev/null <<'EOF'\nx\nEOF", true],
  ["cat <<'EOF' | tee docs/c.md\nx\nEOF", true],
  [`cat > ${REPO}/src/a.ts <<'EOF'\nx\nEOF`, true],
  ["cat > /c/Code/GitHub/Proj/src/a.ts <<'EOF'\nx\nEOF", true],
  ['cd src && cat > "a b.ts" <<EOF\nx\nEOF', true],
  ["cat <<< 'one line' > src/a.txt", true],
  ['tee src/a.txt <<< "$text"', true],
  ["echo start; cat > a.txt <<EOF\nx\nEOF\necho done", true],
  // ---- interpreters fed a heredoc that writes a file: refused
  [
    "python - <<'PY'\nfrom pathlib import Path\np = Path('src/a.ts')\np.write_text(p.read_text().replace('a', 'b'))\nPY",
    true,
  ],
  ["python3 - <<PY\nopen('x.txt', 'w').write('hi')\nPY", true],
  ['python <<"EOF"\nwith open("f.md", mode="a") as f: f.write("x")\nEOF', true],
  [
    "node - <<'JS'\nrequire('fs').writeFileSync('a.json', '{}')\nJS",
    true,
  ],
  ["bun - <<'TS'\nawait Bun.write('a.ts', 'x')\nTS", true],
  ["perl - <<'PL'\nopen(my $fh, '>', 'a.txt');\nPL", true],
  ["ruby <<'RB'\nFile.write('a.rb', 'x')\nRB", true],
  ["bash <<'SH'\necho x > src/a.ts\nSH", true],
  ["sh <<'SH'\nsed -i 's/a/b/' src/a.ts\nSH", true],
  // ---- PowerShell here-strings: refused
  ["@'\nexport const a = 1;\n'@ | Set-Content src/a.ts", true],
  ["@'\nx\n'@ | Set-Content -Path src\\a.ts -Encoding utf8", true],
  ['Set-Content -Path "docs/a.md" -Value @"\nhello $name\n"@', true],
  ["@'\nx\n'@ | Out-File -FilePath notes.txt", true],
  ["@'\nx\n'@ | Add-Content README.md", true],
  ["$t = @'\nx\n'@\n[IO.File]::WriteAllText('src/a.ts', $t)", true],
  ["New-Item -Path a.txt -Value @'\nx\n'@ -Force", true],
  ["@'\nx\n'@ > src/a.ts", true],
  ["$c = @'\nx\n'@\nSet-Content $path $c", true], // a target it cannot place counts as inside
  [
    "@'\nopen('a.txt','w').write('x')\n'@ | python -",
    true,
  ],
  // ---- let through
  ["git commit -F - <<'EOF'\nAdd the thing\nEOF", false],
  [
    'git commit -m "$(cat <<\'EOF\'\nAdd the thing\n\nIt works.\nEOF\n)"',
    false,
  ],
  ["cat <<'EOF'\njust printing\nEOF", false],
  ["python - <<'PY'\nimport json\nprint(json.load(open('a.json')))\nPY", false],
  ["node - <<'JS'\nconsole.log(1)\nJS", false],
  ["cat > /tmp/msg.txt <<'EOF'\nx\nEOF", false],
  ["cat > $TMPDIR/msg.txt <<'EOF'\nx\nEOF", false],
  ["cat > C:/Users/me/AppData/Local/Temp/x.txt <<'EOF'\nx\nEOF", false],
  ["cat > D:/elsewhere/x.txt <<'EOF'\nx\nEOF", false],
  ["cat <<'EOF' >&2\nwarning\nEOF", false],
  ["cat <<'EOF' 2>&1\nx\nEOF", false],
  ['echo "a <<EOF" > out.txt', false], // `<<` inside quotes is no heredoc
  ["git log --oneline > log.txt", false], // no heredoc at all
  ["echo hi > a.txt", false],
  ["@'\nhello\n'@ | Write-Output", false],
  ["$t = @'\nhello\n'@\n$t | Set-Content $env:TEMP\\x.txt", false],
  ["fleetctl report working 'a << b'", false],
  ["x=$((1 << 2)); echo $x", false],
];

describe("the rule: heredoc and here-string file writes", () => {
  for (const [command, refused] of TABLE) {
    test(`${refused ? "refuses" : "allows"}: ${JSON.stringify(command).slice(0, 90)}`, () => {
      const v = checkHeredocWrite(command, roots);
      expect(v.blocked).toBe(refused);
      if (v.blocked) expect(v.rule).toBe("heredoc-file-write");
    });
  }
});

// On Windows `sh` is often not on the PATH of a PowerShell session; Git for Windows ships one.
function findSh(): string {
  if (process.platform !== "win32") return "sh";
  const onPath = spawnSync("where", ["sh"], { encoding: "utf8" });
  if (onPath.status === 0) return onPath.stdout.split(/\r?\n/)[0] as string;
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  const root = resolve(String(exec.stdout ?? "").trim(), "..", "..", "..");
  for (const rel of [
    ["bin", "sh.exe"],
    ["usr", "bin", "sh.exe"],
  ]) {
    const candidate = join(root, ...rel);
    if (existsSync(candidate)) return candidate;
  }
  return "sh";
}

describe("real hook calls: the command written into a berth, run as Claude Code runs it", () => {
  const home = fresh("home");
  const repo = fresh("repo");
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo, { home });
  const berth = join(repo, ".fleet", "spacedock", "cmd-P1.T1");
  mkdirSync(berth, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: berth });
  const installed = installGuard({
    berth,
    repo,
    task: "P1.T1",
    harness: "claude-code",
  });
  const settings = JSON.parse(
    readFileSync(join(berth, ".claude", "settings.local.json"), "utf8"),
  );
  const group = settings.hooks.PreToolUse.find(
    (g: { matcher: string }) => g.matcher === "Bash|PowerShell",
  );
  const hookCommand: string = group.hooks[0].command;
  const sh = findSh();

  const call = (tool: string, command: string) => {
    const r = spawnSync(sh, ["-c", hookCommand], {
      cwd: berth,
      input: JSON.stringify({
        session_id: "s",
        hook_event_name: "PreToolUse",
        tool_name: tool,
        tool_input: { command, description: "test" },
        cwd: berth,
      }),
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
      timeout: 60_000,
    });
    return { code: r.status, err: r.stderr };
  };

  test("the hook is the one dispatch writes", () => {
    expect(installed?.command).toBe(hookCommand);
    expect(hookCommand).toContain("guard hook");
  });

  test("Bash: cat > file <<EOF is refused with exit 2 and told to use the edit tool", () => {
    const r = call("Bash", "cat > src/a.ts <<'EOF'\nexport const a = 1;\nEOF");
    expect(r.code).toBe(2);
    expect(r.err).toContain("Edit guard: refused");
    expect(r.err).toContain("src/a.ts");
    expect(r.err).toContain("edit tool");
    expect(r.err).not.toContain("report blocked");
    const records = readLedger(ledgerPath(repo, { home })).records.filter(
      (x) => x.kind === "guard.refused",
    );
    expect(
      records.some(
        (x) => (x.data as { rule?: string }).rule === "heredoc-file-write",
      ),
    ).toBe(true);
  });

  test("Bash: python - <<PY that writes is refused", () => {
    const r = call(
      "Bash",
      "python - <<'PY'\nfrom pathlib import Path\nPath('a.md').write_text('x')\nPY",
    );
    expect(r.code).toBe(2);
    expect(r.err).toContain("python");
  });

  test("PowerShell: a here-string piped into Set-Content in the repo is refused", () => {
    const r = call(
      "PowerShell",
      "@'\nexport const a = 1;\n'@ | Set-Content -Path src\\a.ts",
    );
    expect(r.code).toBe(2);
    expect(r.err).toContain("PowerShell here-string");
  });

  test("an ordinary command and a heredoc that writes nothing run", () => {
    expect(call("Bash", "git status").code).toBe(0);
    expect(call("Bash", "git commit -F - <<'EOF'\nAdd it\nEOF").code).toBe(0);
  });

  test("the wrecking rules keep their own words", () => {
    const r = call("Bash", "rm -rf ~");
    expect(r.code).toBe(2);
    expect(r.err).toContain("Command guard: refused");
  });
});
