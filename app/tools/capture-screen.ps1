# capture-screen.ps1 -- DPI-aware primary-screen capture, downscaled to MaxEdge.
# IMPORTANT: keep this file pure ASCII. PowerShell 5.1 reads BOM-less scripts as ANSI,
# so non-ASCII comments/strings can break parsing.
# Exit codes: 0 = saved, 1 = failed (message on stderr).
param(
  [string]$Out = '',
  [int]$MaxEdge = 1280
)
$ErrorActionPreference = 'Stop'
try {
  if ([string]::IsNullOrWhiteSpace($Out)) { throw 'Out path is required' }
  if ($MaxEdge -lt 480) { $MaxEdge = 480 }
  if ($MaxEdge -gt 2560) { $MaxEdge = 2560 }

  # Add-Type compiles in %TEMP%. When Electron spawns us, the inherited TEMP can be
  # access-denied (sandbox/job object); point it at a folder next to the output instead.
  $outFull = [System.IO.Path]::GetFullPath($Out)
  $outDir = [System.IO.Path]::GetDirectoryName($outFull)
  $psTmp = Join-Path $outDir 'ps-tmp'
  [void][System.IO.Directory]::CreateDirectory($psTmp)
  $env:TEMP = $psTmp
  $env:TMP = $psTmp

  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class DpiAware2 {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
"@
  # -4 = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2. Without this, a 150% scaled
  # desktop is captured at the wrong offset / cropped.
  try { [void][DpiAware2]::SetProcessDpiAwarenessContext([IntPtr]-4) } catch {}
  Start-Sleep -Milliseconds 150

  $screen = [System.Windows.Forms.Screen]::PrimaryScreen
  if ($null -eq $screen) { throw 'no primary screen' }
  $b = $screen.Bounds
  if ($b.Width -le 0 -or $b.Height -le 0) { throw ('bad primary bounds ' + $b.Width + 'x' + $b.Height) }

  $src = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($src)
  $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $src.Size)
  $g.Dispose()

  $w = $src.Width
  $h = $src.Height
  $scale = [Math]::Min(1.0, $MaxEdge / [double][Math]::Max($w, $h))
  $nw = [int][Math]::Round($w * $scale)
  $nh = [int][Math]::Round($h * $scale)
  if ($nw -lt 1) { $nw = 1 }
  if ($nh -lt 1) { $nh = 1 }

  $dst = New-Object System.Drawing.Bitmap $nw, $nh
  $g2 = [System.Drawing.Graphics]::FromImage($dst)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($src, 0, 0, $nw, $nh)
  $g2.Dispose()
  $src.Dispose()

  $dir = [System.IO.Path]::GetDirectoryName([System.IO.Path]::GetFullPath($Out))
  if ($dir -and -not [System.IO.Directory]::Exists($dir)) { [void][System.IO.Directory]::CreateDirectory($dir) }
  $dst.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  $dst.Dispose()

  $bytes = (New-Object System.IO.FileInfo($Out)).Length
  Write-Output ('saved ' + $Out + ' ' + $nw + 'x' + $nh + ' ' + $bytes + 'B')
  exit 0
} catch {
  [Console]::Error.WriteLine('capture failed: ' + $_.Exception.Message)
  exit 1
}
