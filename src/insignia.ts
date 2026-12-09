// The Starfleet insignia as the icon everywhere the install reaches (ticket 34).
// `fleetctl install ui` and `fleetctl upgrade` call `applyInsignia`, which puts the insignia
// (assets/insignia/insignia-<size>.png beside the UI package) on:
//   - Windows: the icon inside herdr-app.exe (window, taskbar, Alt-Tab), a backup of the
//     original program file kept once, and the Start-menu and desktop shortcuts;
//   - Windows: a fleetctl.exe the upgrade placed;
//   - macOS: the icon of the Herdr app bundle (and so its Dock icon).
// A Herdr update puts its own icon back, so every call checks and swaps again. A program
// that is open is never closed or restarted: the swap waits in a small detached helper that
// polls until Herdr is closed, and the owner is told it shows after Herdr is reopened.
// Programs start from argument lists; every outside effect can be replaced by a test.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { EMBEDDED_INSIGNIA } from "./insignia-embedded.ts";
import type { Platform } from "./paths.ts";

/** The folder of the UI package that holds the insignia pictures. */
export const INSIGNIA_ASSET_DIR = join("assets", "insignia");

export interface PngImage {
  size: number;
  bytes: Buffer;
}

/** Read `insignia-<size>.png` files from a folder, smallest first. */
export function readInsigniaPngs(dir: string): PngImage[] {
  const out: PngImage[] = [];
  try {
    for (const name of readdirSync(dir)) {
      const m = /^insignia-(\d+)\.png$/.exec(name);
      if (m)
        out.push({ size: Number(m[1]), bytes: readFileSync(join(dir, name)) });
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => a.size - b.size);
}

/** The folder of the insignia state that keeps its own copy of the pictures (bug B48). */
export const RECORDED_PICTURES_DIR = "pictures";

/**
 * Keep a copy of the insignia pictures in `toDir` (bug B48): an installed compiled fleetctl has no
 * UI package beside it, nor has the waiter's private copy, so `fleetctl icon apply` run from either
 * found no pictures and the swap after a Herdr update never happened. Copies only what differs;
 * returns how many pictures are recorded.
 */
export function recordInsigniaPictures(fromDir: string, toDir: string): number {
  const pngs = readInsigniaPngs(fromDir);
  if (pngs.length === 0) return 0;
  mkdirSync(toDir, { recursive: true });
  for (const img of pngs) {
    const file = join(toDir, `insignia-${img.size}.png`);
    try {
      if (readFileSync(file).equals(img.bytes)) continue;
    } catch {
      // Not recorded yet.
    }
    writeFileSync(file, img.bytes);
  }
  return pngs.length;
}

/**
 * Write the pictures built into the program into `toDir` (task P4.SS1.SH1.T3), where the rest of the
 * code reads them from: a machine with no UI package and nothing recorded still has the insignia.
 * Returns how many pictures are there.
 */
export function recordEmbeddedInsignia(toDir: string): number {
  mkdirSync(toDir, { recursive: true });
  for (const [size, b64] of EMBEDDED_INSIGNIA) {
    const bytes = Buffer.from(b64, "base64");
    const file = join(toDir, `insignia-${size}.png`);
    try {
      if (readFileSync(file).equals(bytes)) continue;
    } catch {
      // Not there yet.
    }
    writeFileSync(file, bytes);
  }
  return EMBEDDED_INSIGNIA.length;
}

/** A Windows icon file holding each picture as a PNG (sizes up to 256). */
export function buildIco(images: PngImage[]): Buffer {
  const list = images.filter((i) => i.size <= 256);
  const head = Buffer.alloc(6 + 16 * list.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(list.length, 4);
  let offset = head.length;
  list.forEach((img, i) => {
    const at = 6 + 16 * i;
    head[at] = img.size >= 256 ? 0 : img.size;
    head[at + 1] = img.size >= 256 ? 0 : img.size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(img.bytes.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += img.bytes.length;
  });
  return Buffer.concat([head, ...list.map((i) => i.bytes)]);
}

const ICNS_TYPES: Record<number, string> = {
  16: "icp4",
  32: "icp5",
  64: "icp6",
  128: "ic07",
  256: "ic08",
  512: "ic09",
};

/** A macOS icon file holding each picture as a PNG chunk. */
export function buildIcns(images: PngImage[]): Buffer {
  const chunks: Buffer[] = [];
  for (const img of images) {
    const type = ICNS_TYPES[img.size];
    if (type === undefined) continue;
    const h = Buffer.alloc(8);
    h.write(type, 0, "ascii");
    h.writeUInt32BE(8 + img.bytes.length, 4);
    chunks.push(h, img.bytes);
  }
  const total = 8 + chunks.reduce((n, c) => n + c.length, 0);
  const top = Buffer.alloc(8);
  top.write("icns", 0, "ascii");
  top.writeUInt32BE(total, 4);
  return Buffer.concat([top, ...chunks]);
}

export function sha256(file: string): string | undefined {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Windows: the icon resource of an exe, through the Win32 resource-update calls.
// ---------------------------------------------------------------------------------------------

const WINDOWS_ICON_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
public static class FleetIcon {
  delegate bool NameProc(IntPtr m, IntPtr t, IntPtr n, IntPtr p);
  delegate bool LangProc(IntPtr m, IntPtr t, IntPtr n, ushort l, IntPtr p);
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string f, IntPtr h, uint fl);
  [DllImport("kernel32", SetLastError=true)] static extern bool FreeLibrary(IntPtr m);
  [DllImport("kernel32", SetLastError=true)] static extern bool EnumResourceNames(IntPtr m, IntPtr t, NameProc p, IntPtr l);
  [DllImport("kernel32", SetLastError=true)] static extern bool EnumResourceLanguages(IntPtr m, IntPtr t, IntPtr n, LangProc p, IntPtr l);
  [DllImport("kernel32", SetLastError=true)] static extern IntPtr FindResourceEx(IntPtr m, IntPtr t, IntPtr n, ushort l);
  [DllImport("kernel32", SetLastError=true)] static extern IntPtr LoadResource(IntPtr m, IntPtr r);
  [DllImport("kernel32")] static extern IntPtr LockResource(IntPtr r);
  [DllImport("kernel32")] static extern uint SizeofResource(IntPtr m, IntPtr r);
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string f, bool del);
  [DllImport("kernel32", SetLastError=true)] static extern bool UpdateResource(IntPtr h, IntPtr t, IntPtr n, ushort l, byte[] d, uint cb);
  [DllImport("kernel32", SetLastError=true)] static extern bool EndUpdateResource(IntPtr h, bool discard);
  static readonly IntPtr RT_ICON = (IntPtr)3, RT_GROUP = (IntPtr)14, RT_VERSION = (IntPtr)16;

  // The version resource (task P4.SS1.SH1.T7): a tree of blocks (key, type, value, children).
  class Node { public string Key; public ushort Type; public byte[] Value = new byte[0]; public List<Node> Kids = new List<Node>(); }
  static int Align4(int x) { return (x + 3) & ~3; }
  static Node ParseNode(byte[] b, int off) {
    int len = BitConverter.ToUInt16(b, off), vlen = BitConverter.ToUInt16(b, off + 2);
    var n = new Node { Type = BitConverter.ToUInt16(b, off + 4) };
    int p = off + 6;
    var sb = new System.Text.StringBuilder();
    while (p + 1 < b.Length && (b[p] != 0 || b[p+1] != 0)) { sb.Append((char)BitConverter.ToUInt16(b, p)); p += 2; }
    n.Key = sb.ToString();
    p = Align4(p + 2);
    int vbytes = n.Type == 1 ? vlen * 2 : vlen;
    if (vbytes > 0 && p + vbytes <= off + len) { n.Value = new byte[vbytes]; Array.Copy(b, p, n.Value, 0, vbytes); }
    p = Align4(p + vbytes);
    while (p + 6 <= off + len) {
      var k = ParseNode(b, p);
      n.Kids.Add(k);
      p = Align4(p + BitConverter.ToUInt16(b, p));
    }
    return n;
  }
  static void WriteNode(MemoryStream ms, Node n) {
    int start = (int)ms.Position;
    ms.Write(new byte[6], 0, 6);
    byte[] key = System.Text.Encoding.Unicode.GetBytes(n.Key + "\\0");
    ms.Write(key, 0, key.Length);
    while (ms.Position % 4 != 0) ms.WriteByte(0);
    ms.Write(n.Value, 0, n.Value.Length);
    int vlen = n.Type == 1 ? n.Value.Length / 2 : n.Value.Length;
    foreach (var k in n.Kids) {
      while (ms.Position % 4 != 0) ms.WriteByte(0);
      WriteNode(ms, k);
    }
    int end = (int)ms.Position;
    ms.Position = start;
    ms.Write(BitConverter.GetBytes((ushort)(end - start)), 0, 2);
    ms.Write(BitConverter.GetBytes((ushort)vlen), 0, 2);
    ms.Write(BitConverter.GetBytes(n.Type), 0, 2);
    ms.Position = end;
  }
  static byte[] Text(string s) { return System.Text.Encoding.Unicode.GetBytes(s + "\\0"); }
  static Node Str(string k, string v) { return new Node { Key = k, Type = 1, Value = Text(v) }; }
  static string StrVal(Node n) { return n.Value.Length < 2 ? "" : System.Text.Encoding.Unicode.GetString(n.Value, 0, n.Value.Length - 2); }
  static Node NewVersion(string name) {
    var root = new Node { Key = "VS_VERSION_INFO", Type = 0, Value = new byte[52] };
    BitConverter.GetBytes(0xFEEF04BDu).CopyTo(root.Value, 0);
    BitConverter.GetBytes(0x00010000u).CopyTo(root.Value, 4);
    var sfi = new Node { Key = "StringFileInfo", Type = 1 };
    sfi.Kids.Add(new Node { Key = "040904b0", Type = 1 });
    root.Kids.Add(sfi);
    var vfi = new Node { Key = "VarFileInfo", Type = 1 };
    vfi.Kids.Add(new Node { Key = "Translation", Type = 0, Value = new byte[] { 0x09, 0x04, 0xB0, 0x04 } });
    root.Kids.Add(vfi);
    return root;
  }
  static void SetStrings(Node root, string name) {
    foreach (var sfi in root.Kids) {
      if (sfi.Key != "StringFileInfo") continue;
      foreach (var table in sfi.Kids) {
        foreach (string key in new string[] { "FileDescription", "ProductName" }) {
          Node hit = null;
          foreach (var s in table.Kids) if (s.Key == key) hit = s;
          if (hit == null) { hit = Str(key, name); table.Kids.Add(hit); }
          hit.Type = 1; hit.Value = Text(name);
        }
      }
    }
  }
  static bool HasStrings(Node root, string name) {
    bool any = false;
    foreach (var sfi in root.Kids) {
      if (sfi.Key != "StringFileInfo") continue;
      foreach (var table in sfi.Kids) {
        foreach (string key in new string[] { "FileDescription", "ProductName" }) {
          bool ok = false;
          foreach (var s in table.Kids) if (s.Key == key && StrVal(s) == name) ok = true;
          if (!ok) return false;
        }
        any = true;
      }
    }
    return any;
  }
  static List<KeyValuePair<int, ushort>> Versions(IntPtr m) {
    var names = new List<int>();
    EnumResourceNames(m, RT_VERSION, (mm, t, n, p) => { if (((long)n >> 16) == 0) names.Add((int)n); return true; }, IntPtr.Zero);
    var res = new List<KeyValuePair<int, ushort>>();
    foreach (int name in names) {
      EnumResourceLanguages(m, RT_VERSION, (IntPtr)name, (mm, t, n, l, p) => { res.Add(new KeyValuePair<int, ushort>(name, l)); return true; }, IntPtr.Zero);
    }
    return res;
  }
  // True when every version block of the exe names the app: FileDescription and ProductName.
  public static bool Named(string exe, string name) {
    IntPtr m = Open(exe);
    try {
      var vs = Versions(m);
      if (vs.Count == 0) return false;
      foreach (var v in vs) {
        byte[] d = Load(m, RT_VERSION, v.Key, v.Value);
        if (d == null || d.Length < 40) return false;
        if (!HasStrings(ParseNode(d, 0), name)) return false;
      }
      return true;
    } finally { FreeLibrary(m); }
  }

  class Entry { public byte W, H, C; public ushort Planes, Bits; public byte[] Data; }
  static List<Entry> ReadIco(string file) {
    byte[] b = File.ReadAllBytes(file);
    int n = BitConverter.ToUInt16(b, 4);
    var list = new List<Entry>();
    for (int i = 0; i < n; i++) {
      int at = 6 + 16 * i;
      var e = new Entry { W = b[at], H = b[at+1], C = b[at+2], Planes = BitConverter.ToUInt16(b, at+4), Bits = BitConverter.ToUInt16(b, at+6) };
      int size = BitConverter.ToInt32(b, at+8), off = BitConverter.ToInt32(b, at+12);
      e.Data = new byte[size]; Array.Copy(b, off, e.Data, 0, size);
      list.Add(e);
    }
    return list;
  }
  static List<KeyValuePair<int, ushort>> Groups(IntPtr m) {
    var names = new List<int>();
    EnumResourceNames(m, RT_GROUP, (mm, t, n, p) => { if (((long)n >> 16) == 0) names.Add((int)n); return true; }, IntPtr.Zero);
    var res = new List<KeyValuePair<int, ushort>>();
    foreach (int name in names) {
      EnumResourceLanguages(m, RT_GROUP, (IntPtr)name, (mm, t, n, l, p) => { res.Add(new KeyValuePair<int, ushort>(name, l)); return true; }, IntPtr.Zero);
    }
    return res;
  }
  static byte[] Load(IntPtr m, IntPtr type, int name, ushort lang) {
    IntPtr r = FindResourceEx(m, type, (IntPtr)name, lang);
    if (r == IntPtr.Zero) return null;
    uint size = SizeofResource(m, r);
    IntPtr p = LockResource(LoadResource(m, r));
    byte[] d = new byte[size]; Marshal.Copy(p, d, 0, (int)size);
    return d;
  }
  static IntPtr Open(string exe) {
    IntPtr m = LoadLibraryEx(exe, IntPtr.Zero, 0x2);
    if (m == IntPtr.Zero) throw new Exception("cannot read resources of " + exe);
    return m;
  }
  // True when the first icon group of the exe holds exactly the icon file's pictures.
  public static bool Has(string exe, string ico) {
    var want = ReadIco(ico);
    IntPtr m = Open(exe);
    try {
      var groups = Groups(m);
      if (groups.Count == 0) return false;
      byte[] g = Load(m, RT_GROUP, groups[0].Key, groups[0].Value);
      if (g == null || g.Length < 6) return false;
      int n = BitConverter.ToUInt16(g, 4);
      if (n != want.Count) return false;
      for (int i = 0; i < n; i++) {
        int id = BitConverter.ToUInt16(g, 6 + 14 * i + 12);
        byte[] d = Load(m, RT_ICON, id, groups[0].Value);
        if (d == null || d.Length != want[i].Data.Length) return false;
        for (int k = 0; k < d.Length; k++) if (d[k] != want[i].Data[k]) return false;
      }
      return true;
    } finally { FreeLibrary(m); }
  }
  // Write the icon file's pictures into every icon group of the exe (one when it has none).
  static Dictionary<ushort, int> nameOf = new Dictionary<ushort, int>();
  public static void Apply(string exe, string ico, string name) {
    var pics = ReadIco(ico);
    IntPtr m = Open(exe);
    List<KeyValuePair<int, ushort>> groups;
    var versions = new List<KeyValuePair<ushort, byte[]>>();
    int maxIcon = 0;
    try {
      groups = Groups(m);
      if (name != "") {
        foreach (var v in Versions(m)) {
          byte[] d = Load(m, RT_VERSION, v.Key, v.Value);
          if (d == null || d.Length < 40) continue;
          var root = ParseNode(d, 0);
          SetStrings(root, name);
          var ms = new MemoryStream(); WriteNode(ms, root);
          versions.Add(new KeyValuePair<ushort, byte[]>(v.Value, ms.ToArray()));
          nameOf[v.Value] = v.Key;
        }
        if (versions.Count == 0) {
          var root = NewVersion(name); SetStrings(root, name);
          var ms = new MemoryStream(); WriteNode(ms, root);
          versions.Add(new KeyValuePair<ushort, byte[]>(0x0409, ms.ToArray()));
          nameOf[0x0409] = 1;
        }
      }
      EnumResourceNames(m, RT_ICON, (mm, t, n, p) => { if (((long)n >> 16) == 0 && (int)n > maxIcon) maxIcon = (int)n; return true; }, IntPtr.Zero);
    } finally { FreeLibrary(m); }
    if (groups.Count == 0) groups.Add(new KeyValuePair<int, ushort>(1, 0x0409));
    int first = maxIcon + 1;
    IntPtr h = BeginUpdateResource(exe, false);
    if (h == IntPtr.Zero) throw new Exception("cannot open " + exe + " for update");
    bool ok = false;
    try {
      var langs = new HashSet<ushort>();
      foreach (var g in groups) langs.Add(g.Value);
      foreach (ushort lang in langs)
        for (int i = 0; i < pics.Count; i++)
          if (!UpdateResource(h, RT_ICON, (IntPtr)(first + i), lang, pics[i].Data, (uint)pics[i].Data.Length)) throw new Exception("icon write failed, win32 error " + Marshal.GetLastWin32Error());
      foreach (var g in groups) {
        var dir = new byte[6 + 14 * pics.Count];
        dir[2] = 1; dir[4] = (byte)pics.Count;
        for (int i = 0; i < pics.Count; i++) {
          int at = 6 + 14 * i; var e = pics[i];
          dir[at] = e.W; dir[at+1] = e.H; dir[at+2] = e.C;
          BitConverter.GetBytes(e.Planes).CopyTo(dir, at+4);
          BitConverter.GetBytes(e.Bits).CopyTo(dir, at+6);
          BitConverter.GetBytes(e.Data.Length).CopyTo(dir, at+8);
          BitConverter.GetBytes((ushort)(first + i)).CopyTo(dir, at+12);
        }
        if (!UpdateResource(h, RT_GROUP, (IntPtr)g.Key, g.Value, dir, (uint)dir.Length)) throw new Exception("icon group write failed, win32 error " + Marshal.GetLastWin32Error());
      }
      foreach (var v in versions)
        if (!UpdateResource(h, RT_VERSION, (IntPtr)nameOf[v.Key], v.Key, v.Value, (uint)v.Value.Length)) throw new Exception("version write failed, win32 error " + Marshal.GetLastWin32Error());
      ok = true;
    } finally { EndUpdateResource(h, !ok); }
  }
}
"@
$fleetName = if ($env:FLEET_NAME) { $env:FLEET_NAME } else { '' }
if ($env:FLEET_MODE -eq 'has') {
  $ok = [FleetIcon]::Has($env:FLEET_EXE, $env:FLEET_ICO)
  if ($ok -and $fleetName -ne '') { $ok = [FleetIcon]::Named($env:FLEET_EXE, $fleetName) }
  if ($ok) { 'yes' } else { 'no' }
}
elseif ($env:FLEET_MODE -eq 'apply') { [FleetIcon]::Apply($env:FLEET_EXE, $env:FLEET_ICO, $fleetName); 'done' }
`;

const SHORTCUT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
$targets = @($env:FLEET_TARGETS -split '\|' | Where-Object { $_ })
foreach ($folder in @($env:FLEET_FOLDERS -split '\|' | Where-Object { $_ })) {
  if (-not (Test-Path -LiteralPath $folder)) { continue }
  foreach ($f in Get-ChildItem -LiteralPath $folder -Filter *.lnk -Recurse -ErrorAction SilentlyContinue) {
    $l = $sh.CreateShortcut($f.FullName)
    $hit = $false
    foreach ($t in $targets) { if ($l.TargetPath -ieq $t) { $hit = $true } }
    if (-not $hit) { continue }
    $want = $env:FLEET_ICO + ',0'
    if ($l.IconLocation -ieq $want) { "current|" + $f.FullName; continue }
    $l.IconLocation = $want
    $l.Save()
    "changed|" + $f.FullName
  }
}
`;

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run a PowerShell script (passed encoded, so no quoting) with extra environment variables. */
export function runPowerShell(
  script: string,
  extraEnv: Record<string, string>,
): RunResult {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  // A long script (the program resource one) would pass the command-line limit once encoded
  // (task P4.SS1.SH1.T7): it runs from a temporary file instead.
  const file =
    encoded.length > 16_000
      ? join(mkdtempSync(join(tmpdir(), "fleet-ps-")), "script.ps1")
      : undefined;
  if (file !== undefined) writeFileSync(file, `\uFEFF${script}`, "utf8");
  const r = spawnSync(
    "powershell",
    file !== undefined
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          file,
        ]
      : ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
      env: { ...process.env, ...extraEnv },
    },
  );
  if (file !== undefined)
    rmSync(dirname(file), { recursive: true, force: true });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error) : ""),
  };
}

function runProgram(command: string, args: string[]): RunResult {
  const r = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error) : ""),
  };
}

// ---------------------------------------------------------------------------------------------
// State, context.
// ---------------------------------------------------------------------------------------------

interface StateEntry {
  /** The backup of the original program file (or icon file). */
  backup?: string;
  /** Digest of the program file as the vendor shipped it, when backed up. */
  original?: string;
  /** Digest of the file after the swap. */
  swapped?: string;
  /** Windows (task P4.SS1.SH1.T7): digest of the program file once its version resource names FleetCommand. */
  named?: string;
  /** For a fleetctl the upgrade placed: the digest of the build it was copied from. */
  source?: string;
  /** A shortcut named FleetCommand this install made: the Herdr shortcut it replaced (if any). */
  restoreTo?: string;
  /** The FleetCommand shortcut itself (its real path; the state key is lower-cased). */
  lnk?: string;
  /** The FleetCommand shortcut was made new (no Herdr shortcut stood there). */
  created?: boolean;
  /** A file FleetCommand writes on a Linux desktop: a launcher or an icon (task P4.SS1.SH1.T2). */
  linux?: "desktop" | "icon";
  /** An app bundle's names as the vendor shipped them (null: the key was not there). */
  names?: {
    name: string | null;
    display: string | null;
    ls?: string | null;
    stringsBackup?: string | null;
  };
}
type State = Record<string, StateEntry>;

export interface InsigniaContext {
  platform: Platform;
  /** Where the insignia keeps its backups, the shortcut icon and its state (a fleet home folder). */
  dir: string;
  /** The folder holding `insignia-<size>.png`. */
  assetsDir: string;
  env: Record<string, string | undefined>;
  home: string;
  out: (line: string) => void;
  err: (line: string) => void;
  runPowerShell: (script: string, env: Record<string, string>) => RunResult;
  run: (command: string, args: string[]) => RunResult;
  /** True when the program file (or app bundle) is in use by a running program. */
  isRunning: (path: string) => boolean;
  /** Start the detached helper that applies the swap once the program is closed. */
  spawnWaiter: (target: string) => void;
  /** Where the shortcuts live (tests name temporary folders). */
  shortcutFolders?: string[];
  /** The Start-menu folder a missing FleetCommand shortcut is made in (tests name a temporary one). */
  startMenuFolder?: string;
  /**
   * Task P4.SS1.SH1.T2: change an open Herdr in place instead of waiting for it to be closed. On
   * Windows the open program file is moved aside (Windows lets a running program file be renamed)
   * and the iconed copy takes its name; on the Mac the bundle's files are written and the bundle is
   * signed again, which never disturbs the running app (codesign writes a new file). The open
   * window keeps what it started with until Herdr is reopened. Off: the old rule (a helper waits).
   */
  swapWhileOpen?: boolean;
  /** Windows: the pinned taskbar buttons' folder (icon only, never renamed, so the pin stays). */
  pinnedFolders?: string[];
  /** Linux: the system data folders (`XDG_DATA_DIRS`) whose launchers are overridden per user. */
  linuxSystemDataDirs?: string[];
}

export function keyOf(path: string, platform: Platform): string {
  return platform === "win32" ? path.replace(/\//g, "\\").toLowerCase() : path;
}

function statePath(ctx: InsigniaContext): string {
  return join(ctx.dir, "state.json");
}

export function readState(ctx: InsigniaContext): State {
  try {
    const v = JSON.parse(readFileSync(statePath(ctx), "utf8")) as unknown;
    return v !== null && typeof v === "object" ? (v as State) : {};
  } catch {
    return {};
  }
}

function writeState(ctx: InsigniaContext, state: State): void {
  mkdirSync(ctx.dir, { recursive: true });
  writeFileSync(statePath(ctx), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function updateEntry(
  ctx: InsigniaContext,
  path: string,
  change: Partial<StateEntry>,
): void {
  const state = readState(ctx);
  const k = keyOf(path, ctx.platform);
  state[k] = { ...state[k], ...change };
  writeState(ctx, state);
}

function deleteEntry(ctx: InsigniaContext, key: string): void {
  const state = readState(ctx);
  delete state[key];
  writeState(ctx, state);
}

/** The icon file on disk (rebuilt when its bytes differ), used for shortcuts and exe icons. */
export function ensureIcoFile(ctx: InsigniaContext): string | undefined {
  const pngs = readInsigniaPngs(ctx.assetsDir);
  if (pngs.length === 0) return undefined;
  const bytes = buildIco(pngs);
  const file = join(ctx.dir, "insignia.ico");
  try {
    if (readFileSync(file).equals(bytes)) return file;
  } catch {
    // Not there yet.
  }
  mkdirSync(ctx.dir, { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/** A real context for this machine. */
export function realContext(opts: {
  platform?: Platform;
  dir: string;
  assetsDir: string;
  env?: Record<string, string | undefined>;
  home: string;
  out: (line: string) => void;
  err: (line: string) => void;
  /** How to start this program again (the detached helper). */
  self?: { command: string; args: string[] };
}): InsigniaContext {
  const platform = opts.platform ?? (process.platform as Platform);
  return {
    platform,
    dir: opts.dir,
    assetsDir: opts.assetsDir,
    env: opts.env ?? process.env,
    home: opts.home,
    out: opts.out,
    err: opts.err,
    runPowerShell,
    run: runProgram,
    isRunning: (path) => defaultIsRunning(path, platform),
    spawnWaiter: (target) => spawnDefaultWaiter(opts.dir, target, opts.self),
    swapWhileOpen: true,
  };
}

/**
 * Whether a process with the program's image name counts as the program being open: its path
 * is the program's, or its path cannot be read (an open Herdr can show an empty path), which
 * is taken as open because closing or replacing a program that is open is never safe.
 */
export function processCountsAsOpen(
  target: string,
  processPath: string | undefined | null,
): boolean {
  const p = (processPath ?? "").trim();
  if (p === "") return true;
  const norm = (s: string): string => s.replace(/\//g, "\\").toLowerCase();
  return norm(p) === norm(target);
}

const WINDOWS_RUNNING_SCRIPT =
  "$n = [IO.Path]::GetFileNameWithoutExtension($env:FLEET_EXE); foreach ($p in @(Get-Process -Name $n -ErrorAction SilentlyContinue)) { $x = ''; try { $x = [string]$p.Path } catch { $x = '' }; 'proc|' + $x }";

function defaultIsRunning(path: string, platform: Platform): boolean {
  if (platform === "win32") {
    const r = runPowerShell(WINDOWS_RUNNING_SCRIPT, { FLEET_EXE: path });
    return r.stdout
      .split(/\r?\n/)
      .filter((l) => l.startsWith("proc|"))
      .some((l) => processCountsAsOpen(path, l.slice(5)));
  }
  const r = runProgram("pgrep", ["-f", join(path, "Contents", "MacOS")]);
  return r.status === 0;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnDefaultWaiter(
  dir: string,
  target: string,
  self: { command: string; args: string[] } | undefined,
): void {
  if (self === undefined) return;
  const lock = join(dir, "waiter.json");
  try {
    const v = JSON.parse(readFileSync(lock, "utf8")) as { pid?: number };
    if (typeof v.pid === "number" && pidAlive(v.pid)) return;
  } catch {
    // No helper waiting.
  }
  // The waiter outlives this command while Herdr is open. Run from the build itself (dist\...exe)
  // it would lock that file and the next `upgrade` could not replace it (EPERM), so a compiled
  // build runs from a private copy; a runtime plus script (args set) locks only the runtime.
  let command = self.command;
  if (self.args.length === 0) {
    const copyDir = join(dir, "waiter");
    try {
      mkdirSync(copyDir, { recursive: true });
      for (const f of readdirSync(copyDir)) {
        try {
          rmSync(join(copyDir, f), { force: true }); // a copy still running stays; that is fine
        } catch {
          // Locked by a live waiter.
        }
      }
      const copy = join(copyDir, `fleetctl-waiter-${Date.now()}.exe`);
      copyFileSync(self.command, copy);
      command = copy;
    } catch {
      // No copy possible: run in place rather than not wait at all.
    }
  }
  const args = [...self.args, "icon", "apply", "--wait", "--only", target];
  // Bug B48: on Windows a landing reaches the machine over SSH, and everything that session
  // starts is ended with it, so a helper started the ordinary way died before Herdr was closed.
  // Started through WMI it belongs to no session's job and waits as long as Herdr stays open.
  let pid: number | undefined =
    process.platform === "win32"
      ? spawnOutsideSession(command, args)
      : undefined;
  if (pid === undefined) {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    pid = child.pid;
  }
  if (pid !== undefined) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid, target }), "utf8");
  }
}

const WMI_START_SCRIPT = `
$ErrorActionPreference = 'Stop'
$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:FLEET_CMDLINE; ProcessStartupInformation = $si }
if ($r.ReturnValue -ne 0) { exit 1 }
'pid|' + $r.ProcessId
`;

/** A Windows command line: each argument quoted (paths here hold no quote marks). */
export function windowsCommandLine(command: string, args: string[]): string {
  return [command, ...args]
    .map((a) =>
      /[\s"]/.test(a) || a === "" ? `"${a.replace(/"/g, '\\"')}"` : a,
    )
    .join(" ");
}

/** Start a hidden program through WMI, outside this session; its pid, or undefined when that failed. */
function spawnOutsideSession(
  command: string,
  args: string[],
): number | undefined {
  const r = runPowerShell(WMI_START_SCRIPT, {
    FLEET_CMDLINE: windowsCommandLine(command, args),
  });
  const m = /pid\|(\d+)/.exec(r.stdout);
  return r.status === 0 && m !== null ? Number(m[1]) : undefined;
}

// ---------------------------------------------------------------------------------------------
// One program file (Windows).
// ---------------------------------------------------------------------------------------------

export type IconResult =
  | "set"
  /** Set while the program was open: it shows once Herdr is reopened. */
  | "set-open"
  | "current"
  | "waiting"
  | "missing"
  | "failed"
  | "restored";

export function exeHasInsignia(
  ctx: InsigniaContext,
  exe: string,
  ico: string,
  name?: string,
): boolean {
  const r = ctx.runPowerShell(WINDOWS_ICON_SCRIPT, {
    FLEET_MODE: "has",
    FLEET_EXE: exe,
    FLEET_ICO: ico,
    FLEET_NAME: name ?? "",
  });
  return r.status === 0 && r.stdout.trim().endsWith("yes");
}

function backupPathFor(ctx: InsigniaContext, exe: string): string {
  const h = createHash("sha256")
    .update(keyOf(exe, ctx.platform))
    .digest("hex")
    .slice(0, 8);
  return join(ctx.dir, "backups", `${h}-${basename(exe)}.original`);
}

/** Replace a file by a copy made beside it: written to a temporary name, then renamed over it. */
function replaceFile(target: string, write: (tmp: string) => void): void {
  const tmp = `${target}.fleet-icon.tmp`;
  rmSync(tmp, { force: true });
  try {
    write(tmp);
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The name an open program file is moved aside to (task P4.SS1.SH1.T2). */
const ASIDE_MARK = ".fleet-old-";

/** Delete the program files earlier swaps moved aside; one still open stays until next time. */
function clearAside(exe: string): void {
  const prefix = `${basename(exe)}${ASIDE_MARK}`.toLowerCase();
  let names: string[] = [];
  try {
    names = readdirSync(dirname(exe));
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.toLowerCase().startsWith(prefix)) continue;
    try {
      rmSync(join(dirname(exe), name), { force: true });
    } catch {
      // Still open (the Herdr that was running when it was moved): cleared on a later run.
    }
  }
}

/**
 * Replace a program file that is open (task P4.SS1.SH1.T2): Windows refuses to write a running
 * program file but lets it be renamed, so the new copy is written beside it, the open file is moved
 * aside (the running Herdr keeps running from it) and the copy takes the name. When the copy cannot
 * take the name the open file is moved back, so a failure leaves the program as it was.
 */
function replaceOpenFile(target: string, write: (tmp: string) => void): void {
  const tmp = `${target}.fleet-icon.tmp`;
  const aside = `${target}${ASIDE_MARK}${Date.now()}`;
  rmSync(tmp, { force: true });
  try {
    write(tmp);
    renameSync(target, aside);
    try {
      renameSync(tmp, target);
    } catch (e) {
      renameSync(aside, target);
      throw e;
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Put the insignia into one Windows program file. `current` when it already holds it (nothing
 * is written); `waiting` when the program is open (it is never closed; a helper applies the
 * swap once it is closed); otherwise the original is backed up once and the icon written to a
 * copy that then takes the file's place, so a failure leaves the program as it was.
 */
export function ensureExeIcon(
  ctx: InsigniaContext,
  exe: string,
  opts: {
    label: string;
    /** Checked on the new copy before it replaces the program (for example `--version`). */
    verify?: (copy: string) => boolean;
    /** Never start the helper (the helper itself, which polls instead). */
    noWaiter?: boolean;
    /**
     * Also write FleetCommand into the program's version resource (FileDescription and
     * ProductName), which Windows shows in Task Manager, the taskbar hover and jump list, and
     * Open with (task P4.SS1.SH1.T7).
     */
    brandName?: boolean;
  },
): IconResult {
  if (!existsSync(exe)) return "missing";
  const name = opts.brandName === true ? PRODUCT_NAME : undefined;
  const remember = (): void =>
    updateEntry(ctx, exe, {
      swapped: sha256(exe),
      named: name !== undefined ? sha256(exe) : undefined,
    });
  clearAside(exe);
  const ico = ensureIcoFile(ctx);
  if (ico === undefined) {
    ctx.err(`icon: no insignia pictures found in ${ctx.assetsDir}`);
    return "failed";
  }
  if (exeHasInsignia(ctx, exe, ico, name)) {
    // Remembered, so the next `--if-changed` run knows this file without asking PowerShell.
    const now = sha256(exe);
    const e = readState(ctx)[keyOf(exe, ctx.platform)];
    if (e?.swapped !== now || (name !== undefined && e?.named !== now))
      remember();
    return "current";
  }
  const open = ctx.isRunning(exe);
  if (open && !ctx.swapWhileOpen) {
    if (!opts.noWaiter) ctx.spawnWaiter(exe);
    return "waiting";
  }
  const digest = sha256(exe);
  const entry = readState(ctx)[keyOf(exe, ctx.platform)];
  const backup = entry?.backup ?? backupPathFor(ctx, exe);
  try {
    if (entry?.original !== digest || !existsSync(backup)) {
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(exe, backup);
      updateEntry(ctx, exe, { backup, original: digest });
    }
    const write = (tmp: string): void => {
      copyFileSync(exe, tmp);
      const r = ctx.runPowerShell(WINDOWS_ICON_SCRIPT, {
        FLEET_MODE: "apply",
        FLEET_EXE: tmp,
        FLEET_ICO: ico,
        FLEET_NAME: name ?? "",
      });
      if (r.status !== 0)
        throw new Error((r.stderr || r.stdout || "icon write failed").trim());
      if (!exeHasInsignia(ctx, tmp, ico, name))
        throw new Error("the icon or the name did not take in the new copy");
      if (opts.verify !== undefined && !opts.verify(tmp))
        throw new Error("the new copy does not run");
    };
    if (open) replaceOpenFile(exe, write);
    else replaceFile(exe, write);
    remember();
    return open ? "set-open" : "set";
  } catch (e) {
    // The program turned out to be open after all (its path was hidden from the check): treat
    // it as open, never as a failure.
    const code = (e as { code?: unknown }).code;
    if (code === "EPERM" || code === "EBUSY") {
      if (!opts.noWaiter) ctx.spawnWaiter(exe);
      return "waiting";
    }
    ctx.err(
      `icon: could not put the insignia on ${opts.label}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "failed";
  }
}

/** Put the original program file back from its backup. */
export function restoreExe(ctx: InsigniaContext, exe: string): IconResult {
  const entry = readState(ctx)[keyOf(exe, ctx.platform)];
  if (entry?.backup === undefined || !existsSync(entry.backup))
    return "missing";
  if (ctx.isRunning(exe)) return "waiting";
  const backup = entry.backup;
  try {
    replaceFile(exe, (tmp) => copyFileSync(backup, tmp));
    updateEntry(ctx, exe, { swapped: undefined, named: undefined });
    return "restored";
  } catch (e) {
    ctx.err(
      `icon: could not put back ${exe}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "failed";
  }
}

/** Point every existing shortcut to one of the programs at the insignia icon file. */
export function setShortcutIcons(
  ctx: InsigniaContext,
  targets: string[],
): { changed: string[]; current: string[]; failed?: string } {
  const ico = ensureIcoFile(ctx);
  const result: { changed: string[]; current: string[]; failed?: string } = {
    changed: [],
    current: [],
  };
  if (ico === undefined || targets.length === 0) return result;
  const folders = [...shortcutFoldersOf(ctx), ...pinnedFoldersOf(ctx)];
  const r = ctx.runPowerShell(SHORTCUT_SCRIPT, {
    FLEET_TARGETS: targets.join("|"),
    FLEET_FOLDERS: folders.join("|"),
    FLEET_ICO: ico,
  });
  if (r.status !== 0) {
    result.failed = (r.stderr || r.stdout || "powershell failed").trim();
    return result;
  }
  for (const line of r.stdout.split(/\r?\n/)) {
    const [kind, path] = line.split("|");
    if (kind === "changed" && path) result.changed.push(path);
    else if (kind === "current" && path) result.current.push(path);
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// The name FleetCommand: Windows shortcuts, the window title, the Mac app's names (ticket 36).
// ---------------------------------------------------------------------------------------------

export const PRODUCT_NAME = "FleetCommand";
const PRODUCT_LNK = `${PRODUCT_NAME}.lnk`;

/** The Start-menu program folders: the user's first, then the machine-wide one. */
function startMenuFoldersOf(ctx: InsigniaContext): string[] {
  if (ctx.startMenuFolder !== undefined) return [ctx.startMenuFolder];
  const appdata = ctx.env.APPDATA ?? join(ctx.home, "AppData", "Roaming");
  const rest = ["Microsoft", "Windows", "Start Menu", "Programs"];
  return [
    join(appdata, ...rest),
    ...(ctx.env.ProgramData ? [join(ctx.env.ProgramData, ...rest)] : []),
  ];
}

/** Where Start-menu and desktop shortcuts live (tests name temporary folders). */
function shortcutFoldersOf(ctx: InsigniaContext): string[] {
  if (ctx.shortcutFolders !== undefined) return ctx.shortcutFolders;
  return [
    ...startMenuFoldersOf(ctx),
    join(ctx.home, "Desktop"),
    ...(ctx.env.PUBLIC ? [join(ctx.env.PUBLIC, "Desktop")] : []),
  ];
}

/**
 * The pinned taskbar buttons (task P4.SS1.SH1.T2): their shortcuts get the insignia icon but keep
 * their names, because the taskbar finds a pin by its file. A context that names its own shortcut
 * folders (a test) has none unless it names them too.
 */
function pinnedFoldersOf(ctx: InsigniaContext): string[] {
  if (ctx.pinnedFolders !== undefined) return ctx.pinnedFolders;
  if (ctx.shortcutFolders !== undefined) return [];
  const appdata = ctx.env.APPDATA ?? join(ctx.home, "AppData", "Roaming");
  return [
    join(
      appdata,
      "Microsoft",
      "Internet Explorer",
      "Quick Launch",
      "User Pinned",
      "TaskBar",
    ),
  ];
}

const LIST_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
foreach ($folder in @($env:FLEET_FOLDERS -split '\|' | Where-Object { $_ })) {
  if (-not (Test-Path -LiteralPath $folder)) { continue }
  foreach ($f in Get-ChildItem -LiteralPath $folder -Filter *.lnk -Recurse -ErrorAction SilentlyContinue) {
    $l = $sh.CreateShortcut($f.FullName)
    'lnk|' + $f.FullName + '|' + $l.TargetPath
  }
}
`;

const CREATE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:FLEET_LNK)
$l.TargetPath = $env:FLEET_TARGET
$l.WorkingDirectory = Split-Path -Parent $env:FLEET_TARGET
$l.Description = $env:FLEET_NAME
$l.IconLocation = $env:FLEET_ICO + ',0'
$l.Save()
`;

export interface BrandResult {
  changed: number;
  current: number;
  failed?: string;
}

/**
 * Shortcuts to the program are named FleetCommand: each Herdr shortcut is kept (byte for byte)
 * and replaced by a FleetCommand one beside it; when no Start-menu shortcut to the program
 * exists one is made; a shortcut that is not ours and already has that name is left alone. A
 * shortcut never needs the program closed, so this runs whether or not Herdr is open.
 */
export function brandShortcuts(
  ctx: InsigniaContext,
  targets: string[],
): BrandResult {
  const result: BrandResult = { changed: 0, current: 0 };
  const ico = ensureIcoFile(ctx);
  if (ico === undefined || targets.length === 0) return result;
  const listed = ctx.runPowerShell(LIST_SCRIPT, {
    FLEET_FOLDERS: shortcutFoldersOf(ctx).join("|"),
  });
  if (listed.status !== 0) {
    result.failed = (
      listed.stderr ||
      listed.stdout ||
      "powershell failed"
    ).trim();
    return result;
  }
  const norm = (p: string): string => keyOf(p, ctx.platform);
  const isTarget = (t: string): boolean =>
    targets.some((x) => norm(x) === norm(t));
  const all = listed.stdout
    .split(/\r?\n/)
    .map((l) => l.trim().split("|"))
    .filter((p) => p[0] === "lnk" && p[1] !== undefined)
    .map((p) => ({ path: p[1] as string, target: p[2] ?? "" }));
  const present = new Set(
    all.filter((l) => isTarget(l.target)).map((l) => norm(l.path)),
  );
  const fail = (path: string, e: unknown): void => {
    result.failed = `${path}: ${e instanceof Error ? e.message : String(e)}`;
    ctx.err(
      `icon: could not name a shortcut ${PRODUCT_NAME}: ${result.failed}`,
    );
  };
  for (const m of all.filter((l) => isTarget(l.target))) {
    if (basename(m.path).toLowerCase() === PRODUCT_LNK.toLowerCase()) continue;
    const dest = join(dirname(m.path), PRODUCT_LNK);
    const clash = all.find((l) => norm(l.path) === norm(dest));
    if (clash !== undefined && !isTarget(clash.target)) continue; // not ours
    try {
      const backup = join(
        ctx.dir,
        "backups",
        "shortcuts",
        `${keyHash(m.path)}-${basename(m.path)}`,
      );
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(m.path, backup);
      if (clash === undefined) copyFileSync(m.path, dest);
      rmSync(m.path, { force: true });
      updateEntry(ctx, dest, { backup, restoreTo: m.path, lnk: dest });
      present.delete(norm(m.path));
      present.add(norm(dest));
      result.changed++;
    } catch (e) {
      fail(m.path, e);
    }
  }
  const startDirs = startMenuFoldersOf(ctx).map(norm);
  const inStart = [...present].some(
    (p) =>
      basename(p) === PRODUCT_LNK.toLowerCase() &&
      startDirs.some((d) => p.startsWith(d)),
  );
  const dest = join(startMenuFoldersOf(ctx)[0] as string, PRODUCT_LNK);
  // A FleetCommand shortcut that is not ours stands there: never replaced.
  const foreign = all.some((l) => norm(l.path) === norm(dest));
  if (!inStart && !foreign) {
    try {
      mkdirSync(dirname(dest), { recursive: true });
      const r = ctx.runPowerShell(CREATE_SCRIPT, {
        FLEET_LNK: dest,
        FLEET_TARGET: targets[0] as string,
        FLEET_NAME: PRODUCT_NAME,
        FLEET_ICO: ico,
      });
      if (r.status !== 0) throw new Error((r.stderr || r.stdout).trim());
      updateEntry(ctx, dest, { created: true, lnk: dest });
      result.changed++;
    } catch (e) {
      fail(dest, e);
    }
  }
  if (result.changed === 0 && result.failed === undefined)
    result.current = present.size;
  return result;
}

/** Put the Herdr shortcuts back and remove the FleetCommand ones this install made. */
export function restoreShortcuts(ctx: InsigniaContext): number {
  let n = 0;
  for (const [k, e] of Object.entries(readState(ctx))) {
    if (e.lnk === undefined || (e.restoreTo === undefined && !e.created))
      continue;
    try {
      if (e.restoreTo !== undefined && e.backup !== undefined) {
        mkdirSync(dirname(e.restoreTo), { recursive: true });
        copyFileSync(e.backup, e.restoreTo);
      }
      rmSync(e.lnk, { force: true });
      deleteEntry(ctx, k);
      n++;
    } catch (err) {
      ctx.err(
        `icon: could not put back ${e.restoreTo ?? e.lnk}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return n;
}

/** Make the window title read FleetCommand (FleetView reads title.txt at start); true when changed. */
export function writeTitleFile(ctx: InsigniaContext): boolean {
  const file = join(ctx.dir, "title.txt");
  try {
    if (readFileSync(file, "utf8").trim() === PRODUCT_NAME) return false;
  } catch {
    // Not there yet.
  }
  mkdirSync(ctx.dir, { recursive: true });
  writeFileSync(file, `${PRODUCT_NAME}\n`, "utf8");
  return true;
}

export function removeTitleFile(ctx: InsigniaContext): void {
  rmSync(join(ctx.dir, "title.txt"), { force: true });
}

const PLIST_BUDDY = "/usr/libexec/PlistBuddy";
const NAME_KEYS = ["CFBundleName", "CFBundleDisplayName"] as const;
const LOCALIZED_KEY = "LSHasLocalizedDisplayName";
// Finder, Spotlight and the Dock show the folder name unless the bundle says its display name is
// localized and carries the name in an InfoPlist.strings file.
const STRINGS_REL = join(
  "Contents",
  "Resources",
  "en.lproj",
  "InfoPlist.strings",
);
const STRINGS_TEXT = `"CFBundleName" = "${PRODUCT_NAME}";\n"CFBundleDisplayName" = "${PRODUCT_NAME}";\n`;

function plistGet(
  ctx: InsigniaContext,
  plist: string,
  key: string,
): string | null {
  const r = ctx.run(PLIST_BUDDY, ["-c", `Print :${key}`, plist]);
  return r.status === 0 ? r.stdout.trim() : null;
}

function plistPut(
  ctx: InsigniaContext,
  plist: string,
  key: string,
  value: string | null,
  type: "string" | "bool" = "string",
): void {
  if (value === null) {
    ctx.run(PLIST_BUDDY, ["-c", `Delete :${key}`, plist]);
    return;
  }
  const set = ctx.run(PLIST_BUDDY, ["-c", `Set :${key} ${value}`, plist]);
  if (set.status !== 0) {
    const add = ctx.run(PLIST_BUDDY, [
      "-c",
      `Add :${key} ${type} ${value}`,
      plist,
    ]);
    if (add.status !== 0)
      throw new Error(
        `cannot set ${key}: ${(add.stderr || add.stdout).trim()}`,
      );
  }
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The bundle's folder name without `.app` ("Herdr" for Herdr.app). */
function folderName(bundle: string): string {
  return basename(bundle).replace(/\.app$/i, "");
}

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** The bundle's names as FleetCommand wants them; true when they are. */
function bundleNamed(
  ctx: InsigniaContext,
  bundle: string,
): {
  ok: boolean;
  now: { name: string | null; display: string | null; ls: string | null };
  have: string | null;
} {
  const plist = join(bundle, "Contents", "Info.plist");
  const now = {
    name: plistGet(ctx, plist, NAME_KEYS[0]),
    display: plistGet(ctx, plist, NAME_KEYS[1]),
    ls: plistGet(ctx, plist, LOCALIZED_KEY),
  };
  const have = readText(join(bundle, STRINGS_REL));
  return {
    ok:
      now.name === PRODUCT_NAME &&
      now.display === folderName(bundle) &&
      now.ls === "true" &&
      have === STRINGS_TEXT,
    now,
    have,
  };
}

/**
 * The Mac app shows as FleetCommand (Finder, Applications, Spotlight, Dock, the menu bar): the
 * bundle's name is set, the bundle says its display name is localized and carries FleetCommand in
 * en.lproj/InfoPlist.strings, and the plist's own display name is the folder's name, because Finder
 * uses the localized name only when the plist's display name matches the folder (task
 * P4.SS1.SH1.T2: with FleetCommand there, Finder showed "Herdr.app"). The folder keeps its name,
 * because Herdr's updater writes beside it. The vendor's values are kept for `icon restore`, and the
 * bundle is re-signed ad hoc. An open app is changed in place when the context allows it (it shows
 * after Herdr is reopened); otherwise a helper waits.
 */
export function ensureBundleName(
  ctx: InsigniaContext,
  bundle: string,
  opts: { noWaiter?: boolean } = {},
): IconResult {
  const plist = join(bundle, "Contents", "Info.plist");
  if (!existsSync(plist)) return "missing";
  const strings = join(bundle, STRINGS_REL);
  const { ok, now, have } = bundleNamed(ctx, bundle);
  if (ok) return "current";
  const open = ctx.isRunning(bundle);
  if (open && !ctx.swapWhileOpen) {
    if (!opts.noWaiter) ctx.spawnWaiter(bundle);
    return "waiting";
  }
  const folder = folderName(bundle);
  const kept = readState(ctx)[keyOf(bundle, ctx.platform)]?.names;
  // A value this install wrote is never taken for the vendor's.
  const ours = (v: string | null, set: string[]): boolean =>
    v !== null && set.includes(v);
  const names: NonNullable<StateEntry["names"]> = {
    name: !ours(now.name, [PRODUCT_NAME]) ? now.name : (kept?.name ?? null),
    display:
      kept !== undefined && ours(now.display, [PRODUCT_NAME, folder])
        ? kept.display
        : !ours(now.display, [PRODUCT_NAME])
          ? now.display
          : null,
    ls: now.ls !== "true" ? now.ls : (kept?.ls ?? null),
    stringsBackup: kept?.stringsBackup ?? null,
  };
  try {
    if (
      have !== null &&
      have !== STRINGS_TEXT &&
      names.stringsBackup === null
    ) {
      names.stringsBackup = join(
        ctx.dir,
        "backups",
        `${keyHash(bundle)}-InfoPlist.strings.original`,
      );
      mkdirSync(dirname(names.stringsBackup), { recursive: true });
      writeFileSync(names.stringsBackup, have);
    }
    updateEntry(ctx, bundle, { names });
    plistPut(ctx, plist, NAME_KEYS[0], PRODUCT_NAME);
    plistPut(ctx, plist, NAME_KEYS[1], folder);
    plistPut(ctx, plist, LOCALIZED_KEY, "true", "bool");
    mkdirSync(dirname(strings), { recursive: true });
    writeFileSync(strings, STRINGS_TEXT, "utf8");
    const signed = ctx.run("codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      bundle,
    ]);
    if (signed.status !== 0) {
      undoNames(ctx, bundle, names);
      throw new Error(
        `codesign failed: ${(signed.stderr || signed.stdout).trim()}`,
      );
    }
    ctx.run("touch", [bundle]);
    // Finder and the Dock read the names LaunchServices holds: tell it the bundle changed.
    ctx.run(LSREGISTER, ["-f", bundle]);
    return open ? "set-open" : "set";
  } catch (e) {
    ctx.err(
      `icon: could not name ${bundle} ${PRODUCT_NAME}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "failed";
  }
}

/** Put the vendor's names, localized flag and strings file back (no signing). */
function undoNames(
  ctx: InsigniaContext,
  bundle: string,
  names: NonNullable<StateEntry["names"]>,
): void {
  const plist = join(bundle, "Contents", "Info.plist");
  plistPut(ctx, plist, NAME_KEYS[0], names.name);
  plistPut(ctx, plist, NAME_KEYS[1], names.display);
  plistPut(ctx, plist, LOCALIZED_KEY, names.ls ?? null, "bool");
  const strings = join(bundle, STRINGS_REL);
  if (names.stringsBackup != null && existsSync(names.stringsBackup))
    copyFileSync(names.stringsBackup, strings);
  else rmSync(strings, { force: true });
}

export function restoreBundleName(
  ctx: InsigniaContext,
  bundle: string,
): IconResult {
  const names = readState(ctx)[keyOf(bundle, ctx.platform)]?.names;
  if (names === undefined) return "missing";
  if (ctx.isRunning(bundle)) return "waiting";
  try {
    undoNames(ctx, bundle, names);
    ctx.run("codesign", ["--force", "--deep", "--sign", "-", bundle]);
    ctx.run("touch", [bundle]);
    updateEntry(ctx, bundle, { names: undefined });
    return "restored";
  } catch (e) {
    ctx.err(
      `icon: could not put back the name of ${bundle}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "failed";
  }
}

// ---------------------------------------------------------------------------------------------
// macOS: the Herdr app bundle's icon.
// ---------------------------------------------------------------------------------------------

/** The `.app` folder a program inside it belongs to; undefined when it is not in a bundle. */
export function bundleOf(program: string): string | undefined {
  let real = program;
  try {
    real = realpathSync(program);
  } catch {
    // Use the name as given.
  }
  const m = /\.app(?:\/|\\)/.exec(real);
  return m === null ? undefined : real.slice(0, m.index + 4);
}

export function ensureBundleIcon(
  ctx: InsigniaContext,
  bundle: string,
  opts: { noWaiter?: boolean } = {},
): IconResult {
  const pngs = readInsigniaPngs(ctx.assetsDir);
  if (pngs.length === 0) {
    ctx.err(`icon: no insignia pictures found in ${ctx.assetsDir}`);
    return "failed";
  }
  const plist = join(bundle, "Contents", "Info.plist");
  if (!existsSync(plist)) return "missing";
  const named = ctx.run("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleIconFile",
    plist,
  ]);
  let name = named.status === 0 ? named.stdout.trim() : "";
  if (name === "") name = "AppIcon";
  if (!name.endsWith(".icns")) name = `${name}.icns`;
  const icns = join(bundle, "Contents", "Resources", name);
  const bytes = buildIcns(pngs);
  let have: Buffer | undefined;
  try {
    have = readFileSync(icns);
  } catch {
    have = undefined;
  }
  if (have?.equals(bytes)) return "current";
  const open = ctx.isRunning(bundle);
  if (open && !ctx.swapWhileOpen) {
    if (!opts.noWaiter) ctx.spawnWaiter(bundle);
    return "waiting";
  }
  try {
    const entry = readState(ctx)[keyOf(bundle, ctx.platform)];
    const backup =
      entry?.backup ??
      join(ctx.dir, "backups", `${keyHash(bundle)}-${name}.original`);
    const digest =
      have === undefined
        ? undefined
        : createHash("sha256").update(have).digest("hex");
    if (
      have !== undefined &&
      (entry?.original !== digest || !existsSync(backup))
    ) {
      mkdirSync(dirname(backup), { recursive: true });
      writeFileSync(backup, have);
      updateEntry(ctx, bundle, { backup, original: digest });
    }
    mkdirSync(dirname(icns), { recursive: true });
    writeFileSync(icns, bytes);
    // Changing a file inside a signed bundle breaks its signature; sign it again ad hoc.
    const signed = ctx.run("codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      bundle,
    ]);
    if (signed.status !== 0) {
      if (have !== undefined) writeFileSync(icns, have);
      else rmSync(icns, { force: true });
      throw new Error(
        `codesign failed: ${(signed.stderr || signed.stdout).trim()}`,
      );
    }
    ctx.run("touch", [bundle]);
    ctx.run(LSREGISTER, ["-f", bundle]);
    updateEntry(ctx, bundle, {
      swapped: createHash("sha256").update(bytes).digest("hex"),
    });
    return open ? "set-open" : "set";
  } catch (e) {
    ctx.err(
      `icon: could not put the insignia on ${bundle}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "failed";
  }
}

function keyHash(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 8);
}

export function restoreBundle(
  ctx: InsigniaContext,
  bundle: string,
): IconResult {
  const entry = readState(ctx)[keyOf(bundle, ctx.platform)];
  if (entry?.backup === undefined || !existsSync(entry.backup))
    return "missing";
  if (ctx.isRunning(bundle)) return "waiting";
  const plist = join(bundle, "Contents", "Info.plist");
  const named = ctx.run("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleIconFile",
    plist,
  ]);
  let name = named.status === 0 ? named.stdout.trim() : "AppIcon";
  if (!name.endsWith(".icns")) name = `${name}.icns`;
  try {
    copyFileSync(entry.backup, join(bundle, "Contents", "Resources", name));
    ctx.run("codesign", ["--force", "--deep", "--sign", "-", bundle]);
    ctx.run("touch", [bundle]);
    updateEntry(ctx, bundle, { swapped: undefined });
    return "restored";
  } catch (e) {
    ctx.err(
      `icon: could not put back ${bundle}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "failed";
  }
}

// ---------------------------------------------------------------------------------------------
// Linux desktops: Herdr's launcher and the icon its window class finds (task P4.SS1.SH1.T2).
// ---------------------------------------------------------------------------------------------

/** The icon name FleetCommand's launcher uses (`<data>/icons/hicolor/<n>x<n>/apps/fleetcommand.png`). */
export const LINUX_ICON_NAME = "fleetcommand";
/** Herdr's window class and icon name: what panels and docks look up for its window. */
const HERDR_LINUX_NAME = "herdr-app";

function linuxDataHome(ctx: InsigniaContext): string {
  const x = ctx.env.XDG_DATA_HOME?.trim();
  return x ? x : join(ctx.home, ".local", "share");
}

function linuxSystemDataDirs(ctx: InsigniaContext): string[] {
  if (ctx.linuxSystemDataDirs !== undefined) return ctx.linuxSystemDataDirs;
  const x = ctx.env.XDG_DATA_DIRS?.trim();
  return (x ? x : "/usr/local/share:/usr/share").split(":").filter(Boolean);
}

/** The lines of a desktop entry's main group, `[Desktop Entry]`, as key and value. */
function entryFields(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let group = "";
  for (const line of text.split("\n")) {
    const g = /^\[(.*)\]\s*$/.exec(line);
    if (g !== null) {
      group = g[1] as string;
      continue;
    }
    if (group !== "Desktop Entry") continue;
    const m = /^([^=#\s][^=]*?)\s*=\s*(.*)$/.exec(line);
    if (m !== null && !out.has(m[1] as string))
      out.set(m[1] as string, m[2] as string);
  }
  return out;
}

/** True when a desktop entry starts Herdr's app (by its program, its window class or its icon). */
function isHerdrEntry(text: string): boolean {
  const f = entryFields(text);
  const exec =
    (f.get("Exec") ?? "").trim().replace(/^"/, "").split(/["\s]/)[0] ?? "";
  return (
    basename(exec) === HERDR_LINUX_NAME ||
    f.get("StartupWMClass") === HERDR_LINUX_NAME ||
    f.get("Icon") === HERDR_LINUX_NAME
  );
}

/**
 * Herdr's entry as FleetCommand's: in the main group the name is FleetCommand (translated names
 * dropped), the icon is the insignia, and the window class stays Herdr's so the desktop still
 * matches the window to the launcher. Everything else (how it starts, its actions) is kept. Applied
 * to its own result it changes nothing.
 */
export function brandDesktopEntry(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let group = "";
  let seen = { icon: false, wmClass: false };
  const close = (): void => {
    if (group !== "Desktop Entry") return;
    // Keep a blank line that ends the group after what is added.
    let at = out.length;
    while (at > 0 && out[at - 1] === "") at--;
    const add: string[] = [];
    if (!seen.icon) add.push(`Icon=${LINUX_ICON_NAME}`);
    if (!seen.wmClass) add.push(`StartupWMClass=${HERDR_LINUX_NAME}`);
    out.splice(at, 0, ...add);
  };
  for (const line of lines) {
    const g = /^\[(.*)\]\s*$/.exec(line);
    if (g !== null) {
      close();
      group = g[1] as string;
      seen = { icon: false, wmClass: false };
      out.push(line);
      continue;
    }
    if (group === "Desktop Entry") {
      if (/^Name\[[^\]]*\]\s*=/.test(line)) continue;
      if (/^Name\s*=/.test(line)) {
        out.push(`Name=${PRODUCT_NAME}`);
        continue;
      }
      if (/^Icon\s*=/.test(line)) {
        seen.icon = true;
        out.push(`Icon=${LINUX_ICON_NAME}`);
        continue;
      }
      if (/^StartupWMClass\s*=/.test(line)) seen.wmClass = true;
    }
    out.push(line);
  }
  close();
  return out.join("\n");
}

interface LinuxEntry {
  /** The file name (`herdr-app.desktop`). */
  name: string;
  /** Where Herdr's own entry is read from. */
  source: string;
  /** Where FleetCommand's entry is written: the user's applications folder, same name. */
  target: string;
}

/** Herdr's launchers: the user's own, and a system one overridden by a user one of the same name. */
function linuxHerdrEntries(ctx: InsigniaContext): LinuxEntry[] {
  const user = join(linuxDataHome(ctx), "applications");
  const found = new Map<string, LinuxEntry>();
  const scan = (dir: string, isUser: boolean): void => {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith(".desktop"));
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const text = readText(join(dir, name));
      if (text === null) continue;
      const herdr = isHerdrEntry(text);
      // A user file shadows a system one of the same name whatever it holds; one of ours (made
      // from a system entry) still names the system file as Herdr's.
      if (isUser) {
        const sys = found.get(name);
        const ours =
          readState(ctx)[keyOf(join(dir, name), ctx.platform)]?.created;
        if (sys !== undefined && ours) continue;
        if (!herdr) {
          found.delete(name);
          continue;
        }
        found.set(name, {
          name,
          source: join(dir, name),
          target: join(dir, name),
        });
      } else if (herdr && !found.has(name)) {
        found.set(name, {
          name,
          source: join(dir, name),
          target: join(user, name),
        });
      }
    }
  };
  // XDG_DATA_DIRS lists the most important folder first.
  for (const d of linuxSystemDataDirs(ctx))
    scan(join(d, "applications"), false);
  scan(user, true);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The text an entry's target should hold, and whether it does. */
function entryWanted(e: LinuxEntry): { want: string | null; ok: boolean } {
  const src = readText(e.source);
  if (src === null) return { want: null, ok: true };
  const want = brandDesktopEntry(src);
  return { want, ok: readText(e.target) === want };
}

/** The insignia as an SVG (the PNG inside), for Herdr's scalable icon. */
function insigniaSvg(pngs: PngImage[]): string | undefined {
  const big = pngs[pngs.length - 1];
  if (big === undefined) return undefined;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${big.size}" height="${big.size}" viewBox="0 0 ${big.size} ${big.size}"><image width="${big.size}" height="${big.size}" xlink:href="data:image/png;base64,${big.bytes.toString("base64")}"/></svg>\n`;
}

/** Every icon file FleetCommand puts in the user's icon theme, with the bytes it should hold. */
function linuxIconFiles(
  ctx: InsigniaContext,
): { file: string; bytes: Buffer }[] {
  const pngs = readInsigniaPngs(ctx.assetsDir);
  const hicolor = join(linuxDataHome(ctx), "icons", "hicolor");
  const out: { file: string; bytes: Buffer }[] = [];
  for (const p of pngs) {
    const dir = join(hicolor, `${p.size}x${p.size}`, "apps");
    out.push({ file: join(dir, `${LINUX_ICON_NAME}.png`), bytes: p.bytes });
    out.push({ file: join(dir, `${HERDR_LINUX_NAME}.png`), bytes: p.bytes });
  }
  const svg = insigniaSvg(pngs);
  if (svg !== undefined)
    out.push({
      file: join(hicolor, "scalable", "apps", `${HERDR_LINUX_NAME}.svg`),
      bytes: Buffer.from(svg, "utf8"),
    });
  return out;
}

function sameBytes(file: string, bytes: Buffer): boolean {
  try {
    return readFileSync(file).equals(bytes);
  } catch {
    return false;
  }
}

/** Write one file FleetCommand owns on Linux, keeping what stood there for `icon restore`. */
function placeLinuxFile(
  ctx: InsigniaContext,
  file: string,
  bytes: Buffer,
  kind: "desktop" | "icon",
): void {
  const key = keyOf(file, ctx.platform);
  const entry = readState(ctx)[key];
  let had: Buffer | undefined;
  try {
    had = readFileSync(file);
  } catch {
    had = undefined;
  }
  if (had !== undefined && entry?.created !== true) {
    // What stands there is Herdr's (first run, or an update rewrote it): keep the newest copy.
    const backup =
      entry?.backup ??
      join(ctx.dir, "backups", "linux", `${keyHash(file)}-${basename(file)}`);
    mkdirSync(dirname(backup), { recursive: true });
    writeFileSync(backup, had);
    updateEntry(ctx, file, { backup, linux: kind });
  } else if (had === undefined && entry === undefined) {
    updateEntry(ctx, file, { created: true, linux: kind });
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

export interface LinuxBrandResult {
  /** Launchers named FleetCommand now (changed) or already. */
  entries: { changed: string[]; current: string[] };
  /** The icon files changed. */
  icons: number;
}

/**
 * Herdr's launchers show FleetCommand with the insignia, and the insignia stands in the user's icon
 * theme under FleetCommand's name and under Herdr's window class's name, so a panel that finds the
 * window's icon by its class shows the insignia too. Nothing here needs Herdr closed. Only files in
 * the user's data folder are written; a system launcher gets a user one of the same name.
 */
export function ensureLinuxBrand(ctx: InsigniaContext): LinuxBrandResult {
  const result: LinuxBrandResult = {
    entries: { changed: [], current: [] },
    icons: 0,
  };
  for (const f of linuxIconFiles(ctx)) {
    if (sameBytes(f.file, f.bytes)) continue;
    placeLinuxFile(ctx, f.file, f.bytes, "icon");
    result.icons++;
  }
  for (const e of linuxHerdrEntries(ctx)) {
    const { want, ok } = entryWanted(e);
    if (want === null) continue;
    if (ok) {
      result.entries.current.push(e.name);
      continue;
    }
    if (e.source !== e.target && readText(e.target) === null)
      updateEntry(ctx, e.target, { created: true, linux: "desktop" });
    placeLinuxFile(ctx, e.target, Buffer.from(want, "utf8"), "desktop");
    result.entries.changed.push(e.name);
  }
  return result;
}

/** What on Linux no longer carries FleetCommand's name or icon (empty when everything does). */
function linuxOff(ctx: InsigniaContext): string[] {
  const off: string[] = [];
  for (const e of linuxHerdrEntries(ctx))
    if (!entryWanted(e).ok) off.push(`the launcher ${e.name}`);
  if (linuxIconFiles(ctx).some((f) => !sameBytes(f.file, f.bytes)))
    off.push("the icon");
  return off;
}

/** Put back every Linux file FleetCommand wrote: Herdr's copies, and remove the ones it made. */
export function restoreLinuxBrand(ctx: InsigniaContext): number {
  let n = 0;
  for (const [k, e] of Object.entries(readState(ctx))) {
    if (e.linux === undefined) continue;
    try {
      if (e.created === true) rmSync(k, { force: true });
      else if (e.backup !== undefined && existsSync(e.backup))
        copyFileSync(e.backup, k);
      deleteEntry(ctx, k);
      n++;
    } catch (err) {
      ctx.err(
        `icon: could not put back ${k}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// The whole job.
// ---------------------------------------------------------------------------------------------

export interface ApplyInput {
  /** The `herdr-app` program, when found. */
  herdrApp?: string;
  /** Other programs of this install to carry the icon (fleetctl.exe copies the upgrade placed). */
  fleetctls?: string[];
  /** Check that a new copy of a fleetctl still runs. */
  verifyFleetctl?: (copy: string) => boolean;
  /** Only this one program or bundle (the helper). */
  only?: string;
}

export interface ApplyResult {
  failed: boolean;
  waiting: boolean;
}

const WAIT_MESSAGE =
  "is open, so its icon swap waits and is done once you close it; the insignia shows after Herdr is reopened";

/** Put the insignia on everything this install reaches; never closes anything that is open. */
export function applyInsignia(
  ctx: InsigniaContext,
  input: ApplyInput,
): ApplyResult {
  const result: ApplyResult = { failed: false, waiting: false };
  const note = (label: string, r: IconResult): void => {
    if (r === "set")
      ctx.out(`icon: ${label}: insignia in place (the original is backed up)`);
    else if (r === "set-open")
      ctx.out(
        `icon: ${label}: insignia in place (the original is backed up); Herdr is open, so its window shows it after Herdr is reopened`,
      );
    else if (r === "current")
      ctx.out(`icon: ${label}: insignia already in place`);
    else if (r === "waiting") {
      result.waiting = true;
      ctx.out(`icon: ${label} ${WAIT_MESSAGE}`);
    } else if (r === "failed") result.failed = true;
  };
  const onlyThis = (p: string): boolean =>
    input.only === undefined ||
    keyOf(input.only, ctx.platform) === keyOf(p, ctx.platform);

  if (ctx.platform === "win32") {
    const targets: string[] = [];
    if (input.herdrApp !== undefined && onlyThis(input.herdrApp)) {
      const r = ensureExeIcon(ctx, input.herdrApp, {
        label: "herdr-app",
        brandName: true,
      });
      note("herdr-app", r);
      targets.push(input.herdrApp);
    }
    for (const f of input.fleetctls ?? []) {
      if (!onlyThis(f)) continue;
      note(
        "fleetctl",
        ensureExeIcon(ctx, f, { label: f, verify: input.verifyFleetctl }),
      );
      targets.push(f);
    }
    if (input.only === undefined) {
      if (input.herdrApp !== undefined) {
        const b = brandShortcuts(ctx, [input.herdrApp]);
        if (b.failed !== undefined) result.failed = true;
        else if (b.changed > 0)
          ctx.out(
            `icon: Start-menu and desktop shortcuts are now named ${PRODUCT_NAME}`,
          );
        else ctx.out(`icon: shortcuts already named ${PRODUCT_NAME}`);
      }
      const s = setShortcutIcons(ctx, targets);
      if (s.failed !== undefined) {
        ctx.err(`icon: could not set the shortcut icons: ${s.failed}`);
        result.failed = true;
      } else if (s.changed.length > 0)
        ctx.out(`icon: ${s.changed.length} shortcut(s) now show the insignia`);
      else if (s.current.length > 0)
        ctx.out("icon: shortcuts already show the insignia");
      else ctx.out("icon: no Start-menu or desktop shortcut found to change");
    }
  } else if (ctx.platform === "darwin") {
    if (input.herdrApp !== undefined) {
      const bundle = bundleOf(input.herdrApp);
      if (bundle === undefined)
        ctx.out(
          "icon: herdr-app is not inside an app bundle; nothing to change",
        );
      else if (onlyThis(bundle)) {
        const icon = ensureBundleIcon(ctx, bundle);
        note("Herdr app", icon);
        const named = ensureBundleName(ctx, bundle, {
          noWaiter: icon === "waiting",
        });
        if (named === "set")
          ctx.out(`icon: Herdr app now shows as ${PRODUCT_NAME}`);
        else if (named === "set-open")
          ctx.out(
            `icon: Herdr app now shows as ${PRODUCT_NAME} in Finder; Herdr is open, so the Dock and menu bar show it after Herdr is reopened`,
          );
        else if (named === "current")
          ctx.out(`icon: Herdr app already shows as ${PRODUCT_NAME}`);
        else if (named === "waiting") {
          result.waiting = true;
          ctx.out(
            `icon: Herdr app is open, so its name change to ${PRODUCT_NAME} waits and is done once you close it; it shows after Herdr is reopened`,
          );
        } else if (named === "failed") result.failed = true;
      }
    }
  } else if (ctx.platform === "linux" && input.only === undefined) {
    if (readInsigniaPngs(ctx.assetsDir).length === 0) {
      ctx.err(`icon: no insignia pictures found in ${ctx.assetsDir}`);
      result.failed = true;
    } else {
      try {
        const b = ensureLinuxBrand(ctx);
        if (b.entries.changed.length > 0)
          ctx.out(
            `icon: Herdr's launcher (${b.entries.changed.join(", ")}) now shows as ${PRODUCT_NAME} with the insignia`,
          );
        else if (b.entries.current.length > 0)
          ctx.out(
            `icon: Herdr's launcher already shows as ${PRODUCT_NAME} with the insignia`,
          );
        else ctx.out("icon: no Herdr launcher found to name");
        if (b.icons > 0)
          ctx.out(
            `icon: the insignia is in the icon theme as ${LINUX_ICON_NAME} and as Herdr's window icon`,
          );
        else ctx.out("icon: the insignia is already in the icon theme");
      } catch (e) {
        ctx.err(
          `icon: could not name Herdr's launcher ${PRODUCT_NAME}: ${e instanceof Error ? e.message : String(e)}`,
        );
        result.failed = true;
      }
    }
  }
  if (input.only === undefined && writeTitleFile(ctx))
    ctx.out(
      `icon: the window title will read ${PRODUCT_NAME} once Herdr is reopened`,
    );
  return result;
}

/**
 * Wait (polling, never closing anything) until the program is closed, then apply the swap. Bug
 * B48: the helper survives Herdr staying open: it has no time limit by default, and a swap that
 * still finds the program in use (Herdr reopened at once, the file locked) waits again instead of
 * ending with the swap undone.
 */
export function applyWhenClosed(
  ctx: InsigniaContext,
  input: ApplyInput,
  opts: { pollMs?: number; maxMs?: number; sleep?: (ms: number) => void } = {},
): ApplyResult {
  const poll = opts.pollMs ?? 2000;
  const max = opts.maxMs ?? Number.POSITIVE_INFINITY;
  const sleep =
    opts.sleep ??
    ((ms: number) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    });
  const target =
    input.only ??
    (ctx.platform === "darwin" && input.herdrApp
      ? bundleOf(input.herdrApp)
      : input.herdrApp);
  const inner: InsigniaContext = { ...ctx, spawnWaiter: () => {} };
  let waited = 0;
  let r: ApplyResult;
  for (;;) {
    while (target !== undefined && ctx.isRunning(target) && waited < max) {
      sleep(poll);
      waited += poll;
    }
    r = applyInsignia(inner, input);
    if (!r.waiting || waited >= max) break;
    sleep(poll);
    waited += poll;
  }
  try {
    rmSync(join(ctx.dir, "waiter.json"), { force: true });
  } catch {
    // Nothing to clear.
  }
  return r;
}

/** What the Herdr app shows: the insignia, Herdr's own icon, or `unknown` (no pictures to compare). */
export type HerdrIconState = "insignia" | "herdr" | "unknown";

/** The bundle's icon file, as `CFBundleIconFile` names it. */
function bundleIconFile(ctx: InsigniaContext, bundle: string): string {
  const named = ctx.run(PLIST_BUDDY, [
    "-c",
    "Print :CFBundleIconFile",
    join(bundle, "Contents", "Info.plist"),
  ]);
  let name = named.status === 0 ? named.stdout.trim() : "";
  if (name === "") name = "AppIcon";
  if (!name.endsWith(".icns")) name = `${name}.icns`;
  return join(bundle, "Contents", "Resources", name);
}

/**
 * Whether Herdr shows FleetCommand's name and insignia, told without PowerShell or any change (bug
 * B48, task P4.SS1.SH1.T2), with what does not (`off`): on Windows the program file is the one the
 * last swap left (its digest is remembered); on the Mac the bundle's icon file holds the insignia and
 * its names are FleetCommand's; on Linux Herdr's launchers and the icon theme carry them. A Herdr
 * update rewrites these, so it reads `herdr`.
 */
export function brandCheck(
  ctx: InsigniaContext,
  herdrApp: string,
): { state: HerdrIconState; off: string[] } {
  const pngs = readInsigniaPngs(ctx.assetsDir);
  if (ctx.platform === "win32") {
    const now = sha256(herdrApp);
    if (now === undefined) return { state: "unknown", off: [] };
    const e = readState(ctx)[keyOf(herdrApp, ctx.platform)];
    if (e?.swapped !== now)
      return { state: "herdr", off: ["the program icon", "the program name"] };
    return e.named === now
      ? { state: "insignia", off: [] }
      : { state: "herdr", off: ["the program name"] };
  }
  if (pngs.length === 0) return { state: "unknown", off: [] };
  const off: string[] = [];
  if (ctx.platform === "darwin") {
    const bundle = bundleOf(herdrApp);
    if (bundle === undefined) return { state: "unknown", off: [] };
    if (!sameBytes(bundleIconFile(ctx, bundle), buildIcns(pngs)))
      off.push("the app icon");
    if (!bundleNamed(ctx, bundle).ok) off.push("the app name");
  } else {
    off.push(...linuxOff(ctx));
  }
  return { state: off.length === 0 ? "insignia" : "herdr", off };
}

/** Whether the Herdr app carries FleetCommand's name and insignia (`brandCheck` without the detail). */
export function herdrIconState(
  ctx: InsigniaContext,
  herdrApp: string,
): HerdrIconState {
  return brandCheck(ctx, herdrApp).state;
}

/** True while a waiting helper (the swap once Herdr is closed) is alive. */
export function waiterAlive(ctx: InsigniaContext): boolean {
  try {
    const v = JSON.parse(
      readFileSync(join(ctx.dir, "waiter.json"), "utf8"),
    ) as {
      pid?: number;
    };
    return typeof v.pid === "number" && pidAlive(v.pid);
  } catch {
    return false;
  }
}

/** Put the original program file (and icon) back, everything the state remembers. */
export function restoreInsignia(
  ctx: InsigniaContext,
  input: ApplyInput,
): ApplyResult {
  const result: ApplyResult = { failed: false, waiting: false };
  const paths: string[] = [];
  if (ctx.platform === "win32") {
    const n = restoreShortcuts(ctx);
    if (n > 0) ctx.out(`icon: ${n} shortcut(s) put back as Herdr`);
  }
  removeTitleFile(ctx);
  if (ctx.platform === "linux") {
    const n = restoreLinuxBrand(ctx);
    if (n > 0)
      ctx.out(`icon: ${n} launcher and icon file(s) put back as Herdr's`);
    return result;
  }
  if (ctx.platform === "darwin" && input.herdrApp !== undefined) {
    const b = bundleOf(input.herdrApp) ?? input.herdrApp;
    const r = restoreBundleName(ctx, b);
    if (r === "restored") ctx.out(`icon: ${b}: name put back`);
    else if (r === "waiting") {
      result.waiting = true;
      ctx.out(
        `icon: ${b} is open, so its name was not changed; close it and run this again`,
      );
    } else if (r === "failed") result.failed = true;
  }
  if (input.herdrApp !== undefined)
    paths.push(
      ctx.platform === "darwin"
        ? (bundleOf(input.herdrApp) ?? input.herdrApp)
        : input.herdrApp,
    );
  paths.push(...(input.fleetctls ?? []));
  for (const p of paths) {
    const r =
      ctx.platform === "darwin" ? restoreBundle(ctx, p) : restoreExe(ctx, p);
    if (r === "restored") ctx.out(`icon: ${p}: original put back`);
    else if (r === "waiting") {
      result.waiting = true;
      ctx.out(
        `icon: ${p} is open, so it was not changed; close it and run this again`,
      );
    } else if (r === "missing") ctx.out(`icon: ${p}: no backup to put back`);
    else result.failed = true;
  }
  return result;
}

/** Stamp a file as changed now (Windows keeps a copy's old modified time). */
export function touchNow(file: string): void {
  const now = new Date();
  utimesSync(file, now, now);
}

/** Record that a placed fleetctl was copied from the build with this digest. */
export function recordPlacedFrom(
  ctx: InsigniaContext,
  target: string,
  sourceDigest: string | undefined,
): void {
  updateEntry(ctx, target, { source: sourceDigest, swapped: sha256(target) });
}

/** True when `target` is the build `runningDigest` after the insignia swap (so not replaced again). */
export function isIconedCopyOf(
  ctx: InsigniaContext,
  target: string,
  runningDigest: string | undefined,
): boolean {
  const e = readState(ctx)[keyOf(target, ctx.platform)];
  return (
    e !== undefined &&
    runningDigest !== undefined &&
    e.source === runningDigest &&
    e.swapped !== undefined &&
    e.swapped === sha256(target)
  );
}
