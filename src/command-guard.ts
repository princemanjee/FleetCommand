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
export function segments(text: string): string[][] {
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
    if (words.length > 0) out.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quote !== null) {
      if (c === quote) quote = null;
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (/\s/.test(c) && c !== "\n") endWord();
    else if (c === "\n" || c === ";" || c === "&" || c === "|") endSegment();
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

/** Scan one line outside any heredoc: the line with quoted text and comments blanked (same
 * length), and the quote still open at its end. */
function maskLine(
  line: string,
  open: string | null,
): { masked: string; quote: string | null } {
  let masked = "";
  let quote = open;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (c === "\\" && quote !== "'") {
      masked += "  ".slice(0, line.length - i);
      i++;
    } else if (quote !== null) {
      if (c === quote) quote = null;
      masked += quote === null ? c : " ";
    } else if (c === "#" && (i === 0 || /[\s;&|()]/.test(line.charAt(i - 1)))) {
      masked += " ".repeat(line.length - i);
      break;
    } else {
      if (c === "'" || c === '"') quote = c;
      masked += c;
    }
  }
  return { masked, quote };
}

interface Heredoc {
  at: number;
  strip: boolean;
  delim: string;
  quoted: boolean;
}

/** The heredocs a line starts, or null when one of its `<<` has a delimiter this cannot be sure
 * bash reads the same way (`E"O"F`, `E\OF`, `E:F`, `EOF$x`). */
function heredocsOn(line: string, masked: string): Heredoc[] | null {
  const out: Heredoc[] = [];
  for (const m of masked.matchAll(/(?<!<)<<(?!<)(-?)[ \t]*/g)) {
    const d =
      /^(?:'([A-Za-z_][\w.-]*)'|"([A-Za-z_][\w.-]*)"|(\\?)([A-Za-z_][\w.-]*))(?=$|[ \t;&|<>])/.exec(
        line.slice(m.index + m[0].length),
      );
    if (d === null) return null;
    out.push({
      at: m.index,
      strip: m[1] === "-",
      delim: (d[1] ?? d[2] ?? d[4]) as string,
      quoted: d[4] === undefined || d[3] !== "",
    });
  }
  return out;
}

/**
 * Whether the command around the heredoc bodies is plain enough to be read line by line. A
 * substitution, a group or a compound command can run or pipe on what a heredoc wrote, and `$'`,
 * `$[`, `((` or a continued line change what the quotes and `<<` mean.
 */
function isPlain(lines: string[], masked: string[]): boolean {
  if (/`|\$(?![A-Za-z_]|\{[A-Za-z_]\w*\})/.test(lines.join("\n"))) return false;
  if (lines.some((l) => /\\\s*$/.test(l))) return false;
  return masked.every(
    (l) =>
      !/[(){}[\]]/.test(l.replace(/\$\{\w+\}/g, "")) &&
      !/(^|[\s;&|])(if|for|while|until|case|select|function|coproc|alias|eval|trap)($|[\s;&|])/.test(
        l,
      ),
  );
}

/**
 * The files a heredoc's text lands in, when that is all that happens to it: `cat` or `tee` reads
 * it and writes files. Empty for everything else (a shell or interpreter reads it, a pipe takes
 * it on, it goes to the terminal or a device), and then the text is judged as a command.
 */
function filesWritten(line: string, masked: string, doc: Heredoc): string[] {
  let from = 0;
  for (const m of masked.slice(0, doc.at).matchAll(/[;&|()]/g))
    from = m.index + 1;
  const rest = /&&|\|\||;|(?<![>])&(?!>)/.exec(masked.slice(doc.at));
  const to = rest === null ? line.length : doc.at + rest.index;
  const pipeline = segmentsOfPipeline(
    line.slice(from, to),
    masked.slice(from, to),
  );
  const files: string[] = [];
  for (const [n, part] of pipeline.entries()) {
    const redirects = [
      // Standard output only: `2>err.log` leaves the text on the terminal or a pipe.
      ...part.matchAll(
        /(?<![<>]|(?:^|\s)[02-9])>>?\|?[ \t]*("[^"]*"|'[^']*'|[^\s<>]+)/g,
      ),
    ].map((m) => m[1] as string);
    const words = (
      segments(
        part.replace(/\d*(<<-?|>>?)[ \t]*("[^"]*"|'[^']*'|[^\s<>]+)/g, " "),
      )[0] ?? []
    ).filter((w) => w !== "");
    const prog = programName(stripToProgram(words)[0] ?? "");
    if (prog !== "tee" && !(prog === "cat" && n === 0)) return [];
    if (prog === "tee")
      files.push(
        ...stripToProgram(words)
          .slice(1)
          .filter((w) => !isFlag(w)),
      );
    files.push(...redirects.map((r) => r.replace(/^["']|["']$/g, "")));
  }
  if (files.some((f) => f.startsWith("&"))) return [];
  return files.filter((f) => !f.startsWith("/dev/"));
}

/** The commands of one pipeline, split at the unquoted `|`. */
function segmentsOfPipeline(line: string, masked: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of masked.matchAll(/(?<!>)\|/g)) {
    out.push(line.slice(from, m.index));
    from = m.index + 1;
  }
  out.push(line.slice(from));
  return out;
}

/** Programs that run a file they are given (`chmod` is the step before running it). */
const RUNS_FILES =
  /^(sh|bash|zsh|dash|ksh|fish|source|\.|pwsh|powershell|cmd|chmod|xargs)$/;

/** Whether the command also runs one of these files: then what was written is a command. */
function runsAny(command: string, files: string[]): boolean {
  const base = (f: string) => f.split("/").pop() ?? f;
  const names = new Set(files.map(base));
  return segments(command).some((words) => {
    const w = stripToProgram(words);
    const first = w[0] ?? "";
    if (first.includes("/") && names.has(base(first))) return true;
    // `$SHELL x.sh`: a program named by a variable may be a shell.
    if (first.startsWith("$") && w.slice(1).some((a) => names.has(base(a))))
      return true;
    // A shell may stand behind another program (`timeout 5 sh x.sh`); `.` only leads.
    const at =
      first === "."
        ? 0
        : w.findIndex((x) => x !== "." && RUNS_FILES.test(programName(x)));
    if (at < 0) return false;
    const runner = first === "." ? "." : programName(w[at] as string);
    // A shell with nothing named reads its input: `cat x.sh | sh`.
    const args = w.slice(at + 1).filter((a) => !isFlag(a));
    return (
      runner === "xargs" ||
      args.length === 0 ||
      args.some((a) => /[*?[]/.test(a) || names.has(base(a)))
    );
  });
}

/**
 * The command without the text of the heredocs that only write a file. With an unquoted
 * delimiter the shell still runs `$( )` and backticks, so such text is judged whole.
 */
function withoutFileText(text: string): string {
  // A carriage return is part of bash's delimiter: do not guess.
  if (text.includes("\r")) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  const outside: string[] = [];
  const masked: string[] = [];
  const dropped: { files: string[]; body: string }[] = [];
  let quote: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const startedIn: string | null = quote;
    const scan = maskLine(line, quote);
    quote = scan.quote;
    kept.push(line);
    outside.push(line);
    masked.push(scan.masked);
    const docs = heredocsOn(line, scan.masked);
    if (docs === null) return text;
    for (const doc of docs) {
      let end = i + 1;
      while (end < lines.length) {
        const l = lines[end] as string;
        if ((doc.strip ? l.replace(/^\t+/, "") : l) === doc.delim) break;
        end++;
      }
      // No end line: nothing is certain, so nothing is left out.
      if (end === lines.length) return text;
      const body = lines.slice(i + 1, end).join("\n");
      // Unquoted, the shell runs `$( )` in the text and joins lines ended by a backslash.
      const expands = !doc.quoted && /\$[([]|`|\\(\n|$)/.test(body);
      const files =
        !expands && startedIn === null && quote === null
          ? filesWritten(line, scan.masked, doc)
          : [];
      if (files.length === 0) kept.push(...lines.slice(i + 1, end));
      else dropped.push({ files, body });
      kept.push(lines[end] as string);
      i = end;
    }
  }
  if (!isPlain(outside, masked)) return text;
  const out = kept.join("\n");
  const run = dropped.filter((d) => runsAny(out, d.files));
  return [out, ...run.map((d) => d.body)].join("\n");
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
  for (const words of segments(text)) {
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
