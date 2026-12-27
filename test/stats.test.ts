// P30.SS1.SH1.T117: the Mac's memory read 100% used while macOS had memory to give, because freemem() counts only the
// pages nothing uses there.
import { describe, expect, it } from "bun:test";
import { totalmem } from "node:os";
import { availableMemory, collectStats, vmStatFree } from "../src/stats.ts";

// `vm_stat` on a 96 GB Mac, 26 Dec 2026.
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                  170814.
Pages active:                               1607108.
Pages inactive:                             1671588.
Pages speculative:                             3256.
Pages throttled:                                  0.
Pages wired down:                           2263172.
Pages purgeable:                              30977.
`;
const FREE = (170814 + 1671588 + 3256) * 16384;

describe("the memory a machine can still give", () => {
  it("counts free, inactive and speculative pages of vm_stat", () => {
    expect(vmStatFree(VM_STAT)).toBe(FREE);
  });

  it("takes the page size from vm_stat", () => {
    expect(vmStatFree(VM_STAT.replace("16384", "4096"))).toBe(FREE / 4);
  });

  it("is undefined when the text holds no page counts", () => {
    expect(vmStatFree("")).toBeUndefined();
    expect(vmStatFree("vm_stat: command not found")).toBeUndefined();
  });

  it("reads vm_stat on macOS", async () => {
    expect(await availableMemory("darwin", async () => VM_STAT)).toBe(FREE);
  });

  it("falls back to freemem() when vm_stat cannot be read", async () => {
    const free = await availableMemory("darwin", async () => {
      throw new Error("no vm_stat");
    });
    expect(free).toBeGreaterThan(0);
    expect(free).toBeLessThanOrEqual(totalmem());
  });

  it("starts no program on Windows and Linux", async () => {
    for (const os of ["win32", "linux"] as const) {
      let asked = 0;
      const free = await availableMemory(os, async () => {
        asked++;
        return VM_STAT;
      });
      expect(asked).toBe(0);
      expect(free).toBeGreaterThan(0);
    }
  });
});

describe("collectStats", () => {
  it("reports the memory it was given as free, and the rest as used", async () => {
    const free = totalmem() / 2;
    const { memory } = await collectStats({
      sampleMs: 1,
      freeMemory: async () => free,
    });
    expect(memory.freeBytes).toBe(free);
    expect(memory.usedBytes).toBe(totalmem() - free);
    expect(memory.usedPercent).toBe(50);
  });
});
