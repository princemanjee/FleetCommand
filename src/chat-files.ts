// Files attached to a team chat message (task P4.SS1.SH1.T21).
//
// The Fleet Admiral attaches a file in FleetView's chat (the picker, a drop, or a pasted picture). FleetView stages it
// with `fleetctl chat attach <path>` (or `fleetctl chat paste` for the clipboard's picture): a copy goes under
// `<fleet home>/chat-files/<id>/<name>`, so what was sent stays as it was sent. When the spacedock lives on another
// machine, `fleetctl --fleet <machine> chat attach <path>` carries the bytes there (`chatCarryCalls`, run by
// `runInFleet` over herdr-core in chunks on standard input), and that machine's fleetctl writes them into its own
// fleet home and prints the path there. The message then carries one `[attached] <name> (<size>): <path>` line per
// file (`mods/fleet-view/attachments.js`), so the First Mate reads the path on its own machine. The way back, a file on
// another machine brought here, is `fleetctl chat fetch` (chat-fetch.ts).
//
// Nothing here prints or logs a file's contents: only its name, size and path.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The largest file the chat takes: 10 MiB (a full-screen screenshot is 1 to 6 MB). */
export const CHAT_FILE_MAX = 10 * 1024 * 1024;
/** Bytes per call when a file is carried to another machine (herdr-core's exec input is kept well under 8 MB). */
export const CARRY_CHUNK = 3 * 1024 * 1024;
export const CHAT_FILES_DIR = "chat-files";

export const CHAT_USAGE = [
  "Usage: fleetctl chat attach <file>... [--id <id>] [--thumbs <dir>] [--json]",
  "       fleetctl chat attach - --name <name> --id <id> [--part <n> --of <n>] [--json]",
  "       fleetctl chat paste [--thumbs <dir>] [--json]",
  "       fleetctl chat fetch <path> [--from <machine>] [--json]",
];

export interface ChatFile {
  id: string;
  name: string;
  size: number;
  path: string;
  image: boolean;
}

export class ChatFileError extends Error {}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|tiff?|heic)$/i;
export const isImageName = (name: string) => IMAGE_EXT.test(name);

/** `12 KB`, `3.4 MB`: what the chat shows and the message line carries. */
export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export const tooBig = (name: string, size: number) =>
  `${name} is ${fmtSize(size)}; the chat takes files up to ${fmtSize(CHAT_FILE_MAX)}. Share a bigger file another way (a link, or a path the First Mate can reach).`;

/** A file name safe on every machine: no folders, no characters Windows refuses, never empty or dot-only. */
export function safeName(name: string): string {
  const base = basename(String(name).replace(/\\/g, "/"));
  const clean = base
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return clean === "" ? "file" : clean;
}

/** A new attachment id: time first (they sort), then 4 random bytes. */
export function newChatFileId(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const t = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${t}-${randomBytes(4).toString("hex")}`;
}

const ID_RX = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$/;
export const isChatFileId = (id: string) => ID_RX.test(id);

export const chatFilesDir = (fleetHome: string) =>
  join(fleetHome, CHAT_FILES_DIR);

function target(fleetHome: string, id: string, name: string): string {
  if (!isChatFileId(id)) throw new ChatFileError(`not an attachment id: ${id}`);
  const dir = join(chatFilesDir(fleetHome), id);
  mkdirSync(dir, { recursive: true });
  return join(dir, safeName(name));
}

const described = (id: string, path: string, size: number): ChatFile => {
  const name = basename(path);
  return { id, name, size, path, image: isImageName(name) };
};

/** Copies files from this machine into the chat's folder. Refuses a missing file, a folder, or one too big. */
export function attachFiles(
  paths: string[],
  o: { fleetHome: string; id?: string },
): ChatFile[] {
  if (paths.length === 0) throw new ChatFileError("name a file to attach");
  const checked = paths.map((p) => {
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(p);
    } catch {
      throw new ChatFileError(`no such file: ${p}`);
    }
    if (st.isDirectory())
      throw new ChatFileError(
        `${basename(p)} is a folder; attach the files in it`,
      );
    if (st.size > CHAT_FILE_MAX)
      throw new ChatFileError(tooBig(basename(p), st.size));
    return { p, size: st.size };
  });
  const id = o.id ?? newChatFileId();
  const used = new Set<string>();
  return checked.map(({ p, size }) => {
    // Two files of the same name in one attach keep both.
    let name = safeName(basename(p));
    for (let n = 2; used.has(name.toLowerCase()); n++)
      name = safeName(basename(p)).replace(
        /(\.[^.]*)?$/,
        (ext) => `-${n}${ext}`,
      );
    used.add(name.toLowerCase());
    const to = target(o.fleetHome, id, name);
    refuseRealWrite(to, "the real fleet home");
    writeFileSync(to, readFileSync(p));
    return described(id, to, size);
  });
}

/**
 * Writes bytes that came on standard input (a file carried from another machine). Part 1 starts the file, later
 * parts append; the answer names the file once its last part is in.
 */
export function receiveFile(
  bytes: Uint8Array,
  o: {
    fleetHome: string;
    id: string;
    name: string;
    part?: number;
    of?: number;
  },
): ChatFile {
  const part = o.part ?? 1;
  const of = o.of ?? 1;
  if (!(part >= 1 && of >= part)) throw new ChatFileError("bad --part / --of");
  const to = target(o.fleetHome, o.id, o.name);
  if (part === 1) writeFileSync(to, bytes);
  else {
    if (!existsSync(to))
      throw new ChatFileError(`part ${part} came before part 1`);
    refuseRealWrite(to, "the real fleet home");
    appendFileSync(to, bytes);
  }
  const size = statSync(to).size;
  if (size > CHAT_FILE_MAX) {
    rmSync(to, { force: true });
    throw new ChatFileError(tooBig(basename(to), size));
  }
  return described(o.id, to, size);
}

/**
 * A copy of each picture under `<dir>/<id>/<name>` for the chat's thumbnails: Herdr draws a picture only from its own
 * folder (`image()` resolves against the app's home), so FleetView passes `<herdr app home>/chat-thumbs`.
 */
export function keepThumbs(files: ChatFile[], dir: string | undefined): void {
  if (!dir) return;
  for (const f of files) {
    if (!f.image) continue;
    try {
      const to = join(dir, f.id);
      mkdirSync(to, { recursive: true });
      refuseRealWrite(join(to, f.name), "the real fleet home");
      writeFileSync(join(to, f.name), readFileSync(f.path));
    } catch {
      // a thumbnail is a nicety: the file itself was attached
    }
  }
}

export type ClipboardReader = (
  to: string,
  platform: NodeJS.Platform,
) => { ok: boolean; why?: string };

/** The clipboard's picture as a PNG at `to`, by the system's own tools. */
export const readClipboardImage: ClipboardReader = (to, platform) => {
  const run = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, {
      encoding: "utf8",
      timeout: 20_000,
      windowsHide: true,
    });
  if (platform === "darwin") {
    const script = [
      "try",
      "set png to (the clipboard as «class PNGf»)",
      "on error",
      'return "none"',
      "end try",
      `set f to open for access (POSIX file ${JSON.stringify(to)}) with write permission`,
      "set eof f to 0",
      "write png to f",
      "close access f",
      'return "ok"',
    ];
    const r = run(
      "osascript",
      script.flatMap((l) => ["-e", l]),
    );
    return r.stdout?.trim() === "ok" ? { ok: true } : { ok: false };
  }
  if (platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
      "$i = [System.Windows.Forms.Clipboard]::GetImage()",
      "if ($null -eq $i) { 'none'; exit 0 }",
      `$i.Save('${to.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      "'ok'",
    ].join("; ");
    const r = run("powershell.exe", [
      "-NoProfile",
      "-STA",
      "-NonInteractive",
      "-Command",
      ps,
    ]);
    return r.stdout?.trim() === "ok" ? { ok: true } : { ok: false };
  }
  // Linux: Wayland first, then X.
  for (const [cmd, args] of [
    ["wl-paste", ["--no-newline", "--type", "image/png"]],
    ["xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]],
  ] as const) {
    const r = spawnSync(cmd, [...args], { timeout: 20_000, windowsHide: true });
    if (r.status === 0 && r.stdout && r.stdout.length > 0) {
      refuseRealWrite(to, "the real fleet home");
      writeFileSync(to, r.stdout);
      return { ok: true };
    }
  }
  return { ok: false, why: "install wl-clipboard or xclip to paste pictures" };
};

/** Saves the clipboard's picture as `screenshot-<time>.png` in the chat's folder. */
export function pasteImage(o: {
  fleetHome: string;
  platform?: NodeJS.Platform;
  read?: ClipboardReader;
  now?: Date;
}): ChatFile {
  const now = o.now ?? new Date();
  const id = newChatFileId(now);
  const stamp = id.slice(0, 15);
  const to = target(o.fleetHome, id, `screenshot-${stamp}.png`);
  const got = (o.read ?? readClipboardImage)(
    to,
    o.platform ?? process.platform,
  );
  const size = existsSync(to) ? statSync(to).size : 0;
  if (!got.ok || size === 0) {
    rmSync(join(chatFilesDir(o.fleetHome), id), {
      recursive: true,
      force: true,
    });
    throw new ChatFileError(
      `the clipboard holds no picture${got.why ? ` (${got.why})` : ""}`,
    );
  }
  if (size > CHAT_FILE_MAX) {
    rmSync(join(chatFilesDir(o.fleetHome), id), {
      recursive: true,
      force: true,
    });
    throw new ChatFileError(tooBig("The pasted picture", size));
  }
  return described(id, to, size);
}

/**
 * `chat attach <path>` sent with `--fleet <machine>`: the calls that carry the file there, each with its bytes on
 * standard input (`chat attach - --name <name> --id <id> --part <n> --of <n> --json`). Null for any other command.
 */
export function chatCarryCalls(
  args: string[],
):
  | { calls: { args: string[]; input: Uint8Array }[] }
  | { error: string }
  | null {
  if (args[0] !== "chat" || args[1] !== "attach") return null;
  const rest = args.slice(2);
  if (rest.includes("-")) return null; // already a carried part
  let id: string | undefined;
  const files: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--id") id = rest[++i];
    else if (a === "--json") continue;
    else if (a.startsWith("--")) return { error: `unknown option ${a}` };
    else files.push(a);
  }
  if (files.length !== 1)
    return { error: "carry one file at a time to another machine" };
  const file = files[0] as string;
  let bytes: Buffer;
  try {
    const st = statSync(file);
    if (st.isDirectory()) return { error: `${basename(file)} is a folder` };
    if (st.size > CHAT_FILE_MAX)
      return { error: tooBig(basename(file), st.size) };
    bytes = readFileSync(file);
  } catch {
    return { error: `no such file: ${file}` };
  }
  const useId = id ?? newChatFileId();
  if (!isChatFileId(useId)) return { error: `not an attachment id: ${useId}` };
  const of = Math.max(1, Math.ceil(bytes.length / CARRY_CHUNK));
  const calls = [];
  for (let k = 0; k < of; k++)
    calls.push({
      args: [
        "chat",
        "attach",
        "-",
        "--name",
        safeName(basename(file)),
        "--id",
        useId,
        "--part",
        String(k + 1),
        "--of",
        String(of),
        "--json",
      ],
      input: new Uint8Array(
        bytes.subarray(k * CARRY_CHUNK, (k + 1) * CARRY_CHUNK),
      ),
    });
  return { calls };
}

export interface ChatCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  stdin?: () => Uint8Array;
  platform?: NodeJS.Platform;
  readClipboard?: ClipboardReader;
}

const readStdin = (): Uint8Array => new Uint8Array(readFileSync(0));

/** `fleetctl chat attach|paste`; returns the exit code. */
export function runChatCommand(args: string[], o: ChatCommandOptions): number {
  const fleetHome = o.fleetHome ?? getFleetHome();
  const json = args.includes("--json");
  const show = (files: ChatFile[]) => {
    if (json) o.out(JSON.stringify(files, null, 2));
    else
      for (const f of files)
        o.out(`attached ${f.name} (${fmtSize(f.size)}): ${f.path}`);
  };
  try {
    if (args[0] === "paste") {
      const rest = args.slice(1).filter((a) => a !== "--json");
      const ti = rest.indexOf("--thumbs");
      const thumbs = ti >= 0 ? rest[ti + 1] : undefined;
      if (rest.length !== (ti >= 0 ? 2 : 0) || (ti >= 0 && !thumbs))
        throw new ChatFileError(CHAT_USAGE[2] as string);
      const f = pasteImage({
        fleetHome,
        platform: o.platform,
        read: o.readClipboard,
      });
      keepThumbs([f], thumbs);
      show([f]);
      return 0;
    }
    if (args[0] !== "attach") {
      for (const l of CHAT_USAGE) o.err(l);
      return 1;
    }
    const flags = new Map<string, string>();
    const files: string[] = [];
    let fromStdin = false;
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--json") continue;
      if (a === "-") fromStdin = true;
      else if (["--id", "--name", "--part", "--of", "--thumbs"].includes(a)) {
        const v = rest[++i];
        if (v === undefined || v.startsWith("--"))
          throw new ChatFileError(`${a} needs a value`);
        flags.set(a, v);
      } else if (a.startsWith("--"))
        throw new ChatFileError(`unknown option ${a}`);
      else files.push(a);
    }
    if (fromStdin) {
      const name = flags.get("--name");
      const id = flags.get("--id");
      if (!name || !id || files.length > 0)
        throw new ChatFileError(CHAT_USAGE[1] as string);
      const f = receiveFile((o.stdin ?? readStdin)(), {
        fleetHome,
        id,
        name,
        part: flags.has("--part") ? Number(flags.get("--part")) : 1,
        of: flags.has("--of") ? Number(flags.get("--of")) : 1,
      });
      show([f]);
      return 0;
    }
    const got = attachFiles(files, { fleetHome, id: flags.get("--id") });
    keepThumbs(got, flags.get("--thumbs"));
    show(got);
    return 0;
  } catch (e) {
    if (e instanceof ChatFileError) {
      o.err(`fleetctl chat: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
