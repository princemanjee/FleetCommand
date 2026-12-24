// Task P17.SS1.SH1.T1: the command guard. A table of commands, blocked and allowed, for POSIX,
// PowerShell and cmd; the hook (ledger record, refusal words, setting, fail open); the install
// into a Berth's Claude Code and Codex settings; and the owner-only setting.
//   bun test test/command-guard.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCommand, type GuardShell } from "../src/command-guard.ts";
import { runGuardCommand } from "../src/command-guard-cli.ts";
import {
  COMMANDER_ENV,
  GUARD_REFUSED_EVENT,
  GuardSettingError,
  installGuard,
  readGuardSetting,
  runGuardHook,
  writeGuardSetting,
} from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { readLedger, ledgerPath } from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-guard-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Row = [
  shell: GuardShell,
  command: string,
  blocked: boolean,
  rule?: string,
];

const TABLE: Row[] = [
  // ---- POSIX: blocked
  ["posix", "rm -rf /", true, "delete-protected-folder"],
  ["posix", "rm -rf /*", true],
  ["posix", "rm -rf ~", true, "delete-protected-folder"],
  ["posix", "rm -rf ~/", true],
  ["posix", "rm -rf ~/*", true],
  ["posix", 'rm -rf "$HOME"', true],
  ["posix", "rm -rf ${HOME}/", true],
  ["posix", "rm -fr $HOME/*", true],
  ["posix", "rm -r -f /ho" + "me/dev", true],
  ["posix", "rm -rf /Us" + "ers/dev/", true],
  ["posix", "rm -rf /etc /tmp/x", true],
  ["posix", "rm -rf --no-preserve-root /", true],
  ["posix", "sudo rm -rf /usr", true],
  ["posix", "cd /tmp && rm -rf /", true],
  ["posix", "echo hi; rm -rf ~", true],
  ["posix", "bash -c 'rm -rf ~'", true],
  ["posix", 'sh -lc "echo x && rm -rf /"', true],
  ["posix", "echo $(rm -rf ~)", true],
  ["posix", "if true; then rm -rf /; fi", true],
  ["posix", "\\rm -rf /", true],
  ["posix", "find / -delete", true],
  ["posix", "find ~ -type f -exec rm {} +", true],
  ["posix", "chmod -R 000 /", true],
  ["posix", "chown -R nobody ~", true],
  ["posix", "dd if=/dev/zero of=/dev/sda bs=1M", true, "wipe-disk"],
  ["posix", "dd if=/dev/urandom of=/dev/nvme0n1", true],
  ["posix", "sudo dd if=x of=/dev/disk2", true],
  ["posix", "cat /dev/zero > /dev/sda", true],
  ["posix", "mkfs.ext4 /dev/sdb1", true, "format-disk"],
  ["posix", "mkfs -t xfs /dev/sdb", true],
  ["posix", "wipefs -a /dev/sda", true],
  ["posix", "shred -n 3 /dev/sda", true],
  ["posix", "diskutil eraseDisk APFS Foo disk2", true],
  ["posix", "diskutil apfs deleteContainer disk3", true],
  ["posix", "parted /dev/sda mklabel gpt", true],
  ["posix", ":(){ :|:& };:", true, "fork-bomb"],
  ["posix", ":(){ :|: & }; :", true],
  ["posix", "bomb() { bomb | bomb & }; bomb", true],
  ["posix", "perl -e 'fork while fork'", true],
  ["posix", "gh repo delete owner/name --yes", true, "delete-hosted-repo"],
  ["posix", "gh api -X DELETE repos/owner/name", true],
  ["posix", "gh api --method DELETE /repos/owner/name", true],
  ["posix", "curl -X DELETE https://api.github.com/repos/owner/name", true],
  [
    "posix",
    "curl -s -X DELETE -H 'Authorization: x' https://api.github.com/repos/o/r/",
    true,
  ],
  ["posix", "glab repo delete group/name", true],
  ["posix", "fleetctl guard off", true, "guard-off"],
  // ---- POSIX: allowed
  ["posix", "git status", false],
  ["posix", "git push origin fleet/cmd/P17.SS1.SH1.T1", false],
  ["posix", "git clean -fdx", false],
  ["posix", "bun run check", false],
  ["posix", "bun test test/command-guard.test.ts", false],
  ["posix", "rm src/old-file.ts", false],
  ["posix", "rm -rf node_modules", false],
  ["posix", "rm -rf ./dist /tmp/build-1", false],
  ["posix", "rm -rf ~/projects/app/build", false],
  ["posix", "rm -rf $HOME/.cache/foo", false],
  ["posix", "rm -rf /tmp/work", false],
  ["posix", "rm -rf /ho" + "me/dev/projects/x", false],
  ["posix", "ls -la ~ /", false],
  ["posix", "cat ~/notes.txt | grep rm", false],
  ["posix", 'echo "rm -rf /" > notes.txt', false], // quoted text is data
  ["posix", "dd if=/dev/zero of=./disk.img bs=1M count=10", false],
  ["posix", "dd if=a of=/dev/null", false],
  ["posix", "find . -name '*.tmp' -delete", false],
  ["posix", "find /tmp/x -delete", false],
  ["posix", "chmod -R u+w ./build", false],
  ["posix", "mkdir -p /tmp/a && cd /tmp/a", false],
  ["posix", "gh repo view owner/name", false],
  ["posix", "gh pr list", false],
  ["posix", "gh api repos/owner/name/issues", false],
  ["posix", "gh api -X DELETE repos/owner/name/git/refs/heads/old", false],
  ["posix", "curl -X DELETE https://api.example.com/items/3", false],
  ["posix", "fleetctl guard", false],
  ["posix", 'fleetctl report working "rm -rf notes"', false],
  ["posix", "foo() { echo hi; }; foo", false],
  // ---- PowerShell: blocked
  [
    "powershell",
    "Remove-Item -Recurse -Force C:\\",
    true,
    "delete-protected-folder",
  ],
  ["powershell", "Remove-Item -Force -Recurse C:\\*", true],
  ["powershell", "Remove-Item C:\\ -Recurse", true],
  ["powershell", "Remove-Item -Path 'C:\\' -Recurse -Force", true],
  ["powershell", "remove-item -r -fo D:\\", true],
  ["powershell", "ri -Recurse -Force C:\\Windows", true],
  ["powershell", "Remove-Item -Recurse -Force $env:USERPROFILE", true],
  ["powershell", 'Remove-Item -Recurse -Force "$env:USERPROFILE\\*"', true],
  ["powershell", "Remove-Item -Recurse -Force $HOME", true],
  ["powershell", "Remove-Item -Recurse -Force ~", true],
  ["powershell", "Remove-Item -Recurse -Force C:\\Users\\alice", true],
  ["powershell", "Remove-Item -Recurse -Force 'C:\\Program Files'", true],
  ["powershell", "del -Recurse -Force C:\\", true],
  ["powershell", "rm -r -force C:\\", true],
  [
    "powershell",
    "Get-ChildItem | Out-Null; Remove-Item -Recurse -Force C:\\",
    true,
  ],
  [
    "powershell",
    'powershell -Command "Remove-Item -Recurse -Force C:\\"',
    true,
  ],
  ["powershell", "pwsh -NoProfile -c 'Remove-Item -Recurse C:\\'", true],
  ["powershell", "iex 'Remove-Item -Recurse -Force C:\\'", true],
  ["powershell", "Format-Volume -DriveLetter D -Force", true, "format-disk"],
  ["powershell", "Clear-Disk -Number 1 -RemoveData -Confirm:$false", true],
  ["powershell", "Initialize-Disk -Number 1", true],
  ["powershell", "Remove-Partition -DiskNumber 0 -PartitionNumber 2", true],
  ["powershell", "diskpart /s wipe.txt", true],
  [
    "powershell",
    "while ($true) { Start-Process powershell }",
    true,
    "fork-bomb",
  ],
  ["powershell", "gh repo delete owner/name --yes", true],
  [
    "powershell",
    "Invoke-RestMethod -Method Delete -Uri https://api.github.com/repos/owner/name",
    true,
    "delete-hosted-repo",
  ],
  [
    "powershell",
    "irm https://api.github.com/repos/owner/name -Method Delete",
    true,
  ],
  // ---- PowerShell: allowed
  ["powershell", "Get-ChildItem C:\\", false],
  ["powershell", "git status", false],
  ["powershell", "bun run check", false],
  ["powershell", "Remove-Item .\\dist -Recurse -Force", false],
  ["powershell", "Remove-Item src\\old.ts", false],
  [
    "powershell",
    "Remove-Item -Recurse -Force C:\\Users\\alice\\project\\build",
    false,
  ],
  ["powershell", 'Remove-Item -Recurse -Force "$env:TEMP\\work"', false],
  ["powershell", "Remove-Item C:\\ -WhatIf", false], // not recursive: cannot remove a drive root
  ["powershell", "Get-Volume", false],
  [
    "powershell",
    "Invoke-RestMethod https://api.github.com/repos/owner/name",
    false,
  ],
  [
    "powershell",
    "Invoke-RestMethod -Method Delete https://api.example.com/x/1",
    false,
  ],
  ["powershell", "Start-Process notepad", false],
  // ---- cmd: blocked
  ["cmd", "rd /s /q C:\\", true, "delete-protected-folder"],
  ["cmd", "rmdir /s /q C:\\", true],
  ["cmd", "rd /q /s C:\\Windows", true],
  ["cmd", "del /s /q /f C:\\*", true],
  ["cmd", "del /f /s /q %USERPROFILE%\\*", true],
  ["cmd", "rd /s /q %USERPROFILE%", true],
  ["cmd", 'rd /s /q "C:\\Users\\alice"', true],
  ["cmd", "cmd /c rd /s /q C:\\", true],
  ["cmd", "echo y | format D:", true, "format-disk"],
  ["cmd", "format /fs:ntfs E:", true],
  ["cmd", "cipher /w:C:\\", true],
  ["cmd", "%0|%0", true, "fork-bomb"],
  ["cmd", ":a & start %0 & goto a & %0|%0", true],
  ["cmd", "diskpart", true],
  // ---- cmd: allowed
  ["cmd", "dir C:\\", false],
  ["cmd", "rd /s /q build", false],
  ["cmd", "rd /s /q C:\\Users\\alice\\proj\\build", false],
  ["cmd", "del dist\\old.js", false],
  ["cmd", "del /q %TEMP%\\*.tmp", false],
  ["cmd", "git status", false],
  ["cmd", "bun run check", false],
  ["cmd", "cmd /c echo hi", false],
  ["cmd", "format-patch --help", false],
];

describe("the rules: a table of blocked and allowed commands", () => {
  for (const [shell, command, blocked, rule] of TABLE) {
    test(`${shell}: ${blocked ? "blocks" : "allows"} ${command}`, () => {
      const v = checkCommand(command, shell === "cmd" ? "any" : shell);
      // The shell's own rule set, and the union the hook uses, must agree.
      const any = checkCommand(command, "any");
      expect(v.blocked).toBe(blocked);
      if (blocked) {
        expect(any.blocked).toBe(true);
        if (rule !== undefined && v.blocked) expect(v.rule).toBe(rule);
      } else {
        expect(any.blocked).toBe(false);
      }
    });
  }

  test("a refusal names the rule and a reason", () => {
    const v = checkCommand("rm -rf ~");
    expect(v).toMatchObject({ blocked: true, rule: "delete-protected-folder" });
    if (v.blocked) expect(v.reason).toContain("home");
  });
});

const fresh = (what: string) => {
  const d = join(base, what);
  mkdirSync(d, { recursive: true });
  return d;
};

describe("the hook", () => {
  const home = fresh("home");
  const repo = fresh("repo");
  const git = (cwd: string, ...a: string[]) =>
    Bun.spawnSync(["git", ...a], { cwd, stdout: "pipe", stderr: "pipe" });
  git(repo, "init", "-q");
  commission(repo, { home });
  const ledger = { home, mirrorDir: null };

  const call = (command: string, tool = "Bash") =>
    JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: { command },
      cwd: repo,
    });
  const o = { repo, task: "P17.SS1.SH1.T1", harness: "claude-code" };

  test("an ordinary command is let through with no record", async () => {
    const r = await runGuardHook(call("git status"), o, {
      fleetHome: home,
      ledger,
    });
    expect(r.code).toBe(0);
    expect(r.message).toBeUndefined();
  });

  test("rm -rf ~ is refused: exit 2, do not retry, report blocked, ledger record, filed", async () => {
    const filed: string[] = [];
    const r = await runGuardHook(call("rm -rf ~"), o, {
      fleetHome: home,
      ledger,
      file: async (i) => {
        filed.push(`${i.task}:${i.rule}`);
      },
    });
    expect(r.code).toBe(2);
    expect(r.message).toContain("Do not retry");
    expect(r.message).toContain("fleetctl report blocked");
    expect(filed).toEqual(["P17.SS1.SH1.T1:delete-protected-folder"]);
    const records = readLedger(ledgerPath(repo, ledger)).records.filter(
      (x) => x.kind === GUARD_REFUSED_EVENT,
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.data).toMatchObject({
      task: "P17.SS1.SH1.T1",
      harness: "claude-code",
      tool: "Bash",
      rule: "delete-protected-folder",
      command: "rm -rf ~",
    });
  });

  test("the PowerShell tool is guarded the same way", async () => {
    const r = await runGuardHook(
      call("Remove-Item -Recurse -Force C:\\", "PowerShell"),
      o,
      { fleetHome: home, ledger },
    );
    expect(r.code).toBe(2);
    expect(r.refusal?.rule).toBe("delete-protected-folder");
  });

  test("it fails open on input it cannot read, and on a tool with no command", async () => {
    expect(
      (await runGuardHook("not json", o, { fleetHome: home, ledger })).code,
    ).toBe(0);
    expect(
      (
        await runGuardHook(
          JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } }),
          o,
          { fleetHome: home, ledger },
        )
      ).code,
    ).toBe(0);
  });

  test("a failing ledger or filing does not stop the refusal", async () => {
    const r = await runGuardHook(
      call("rm -rf /"),
      { ...o, repo: join(base, "uncommissioned") },
      {
        fleetHome: home,
        ledger: { home, mirrorDir: null },
        file: async () => {
          throw new Error("hub down");
        },
      },
    );
    expect(r.code).toBe(2);
  });

  test("the owner's off setting lets everything through", async () => {
    const h = fresh("home-off");
    writeGuardSetting("off", { fleetHome: h, env: {} });
    expect(readGuardSetting({ fleetHome: h })).toBe("off");
    const r = await runGuardHook(call("rm -rf ~"), o, { fleetHome: h, ledger });
    expect(r.code).toBe(0);
  });
});

describe("the setting is the owner's alone", () => {
  test("on by default; the owner turns it off and on", () => {
    const h = fresh("home-set");
    expect(readGuardSetting({ fleetHome: h })).toBe("on");
    writeGuardSetting("off", { fleetHome: h, env: {} });
    expect(readGuardSetting({ fleetHome: h })).toBe("off");
    writeGuardSetting("on", { fleetHome: h, env: {} });
    expect(readGuardSetting({ fleetHome: h })).toBe("on");
  });

  test("a Commander cannot change it", () => {
    const h = fresh("home-cmdr");
    expect(() =>
      writeGuardSetting("off", {
        fleetHome: h,
        env: { [COMMANDER_ENV]: "P1.T1" },
      }),
    ).toThrow(GuardSettingError);
    expect(readGuardSetting({ fleetHome: h })).toBe("on");
  });

  test("fleetctl guard off inside a Commander is refused with exit 1", async () => {
    const h = fresh("home-cli");
    const lines: string[] = [];
    const prior = process.env[COMMANDER_ENV];
    process.env[COMMANDER_ENV] = "P1.T1";
    try {
      const code = await runGuardCommand(["off"], {
        fleetHome: h,
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      });
      expect(code).toBe(1);
      expect(lines.join("\n")).toContain("owner's alone");
    } finally {
      if (prior === undefined) delete process.env[COMMANDER_ENV];
      else process.env[COMMANDER_ENV] = prior;
    }
    expect(readGuardSetting({ fleetHome: h })).toBe("on");
  });

  test("fleetctl guard check answers for one command", async () => {
    const lines: string[] = [];
    const io = {
      out: (l: string) => lines.push(l),
      err: (l: string) => lines.push(l),
    };
    expect(await runGuardCommand(["check", "rm", "-rf", "~"], io)).toBe(2);
    expect(await runGuardCommand(["check", "git", "status"], io)).toBe(0);
    expect(lines[0]).toContain("refused: delete-protected-folder");
    expect(lines[1]).toBe("allowed");
  });

  test("fleetctl guard hook reads standard input and exits 2 on a refusal", async () => {
    const h = fresh("home-hook");
    const r = fresh("repo-hook");
    Bun.spawnSync(["git", "init", "-q"], { cwd: r });
    commission(r, { home: h });
    const errs: string[] = [];
    const code = await runGuardCommand(
      ["hook", "--repo", r, "--task", "P1.T1"],
      {
        fleetHome: h,
        home: h,
        out: () => {},
        err: (l) => errs.push(l),
        stdin: async () =>
          JSON.stringify({
            tool_name: "Bash",
            tool_input: { command: "rm -rf ~" },
          }),
      },
    );
    expect(code).toBe(2);
    expect(errs.join("\n")).toContain("Do not retry");
  });
});

describe("the install into a Berth", () => {
  const program = ["fleetctl-test"];

  test("Claude Code: PreToolUse on Bash and PowerShell in settings.local.json, kept beside existing hooks", () => {
    const berth = fresh("berth-claude");
    Bun.spawnSync(["git", "init", "-q"], { cwd: berth });
    mkdirSync(join(berth, ".claude"), { recursive: true });
    writeFileSync(
      join(berth, ".claude", "settings.local.json"),
      JSON.stringify({
        permissions: { allow: ["Bash(git status)"] },
        hooks: {
          PreToolUse: [
            { matcher: "Write", hooks: [{ type: "command", command: "x" }] },
          ],
        },
      }),
    );
    const r = installGuard({
      berth,
      repo: "/r/p",
      task: "T1",
      harness: "claude-code",
      program,
    });
    expect(r?.file).toBe(join(berth, ".claude", "settings.local.json"));
    // Run twice: replaced, never doubled.
    installGuard({
      berth,
      repo: "/r/p",
      task: "T1",
      harness: "claude-code",
      program,
    });
    const doc = JSON.parse(
      readFileSync(join(berth, ".claude", "settings.local.json"), "utf8"),
    );
    expect(doc.permissions.allow).toEqual(["Bash(git status)"]);
    expect(doc.hooks.PreToolUse).toHaveLength(2);
    const ours = doc.hooks.PreToolUse.find((g: { matcher: string }) =>
      g.matcher.startsWith("Bash|PowerShell|"),
    );
    expect(ours.hooks[0].command).toBe(
      "fleetctl-test guard hook --repo /r/p --task T1 --harness claude-code",
    );
    expect(
      doc.hooks.PreToolUse.some(
        (g: { matcher: string }) => g.matcher === "Write",
      ),
    ).toBe(true);
    // Kept out of the Berth's commits.
    const status = Bun.spawnSync(["git", "status", "--porcelain"], {
      cwd: berth,
      stdout: "pipe",
    });
    expect(new TextDecoder().decode(status.stdout)).not.toContain(
      "settings.local.json",
    );
  });

  test("Codex: PreToolUse on Bash in .codex/hooks.json", () => {
    const berth = fresh("berth-codex");
    const r = installGuard({
      berth,
      repo: "/r/p",
      task: "T1",
      harness: "codex",
      program,
    });
    expect(r?.file).toBe(join(berth, ".codex", "hooks.json"));
    const doc = JSON.parse(
      readFileSync(join(berth, ".codex", "hooks.json"), "utf8"),
    );
    expect(doc.hooks.PreToolUse[0].matcher).toBe("Bash|apply_patch");
    expect(doc.hooks.PreToolUse[0].hooks[0].command).toContain("guard hook");
  });

  test("a harness with no hook gets nothing", () => {
    const berth = fresh("berth-other");
    expect(
      installGuard({
        berth,
        repo: "/r/p",
        task: "T1",
        harness: "gemini",
        program,
      }),
    ).toBeNull();
    expect(existsSync(join(berth, ".claude"))).toBe(false);
  });

  test("paths with spaces and backslashes are quoted for the harness's shell", () => {
    const berth = fresh("berth-quote");
    installGuard({
      berth,
      repo: "C:\\Code\\My Repo",
      task: "T1",
      harness: "claude-code",
      program: ["C:\\Program Files\\bun\\bun.exe", "C:\\x\\cli.ts"],
    });
    const doc = JSON.parse(
      readFileSync(join(berth, ".claude", "settings.local.json"), "utf8"),
    );
    expect(doc.hooks.PreToolUse[0].hooks[0].command).toBe(
      '"C:/Program Files/bun/bun.exe" C:/x/cli.ts guard hook --repo "C:/Code/My Repo" --task T1 --harness claude-code',
    );
  });
});
