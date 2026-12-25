import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubSite, scrubText } from "../scripts/site-scrub.ts";

describe("private details are replaced in the built site", () => {
  test("home network and tailnet addresses, but not Docker's own ranges", () => {
    expect(
      scrubText("fleet@10.0.0.214:2221 and http://100.66.11.52:8095/"),
    ).toBe("fleet@192.0.2.10:2221 and http://192.0.2.10:8095/");
    expect(scrubText("172.16.0.0/12,192.168.65.0/24 127.0.0.1")).toBe(
      "172.16.0.0/12,192.168.65.0/24 127.0.0.1",
    );
  });

  test("machine names, user names, drive folders and other projects", () => {
    expect(scrubText("princ@PRINCE-Desktop.local")).toBe("user@my-pc.local");
    expect(scrubText("macstudio@MacStudios-Mac-Studio.local")).toBe(
      "user@my-mac.local",
    );
    expect(scrubText("W:\\Code\\Github\\FleetCommand")).toBe(
      "C:\\Code\\FleetCommand",
    );
    expect(scrubText("W:\\\\Code\\\\GitHub\\\\x W:\\TRANSCRIPTS")).toBe(
      "C:\\\\Code\\\\x C:\\transcripts",
    );
    expect(scrubText("PRMLLMLibrary GambitFighters wipEout MPS-Open")).toBe(
      "rules-library sample-game sample-racer sample-app",
    );
  });

  test("every text file of the site is rewritten and counted", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrub-"));
    writeFileSync(join(dir, "a.html"), "on prince-desktop");
    writeFileSync(join(dir, "b.png"), "prince-desktop");
    expect(scrubSite(dir)).toBe(1);
    expect(readFileSync(join(dir, "a.html"), "utf8")).toBe("on my-pc");
    expect(readFileSync(join(dir, "b.png"), "utf8")).toBe("prince-desktop");
    rmSync(dir, { recursive: true, force: true });
  });
});
