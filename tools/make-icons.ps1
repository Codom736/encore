# Draws Encore's app icons (a white music note on a red-to-pink gradient).
# Run once:  powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1
Add-Type -AssemblyName System.Drawing
$out = Join-Path (Split-Path -Parent $PSScriptRoot) 'icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$path) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
  $top = [System.Drawing.Color]::FromArgb(255, 252, 60, 68)
  $bottom = [System.Drawing.Color]::FromArgb(255, 176, 28, 120)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $top, $bottom, 60
  $g.FillRectangle($brush, $rect)

  # Music note drawn with shapes, scaled to the icon (kept inside the middle 60% so it survives masking).
  $s = $size / 24.0
  $white = [System.Drawing.Brushes]::White
  $g.TranslateTransform($size * 0.5 - 12.6 * $s, $size * 0.5 - 12 * $s)
  $poly = @(
    (New-Object System.Drawing.PointF (9.6 * $s), (6.6 * $s)),
    (New-Object System.Drawing.PointF (18.4 * $s), (4.6 * $s)),
    (New-Object System.Drawing.PointF (18.4 * $s), (7.4 * $s)),
    (New-Object System.Drawing.PointF (11.2 * $s), (9.0 * $s))
  )
  $g.FillPolygon($white, $poly)
  $g.FillRectangle($white, [single](9.6 * $s), [single](6.6 * $s), [single](1.6 * $s), [single](11 * $s))
  $g.FillRectangle($white, [single](16.8 * $s), [single](4.6 * $s), [single](1.6 * $s), [single](11 * $s))
  $g.FillEllipse($white, [single](6.0 * $s), [single](15.6 * $s), [single](5.2 * $s), [single](4.0 * $s))
  $g.FillEllipse($white, [single](13.2 * $s), [single](13.6 * $s), [single](5.2 * $s), [single](4.0 * $s))
  $g.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

New-Icon 180 (Join-Path $out 'apple-touch-icon.png')
New-Icon 192 (Join-Path $out 'icon-192.png')
New-Icon 512 (Join-Path $out 'icon-512.png')
Write-Host "Icons written to $out"
