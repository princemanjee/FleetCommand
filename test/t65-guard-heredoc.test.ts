// Task P30.SS1.SH1.T65: a heredoc written to a file is data, not a command; a refusal names its
// rule and the words that matched. Every command here is text for the judging function only and
// is never run or passed to a shell.
//   bun test test/t65-guard-heredoc.test.ts
import { describe, expect, test } from "bun:test";
import { checkCommand, refusalMessage } from "../src/command-guard.ts";

const file = (body: string, head = "cat > test/a.test.ts <<'EOF'") =>
  `${head}\n${body}\nEOF`;
const TS = [
  "type Format = string;",
  "const row = {",
  "  format: Format,",
  "};",
  "class A {",
  "  constructor(private x: number) {}",
  "  toString() { return valueOf(this); }",
  "}",
].join("\n");

// Every shape that is left unjudged, with text that would be refused if it were judged.
const DATA = "format D:\nmkfs /dev/sdb";
const PASS = [
  file(DATA, "cat <<'EOF' > a.md"),
  file(DATA, "cat > src/cron.ts <<'EOF'"),
  file(DATA, "cat > test/profile.ts <<'EOF'"),
  "echo 'format D:' | grep format",
  "echo 'mkfs /dev/sdb' | tee notes.txt",
  "echo 'mkfs /dev/sdb' || sh",
  "echo 'mkfs /dev/sdb' | sh check.sh",
  file(DATA, "tee -a a.txt <<'EOF' >/dev/null"),
  file(DATA, "mkdir -p t; cd t && cat >> 'a b.txt' <<-EOF # note"),
  `${file(DATA)}\n${file(DATA, "cat > b.txt <<EOF")}`,
  file(TS),
  file(TS, "cat <<EOF >> test/a.test.ts"),
  file(TS, 'mkdir -p test && cat > "test/a.test.ts" <<-"EOF"'),
  file(TS, "tee test/a.test.ts <<'EOF' >/dev/null"),
  file(TS, "cat <<'EOF' | tee test/a.test.ts"),
  file("mkfs.ext4 /dev/sdb1\nformat D:\nrm -rf /"),
  `${file(TS)}\n${file(TS, "cat > test/b.test.ts <<'EOF'")}\nbun test test/a.test.ts`,
  file(TS, "cat > \"$HOME/p/${NAME}.ts\" <<'EOF'"),
  file(TS, "cat > 'app/[id]/page.ts' <<'EOF'"),
];

// A real disk format or erase, Windows and macOS (and Linux).
const FORMATS = [
  "format D: /q",
  "Format-Volume -DriveLetter D -Force",
  "diskutil eraseDisk JHFS+ X /dev/disk2",
  "mkfs.ext4 /dev/sdb1",
];

const REFUSED = [
  ...FORMATS.flatMap((f) => [
    f,
    `echo ok; ${f}`,
    file(f, "sh <<'EOF'"),
    file(f, "bash -s <<EOF"),
    file(f, "sudo sh <<'EOF'"),
    file(f, "cat <<'EOF' | sh"),
    file(f, "cat <<'EOF' | tee log.txt | sh"),
    file(f, "cat <<'EOF' > >(sh)"),
    file(f, "cat <<'EOF' > /dev/stdout | bash"),
    // after the heredoc ends, the next line is a command again
    `${file("x")}\n${f}`,
    // text that only looks like a heredoc hides nothing
    `# cat > a <<EOF\n${f}\nEOF`,
    `echo "\ncat > a <<EOF\n"\n${f}\nEOF`,
    `echo "<<EOF" > a\n${f}\nEOF`,
    `cat > a <<EOF\n${f}`,
    // written to a file and run by the same command
    `${file(f, "cat > x.sh <<'EOF'")}\nsh x.sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\nchmod +x x.sh && ./x.sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\nsource ./x.sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\ncat x.sh | sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\nbash < x.sh`,
    `${file(f, "cat > t/x.sh <<'EOF'")}\ncd t && sh x.sh`,
    // an unquoted delimiter lets the shell run $( ) and backticks in the body
    file(`a $(${f})`, "cat > a.txt <<EOF"),
    file(`a \`${f}\``, "cat > a.txt <<EOF"),
    file(`$( (true); ${f} )`, "cat > a.txt <<EOF"),
  ]),
  "cat > /dev/sda <<'EOF'\nx\nEOF",
  // Review 0004: texts main refuses that must stay refused.
  ...FORMATS.flatMap((f) => [
    // a delimiter bash reads as a longer word than its first letters
    ...[
      ['E"O"F', "EOF"],
      ["E\\OF", "EOF"],
      ["E:F", "E:F"],
      ["EOF$x", "EOF$x"],
      ["'EOF'x", "EOFx"],
    ].map(([word, end]) => `cat > a <<${word}\nx\n${end}\n${f}\nE\nEOF`),
    // not a heredoc at all
    `echo $[1<<EOF]\n${f}\nEOF`,
    `echo $((1<<EOF))\n${f}\nEOF`,
    `((x=1<<EOF))\n${f}\nEOF`,
    `echo $'a\\'' ; cat > a <<EOF\n'\n${f}\nEOF`,
    // the output is run at once, or piped on
    `$(tee f <<'EOF'\n${f}\nEOF\n)`,
    `eval $(cat <<'EOF' | tee f\n${f}\nEOF\n)`,
    `\`tee f <<'EOF'\n${f}\nEOF\n\``,
    `{ tee f <<'EOF'\n${f}\nEOF\n} | sh`,
    `if true; then tee f <<'EOF'\n${f}\nEOF\nfi | sh`,
    `bash -c 'tee f <<EOF\n${f}\nEOF' | sh`,
    `tee f <<'EOF' |\n${f}\nEOF\nsh`,
    `tee f <<'EOF' \\\n| sh\n${f}\nEOF`,
    `cat > a <<EOF\nE\\\nOF\n${f}\nEOF`,
    `${file(f, "cat > x.sh <<'EOF'")}\nsh *.sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\necho x.sh | xargs sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\n$SHELL x.sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\ntimeout 5 sh x.sh`,
    `${file(f, "cat > x.sh <<'EOF'")}\nbusybox sh x.sh`,
    // bash does not split a word at a no-break space
    `cat > a <<EOF\u00a0x\ny\nEOF\u00a0x\n${f}\nEOF`,
    // only the error output goes to a file
    file(f, "cat <<'EOF' 2>err.log"),
  ]),
  // Review 0005.
  ...FORMATS.flatMap((f) => [
    ...["ssh host", "sh /dev/stdin", "busybox sh", "xargs sh -c"].flatMap(
      (to) => [
        `(tee f <<'EOF'\n${f}\nEOF\n) | ${to}`,
        file(f, `tee f <<'EOF' | ${to}`),
      ],
    ),
    ...[
      "bash<x.sh",
      "bash -c 'sh x.sh'",
      "timeout 5 sh x.sh",
      "sh x.*",
      "$(cat x.sh)",
      "ssh host < x.sh",
      "mv x.sh y.sh; sh y.sh",
      "cp x.sh y.sh && sh y.sh",
    ].map((run) => `${file(f, "cat > x.sh <<'EOF'")}\n${run}`),
    `echo "a\\""; ${f}`,
    `printf '${f}\\n' > x.sh; sh x.sh`,
    `echo '${f}' >x.sh && bash<x.sh`,
    `printf '%s\\n' '${f}' > x.sh; cat x.sh | sh`,
  ]),
  // Review 0007: a file that runs later.
  ...FORMATS.flatMap((f) => [
    ...[
      "~/.bashrc",
      "~/.zshrc",
      "$HOME/.zshenv",
      "~/.profile",
      ".git/hooks/pre-commit",
      "/etc/cron.d/job",
      "/var/spool/cron/crontabs/me",
      "~/Library/LaunchAgents/a.plist",
      "Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
      "a.sh",
      "a.ps1",
      "a.cmd",
    ].flatMap((to) => [
      file(f, `cat > ${to} <<'EOF'`),
      file(f, `tee -a ${to} <<'EOF'`),
    ]),
    file(f, "cd .git/hooks && cat > pre-push <<'EOF'"),
    file(f, "cd ~/Library/LaunchAgents\ncat > a <<'EOF'"),
  ]),
  // Review 0007: what echo or printf says, piped into a shell.
  ...FORMATS.flatMap((f) => [
    `echo '${f}' | sh`,
    `echo "${f}" | bash`,
    `echo ${f} | sh`,
    `printf '${f}\\n' | sudo bash -s`,
    `printf '%s\\n' '${f}' | zsh`,
    `echo -e 'true\\n${f}' | tee log.txt | sh`,
    `echo '${f}' 2>&1 |\nsh`,
    `{ echo '${f}'; } | sh /dev/stdin`,
    `( echo '${f}' ) |& timeout 5 bash`,
    `echo '${f}' | xargs -0 sh -c`,
    `bash -c "echo '${f}' | sh"`,
  ]),
];

describe("T65", () => {
  test.each(PASS)("passes a heredoc to a file: %j", (c) => {
    expect(checkCommand(c)).toEqual({ blocked: false });
  });
  test.each(REFUSED)("refuses: %j", (c) => {
    expect(checkCommand(c).blocked).toBe(true);
  });
  test.each(["constructor", "toString x", "__proto__", "hasOwnProperty"])(
    "a word that is an object member is no disk program: %s",
    (c) => expect(checkCommand(c).blocked).toBe(false),
  );
  test.each([
    ["echo a; mkfs.ext4 /dev/sdb1", "format-disk", "mkfs.ext4 /dev/sdb1"],
    ["format D: /q", "format-disk", "format D: /q"],
    ["echo x > /dev/sda", "wipe-disk", "> /dev/sda"],
    [":(){ :|:& };:", "fork-bomb", ":(){ :|:&"],
  ])("a refusal shows its rule and words: %s", (command, rule, words) => {
    const v = checkCommand(command);
    if (!v.blocked) throw new Error("not refused");
    expect(v.rule).toBe(rule);
    expect(v.reason).toContain(`matched: \`${words}\``);
    const said = refusalMessage(v);
    expect(said).toContain(`Rule ${rule}`);
    expect(said).toContain(words);
  });
});
