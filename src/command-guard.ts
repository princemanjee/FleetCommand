// The command guard's rules (task P17.SS1.SH1.T1; ADR 0007: an accident net, not a sandbox).
// One pure function, `checkCommand`, answers whether a shell command may run. It refuses the
// commands that wreck a machine when an unattended agent gets one wrong: wiping or formatting
// a disk, deleting the root or a home folder, deleting a hosted repository, and fork bombs.
// There are three rule sets: POSIX (Bash, zsh), PowerShell and cmd. `any` (the default, and
// what the hook uses) applies all three, because an agent on Windows can run `cmd /c` from
// Git Bash and `rm -rf` from PowerShell. Commands are split into segments at `; & | ( )`
// and new lines, and the text inside `bash -c`, `powershell -Command` (also -EncodedCommand),
// `cmd /c`, `eval` and `$( )` is checked again. The text of a heredoc that only writes a file is
// data and is not judged (task P30.SS1.SH1.T65). Standard library only.

export type GuardShell = "posix" | "powershell" | "cmd" | "any";

export interface GuardRefusal {
  blocked: true;
  /** A short, stable name for the rule that fired. */
  rule: string;
  /** What the rule protects, in a plain sentence. */
  reason: string;
}
export type GuardVerdict = { blocked: false } | GuardRefusal;

const ALLOWED: GuardVerdict = { blocked: false };

const refuse = (rule: string, reason: string): GuardRefusal => ({
  blocked: true,
  rule,
  reason,
});

// ---- Splitting a command into words --------------------------------------------------------

/** Split into segments of words at unquoted `; & | ( )` and new lines; quotes are removed. */
export function segments(
  text: string,
  escapes = false,
  /** Filled with the segments that read the one before them through a pipe. */
  piped?: Set<string[]>,
): string[][] {
  let pipe = false;
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let has = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (has) words.push(word);
    word = "";
    has = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) {
      out.push(words);
      if (pipe) piped?.add(words);
      pipe = false;
    }
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    // POSIX reading: `\"` is a character, not the end or start of a quote.
    const next = text.charAt(i + 1);
    if (escapes && c === "\\" && quote !== "'" && next !== "") {
      if (quote === null || /["\\$`]/.test(next)) {
        word += next;
        has = true;
        i++;
        continue;
      }
    }
    if (quote !== null) {
      if (c === quote) quote = null;
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (/\s/.test(c) && c !== "\n") endWord();
    else if (c === "|" && text.charAt(i + 1) !== "|") {
      endSegment();
      pipe = true;
    } else if (c === "|") {
      endSegment();
      i++;
    } else if (c === "\n" || c === ";" || c === "&") endSegment();
    else if (c === "(" || c === ")") endSegment();
    else {
      word += c;
      has = true;
    }
  }
  endSegment();
  return out;
}

/** Words that start a clause but are not the program: `then rm -rf /` is `rm -rf /`. */
const CLAUSE_WORDS = new Set([
  "{",
  "}",
  "!",
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "time",
  "&",
  "call",
]);
/** Programs that run the program after their options. */
const WRAPPERS = new Set([
  "sudo",
  "doas",
  "env",
  "command",
  "nohup",
  "nice",
  "exec",
  "builtin",
  "start",
  "start-process",
]);
const WRAPPER_VALUED = new Set(["-u", "-g", "-n", "-c"]);

/** The program's plain name: no folder, no `.exe`, lower case, no leading backslash. */
function programName(word: string): string {
  const base = word.replace(/^\\+/, "").split(/[\\/]/).pop() ?? word;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");
}

/** Drop clause words, wrappers and `VAR=value` prefixes: what is left starts at the program. */
function stripToProgram(words: string[]): string[] {
  let w = words.slice();
  for (let guard = 0; guard < 16 && w.length > 0; guard++) {
    const first = w[0] as string;
    const lower = first.toLowerCase();
    if (CLAUSE_WORDS.has(lower)) {
      w = w.slice(1);
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      w = w.slice(1);
      continue;
    }
    if (WRAPPERS.has(programName(first))) {
      w = w.slice(1);
      while (w.length > 0 && (w[0] as string).startsWith("-")) {
        const flag = (w[0] as string).toLowerCase();
        w = w.slice(WRAPPER_VALUED.has(flag) ? 2 : 1);
      }
      continue;
    }
    break;
  }
  return w;
}

// ---- Paths nobody should delete -----------------------------------------------------------

/** A target as one comparable string: no quotes, one slash style, no trailing `/`, `/*` or `/.`. */
function normalizeTarget(raw: string): string {
  let t = raw.trim().toLowerCase().replace(/\\/g, "/");
  t = t.replace(/\/(\*|\.)*$/, "").replace(/\/+$/, "");
  while (t.endsWith("/*") || t.endsWith("/.")) t = t.slice(0, -2);
  return t.replace(/\/+/g, "/");
}

const POSIX_SYSTEM = new Set([
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/home",
  "/lib",
  "/lib64",
  "/opt",
  "/proc",
  "/root",
  "/sbin",
  "/sys",
  "/usr",
  "/var",
  "/users",
  "/system",
  "/library",
  "/applications",
  "/volumes",
]);
const HOME_WORDS = new Set([
  "~",
  "$home",
  "${home}",
  "%userprofile%",
  "%homepath%",
  "%homedrive%",
  "$env:userprofile",
  "$env:homepath",
  "${env:userprofile}",
  "$env:systemroot",
  "$env:windir",
  "$env:systemdrive",
  "$env:programfiles",
  "%systemroot%",
  "%windir%",
  "%systemdrive%",
  "%programfiles%",
]);
const WINDOWS_SYSTEM = new Set([
  "c:/windows",
  "c:/users",
  "c:/program files",
  "c:/program files (x86)",
  "c:/programdata",
  "c:/documents and settings",
]);

/** Why deleting this target would be a disaster, or null when it is an ordinary path. */
export function catastrophicTarget(raw: string): string | null {
  const t = normalizeTarget(raw);
  if (t === "" && /^[\\/]+[*.]*$/.test(raw.trim())) return "the root folder";
  if (t === "") return null;
  if (HOME_WORDS.has(t)) return "a home or system folder";
  if (t === "~" || /^~[^/]*$/.test(t)) return "a home folder";
  if (/^\/(home|users)\/[^/]+$/.test(t)) return "a home folder";
  if (/^\/(var\/)?root$/.test(t)) return "the root user's home";
  if (POSIX_SYSTEM.has(t)) return "a system folder";
  if (/^[a-z]:$/.test(t)) return "a drive root";
  if (/^[a-z]:\/(\*|\.)?$/.test(raw.trim().toLowerCase().replace(/\\/g, "/")))
    return "a drive root";
  if (WINDOWS_SYSTEM.has(t)) return "a Windows system folder";
  if (/^c:\/users\/[^/]+$/.test(t)) return "a home folder";
  if (/^\$env:(userprofile|homedrive)$/.test(t)) return "a home folder";
  return null;
}

// ---- Heredocs that only write a file -------------------------------------------------------
//
// The text of a heredoc is left unjudged only when this is sure of it: every line outside the
// heredocs is made of `cat` or `tee` writing a plainly named file, `mkdir` and `cd`, joined by
// `;` or `&&`, and the delimiter is a plain word. Anything else (a pipe, an expansion, another
// program, an odd character) is doubt, and then the whole command is judged.

interface Token {
  op?: string;
  /** The word as written, quotes included. */
  raw: string;
}

const TOKEN =
  /[ \t]+|(&&|;|>>|>|<<-|<<)|((?:[A-Za-z0-9_./@+=:,%~-]|'[^']*'|"[^"$`\\]*")+)/y;

/** The words and operators of one line, or null when it holds anything else. */
function plainTokens(line: string): Token[] | null {
  const out: Token[] = [];
  const re = new RegExp(TOKEN);
  while (re.lastIndex < line.length) {
    const at = re.lastIndex;
    // A comment, where a word would start.
    if (line.charAt(at) === "#" && (at === 0 || /[ \t;]/.test(line[at - 1]!)))
      break;
    const m = re.exec(line);
    if (m === null) return null;
    if (m[1] !== undefined) out.push({ op: m[1], raw: m[1] });
    else if (m[2] !== undefined) out.push({ raw: m[2] });
  }
  return out;
}

interface Heredoc {
  strip: boolean;
  delim: string;
  quoted: boolean;
}

const unquoted = (raw: string): string => raw.replace(/["']/g, "");

/** A name that is surely a file: not a flag and nothing under a `dev` folder. */
function isFileName(name: string): boolean {
  return name !== "" && !name.startsWith("-") && !/(^|\/)dev(\/|$)/i.test(name);
}

/** Files that something runs later: their text is a command, so it stays judged. */
const RUNS_LATER: RegExp[] = [
  /\.(sh|bash|zsh|fish|command|ps1|psm1|cmd|bat|plist)$/i,
  /(^|\/)\.(bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zshenv|zprofile|zlogin|zlogout|kshrc)$/i,
  /(^|\/)etc\/profile(\.d\/|$)/i,
  /(^|\/)(\.husky|\.githooks|\.git\/(.*\/)?hooks)\//i,
  /(^|\/)(cron|cron\.(d|daily|hourly|weekly|monthly)|crontabs?)(\/|$)/i,
  /(^|\/)Launch(Agents|Daemons)\//i,
];

/** Whether the file, seen from the folders `cd` went to, is one that runs later. */
function runsLater(cwd: string[], file: string): boolean {
  const path = [...cwd, file].join("/").replace(/\/(\.?\/)+/g, "/");
  return RUNS_LATER.some((re) => re.test(path));
}

/** The heredocs of one command that only writes files, or null when it may do anything else. */
function writerDocs(command: Token[], cwd: string[]): Heredoc[] | null {
  const words: string[] = [];
  const targets: string[] = [];
  const docs: Heredoc[] = [];
  for (let i = 0; i < command.length; i++) {
    const t = command[i] as Token;
    if (t.op === undefined) {
      words.push(unquoted(t.raw));
      continue;
    }
    const next = command[++i];
    if (next === undefined || next.op !== undefined) return null;
    if (t.op === ">" || t.op === ">>") targets.push(unquoted(next.raw));
    else {
      const d = /^(['"]?)([A-Za-z_]\w*)\1$/.exec(next.raw);
      if (d === null) return null;
      docs.push({
        strip: t.op === "<<-",
        delim: d[2] as string,
        quoted: d[1] !== "",
      });
    }
  }
  const [prog, ...args] = words;
  const none = targets.length === 0 && docs.length === 0;
  if (prog === undefined) return none ? [] : null;
  if (prog === "mkdir") return none ? [] : null;
  if (prog === "cd") {
    if (!none || args.length !== 1 || !isFileName(args[0] as string))
      return null;
    cwd.push(args[0] as string);
    return [];
  }
  if (docs.length !== 1) return null;
  const written = prog === "tee" ? args.filter((a) => a !== "-a") : targets;
  if (written.some((f) => runsLater(cwd, f))) return null;
  if (prog === "cat")
    return args.length === 0 &&
      targets.length === 1 &&
      isFileName(targets[0] as string)
      ? docs
      : null;
  if (prog === "tee") {
    const files = args[0] === "-a" ? args.slice(1) : args;
    return files.length > 0 &&
      files.every(isFileName) &&
      targets.every((f) => f === "/dev/null")
      ? docs
      : null;
  }
  return null;
}

/** The heredocs one line starts, in order, or null when the line is not surely harmless. */
function lineDocs(line: string, cwd: string[]): Heredoc[] | null {
  const tokens = plainTokens(line);
  if (tokens === null) return null;
  const out: Heredoc[] = [];
  let command: Token[] = [];
  for (const t of [...tokens, { op: ";", raw: ";" }]) {
    if (t.op !== ";" && t.op !== "&&") {
      command.push(t);
      continue;
    }
    const docs = writerDocs(command, cwd);
    if (docs === null) return null;
    out.push(...docs);
    command = [];
  }
  return out;
}

/** The command without the text of its heredocs when all it does is write them to files. */
function withoutFileText(text: string): string {
  // A carriage return is part of bash's delimiter: do not guess.
  if (text.includes("\r")) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  const cwd: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const docs = lineDocs(line, cwd);
    if (docs === null) return text;
    kept.push(line);
    for (const doc of docs) {
      let end = i + 1;
      while (end < lines.length) {
        const l = lines[end] as string;
        if ((doc.strip ? l.replace(/^\t+/, "") : l) === doc.delim) break;
        end++;
      }
      // No end line: nothing is certain, so nothing is left out.
      if (end === lines.length) return text;
      // Unquoted, the shell expands the text and joins lines ended by a backslash.
      const body = lines.slice(i + 1, end).join("\n");
      if (!doc.quoted && /[$`]|\\(\n|$)/.test(body)) return text;
      kept.push(lines[end] as string);
      i = end;
    }
  }
  return kept.join("\n");
}

// ---- Text written by echo or printf and then run -------------------------------------------

const SHELL_NAMES =
  /^(sh|bash|zsh|dash|ksh|fish|source|pwsh|powershell|cmd|busybox|xargs)$/;

/** Whether a command other than `writer` runs `file`, or feeds it to a shell. */
function runsFile(all: string[][], writer: string[], file: string): boolean {
  const base = (f: string) => f.split("/").pop() ?? f;
  return all.some((words) => {
    if (words === writer) return false;
    const w = stripToProgram(words.flatMap((x) => x.split(/[<>]/))).filter(
      (x) => x !== "",
    );
    const first = w[0] ?? "";
    if (first.includes("/") && base(first) === base(file)) return true;
    if (first !== "." && !w.some((x) => SHELL_NAMES.test(programName(x))))
      return false;
    const args = w.slice(1).filter((a) => !isFlag(a));
    return (
      args.length === 0 ||
      args.some((a) => /[*?[]/.test(a) || a.includes(base(file)))
    );
  });
}

/** The words of each `echo` or `printf` whose output goes to a file that the command then runs. */
function writtenAndRun(all: string[][]): string[] {
  return all.flatMap((words) => {
    const w = stripToProgram(words);
    if (!/^(echo|printf)$/.test(programName(w[0] ?? ""))) return [];
    const files = w.flatMap((x, i) => {
      const m = />>?([^<>]*)$/.exec(x);
      if (m === null) return [];
      return [m[1] || (w[i + 1] ?? "")].filter((f) => f !== "");
    });
    return files.some((f) => runsFile(all, words, f))
      ? w.slice(1).map((a) => a.replace(/\\n/g, "\n"))
      : [];
  });
}

/**
 * The words of each `echo` or `printf` piped, directly or through other commands, into a shell
 * that reads its standard input.
 */
function pipedToShell(text: string): string[] {
  const piped = new Set<string[]>();
  const all = segments(text.replace(/\d*>&\d+/g, " "), false, piped);
  return all.flatMap((words, i) => {
    const w = stripToProgram(words);
    if (!/^(echo|printf)$/.test(programName(w[0] ?? ""))) return [];
    for (const next of all.slice(i + 1)) {
      if (next.join("") === "}") continue;
      if (!piped.has(next)) return [];
      if (!readsStdinAsShell(next)) continue;
      const args = w.slice(1).map((a) => a.replace(/\\n/g, "\n"));
      const said = args.slice(args.findIndex((a) => !a.startsWith("-")));
      return [...said, said.join(" ")];
    }
    return [];
  });
}

/** Whether this stage of a pipeline is a shell that runs what it is fed. */
function readsStdinAsShell(words: string[]): boolean {
  let w = stripToProgram(words);
  const lead = programName(w[0] ?? "");
  if (lead === "xargs") return w.some((x) => SHELL_NAMES.test(programName(x)));
  if (/^(timeout|busybox|stdbuf|setsid)$/.test(lead)) {
    const at = w.findIndex((x, i) => i > 0 && SHELL_NAMES.test(programName(x)));
    w = at < 0 ? [] : w.slice(at);
  }
  const shell = programName(w[0] ?? "");
  if (!SHELL_NAMES.test(shell) || shell === "source") return false;
  return (
    w.includes("-s") ||
    w.slice(1).every((a) => isFlag(a) || a === "-" || a === "/dev/stdin")
  );
}

// ---- The rules -----------------------------------------------------------------------------

const DELETE_PROGRAMS = new Set([
  "rm",
  "rmdir",
  "rd",
  "del",
  "erase",
  "remove-item",
  "ri",
  "unlink",
]);

function isRecursiveFlag(arg: string): boolean {
  const a = arg.toLowerCase();
  if (/^-[a-z]*r[a-z]*$/.test(a) && !a.startsWith("--")) {
    // `-r`, `-rf`, `-fr`: POSIX; or a PowerShell `-r` / `-rec` / `-recurse` abbreviation.
    return /^-[a-z]{1,4}$/.test(a) || "-recurse".startsWith(a);
  }
  if (a === "--recursive") return true;
  return a === "/s";
}

function isFlag(arg: string): boolean {
  if (arg.startsWith("-") && arg.length > 1) return true;
  return /^\/[a-z](:\w+)?$/i.test(arg);
}

function deleteRule(prog: string, args: string[]): GuardVerdict {
  const lower = args.map((a) => a.toLowerCase());
  const recursive = args.some(isRecursiveFlag);
  const preserveOff = lower.includes("--no-preserve-root");
  for (const a of args) {
    if (isFlag(a)) continue;
    for (const part of a.split(",")) {
      const what = catastrophicTarget(part);
      if (what === null) continue;
      if (recursive || preserveOff)
        return refuse(
          "delete-protected-folder",
          `it would delete ${what} (${part})`,
        );
      if (prog === "rm" && /[*]$/.test(part.trim()) && what !== null)
        return refuse(
          "delete-protected-folder",
          `it would delete everything in ${what} (${part})`,
        );
    }
  }
  return ALLOWED;
}

const DISK_DEVICE =
  /^(\/dev\/(sd|hd|vd|xvd|nvme|mmcblk|disk|rdisk|md|dm-|mapper\/|loop)|\\\\\.\\(physicaldrive|[a-z]:))/i;

function isDiskDevice(path: string): boolean {
  return DISK_DEVICE.test(path.replace(/^["']|["']$/g, ""));
}

const DISK_PROGRAMS: Record<string, string> = {
  wipefs: "wipes a disk's signatures",
  blkdiscard: "discards a whole disk",
  sgdisk: "rewrites a disk's partition table",
  "format-volume": "formats a volume",
  "clear-disk": "wipes a disk",
  "remove-partition": "removes a partition",
  "initialize-disk": "initialises (wipes) a disk",
  "reset-physicaldisk": "resets a physical disk",
  diskpart: "runs disk partitioning",
  mke2fs: "makes a file system (formats)",
};

function diskRule(prog: string, args: string[]): GuardVerdict {
  const lower = args.map((a) => a.toLowerCase());
  if (/^mkfs(\..+)?$/.test(prog) || prog === "mkswap" || prog === "newfs")
    return refuse("format-disk", `${prog} formats a disk or partition`);
  // Own keys only: `constructor` is a member of every object, not a disk program.
  if (Object.hasOwn(DISK_PROGRAMS, prog))
    return refuse("format-disk", `${prog} ${DISK_PROGRAMS[prog]}`);
  if (prog === "dd") {
    const of = args.find((a) => /^of=/i.test(a));
    if (of !== undefined && isDiskDevice(of.slice(3)))
      return refuse("wipe-disk", `dd would overwrite the disk ${of.slice(3)}`);
  }
  if (prog === "shred" || prog === "cat" || prog === "cp" || prog === "tee") {
    if (args.some((a) => !isFlag(a) && isDiskDevice(a)) && prog !== "cat")
      return refuse("wipe-disk", `${prog} would overwrite a disk device`);
  }
  if (prog === "format") {
    // cmd's format: `format D:` or `format /fs:ntfs D:`.
    if (args.some((a) => /^[a-z]:\\?$/i.test(a)))
      return refuse("format-disk", "format would erase a drive");
  }
  if (prog === "diskutil") {
    const sub = lower[0] ?? "";
    if (
      /^(erasedisk|erasevolume|reformat|partitiondisk|zerodisk|randomdisk|secureerase|eraseblock)$/.test(
        sub,
      ) ||
      (sub === "apfs" && /^(deletecontainer|erasevolume)$/.test(lower[1] ?? ""))
    )
      return refuse("wipe-disk", `diskutil ${sub} erases a disk or volume`);
  }
  if (prog === "cipher" && lower.some((a) => /^\/w:?/.test(a)))
    return refuse(
      "wipe-disk",
      "cipher /w overwrites all free space on a drive",
    );
  if (
    prog === "parted" &&
    lower.some((a) => ["mklabel", "mkpart", "rm", "mkfs"].includes(a))
  )
    return refuse("format-disk", "parted would rewrite the partition table");
  return ALLOWED;
}

function recursiveOwnRule(prog: string, args: string[]): GuardVerdict {
  if (prog === "chmod" || prog === "chown" || prog === "chgrp") {
    if (
      !args.some(
        (a) => a === "-R" || a === "--recursive" || /^-[a-zA-Z]*R/.test(a),
      )
    )
      return ALLOWED;
    for (const a of args) {
      if (isFlag(a)) continue;
      const what = catastrophicTarget(a);
      if (what !== null)
        return refuse(
          "change-protected-folder",
          `${prog} -R on ${what} (${a}) would break the machine`,
        );
    }
  }
  if (prog === "find") {
    const paths: string[] = [];
    for (const a of args) {
      if (a.startsWith("-") || a === "!" || a === "(") break;
      paths.push(a);
    }
    const deleting =
      args.includes("-delete") ||
      (args.includes("-exec") && args.some((a) => programName(a) === "rm"));
    for (const p of paths) {
      const what = catastrophicTarget(p);
      if (what !== null && deleting)
        return refuse(
          "delete-protected-folder",
          `find would delete the contents of ${what} (${p})`,
        );
    }
  }
  return ALLOWED;
}

const REPO_ENDPOINT =
  /(^|\/\/api\.github\.com\/|^\/?)repos\/[^/\s]+\/[^/\s?]+\/?$|\/api\/v\d\/projects\/[^/\s?]+\/?$|^\/?projects\/[^/\s?]+\/?$/i;

function hostedRepoRule(prog: string, args: string[]): GuardVerdict {
  const lower = args.map((a) => a.toLowerCase());
  if (
    (prog === "gh" || prog === "glab" || prog === "hub") &&
    lower[0] === "repo" &&
    lower[1] === "delete"
  )
    return refuse(
      "delete-hosted-repo",
      `${prog} repo delete deletes a hosted repository`,
    );
  if (prog === "hub" && lower[0] === "delete")
    return refuse(
      "delete-hosted-repo",
      "hub delete deletes a hosted repository",
    );
  if (prog === "az" && lower[0] === "repos" && lower[1] === "delete")
    return refuse(
      "delete-hosted-repo",
      "az repos delete deletes a hosted repository",
    );
  const methodDelete = args.some((a, i) => {
    const l = a.toLowerCase();
    if (
      /^-x ?delete$/.test(l) ||
      l === "-xdelete" ||
      l === "--request=delete" ||
      l === "--method=delete" ||
      l === "-method=delete"
    )
      return true;
    const prev = (args[i - 1] ?? "").toLowerCase();
    return (
      l === "delete" &&
      ["-x", "--request", "--method", "-method"].includes(prev)
    );
  });
  if (
    methodDelete &&
    [
      "gh",
      "glab",
      "curl",
      "wget",
      "http",
      "invoke-restmethod",
      "irm",
      "invoke-webrequest",
      "iwr",
    ].includes(prog) &&
    args.some((a) => REPO_ENDPOINT.test(a.replace(/^["']|["']$/g, "")))
  )
    return refuse(
      "delete-hosted-repo",
      "this API call deletes a hosted repository",
    );
  return ALLOWED;
}

function guardOffRule(prog: string, args: string[]): GuardVerdict {
  const lower = args.map((a) => a.toLowerCase());
  if (prog === "fleetctl" && lower[0] === "guard" && lower[1] === "off")
    return refuse(
      "guard-off",
      "turning the command guard off is the owner's setting alone",
    );
  return ALLOWED;
}

// Whole-text rules: shapes a word-by-word reading would miss.
const FORK_BOMBS: [RegExp, string][] = [
  [
    /([^\s(){}|&;'"]+)\s*\(\s*\)\s*\{[^}]*?\1\s*\|\s*\1[^}]*?&/,
    "a fork bomb (a function that pipes into itself in the background)",
  ],
  [/%0\s*\|\s*%0/, "a batch fork bomb (%0|%0)"],
  [
    /\b(while|for)\b[^{]*\{[^}]*\bstart(-process)?\s+(powershell|pwsh|cmd)\b/i,
    "a loop that starts shells without end",
  ],
  [/\bfork\s+while\s+fork\b/, "a fork bomb (fork while fork)"],
  [
    /while\s*\(?\s*(1|true)\s*\)?\s*:?\s*os\.fork\(\)/i,
    "a fork bomb (os.fork loop)",
  ],
];
const DISK_REDIRECT =
  />\s*\/dev\/(sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|disk\d|rdisk\d)/i;

const SHELL_C = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);

function appliesTo(rule: "posix" | "powershell" | "cmd", shell: GuardShell) {
  return shell === "any" || shell === rule;
}

const MATCH_SHOWN = 120;

/** The refusal with the words that matched added to its reason. */
function matching(v: GuardRefusal, words: string): GuardRefusal {
  const shown =
    words.length > MATCH_SHOWN ? `${words.slice(0, MATCH_SHOWN)}...` : words;
  return refuse(v.rule, `${v.reason}; matched: \`${shown}\``);
}

function checkSegment(
  words: string[],
  shell: GuardShell,
  depth: number,
): GuardVerdict {
  const w = stripToProgram(words);
  if (w.length === 0) return ALLOWED;
  const prog = programName(w[0] as string);
  const args = w.slice(1);

  // Nested shells: the text they run is checked as a command of its own.
  if (SHELL_C.has(prog)) {
    const i = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
    if (i >= 0 && args[i + 1] !== undefined)
      return checkText(args.slice(i + 1).join(" "), shell, depth + 1);
  }
  if (POWERSHELLS.has(prog)) {
    const i = args.findIndex((a) =>
      /^-(c|co|com|comm|comma|comman|command|encodedcommand|e|ec|enc)$/i.test(
        a,
      ),
    );
    if (i >= 0 && args[i + 1] !== undefined) {
      const flag = (args[i] as string).toLowerCase();
      let text = args.slice(i + 1).join(" ");
      if (flag.startsWith("-e")) {
        try {
          text = Buffer.from(text, "base64").toString("utf16le");
        } catch {
          return ALLOWED;
        }
      }
      return checkText(text, shell, depth + 1);
    }
  }
  if (prog === "cmd") {
    const i = args.findIndex((a) => /^\/[ck]$/i.test(a));
    if (i >= 0) return checkText(args.slice(i + 1).join(" "), shell, depth + 1);
  }
  if (prog === "eval" || prog === "invoke-expression" || prog === "iex")
    return checkText(args.join(" "), shell, depth + 1);

  if (DELETE_PROGRAMS.has(prog)) {
    const ok =
      prog === "rm" || prog === "unlink"
        ? appliesTo("posix", shell) || appliesTo("powershell", shell)
        : prog === "remove-item" || prog === "ri"
          ? appliesTo("powershell", shell)
          : appliesTo("cmd", shell) || appliesTo("powershell", shell);
    if (ok) {
      const v = deleteRule(prog, args);
      if (v.blocked) return v;
    }
  }
  const checks = [
    diskRule(prog, args),
    recursiveOwnRule(prog, args),
    hostedRepoRule(prog, args),
    guardOffRule(prog, args),
  ];
  for (const v of checks) if (v.blocked) return v;
  return ALLOWED;
}

function checkText(
  text: string,
  shell: GuardShell,
  depth: number,
): GuardVerdict {
  if (depth > 4 || text.trim() === "") return ALLOWED;
  // Only the outermost command: a nested shell's output may be piped on by the one around it.
  if (depth === 0 && appliesTo("posix", shell) && text.includes("<<"))
    text = withoutFileText(text);
  for (const [re, what] of FORK_BOMBS) {
    const m = re.exec(text);
    if (m) return matching(refuse("fork-bomb", `it is ${what}`), m[0]);
  }
  const redirect = DISK_REDIRECT.exec(text);
  if (redirect)
    return matching(
      refuse("wipe-disk", "it writes straight onto a disk device"),
      redirect[0],
    );
  for (const m of text.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) {
    const inner = m[1] ?? m[2] ?? "";
    const v = checkText(inner, shell, depth + 1);
    if (v.blocked) return v;
  }
  const all = segments(text);
  for (const written of [...writtenAndRun(all), ...pipedToShell(text)]) {
    const v = checkText(written, shell, depth + 1);
    if (v.blocked) return v;
  }
  // PowerShell and cmd do not escape with `\`, so the plain reading stays and this one adds to it.
  if (/\\["']/.test(text) && appliesTo("posix", shell))
    all.push(...segments(text, true));
  for (const words of all) {
    const v = checkSegment(words, shell, depth);
    // A nested shell's refusal already names its own words.
    if (v.blocked)
      return v.reason.includes("; matched: ")
        ? v
        : matching(v, words.join(" "));
  }
  return ALLOWED;
}

/** Whether `command` may run. `shell` picks the rule set; `any` (the default) applies all three. */
export function checkCommand(
  command: string,
  shell: GuardShell = "any",
): GuardVerdict {
  return checkText(command, shell, 0);
}

/** The words a refusal tells the agent: do not retry, report blocked. */
export function refusalMessage(v: GuardRefusal, task?: string): string {
  const key = "guard-refused";
  const report = `fleetctl report blocked "command guard refused: ${v.rule}" --key ${key}`;
  return [
    `Command guard: refused. Rule ${v.rule}: ${v.reason}.`,
    "Do not retry this command or look for another way round it.",
    `Report it as blocked and wait for the supervisor: ${report}`,
    ...(task === undefined ? [] : [`(task ${task})`]),
  ].join(" ");
}
