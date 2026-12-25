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

const PASS = [
  file(TS),
  file(TS, "cat <<EOF >> test/a.test.ts"),
  file(TS, 'mkdir -p test && cat > "test/a.test.ts" <<-"EOF"'),
  file(TS, "tee test/a.test.ts <<'EOF' >/dev/null"),
  file(TS, "cat <<'EOF' | tee test/a.test.ts"),
  file("mkfs.ext4 /dev/sdb1\nformat D:\nrm -rf /"),
  `${file(TS)}\n${file(TS, "cat > test/b.test.ts <<'EOF'")}\nbun test test/a.test.ts`,
  "bash -c 'cat > notes.txt <<EOF\nmkfs /dev/sdb\nEOF'",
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
