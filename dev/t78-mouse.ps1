# Task P10.SS1.SH1.T78 proof helper (Windows): the real mouse wheel over a point of the private Herdr window of <pid>.
#   pwsh dev/t78-mouse.ps1 <pid> wheel <x> <y> [notches]
# x, y: a point in the window's frame as `herdr-app shot` saves it (client pixels). Nothing is clicked.
param([int]$ProcId, [string]$Op, [int]$X, [int]$Y, [int]$Notches = -5)
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W78 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
"@
[void][W78]::SetProcessDPIAware()
$h = (Get-Process -Id $ProcId).MainWindowHandle
if ($h -eq [IntPtr]::Zero) { throw "no window for process $ProcId" }
[void][W78]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 300
$p = New-Object W78+POINT; $p.X = $X; $p.Y = $Y
[void][W78]::ClientToScreen($h, [ref]$p)
[void][W78]::SetCursorPos($p.X, $p.Y)
Start-Sleep -Milliseconds 200
switch ($Op) {
  "wheel" { for ($i = 0; $i -lt [math]::Abs($Notches); $i++) { [W78]::mouse_event(0x0800, 0, 0, [math]::Sign($Notches) * 120, [UIntPtr]::Zero); Start-Sleep -Milliseconds 80 } }
}
"$Op at client ($X,$Y) = screen ($($p.X),$($p.Y))"
