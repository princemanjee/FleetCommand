// Task P17.SS4.SH1.T1 (ticket 19): Linux Sectors raise agent commands' out-of-memory score
// and trim thread counts to the CPU quota; nothing changes on macOS or Windows.
// Check: bun test test/linux-launch-env.test.ts
import { describe, expect, test } from "bun:test";
import {
  COMMAND_OOM_SCORE,
  cpuQuota,
  linuxLaunchEnv,
  THREAD_VARS,
  wrapperScript,
} from "../src/linux-launch-env.ts";

const files =
  (m: Record<string, string>) =>
  (p: string): string | null =>
    m[p] ?? null;

describe("cpuQuota", () => {
  test("cgroup v2 rounds up", () => {
    expect(
      cpuQuota(files({ "/sys/fs/cgroup/cpu.max": "150000 100000\n" })),
    ).toBe(2);
  });
  test("no limit", () => {
    expect(
      cpuQuota(files({ "/sys/fs/cgroup/cpu.max": "max 100000\n" })),
    ).toBeNull();
  });
  test("cgroup v1", () => {
    expect(
      cpuQuota(
        files({
          "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "400000\n",
          "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
        }),
      ),
    ).toBe(4);
  });
});

describe("linuxLaunchEnv", () => {
  const written: Record<string, string> = {};
  const base = {
    platform: "linux",
    readFile: files({ "/sys/fs/cgroup/cpu.max": "200000 100000" }),
    shell: "/bin/bash",
    dir: "/h/linux-oom",
    writeScript: (p: string, t: string) => {
      written[p] = t;
    },
  };
  test("thread variables match the quota; SHELL is the wrapper", () => {
    const env = linuxLaunchEnv(base);
    for (const v of THREAD_VARS) expect(env[v]).toBe("2");
    expect(env.SHELL).toBe("/h/linux-oom/shell");
    const script = written["/h/linux-oom/shell"] as string;
    expect(script).toContain(
      `echo ${COMMAND_OOM_SCORE} > /proc/self/oom_score_adj`,
    );
    expect(script).toContain(`exec '/bin/bash' "$@"`);
  });
  test("a wrapped shell is not wrapped twice", () => {
    expect(linuxLaunchEnv({ ...base, shell: "/h/linux-oom/shell" }).SHELL).toBe(
      "/h/linux-oom/shell",
    );
  });
  test("nothing on macOS or Windows", () => {
    expect(linuxLaunchEnv({ ...base, platform: "darwin" })).toEqual({});
    expect(linuxLaunchEnv({ ...base, platform: "win32" })).toEqual({});
  });
  test("wrapper quotes the shell path", () => {
    expect(wrapperScript("/a b/it's")).toContain(`'/a b/it'\''s'`);
  });
});
