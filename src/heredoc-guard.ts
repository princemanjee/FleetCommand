// The edit guard (task P10.SS1.SH1.T146): the owner's rule "use the edit tool or a patch file for
// scripted edits, never a shell heredoc", put into code because it failed again and again in
// words. One pure function, `checkHeredocWrite`, answers whether a shell command writes a file
// through a heredoc (`<<EOF`, `<<-'EOF'`), a bash here-string (`<<<`) or a PowerShell here-string
// (`@' ... '@`, `@" ... "@`). It refuses:
//   - a heredoc or here-string whose command redirects into a file (`cat > f <<EOF`, `cat <<EOF >> f`)
//     or tees into one (`tee f <<EOF`, `cat <<EOF | tee -a f`);
//   - a PowerShell here-string written by Set-Content, Add-Content, Out-File, Tee-Object,
//     New-Item -Value, [IO.File]::Write*/Append* or a `>` redirect;
//   - an interpreter fed a script through one (`python - <<PY`, `node <<JS`, `@'...'@ | python -`)
//     whose script writes a file (open(..., 'w'), write_text, writeFileSync, Set-Content, `>` ...).
// A write whose target is plainly outside the repository and the working folder (an absolute
// path elsewhere, a temp folder, /dev/...) is let through; a target it cannot place is treated
// as inside. A heredoc that writes nothing (`git commit -F - <<EOF`, `python - <<PY` that only
// reads) is let through. Standard library only.

export interface HeredocRefusal {
  blocked: true;
  rule: "heredoc-file-write";
  reason: string;
}
export type HeredocVerdict = { blocked: false } | HeredocRefusal;

const ALLOWED: HeredocVerdict = { blocked: false };

/** Programs that run a script given on standard input or in a here-string. */
const INTERPRETERS =
  /^(python[0-9.]*|py|node|nodejs|bun|deno|perl|ruby|php|sh|bash|zsh|dash|ksh|fish|pwsh|powershell|osascript|lua|Rscript)(\.exe)?$/i;

/** Signs that a script writes a file, in the languages agents reach for. */
const SCRIPT_WRITES: RegExp[] = [
  /\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?[rbt]*['"][rbt]*[wax]/, // Python open(path, 'w' | 'a' | 'x' | 'r+')
  /\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?['"]r\+/,
  /\.write_(text|bytes)\s*\(/, // pathlib
  /\bfileinput\b[\s\S]*\binplace\s*=\s*True/,
  /\b(shutil\.(copy\w*|move)|os\.(replace|rename))\s*\(/,
  /\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|renameSync)\s*\(/, // Node
  /\bBun\.write\s*\(/,
  /\bDeno\.write(Text)?File(Sync)?\s*\(/,
  /\bFile\.(write|open\s*\([^)]*['"][wa])/, // Ruby
  /\bopen\s*\(?\s*(my\s+)?\$?\w+\s*,\s*['"]\s*\+?[>]/, // Perl open(FH, '>' ...)
  /\bfile_put_contents\s*\(/, // PHP
  /\b(Set-Content|Add-Content|Out-File|Tee-Object)\b/i,
  /\[(System\.)?IO\.File\]::(Write|Append)\w*/i,
  /\bNew-Item\b[^\n]*-Value\b/i,
  /\bsed\s+(-[a-zA-Z]*\s+)*-i/, // sed -i in a shell script
];

/** A shell redirect into a file in this text: the targets. `2>&1`, `>&2` and fd 2 are not files. */
function redirectTargets(text: string): string[] {
  const out: string[] = [];
  const re = /(^|[^0-9&>-])(1?)(>>?)(?!&)\s*([^\s;&|<>()]+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const target = (m[4] ?? "").trim();
    if (target !== "") out.push(target);
  }
  return out;
}

/** The file arguments of every `tee` (or Tee-Object -FilePath) in this text. */
function teeTargets(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(
    /(?:^|[\s|;&(])tee(?:\.exe)?((?:\s+[^\s;&|<>()]+)*)/gi,
  )) {
    for (const w of (m[1] ?? "").trim().split(/\s+/)) {
      if (w === "" || w.startsWith("-")) continue;
      out.push(w);
    }
  }
  return out;
}

/** Replace the inside of quoted strings with spaces, keeping the quote marks and every offset. */
function maskQuotes(line: string): string {
  let out = "";
  let quote: string | null = null;
  for (const c of line) {
    if (quote !== null) {
      if (c === quote) {
        quote = null;
        out += c;
      } else out += " ";
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    out += c;
  }
  return out;
}

function unquote(w: string): string {
  return w.replace(/^["']|["']$/g, "");
}

export interface Roots {
  /** Folders a write counts as inside: the repository and the working folder. */
  inside: string[];
}

/** One comparable spelling of a path: forward slashes, lower case, `/c/x` as `c:/x`, no trailing slash. */
function norm(p: string): string {
  let s = unquote(p).replace(/\\/g, "/").toLowerCase();
  const msys = /^\/([a-z])(\/|$)/.exec(s);
  if (msys !== null && !s.startsWith("/tmp")) s = `${msys[1]}:/${s.slice(3)}`;
  return s.replace(/\/+$/, "");
}

const TEMP_WORDS =
  /^(\/tmp(\/|$)|\/var\/tmp\/|\/private\/(var|tmp)\/|\/dev\/|\$tmpdir|\$\{tmpdir\}|\$temp|\$tmp|\$env:temp|\$env:tmp|%temp%|%tmp%|\$\(mktemp|nul$|\$null$)/i;

/** Whether a write target is plainly outside every root: an absolute path elsewhere, temp or /dev. */
function outside(target: string, roots: Roots): boolean {
  const raw = unquote(target);
  if (TEMP_WORDS.test(raw)) return true;
  const t = norm(raw);
  if (/\/appdata\/local\/temp(\/|$)/.test(t)) return true;
  const absolute = /^([a-z]:\/|\/|~)/.test(t);
  if (!absolute) return false;
  if (t.startsWith("~")) return false; // a home path may be the repo; cannot tell
  const inside = roots.inside.map(norm).filter((r) => r !== "");
  if (inside.length === 0) return false;
  return !inside.some((r) => t === r || t.startsWith(`${r}/`));
}

function refuse(how: string, target?: string): HeredocRefusal {
  return {
    blocked: true,
    rule: "heredoc-file-write",
    reason:
      target === undefined
        ? `it writes a file through ${how}`
        : `it writes ${target} through ${how}`,
  };
}

/** The first target written into the repository, or null. */
function firstInside(targets: string[], roots: Roots): string | null {
  for (const t of targets) if (!outside(t, roots)) return unquote(t);
  return null;
}

/** The program word right before the heredoc in its command segment. */
function programBefore(masked: string, at: number): string {
  const before = masked.slice(0, at);
  const seg = before.split(/[;&|()]|\$\(/).pop() ?? "";
  const words = seg
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "" && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  while (
    words.length > 0 &&
    /^(sudo|env|command|exec|nohup|time|then|do|!)$/.test(words[0] as string)
  )
    words.shift();
  const first = words[0] ?? "";
  return first.replace(/^.*[\\/]/, "");
}

function scriptWrites(body: string, program: string): boolean {
  if (SCRIPT_WRITES.some((re) => re.test(body))) return true;
  if (/^(sh|bash|zsh|dash|ksh|fish)/i.test(program))
    return redirectTargets(body).some((t) => !/^\/dev\//.test(unquote(t)));
  return false;
}

/** Bash heredocs and here-strings. */
function checkPosix(text: string, roots: Roots): HeredocVerdict {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const masked = maskQuotes(line);
    // Here-strings first: `<<<` never starts a heredoc body.
    for (const m of masked.matchAll(/<<</g)) {
      const at = m.index ?? 0;
      const hit = firstInside(
        [...redirectTargets(masked), ...teeTargets(line)],
        roots,
      );
      if (hit !== null) return refuse("a shell here-string (<<<)", hit);
      const prog = programBefore(masked, at);
      if (INTERPRETERS.test(prog) && scriptWrites(line.slice(at + 3), prog))
        return refuse(`a here-string script run by ${prog}`);
    }
    const ops: { at: number; strip: boolean; delim: string }[] = [];
    const re = /<<(?!<)(-?)\s*/g;
    for (let m = re.exec(masked); m; m = re.exec(masked)) {
      if (masked.charAt(m.index - 1) === "<") continue;
      const start = m.index + m[0].length;
      const d = /^(['"]?)\\?([A-Za-z_][\w.-]*)\1/.exec(line.slice(start));
      if (d === null) continue;
      ops.push({ at: m.index, strip: m[1] === "-", delim: d[2] as string });
    }
    if (ops.length === 0) continue;
    // The bodies follow the line, one after another, each ended by its delimiter alone on a line.
    const bodies: string[] = [];
    let j = i + 1;
    for (const op of ops) {
      const body: string[] = [];
      while (j < lines.length) {
        const l = lines[j] as string;
        const cmp = op.strip ? l.replace(/^\t+/, "") : l;
        j++;
        if (cmp.trimEnd() === op.delim) break;
        body.push(l);
      }
      bodies.push(body.join("\n"));
    }
    const hit = firstInside(
      [...redirectTargets(masked), ...teeTargets(line)],
      roots,
    );
    if (hit !== null) return refuse("a shell heredoc", hit);
    for (let k = 0; k < ops.length; k++) {
      const prog = programBefore(masked, (ops[k] as { at: number }).at);
      if (INTERPRETERS.test(prog) && scriptWrites(bodies[k] ?? "", prog))
        return refuse(`a heredoc script run by ${prog}`);
    }
    i = j - 1;
  }
  return ALLOWED;
}

const PS_WRITERS =
  /\b(Set-Content|Add-Content|Out-File|Tee-Object|sc|ac)\b|\bNew-Item\b[^\n]*-Value\b|\[(System\.)?IO\.File\]::(Write|Append)\w*/i;

/** The paths PowerShell writers in this text name. Null when one writes but names none we can read. */
function psTargets(text: string): string[] | null {
  const out: string[] = [];
  let unreadable = false;
  const named =
    /-(Path|LiteralPath|FilePath)\s*[:\s]\s*("[^"]*"|'[^']*'|[^\s;|)]+)/gi;
  const cmd =
    /\b(Set-Content|Add-Content|Out-File|Tee-Object|New-Item|sc|ac)\b([^\n;|]*)/gi;
  for (const m of text.matchAll(cmd)) {
    const args = m[2] ?? "";
    const n = [...args.matchAll(named)].map((x) => x[2] as string);
    if (n.length > 0) {
      out.push(...n);
      continue;
    }
    const first = /^\s+("[^"]*"|'[^']*'|[^\s-][^\s;|)]*)/.exec(args);
    if (first !== null && first[1] !== undefined && !/^@['"]$/.test(first[1]))
      out.push(first[1]);
    else unreadable = true;
  }
  for (const m of text.matchAll(
    /\[(?:System\.)?IO\.File\]::(?:Write|Append)\w*\s*\(\s*("[^"]*"|'[^']*'|[^,\s)]+)/gi,
  ))
    out.push(m[1] as string);
  for (const t of redirectTargets(text)) out.push(t);
  return unreadable && out.length === 0 ? null : out;
}

/** PowerShell here-strings. */
function checkPowerShell(text: string, roots: Roots): HeredocVerdict {
  const re = /@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n\1@/g;
  const bodies: string[] = [];
  const rest = text.replace(re, (_all, _q, body: string) => {
    bodies.push(body);
    return " __HERESTRING__ ";
  });
  if (bodies.length === 0) return ALLOWED;
  if (PS_WRITERS.test(rest) || redirectTargets(rest).length > 0) {
    const targets = psTargets(rest);
    if (targets === null) return refuse("a PowerShell here-string");
    const hit = firstInside(targets, roots);
    if (hit !== null) return refuse("a PowerShell here-string", hit);
  }
  for (const m of rest.matchAll(
    /\b(python[0-9.]*|py|node|bun|deno|perl|ruby|php|pwsh|powershell|bash|sh)(\.exe)?\b/gi,
  )) {
    const prog = m[1] as string;
    if (bodies.some((b) => scriptWrites(b, prog)))
      return refuse(`a here-string script run by ${prog}`);
  }
  return ALLOWED;
}

/**
 * Whether `command` writes a file through a heredoc or here-string. `roots` are the folders a
 * write counts as inside (the repository and the working folder); with none, every target that
 * is not a temp folder or a device counts as inside.
 */
export function checkHeredocWrite(
  command: string,
  roots: Roots = { inside: [] },
): HeredocVerdict {
  if (!/<<|@['"]/.test(command)) return ALLOWED;
  const posix = checkPosix(command, roots);
  if (posix.blocked) return posix;
  return checkPowerShell(command, roots);
}

/** The words a refusal tells the agent: use the edit tool, and do not route round it in the shell. */
export function heredocRefusalMessage(
  v: HeredocRefusal,
  task?: string,
): string {
  return [
    `Edit guard: refused. ${v.reason.charAt(0).toUpperCase()}${v.reason.slice(1)}.`,
    "The owner's rule: use the edit tool or a patch file for scripted edits, never a shell heredoc or here-string.",
    "Make this change with your edit tool (Edit or Write in Claude Code, apply_patch in Codex, the file edit tool in OpenCode or Antigravity), or write a patch file with that tool and apply it with git apply.",
    "Do not retry the same write another way through the shell.",
    ...(task === undefined ? [] : [`(task ${task})`]),
  ].join(" ");
}
