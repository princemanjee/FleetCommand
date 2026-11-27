// Task 168: the Editor page picks an editor that exists on the machine where it runs.
//   bun test test/editor-find.test.ts
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type EditorHost,
  findEditor,
  noEditorMessage,
  sshHost,
  splitCommand,
  windowsProbe,
} from "../src/editor-find.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { runScreenCommand } from "../src/screen-helpers.ts";

const win = (...parts: string[]) => parts.join(String.fromCharCode(92));

function fake(
  platform: "windows" | "posix",
  have: Record<string, string>,
  env: Record<string, string> = {},
): EditorHost {
  return {
    where: "test machine",
    platform,
    env: async (n) => env[n],
    which: async (names) =>
      Object.fromEntries(names.map((n) => [n, have[n] ?? null])),
  };
}

describe("findEditor order", () => {
  it("prefers the setting, then $VISUAL, then $EDITOR", async () => {
    const have = {
      code: "/c/code",
      emacs: "/e/emacs",
      nano: "/n/nano",
      vim: "/v/vim",
    };
    const r = await findEditor(
      fake("posix", have, { VISUAL: "emacs", EDITOR: "nano" }),
      "code -w",
    );
    expect(r.found).toMatchObject({
      name: "code",
      args: ["-w"],
      source: "setting",
    });
    const v = await findEditor(
      fake("posix", have, { VISUAL: "emacs", EDITOR: "nano" }),
    );
    expect(v.found?.source).toBe("VISUAL");
    const e = await findEditor(
      fake("posix", have, { VISUAL: "missing", EDITOR: "nano" }),
    );
    expect(e.found).toMatchObject({ name: "nano", source: "EDITOR" });
  });
  it("then nvim, vim, vi, nano", async () => {
    const all = {
      nvim: "/a/nvim",
      vim: "/a/vim",
      vi: "/a/vi",
      nano: "/a/nano",
    };
    expect((await findEditor(fake("posix", all))).found?.name).toBe("nvim");
    delete (all as any).nvim;
    expect((await findEditor(fake("posix", all))).found?.name).toBe("vim");
    delete (all as any).vim;
    expect((await findEditor(fake("posix", all))).found?.name).toBe("vi");
    delete (all as any).vi;
    expect((await findEditor(fake("posix", all))).found?.name).toBe("nano");
  });
  it("a Mac with only the built-in editors gets vim", async () => {
    const r = await findEditor(
      fake("posix", {
        vim: "/usr/bin/vim",
        vi: "/usr/bin/vi",
        nano: "/usr/bin/nano",
      }),
    );
    expect(r.found?.path).toBe("/usr/bin/vim");
    expect(r.looked).toEqual(["nvim", "vim"]);
  });
  it("Windows: Git's vim from the git folder, then notepad", async () => {
    const git = win("C:", "Program Files", "Git", "cmd", "git.exe");
    const gvim = win("C:", "Program Files", "Git", "usr", "bin", "vim.exe");
    const r = await findEditor(
      fake("windows", {
        git,
        [gvim]: gvim,
        notepad: win("C:", "Windows", "notepad.exe"),
      }),
    );
    expect(r.found?.path).toBe(gvim);
    const n = await findEditor(
      fake("windows", { notepad: win("C:", "Windows", "notepad.exe") }),
    );
    expect(n.found?.name).toBe("notepad");
    expect(n.looked).toEqual([
      "nvim",
      "vim",
      "vi",
      "nano",
      "vim from Git for Windows",
      "notepad",
    ]);
  });
  it("notepad is not tried on a posix machine", async () => {
    const r = await findEditor(fake("posix", { notepad: "/x/notepad" }));
    expect(r.found).toBeNull();
    expect(r.looked).not.toContain("notepad");
  });
});

describe("no editor", () => {
  it("says so with the names it looked for", async () => {
    const r = await findEditor(fake("windows", {}), "code");
    expect(r.found).toBeNull();
    const msg = noEditorMessage(r);
    expect(msg).toContain("No text editor was found on test machine");
    for (const n of [
      "the editor setting (code)",
      "nvim",
      "vim",
      "vi",
      "nano",
      "notepad",
    ])
      expect(msg).toContain(n);
  });
  it("an unreachable machine is reported as that, not as no editor", async () => {
    const host = sshHost("someone@host.invalid", () => ({
      status: 255,
      stdout: "",
      stderr: "ssh: Could not resolve hostname",
    }));
    const r = await findEditor(host);
    expect(r.found).toBeNull();
    expect(noEditorMessage(r)).toContain(
      "Could not check someone@host.invalid",
    );
  });
});

describe("remote check over ssh", () => {
  it("sends an argument list, one script, and reads the answer", async () => {
    const calls: { cmd: string; args: string[] }[] = [];
    const host = sshHost("user@box", (cmd, args) => {
      calls.push({ cmd, args });
      return {
        status: 0,
        stdout:
          "ENV VISUAL \nENV EDITOR \nFOUND vim\t/usr/bin/vim\nFOUND vi\t/usr/bin/vi\n",
        stderr: "",
      };
    });
    const r = await findEditor(host);
    expect(r.found).toMatchObject({ name: "vim", path: "/usr/bin/vim" });
    expect(r.where).toBe("user@box");
    expect(calls[0]?.cmd).toBe("ssh");
    expect(calls[0]?.args).toContain("user@box");
    expect(calls.at(-1)?.args.at(-1)).toContain("nvim vim vi nano");
  });
  it("never sends a name with shell characters", async () => {
    let sent = "";
    const host = sshHost("u@h", (_c, a) => {
      sent = a.at(-1) ?? "";
      return { status: 0, stdout: "", stderr: "" };
    });
    await host.which(["vim", "x; echo pwned", "a b"]);
    expect(sent).not.toContain("pwned");
    expect(sent).toContain(" vim");
  });
});

describe("remote check on a Windows machine (P1.SS2.SH1.T10)", () => {
  // cmd.exe has no sh: the Mac's Settings > Editor row for the PC said "Could not check …".
  const pc = (calls: string[]) =>
    sshHost("princ@pc", (_c, args) => {
      const cmd = args.at(-1) ?? "";
      calls.push(cmd);
      if (cmd.startsWith("sh -c"))
        return {
          status: 1,
          stdout: "",
          stderr: "The system cannot find the path specified.",
        };
      return {
        status: 0,
        stdout:
          "WINDOWS\r\nENV VISUAL \r\nENV EDITOR \r\nENV HOME C:\\Users\\p\r\nFOUND nvim\tC:\\Program Files\\Neovim\\bin\\nvim.exe\r\n",
        stderr: "",
      };
    });
  it("falls back to PowerShell, then asks it directly", async () => {
    const calls: string[] = [];
    const host = pc(calls);
    const r = await findEditor(host);
    expect(host.platform).toBe("windows");
    expect(r.error).toBeUndefined();
    expect(r.found).toMatchObject({
      name: "nvim",
      path: "C:\\Program Files\\Neovim\\bin\\nvim.exe",
    });
    expect(calls[0]).toStartWith("sh -c");
    expect(calls[1]).toStartWith(
      "powershell -NoProfile -NonInteractive -EncodedCommand ",
    );
    expect(calls.slice(2).every((c) => c.startsWith("powershell"))).toBe(true);
  });
  it("the PowerShell script is encoded, names quoted, shell characters dropped", () => {
    const cmd = windowsProbe([
      "vim",
      "C:\\Program Files\\Git\\usr\\bin\\vim.exe",
      "x; rm",
      "it's",
    ]);
    const b64 = cmd.split(" ").at(-1) ?? "";
    const script = Buffer.from(b64, "base64").toString("utf16le");
    expect(script).toContain(
      "'vim','C:\\Program Files\\Git\\usr\\bin\\vim.exe'",
    );
    expect(script).not.toContain("x; rm");
    expect(script).not.toContain("it's");
    expect(script).toContain("exit 0");
  });
  it("a machine ssh cannot reach is not asked again in PowerShell", async () => {
    const calls: string[] = [];
    const host = sshHost("u@gone", (_c, a) => {
      calls.push(a.at(-1) ?? "");
      return { status: 255, stdout: "", stderr: "ssh: connect timed out" };
    });
    const r = await findEditor(host);
    expect(calls.every((c) => c.startsWith("sh -c"))).toBe(true);
    expect(r.error).toBe("ssh: connect timed out");
    expect(host.platform).toBe("posix");
  });
});

describe("splitCommand", () => {
  it("splits a program from its arguments, honouring quotes", () => {
    expect(splitCommand("code -w")).toEqual({ program: "code", args: ["-w"] });
    expect(
      splitCommand(`"${win("C:", "Program Files", "x", "e.exe")}" --wait`),
    ).toEqual({
      program: win("C:", "Program Files", "x", "e.exe"),
      args: ["--wait"],
    });
  });
});

describe("fleetctl screen find-editor", () => {
  it("prints the report as JSON, using --setting", async () => {
    const lines: string[] = [];
    const code = await runScreenCommand(
      ["find-editor", "--setting", "definitely-not-an-editor-xyz"],
      (l) => lines.push(l),
      () => {},
    );
    expect(code).toBe(0);
    const rep = JSON.parse(lines[0] as string);
    expect(rep.looked[0]).toContain("definitely-not-an-editor-xyz");
    expect(rep.where).toBe("this computer");
  });
  it("rejects an unknown argument", async () => {
    const errs: string[] = [];
    const code = await runScreenCommand(
      ["find-editor", "--bogus", "x"],
      () => {},
      (l) => errs.push(l),
    );
    expect(code).toBe(1);
  });
});

describe("the mod starts what fleetctl found (no per-system code)", () => {
  const p = { platform: process.platform as Platform };
  const ed = readFileSync(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "editor.js"),
    "utf8",
  );
  it("asks fleetctl, and states the names when none exists", () => {
    expect(ed).toContain('["screen", "find-editor", ...ssh]');
    expect(ed).toContain(
      "if (!tools.nvim) { await openPlainEditor(c, vm); return; }",
    );
    expect(ed).toContain("No text editor was found on");
    expect(ed).toContain('["--", "ssh", "-t", c.host]');
  });
});
