# Task P31.SS1.SH1.T33 proof helper (Windows): one real left click at a point of the private Herdr window of <pid>.
#   pwsh dev/p31-t33-click.ps1 <pid> <x> <y>
# x, y: a point in the window's frame as `herdr-app shot` saves it (client pixels). It reads the idle time first and refuses
# when anyone used the keyboard or mouse in the last 20 seconds (somebody is at the machine).
param([int]$ProcId, [int]$X, [int]$Y)
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class C33 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII i);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; }
  public static uint IdleMs() { LII i = new LII(); i.cbSize = (uint)Marshal.SizeOf(typeof(LII)); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime; }
}
"@
[void][C33]::SetProcessDPIAware()
$idle = [C33]::IdleMs()
if ($idle -lt 20000) { "REFUSED: someone was at the machine $idle ms ago"; exit 3 }
$h = (Get-Process -Id $ProcId).MainWindowHandle
if ($h -eq [IntPtr]::Zero) { throw "no window for process $ProcId" }
[void][C33]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 400
$p = New-Object C33+POINT; $p.X = $X; $p.Y = $Y
[void][C33]::ClientToScreen($h, [ref]$p)
[void][C33]::SetCursorPos($p.X, $p.Y)
Start-Sleep -Milliseconds 300
[C33]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80
[C33]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
"clicked at client ($X,$Y) = screen ($($p.X),$($p.Y)); idle before was $idle ms"
