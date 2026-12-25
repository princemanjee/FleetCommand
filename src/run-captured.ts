// Run a program (ssh) from an argument list and wait for it, with a time limit. Moved out of sector-add.ts (task
// P10.SS1.SH1.T186) so the member sync can run ssh too without importing the installer.
//
// Bug B42: run on a Windows machine inside a non-interactive ssh session (no console), Win32-OpenSSH's ssh.exe
// never exits when its stderr is a pipe of this process. Captured output goes to temp files instead, which
// ssh.exe closes normally.
import { spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { seconds } from "./time-limit.ts";

export interface SshResult {
  /** ssh's exit code: the remote program's, 255 when ssh itself could not connect, 124 when it ran out of time. */
  code: number;
  stdout: string;
  stderr: string;
  /** ssh was stopped because it ran past its time limit. */
  timedOut?: boolean;
}

/**
 * Run `program argv` with `input` on its standard input and wait for it, at most `timeoutMs`.
 * Captured output is written to temp files rather than pipes (B42: ssh.exe in a console-less
 * session never exits while its stderr is a pipe); `stream` passes this process's own output on.
 */
export function runCaptured(
  program: string,
  argv: string[],
  o: { input?: string; stream?: boolean; timeoutMs: number },
): Promise<SshResult> {
  return new Promise((resolve) => {
    const dir = o.stream
      ? undefined
      : mkdtempSync(joinPath(tmpdir(), "fc-ssh-"));
    const outFile = dir === undefined ? undefined : joinPath(dir, "out");
    const errFile = dir === undefined ? undefined : joinPath(dir, "err");
    const fds =
      outFile === undefined || errFile === undefined
        ? undefined
        : [openSync(outFile, "w"), openSync(errFile, "w")];
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (f: string | undefined) => {
      try {
        return f === undefined ? "" : readFileSync(f, "utf8");
      } catch {
        return "";
      }
    };
    const finish = (code: number, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const fd of fds ?? []) closeSync(fd);
      const stdout = read(outFile);
      const stderr = `${read(errFile)}${extra}`;
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      resolve({ code, stdout, stderr, ...(timedOut ? { timedOut } : {}) });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(program, argv, {
        stdio: [
          "pipe",
          fds === undefined ? "inherit" : (fds[0] as number),
          fds === undefined ? "inherit" : (fds[1] as number),
        ],
        windowsHide: true,
      });
    } catch (e) {
      for (const fd of fds ?? []) closeSync(fd);
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      resolve({
        code: 255,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish(124, `\nstopped after ${seconds(o.timeoutMs)} with no end`);
    }, o.timeoutMs);
    child.on("error", (e) => finish(255, e.message));
    child.on("close", (code) => finish(code ?? 255));
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });
}
