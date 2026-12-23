# Generates the brand bitmaps used by the custom NSIS installer shell.
# Run from anywhere:  pwsh -File scripts/build-installer-assets.ps1
# Outputs: apps/workbench/build/installerSidebar.bmp (164x314), uninstallerSidebar.bmp,
#          installerHeader.bmp (150x57), installerIcon.ico, uninstallerIcon.ico
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$brandPng = Join-Path $root "..\brand\png"
$logoDark = Join-Path $brandPng "tarness-logo-horizontal-1290x450.png"
$iconSource = Join-Path $root "apps\workbench\resources\icon.ico"
$outDir = Join-Path $root "apps\workbench\build"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-Color([string]$hex) { return [System.Drawing.ColorTranslator]::FromHtml($hex) }

function Save-Sidebar([string]$path) {
    $w = 164; $h = 314
    $bmp = [System.Drawing.Bitmap]::new($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    # Light brand gradient: pale lavender -> pale mint (diagonal, like the brand 135deg gradient)
    $rect = [System.Drawing.Rectangle]::new(0, 0, $w, $h)
    $brush = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, (New-Color "#F2EFFD"), (New-Color "#D9F2EB"), 55.0)
    $blend = [System.Drawing.Drawing2D.ColorBlend]::new()
    $blend.Colors = @((New-Color "#F3F0FE"), (New-Color "#E7E2FB"), (New-Color "#D9F2EB"))
    $blend.Positions = @([single]0.0, [single]0.58, [single]1.0)
    $brush.InterpolationColors = $blend
    $g.FillRectangle($brush, $rect)

    # Soft mint glow bottom-right
    $glow = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(46, 0x72, 0xCB, 0xB4))
    $g.FillEllipse($glow, 58, 214, 180, 180)
    $glow.Dispose()

    # Soft violet glow top-left
    $glow2 = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(40, 0x8B, 0x74, 0xF0))
    $g.FillEllipse($glow2, -70, -60, 190, 190)
    $glow2.Dispose()

    # Brand wordmark (dark ink) across the top of the sidebar
    $logo = [System.Drawing.Image]::FromFile($logoDark)
    $targetW = 128
    $targetH = [int]($logo.Height * ($targetW / $logo.Width))
    $g.DrawImage($logo, 18, 26, $targetW, $targetH)
    $logo.Dispose()

    # Thin violet accent bar under the logo
    $bar = [System.Drawing.SolidBrush]::new((New-Color "#6E56CF"))
    $g.FillRectangle($bar, 18, 26 + $targetH + 14, 36, 3)
    $bar.Dispose()

    # Tagline
    $font = [System.Drawing.Font]::new("Microsoft YaHei UI", 9, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
    $text = [System.Drawing.SolidBrush]::new((New-Color "#6E56CF"))
    $g.DrawString("AI Agent 工作台", $font, $text, 17, 118)
    $font.Dispose()
    $text.Dispose()

    $small = [System.Drawing.Font]::new("Microsoft YaHei UI", 7.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
    $smallBrush = [System.Drawing.SolidBrush]::new((New-Color "#5B6475"))
    $g.DrawString("智能办公，从 Tarness 开始", $small, $smallBrush, 17, 282)
    $small.Dispose()
    $smallBrush.Dispose()

    $g.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $bmp.Dispose()
}

function Save-Header([string]$path) {
    $w = 150; $h = 57
    $bmp = [System.Drawing.Bitmap]::new($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic

    $logo = [System.Drawing.Image]::FromFile($logoDark)
    $targetH = 24
    $targetW = [int]($logo.Width * ($targetH / $logo.Height))
    $g.DrawImage($logo, $w - $targetW - 10, [int](($h - $targetH) / 2), $targetW, $targetH)
    $logo.Dispose()

    $g.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $bmp.Dispose()
}

Save-Sidebar (Join-Path $outDir "installerSidebar.bmp")
Copy-Item -LiteralPath (Join-Path $outDir "installerSidebar.bmp") -Destination (Join-Path $outDir "uninstallerSidebar.bmp") -Force
Save-Header (Join-Path $outDir "installerHeader.bmp")
Copy-Item -LiteralPath $iconSource -Destination (Join-Path $outDir "installerIcon.ico") -Force
Copy-Item -LiteralPath $iconSource -Destination (Join-Path $outDir "uninstallerIcon.ico") -Force

Get-ChildItem -LiteralPath $outDir -File | Select-Object Name, Length | Format-Table -AutoSize