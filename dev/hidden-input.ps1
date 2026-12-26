# The mouse and the keyboard of a proof window on its hidden desktop (task P30.SS1.SH1.T62): messages posted to that window
# alone, so the owner's pointer, keys and focus are never touched. It must run on that desktop itself:
#   pwsh -NoProfile -File dev/hidden-desktop.ps1 start <desktop> pwsh -NoProfile -File dev/hidden-input.ps1 <pid> <folder>
# It then takes each <folder>/<n>.in in turn (n from 1), runs its lines and writes <n>.out, until a line says `quit`:
#   click <x> <y>            a left click at a point of the window's frame as `herdr-app shot` saves it
#   drag <x> <y> <x2> <y2>   press, move in steps, release;   hold <x> <y> <x2> <y2>: the same without the release;   drop <x> <y>
#   wheel <x> <y> <notches>  negative scrolls down
#   key <chord>              e.g. down, enter, shift+up, ctrl+a, ctrl+enter
#   type <text>              the text as typed; \n is Enter
param([int]$ProcId, [string]$Folder)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class HI {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] s);
  [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] s);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint c, uint t);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  static IntPtr win;
  public static void Aware() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
  public static string Find(int pid) {
    win = IntPtr.Zero; int best = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); RECT r;
      if (p == (uint)pid && IsWindowVisible(h) && GetClientRect(h, out r) && r.r * r.b > best) { best = r.r * r.b; win = h; } return true; }, IntPtr.Zero);
    if (win == IntPtr.Zero) return "no window"; RECT q; GetClientRect(win, out q); return q.r + "x" + q.b;
  }
  static IntPtr At(int x, int y) { return new IntPtr((y << 16) | (x & 0xffff)); }
  static void Post(uint m, int w, IntPtr l) { PostMessageW(win, m, new IntPtr(w), l); }
  public static void Move(int x, int y, bool held) { Post(0x0200, held ? 1 : 0, At(x, y)); Thread.Sleep(30); }
  public static void Down(int x, int y) { Post(0x0201, 1, At(x, y)); Thread.Sleep(60); }
  public static void Up(int x, int y) { Post(0x0202, 0, At(x, y)); Thread.Sleep(60); }
  public static void Wheel(int x, int y, int n) { POINT p = new POINT(); p.x = x; p.y = y; ClientToScreen(win, ref p);
    for (int i = 0; i < Math.Abs(n); i++) { PostMessageW(win, 0x020A, new IntPtr((n < 0 ? -120 : 120) << 16), At(p.x, p.y)); Thread.Sleep(50); } }
  public static void Chars(string s) { foreach (char c in s) { if (c == '\n') Key(0x0D, false, false); else { Post(0x0102, c, new IntPtr(1)); Thread.Sleep(4); } } }
  static void Mods(bool shift, bool ctrl) { byte[] s = new byte[256]; GetKeyboardState(s);
    s[0x10] = s[0xA0] = (byte)(shift ? 0x80 : 0); s[0x11] = s[0xA2] = (byte)(ctrl ? 0x80 : 0); SetKeyboardState(s); }
  public static void Key(int vk, bool shift, bool ctrl) {
    uint p; uint t = GetWindowThreadProcessId(win, out p), me = GetCurrentThreadId();
    AttachThreadInput(me, t, true); Mods(shift, ctrl); Thread.Sleep(20);
    int ext = (vk >= 0x21 && vk <= 0x28) || vk == 0x2E ? 1 << 24 : 0; int scan = (int)MapVirtualKeyW((uint)vk, 0) << 16;
    Post(0x0100, vk, new IntPtr(1 | scan | ext)); Thread.Sleep(60); Post(0x0101, vk, new IntPtr(unchecked((int)0xC0000001) | scan | ext)); Thread.Sleep(40);
    Mods(false, false); AttachThreadInput(me, t, false);
  }
}
"@
[HI]::Aware()
$vk = @{ up = 0x26; down = 0x28; left = 0x25; right = 0x27; home = 0x24; end = 0x23; enter = 0x0D; escape = 0x1B; tab = 0x09; delete = 0x2E; backspace = 0x08; f6 = 0x75 }
function Run([string]$line) {
  $op, $rest = $line -split ' ', 2
  if ($op -eq "type") { [HI]::Chars($rest.Replace('\n', "`n")); return }
  if ($op -eq "key") {
    $parts = $rest.Trim().ToLower() -split '\+'
    $k = $parts[-1]
    $code = if ($vk.ContainsKey($k)) { $vk[$k] } else { [int][char]$k.ToUpper() }
    [HI]::Key($code, $parts -contains "shift", $parts -contains "ctrl"); return
  }
  $n = @($rest -split '\s+' | ForEach-Object { [int]$_ })
  switch ($op) {
    "click" { [HI]::Move($n[0], $n[1], $false); [HI]::Down($n[0], $n[1]); [HI]::Up($n[0], $n[1]) }
    "move" { [HI]::Move($n[0], $n[1], $false) }
    "wheel" { [HI]::Move($n[0], $n[1], $false); [HI]::Wheel($n[0], $n[1], $n[2]) }
    "drop" { [HI]::Up($n[0], $n[1]) }
    { $_ -in "drag", "hold" } {
      [HI]::Move($n[0], $n[1], $false); [HI]::Down($n[0], $n[1]); Start-Sleep -Milliseconds 250
      for ($i = 1; $i -le 12; $i++) { [HI]::Move($n[0] + ($n[2] - $n[0]) * $i / 12, $n[1] + ($n[3] - $n[1]) * $i / 12, $true); Start-Sleep -Milliseconds 40 }
      if ($op -eq "drag") { Start-Sleep -Milliseconds 200; [HI]::Up($n[2], $n[3]) }
    }
    default { throw "unknown op $op" }
  }
}
for ($i = 1; ; $i++) {
  $in = Join-Path $Folder "$i.in"
  while (-not (Test-Path $in)) { Start-Sleep -Milliseconds 60; if (-not (Get-Process -Id $PID -ErrorAction SilentlyContinue) -or -not (Test-Path $Folder)) { exit } }
  Start-Sleep -Milliseconds 30
  $said = [HI]::Find($ProcId)
  $quit = $false
  try {
    foreach ($line in Get-Content -LiteralPath $in -Encoding utf8) {
      if ($line.Trim() -eq "quit") { $quit = $true; break }
      if ($line.Trim() -ne "") { Run $line }
    }
  } catch { $said = "failed: $_" }
  Set-Content -LiteralPath (Join-Path $Folder "$i.out") -Value $said -Encoding utf8
  if ($quit) { exit }
}
