# Warn the owner before something opens windows or moves focus on this PC.
# Shows a small always-on-top box that does not take focus. The run starts by itself after
# -Seconds unless he presses "Hold"; then it waits until he presses "Run now".
# Exit 0 = go ahead. Usage: powershell -File scripts/warn-owner.ps1 -What "Full test run (ticket 33)" -Seconds 30
param([string]$What = "A test run", [int]$Seconds = 30)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
public class QuietForm : System.Windows.Forms.Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override System.Windows.Forms.CreateParams CreateParams {
    get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x00000008; return p; } // WS_EX_NOACTIVATE | WS_EX_TOPMOST
  }
}
"@
$f = New-Object QuietForm
$f.Text = "FleetCommand"; $f.TopMost = $true; $f.FormBorderStyle = "FixedToolWindow"
$f.Size = New-Object System.Drawing.Size(380, 150); $f.StartPosition = "Manual"
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$f.Location = New-Object System.Drawing.Point(($wa.Right - 400), ($wa.Bottom - 170))
$label = New-Object System.Windows.Forms.Label
$label.Location = New-Object System.Drawing.Point(12, 10); $label.Size = New-Object System.Drawing.Size(350, 50)
$f.Controls.Add($label)
$hold = New-Object System.Windows.Forms.Button; $hold.Text = "Hold"; $hold.Location = New-Object System.Drawing.Point(12, 70); $hold.Size = New-Object System.Drawing.Size(110, 30)
$run = New-Object System.Windows.Forms.Button; $run.Text = "Run now"; $run.Location = New-Object System.Drawing.Point(132, 70); $run.Size = New-Object System.Drawing.Size(110, 30)
$f.Controls.Add($hold); $f.Controls.Add($run)
$script:left = $Seconds; $script:held = $false
$update = { if ($script:held) { $label.Text = "$What is on hold.`nPress Run now when it may open windows." } else { $label.Text = "$What will open Herdr windows and may take focus.`nStarting in $($script:left) s. Press Hold to wait." } }
& $update
$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = 1000
$timer.Add_Tick({ if (-not $script:held) { $script:left--; & $update; if ($script:left -le 0) { $timer.Stop(); $f.Close() } } })
$hold.Add_Click({ $script:held = $true; & $update })
$run.Add_Click({ $timer.Stop(); $f.Close() })
$timer.Start()
[System.Windows.Forms.Application]::Run($f)
exit 0
