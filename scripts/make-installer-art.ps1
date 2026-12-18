# Generates the Inno Setup wizard artwork from the app icon.
#
# Inno Setup 6 accepts up to three images per slot (100%, 150%, 200% DPI):
#   WizardImageFile       164x314   246x471   328x628
#   WizardSmallImageFile   55x58     83x87    110x116
# Run: npm run build:installer-art

param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot)
)

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = "Stop"

$iconSource = Join-Path $Root "public\icon.png"
$outDir = Join-Path $Root "installer"
if (-not (Test-Path $iconSource)) { throw "Icon source not found: $iconSource" }
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

$icon = [System.Drawing.Image]::FromFile((Resolve-Path $iconSource))

function New-RoundedRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Get-Font([string]$family, [single]$size, [System.Drawing.FontStyle]$style, [single]$scale) {
  try {
    return New-Object System.Drawing.Font($family, ($size * $scale), $style, [System.Drawing.GraphicsUnit]::Pixel)
  } catch {
    return New-Object System.Drawing.Font("Segoe UI", ($size * $scale), $style, [System.Drawing.GraphicsUnit]::Pixel)
  }
}

function New-Canvas([int]$w, [int]$h) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  return @{ Bitmap = $bmp; Graphics = $g }
}

function Draw-LargePanel([int]$w, [int]$h, [single]$scale, [string]$file) {
  $c = New-Canvas $w $h
  $g = $c.Graphics

  # Deep navy -> indigo vertical gradient.
  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Rectangle(0, 0, $w, $h)),
    [System.Drawing.Color]::FromArgb(9, 11, 26),
    [System.Drawing.Color]::FromArgb(23, 28, 62),
    90
  )
  $g.FillRectangle($bg, 0, 0, $w, $h)

  # Faint grid for texture.
  $grid = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(12, 255, 255, 255), 1)
  $step = [int][Math]::Round(18 * $scale)
  for ($x = $step; $x -lt $w; $x += $step) { $g.DrawLine($grid, $x, 0, $x, $h) }
  for ($y = $step; $y -lt $h; $y += $step) { $g.DrawLine($grid, 0, $y, $w, $y) }

  # Aurora glow behind the mark.
  $glowSize = 150 * $scale
  $glow = New-Object System.Drawing.Rectangle(
    [int](($w - $glowSize) / 2), [int](58 * $scale), [int]$glowSize, [int]$glowSize
  )
  $glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $glowPath.AddEllipse($glow)
  $pgb = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
  $pgb.CenterColor = [System.Drawing.Color]::FromArgb(110, 99, 102, 241)
  $pgb.SurroundColors = [System.Drawing.Color[]]@([System.Drawing.Color]::FromArgb(0, 99, 102, 241))
  $g.FillEllipse($pgb, $glow)

  # Icon with a soft drop shadow.
  $iconSize = 92 * $scale
  $iconX = ($w - $iconSize) / 2
  $iconY = 76 * $scale
  $shadow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(70, 0, 0, 0))
  $shadowPath = New-RoundedRect ($iconX + 2 * $scale) ($iconY + 4 * $scale) $iconSize $iconSize (22 * $scale)
  $g.FillPath($shadow, $shadowPath)
  $g.DrawImage($icon, [int]$iconX, [int]$iconY, [int]$iconSize, [int]$iconSize)

  # Brand text.
  $center = New-Object System.Drawing.StringFormat
  $center.Alignment = [System.Drawing.StringAlignment]::Center
  $center.LineAlignment = [System.Drawing.StringAlignment]::Near

  $titleFont = Get-Font "Segoe UI Semibold" 15 ([System.Drawing.FontStyle]::Regular) $scale
  $titleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(238, 241, 250))
  $titleRect = New-Object System.Drawing.RectangleF(0, (188 * $scale), $w, (22 * $scale))
  $g.DrawString("AnyGrab Pro", $titleFont, $titleBrush, $titleRect, $center)

  $tagFont = Get-Font "Segoe UI" 8 ([System.Drawing.FontStyle]::Regular) $scale
  $tagBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(139, 145, 168))
  $tagRect = New-Object System.Drawing.RectangleF(0, (209 * $scale), $w, (16 * $scale))
  $g.DrawString("Universal video downloader", $tagFont, $tagBrush, $tagRect, $center)

  # Accent divider.
  $lineY = 268 * $scale
  $lineW = 84 * $scale
  $lineRect = New-Object System.Drawing.RectangleF((($w - $lineW) / 2), $lineY, $lineW, (2 * $scale))
  $lineBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $lineRect,
    [System.Drawing.Color]::FromArgb(0, 99, 102, 241),
    [System.Drawing.Color]::FromArgb(0, 34, 211, 238),
    0
  )
  $blend = New-Object System.Drawing.Drawing2D.ColorBlend(3)
  $blend.Colors = [System.Drawing.Color[]]@(
    [System.Drawing.Color]::FromArgb(0, 99, 102, 241),
    [System.Drawing.Color]::FromArgb(220, 139, 92, 246),
    [System.Drawing.Color]::FromArgb(0, 34, 211, 238)
  )
  $blend.Positions = [single[]]@(0.0, 0.5, 1.0)
  $lineBrush.InterpolationColors = $blend
  $g.FillRectangle($lineBrush, $lineRect)

  $urlFont = Get-Font "Segoe UI" 7 ([System.Drawing.FontStyle]::Regular) $scale
  $urlBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(108, 115, 150))
  $urlRect = New-Object System.Drawing.RectangleF(0, (276 * $scale), $w, (14 * $scale))
  $g.DrawString("anygrab.app", $urlFont, $urlBrush, $urlRect, $center)

  $c.Bitmap.Save((Join-Path $outDir $file), [System.Drawing.Imaging.ImageFormat]::Bmp)
  $g.Dispose()
  $c.Bitmap.Dispose()
}

function Draw-SmallPanel([int]$w, [int]$h, [single]$scale, [string]$file) {
  $c = New-Canvas $w $h
  $g = $c.Graphics
  $g.Clear([System.Drawing.Color]::White)
  $iconSize = 42 * $scale
  $x = ($w - $iconSize) / 2
  $y = ($h - $iconSize) / 2
  $g.DrawImage($icon, [int]$x, [int]$y, [int]$iconSize, [int]$iconSize)
  $c.Bitmap.Save((Join-Path $outDir $file), [System.Drawing.Imaging.ImageFormat]::Bmp)
  $g.Dispose()
  $c.Bitmap.Dispose()
}

# 100% / 150% / 200% DPI variants.
Draw-LargePanel 164 314 1.0 "wizard-large.bmp"
Draw-LargePanel 246 471 1.5 "wizard-large-150.bmp"
Draw-LargePanel 328 628 2.0 "wizard-large-200.bmp"

Draw-SmallPanel 55 58 1.0 "wizard-small.bmp"
Draw-SmallPanel 83 87 1.5 "wizard-small-150.bmp"
Draw-SmallPanel 110 116 2.0 "wizard-small-200.bmp"

$icon.Dispose()
Write-Host "Generated installer wizard artwork in installer\"
