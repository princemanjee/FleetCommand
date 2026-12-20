import { describe, expect, it } from "bun:test";
import { checkLine, scanDiff } from "../src/secrets-check.ts";

// Helper to build test strings at runtime so test files never trip the check
function buildSampleKey(prefix: string, body: string): string {
  return [prefix, body].join("-");
}

function buildHomePath(...parts: string[]): string {
  return parts.join("/");
}

function buildWinHomePath(...parts: string[]): string {
  return parts.join("\\");
}

describe("secrets-check", () => {
  describe("checkLine", () => {
    it("detects runtime-generated OpenAI-style API keys", () => {
      const sampleKey = buildSampleKey(
        "sk",
        "proj_1234567890abcdefghijklmnopqrstuvwxyz",
      );
      const line = `const key = "${sampleKey}";`;
      const violations = checkLine(line, "test.ts", 1);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("api_key");
    });

    it("detects runtime-generated AWS Access Key", () => {
      const sampleKey = "AKIA" + "0123456789ABCDEF";
      const line = `export AWS_ACCESS_KEY_ID=${sampleKey}`;
      const violations = checkLine(line, "env.sh", 10);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("api_key");
    });

    it("detects runtime-generated GitHub PAT", () => {
      const sampleKey = "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz01";
      const line = `GITHUB_TOKEN: "${sampleKey}"`;
      const violations = checkLine(line, "config.yml", 5);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("api_key");
    });

    it("detects runtime-generated private key header", () => {
      const header = ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ");
      const violations = checkLine(header, "id_rsa", 1);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("private_key");
    });

    it("detects runtime-generated Windows user home path", () => {
      const winPath = buildWinHomePath("C:", "Users", "alice", "repo");
      const line = `const root = "${winPath}";`;
      const violations = checkLine(line, "path.ts", 4);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("home_path");
    });

    it("lets a stand-in user name through but still refuses a real one (T182)", () => {
      const stand = buildHomePath("", "Users", "me", "work");
      expect(checkLine(`const p = "${stand}";`, "t.ts", 1)).toEqual([]);
      const real = buildHomePath("", "Users", "alice", "work");
      expect(checkLine(`const p = "${real}";`, "t.ts", 1).length).toBe(1);
    });

    it("lets a made-up key value through but refuses a real-looking one (T182)", () => {
      const fake = "sk-" + "omlx-test-value";
      expect(checkLine(`const k = "${fake}";`, "t.ts", 1)).toEqual([]);
      const real = "sk-" + "Zq8wLm3Tn7Rb5Vc2Xd9Hf";
      expect(checkLine(`const k = "${real}";`, "t.ts", 1).length).toBe(1);
    });

    it("detects runtime-generated macOS user home path", () => {
      const macPath = buildHomePath("", "Users", "bob", "work");
      const line = `export HOME_DIR="${macPath}"`;
      const violations = checkLine(line, "profile.sh", 2);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("home_path");
    });

    it("detects runtime-generated Git Bash user home path", () => {
      const bashPath = buildHomePath("", "c", "Users", "charlie", "workspace");
      const line = `cd "${bashPath}"`;
      const violations = checkLine(line, "run.sh", 1);
      expect(violations.length).toBe(1);
      expect(violations[0]?.type).toBe("home_path");
    });

    it("allows tilde paths, relative paths, and generic API routes", () => {
      const cleanLines = [
        'const configDir = "~/.config/app";',
        'const rel = "./src/index.ts";',
        'const apiRoute = "/api/v1/users/list";',
        'const heading = "# Users in system";',
      ];
      for (const line of cleanLines) {
        const violations = checkLine(line, "clean.ts", 1);
        expect(violations.length).toBe(0);
      }
    });
  });

  describe("scanDiff", () => {
    it("flags violations in added lines of a git diff", () => {
      const sampleKey = buildSampleKey(
        "sk",
        "ant_abcdef0123456789abcdef0123456789",
      );
      const diff = [
        "diff --git a/config.json b/config.json",
        "--- a/config.json",
        "+++ b/config.json",
        "@@ -1,3 +1,4 @@",
        " {",
        `+  "token": "${sampleKey}",`,
        '   "version": "1.0.0"',
        " }",
      ].join("\n");

      const violations = scanDiff(diff);
      expect(violations.length).toBe(1);
      expect(violations[0]?.file).toBe("config.json");
      expect(violations[0]?.type).toBe("api_key");
    });

    it("ignores removed lines even if they contained secrets", () => {
      const sampleKey = buildSampleKey(
        "sk",
        "proj_0123456789abcdef0123456789abcdef",
      );
      const diff = [
        "diff --git a/secrets.txt b/secrets.txt",
        "--- a/secrets.txt",
        "+++ b/secrets.txt",
        "@@ -1,2 +1,1 @@",
        `-${sampleKey}`,
        "+[REDACTED]",
      ].join("\n");

      const violations = scanDiff(diff);
      expect(violations.length).toBe(0);
    });

    it("passes cleanly on diff with normal code changes", () => {
      const diff = [
        "diff --git a/src/cli.ts b/src/cli.ts",
        "--- a/src/cli.ts",
        "+++ b/src/cli.ts",
        "@@ -1,2 +1,3 @@",
        " console.log('hello');",
        "+console.log('world');",
      ].join("\n");

      const violations = scanDiff(diff);
      expect(violations.length).toBe(0);
    });
  });
});
