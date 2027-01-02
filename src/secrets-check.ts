import { execSync } from "node:child_process";
import * as fs from "node:fs";

export interface Violation {
  file: string;
  line: number;
  type: "api_key" | "private_key" | "home_path";
  description: string;
  matchedText: string;
}

const PRIVATE_KEY_PATTERN = new RegExp(
  "-----BEGIN [A-Z0-9 ]*PRIVATE " + "KEY-----",
);
const PUTTY_KEY_PATTERN = /PuTTY-User-Key-File-[0-9]+/;

const API_KEY_PATTERNS: Array<{ desc: string; regex: RegExp }> = [
  {
    desc: "OpenAI/Anthropic-shaped API key",
    regex: new RegExp("\\b" + "sk-" + "[a-zA-Z0-9_-]{20,}\\b"),
  },
  {
    desc: "AWS Access Key",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    desc: "GitHub Token",
    regex: /\bgh[pours]_[a-zA-Z0-9]{30,}\b/,
  },
  {
    desc: "GitHub Fine-Grained PAT",
    regex: /\bgithub_pat_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{59}\b/,
  },
  {
    desc: "Google/Gemini API Key",
    regex: /\bAIza[0-9A-Za-z-_]{35}\b/,
  },
  {
    desc: "Slack Token",
    regex: /\bxox[baprs]-[0-9a-zA-Z-]{10,}\b/,
  },
  {
    desc: "Stripe Key",
    regex: /\b(?:sk|pk)_(?:test|live)_[0-9a-zA-Z]{24,}\b/,
  },
  {
    desc: "Generic API Key Assignment",
    regex:
      /(?:api[_-]?key|secret[_-]?key|auth[_-]?token|access[_-]?token|private[_-]?key)\s*[:=]\s*['"][a-zA-Z0-9_-]{16,}['"]/i,
  },
];

const HOME_PATH_PATTERNS: Array<{ desc: string; regex: RegExp }> = [
  {
    desc: "Windows home path",
    regex: /[a-zA-Z]:[/\\]Users[/\\][a-zA-Z0-9_.-]+/i,
  },
  {
    desc: "Git Bash Windows home path",
    regex: /(?:^|[\s"'`<(=[:])(\/[a-zA-Z]\/Users\/[a-zA-Z0-9_.-]+)/i,
  },
  {
    desc: "macOS home path",
    regex: /(?:^|[\s"'`<(=[:])(\/Users\/[a-zA-Z0-9_.-]+)/,
  },
  {
    desc: "Linux home path",
    regex: /(?:^|[\s"'`<(=[:])(\/home\/[a-zA-Z0-9_.-]+)/,
  },
];

/** More shapes that only matter when reading free text such as a chat (task P15.SS3.SH1.T3). */
const TEXT_SECRET_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi,
  // Named secrets: plain, quoted (`"password": "..."`, escaped JSON), or prefixed (`DB_PASSWORD=...`,
  // `AWS_SECRET_ACCESS_KEY=...`), including short values under 8 characters, while leaving empty quotes
  // and already-redacted `[secret removed]` alone.
  /(?:\\?["'])?(?:[A-Za-z0-9_-]*[_-])?(?:password|passwd|pwd|token|secret|api[_-]?key)(?:[_-](?:access[_-])?key)?(?:\\?["'])?\s*[:=]\s*(?:\\?"(?!\[secret removed\])(?:\\.|[^"\\\n])+?\\?"|\\?'(?!\[secret removed\])(?:\\.|[^'\\\n])+?\\?'|(?!\[secret removed\])[^\s"',;}\\[\]]+)/gi,
  new RegExp(
    "-----BEGIN [A-Z0-9 ]*PRIVATE " +
      "KEY-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE " +
      "KEY-----|$)",
    "g",
  ),
];

/**
 * The text with every secret-shaped run replaced by `[secret removed]`: the API key shapes above, a
 * private key block, a bearer token and a `password=`/`token:` assignment. Used before text read from a
 * past chat is shown or kept, so a secret is never copied into a search answer or a lesson.
 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of TEXT_SECRET_PATTERNS)
    out = out.replace(re, "[secret removed]");
  for (const { regex } of API_KEY_PATTERNS) {
    const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
    out = out.replace(new RegExp(regex.source, flags), "[secret removed]");
  }
  return out;
}

/** True when the text holds something secret-shaped (see `redactSecrets`). */
export function holdsSecret(text: string): boolean {
  return redactSecrets(text) !== text;
}

/**
 * User names that are plainly stand-ins, not a person: a test or doc may write `/Users/me/x`. A real
 * account name (anything not in this list) is still refused. Task P10.SS1.SH1.T182.
 */
const PLACEHOLDER_USERS = new Set([
  "a",
  "captain",
  "dev",
  "fleet",
  "m",
  "me",
  "owner",
  "p",
  "someone",
  "standin",
  "t",
  "test",
  "u",
  "user",
  "x",
]);

/** True when the home path match names a stand-in user (see `PLACEHOLDER_USERS`). */
function isPlaceholderHome(matched: string): boolean {
  const name = matched.split(/[/\\]/).pop() ?? "";
  return PLACEHOLDER_USERS.has(name.toLowerCase());
}

/** A key-shaped test value that says it is made up (the word fake or example, key-of-, or the sk-omlx-/sk-ship- test keys). */
function isMadeUpKey(matched: string): boolean {
  return /fake|example|key-of-|sk-(?:omlx|ship)-/i.test(matched);
}

export function checkLine(
  line: string,
  fileName: string,
  lineNumber: number,
): Violation[] {
  const violations: Violation[] = [];

  // Check private keys
  if (PRIVATE_KEY_PATTERN.test(line)) {
    violations.push({
      file: fileName,
      line: lineNumber,
      type: "private_key",
      description: "Private key detected",
      matchedText: "[REDACTED PRIVATE KEY HEADER]",
    });
  } else if (PUTTY_KEY_PATTERN.test(line)) {
    violations.push({
      file: fileName,
      line: lineNumber,
      type: "private_key",
      description: "PuTTY private key detected",
      matchedText: "[REDACTED PUTTY KEY]",
    });
  }

  // Check API keys
  for (const { desc, regex } of API_KEY_PATTERNS) {
    const match = line.match(regex);
    if (match && !isMadeUpKey(match[0])) {
      violations.push({
        file: fileName,
        line: lineNumber,
        type: "api_key",
        description: desc,
        matchedText: match[0],
      });
      break;
    }
  }

  // Check home paths
  for (const { desc, regex } of HOME_PATH_PATTERNS) {
    const match = line.match(regex);
    if (match && !isPlaceholderHome(match[1] || match[0])) {
      violations.push({
        file: fileName,
        line: lineNumber,
        type: "home_path",
        description: desc,
        matchedText: match[1] || match[0],
      });
      break;
    }
  }

  return violations;
}

export function scanDiff(diffText: string): Violation[] {
  const violations: Violation[] = [];
  const lines = diffText.split("\n");

  let currentFile = "unknown";
  let currentLine = 0;

  for (const rawLine of lines) {
    if (rawLine.startsWith("diff --git ")) {
      const parts = rawLine.split(" ");
      if (parts[3]) {
        currentFile = parts[3].replace(/^b\//, "");
      }
      currentLine = 0;
      continue;
    }

    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      continue;
    }

    if (rawLine.startsWith("@@ ")) {
      const match = rawLine.match(/\+([0-9]+)/);
      if (match?.[1]) {
        currentLine = Number.parseInt(match[1], 10) - 1;
      }
      continue;
    }

    // Process added lines only
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      currentLine++;
      const addedContent = rawLine.slice(1);
      const lineViolations = checkLine(addedContent, currentFile, currentLine);
      violations.push(...lineViolations);
    } else if (!rawLine.startsWith("-")) {
      currentLine++;
    }
  }

  return violations;
}

export function scanStaged(): Violation[] {
  let diffText = "";
  try {
    diffText = execSync("git diff --cached --no-color -U0", {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      // A large staged file (the committed docs site's mermaid.min.js) passes the default 1 MB.
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    console.error("Failed to run git diff --cached:", err);
    return [];
  }

  if (!diffText.trim()) {
    return [];
  }

  return scanDiff(diffText);
}

export function scanFiles(filePaths: string[]): Violation[] {
  const violations: Violation[] = [];
  for (const filePath of filePaths) {
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      continue;
    }
    const content = fs.readFileSync(filePath, "utf-8");
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line !== undefined) {
        violations.push(...checkLine(line, filePath, i + 1));
      }
    }
  }
  return violations;
}

export function main(): number {
  const args = process.argv.slice(2);
  let violations: Violation[] = [];

  if (args.includes("--all")) {
    try {
      const filesOutput = execSync("git ls-files", {
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const files = filesOutput.trim().split("\n").filter(Boolean);
      violations = scanFiles(files);
    } catch (err) {
      console.error("Failed to list git files:", err);
      return 1;
    }
  } else if (args.length > 0 && !args.includes("--staged")) {
    violations = scanFiles(args.filter((a) => !a.startsWith("-")));
  } else {
    violations = scanStaged();
  }

  if (violations.length > 0) {
    console.error("\nSecrets check failed! Found prohibited content:\n");
    for (const v of violations) {
      console.error(
        `  ${v.file}:${v.line} [${v.type}] ${v.description} -> ${v.matchedText}`,
      );
    }
    console.error(
      "\nPlease remove secrets and user home paths before committing.",
    );
    console.error("See docs/what-not-to-commit.md for guidelines.\n");
    return 1;
  }

  console.log("Secrets check passed: no secrets or home paths found.");
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
