# Starts a program on a Windows desktop of its own that is never shown (task P10.SS1.SH1.T84), so a proof window
# opens, draws and is captured (herdr-app shot) without appearing, taking focus or moving anything on the owner's
# desktop. Prints the new process id. `stop <desktop>` closes the desktop handle again after the program has ended.
#   pwsh -NoProfile -File dev/hidden-desktop.ps1 start <desktop-name> <program> [<args...>]
#   pwsh -NoProfile -File dev/hidden-desktop.ps1 stop <desktop-name>
param([string]$Verb, [string]$Desk, [string]$Program, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HiddenDesk {
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern IntPtr CreateDesktopW(string name, IntPtr dev, IntPtr mode, uint flags, uint access, IntPtr sa);
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern IntPtr OpenDesktopW(string name, uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool CloseDesktop(IntPtr h);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CreateProcessW(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
    IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
}
"@
$GENERIC_ALL = 0x10000000
if ($Verb -eq "start") {
  $h = [HiddenDesk]::CreateDesktopW($Desk, [IntPtr]::Zero, [IntPtr]::Zero, 0, $GENERIC_ALL, [IntPtr]::Zero)
  if ($h -eq [IntPtr]::Zero) { throw "CreateDesktop failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
  $si = New-Object HiddenDesk+STARTUPINFO
  $si.cb = [Runtime.InteropServices.Marshal]::SizeOf($si)
  $si.lpDesktop = "WinSta0\$Desk"
  $pi = New-Object HiddenDesk+PROCESS_INFORMATION
  $quoted = @($Program) + $Rest | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }
  $cmd = $quoted -join " "
  # The environment (HERDR_APP_HOME, the private core's session) is inherited from this process.
  if (-not [HiddenDesk]::CreateProcessW($null, $cmd, [IntPtr]::Zero, [IntPtr]::Zero, $false, 0, [IntPtr]::Zero, $null, [ref]$si, [ref]$pi)) {
    throw "CreateProcess failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
  }
  Write-Output $pi.dwProcessId
} elseif ($Verb -eq "stop") {
  $h = [HiddenDesk]::OpenDesktopW($Desk, 0, $false, $GENERIC_ALL)
  if ($h -ne [IntPtr]::Zero) { [void][HiddenDesk]::CloseDesktop($h) }
} else { throw "start or stop" }
