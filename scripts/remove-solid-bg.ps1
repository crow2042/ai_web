param(
  [Parameter(Mandatory = $true)]
  [string]$InputZip,

  [string]$OutputDir = "",

  [ValidateSet("auto", "white", "black")]
  [string]$Background = "auto",

  [int]$Tolerance = 18
)

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-ColorDistance {
  param(
    [System.Drawing.Color]$A,
    [System.Drawing.Color]$B
  )

  $dr = [math]::Abs([int]$A.R - [int]$B.R)
  $dg = [math]::Abs([int]$A.G - [int]$B.G)
  $db = [math]::Abs([int]$A.B - [int]$B.B)
  return ($dr + $dg + $db) / 3.0
}

function Get-BackgroundColor {
  param(
    [System.Drawing.Bitmap]$Bitmap,
    [string]$Mode
  )

  if ($Mode -eq "white") {
    return [System.Drawing.Color]::FromArgb(255, 255, 255)
  }
  if ($Mode -eq "black") {
    return [System.Drawing.Color]::FromArgb(0, 0, 0)
  }

  $samples = @(
    $Bitmap.GetPixel(0, 0),
    $Bitmap.GetPixel($Bitmap.Width - 1, 0),
    $Bitmap.GetPixel(0, $Bitmap.Height - 1),
    $Bitmap.GetPixel($Bitmap.Width - 1, $Bitmap.Height - 1)
  )

  $avgR = [int](($samples | Measure-Object -Property R -Average).Average)
  $avgG = [int](($samples | Measure-Object -Property G -Average).Average)
  $avgB = [int](($samples | Measure-Object -Property B -Average).Average)
  return [System.Drawing.Color]::FromArgb($avgR, $avgG, $avgB)
}

function Remove-SolidBackground {
  param(
    [string]$SourcePath,
    [string]$TargetPath,
    [string]$Mode,
    [int]$Tolerance
  )

  $bitmap = [System.Drawing.Bitmap]::new($SourcePath)
  try {
    $w = $bitmap.Width
    $h = $bitmap.Height
    $bg = Get-BackgroundColor -Bitmap $bitmap -Mode $Mode

    $visited = New-Object 'bool[,]' $w, $h
    $queue = [System.Collections.Generic.Queue[System.Drawing.Point]]::new()

    function Enqueue-Point {
      param([int]$X, [int]$Y)

      if ($X -lt 0 -or $Y -lt 0 -or $X -ge $w -or $Y -ge $h) { return }
      if ($visited[$X, $Y]) { return }
      $visited[$X, $Y] = $true
      $queue.Enqueue([System.Drawing.Point]::new($X, $Y))
    }

    for ($x = 0; $x -lt $w; $x++) {
      Enqueue-Point -X $x -Y 0
      Enqueue-Point -X $x -Y ($h - 1)
    }

    for ($y = 0; $y -lt $h; $y++) {
      Enqueue-Point -X 0 -Y $y
      Enqueue-Point -X ($w - 1) -Y $y
    }

    while ($queue.Count -gt 0) {
      $pt = $queue.Dequeue()
      $color = $bitmap.GetPixel($pt.X, $pt.Y)
      if ((Get-ColorDistance -A $color -B $bg) -gt $Tolerance) {
        continue
      }

      $bitmap.SetPixel($pt.X, $pt.Y, [System.Drawing.Color]::FromArgb(0, $color.R, $color.G, $color.B))

      Enqueue-Point -X ($pt.X - 1) -Y $pt.Y
      Enqueue-Point -X ($pt.X + 1) -Y $pt.Y
      Enqueue-Point -X $pt.X -Y ($pt.Y - 1)
      Enqueue-Point -X $pt.X -Y ($pt.Y + 1)
    }

    $targetFolder = [System.IO.Path]::GetDirectoryName($TargetPath)
    if ($targetFolder) {
      $null = [System.IO.Directory]::CreateDirectory($targetFolder)
    }
    $bitmap.Save($TargetPath, [System.Drawing.Imaging.ImageFormat]::Png)
  }
  finally {
    $bitmap.Dispose()
  }
}

if (-not (Test-Path -LiteralPath $InputZip -PathType Leaf)) {
  throw "输入 zip 不存在：$InputZip"
}

$resolvedZip = (Resolve-Path -LiteralPath $InputZip).Path

if (-not $OutputDir) {
  $OutputDir = [System.IO.Path]::GetDirectoryName($resolvedZip)
}

$zipName = [System.IO.Path]::GetFileName($resolvedZip)
$workspace = Join-Path $env:TEMP ("remove-bg-" + [guid]::NewGuid().ToString("N"))
$extractDir = Join-Path $workspace "extract"
$processedDir = Join-Path $workspace "processed"
$finalZip = Join-Path ([System.IO.Path]::GetFullPath($OutputDir)) $zipName

$null = New-Item -ItemType Directory -Path $extractDir -Force
$null = New-Item -ItemType Directory -Path $processedDir -Force

try {
  [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedZip, $extractDir)

  $imageFiles = @()
  foreach ($pattern in @("*.png", "*.jpg", "*.jpeg", "*.bmp", "*.gif")) {
    $imageFiles += Get-ChildItem -Path $extractDir -Filter $pattern -File -Recurse
  }
  $imageFiles = $imageFiles | Sort-Object FullName -Unique

  if (-not $imageFiles -or $imageFiles.Count -eq 0) {
    throw "zip 内没有找到可处理的图片文件。"
  }

  foreach ($file in $imageFiles) {
    $relative = $file.FullName.Substring($extractDir.Length).TrimStart('\', '/')
    $relativeDir = [System.IO.Path]::GetDirectoryName($relative)
    $baseName = [System.IO.Path]::GetFileNameWithoutExtension($file.Name)
    $targetDir = if ($relativeDir) { Join-Path $processedDir $relativeDir } else { $processedDir }
    $targetPath = Join-Path $targetDir ($baseName + ".png")

    Remove-SolidBackground -SourcePath $file.FullName -TargetPath $targetPath -Mode $Background -Tolerance $Tolerance
    Write-Output ("OK`t" + $relative)
  }

  if (Test-Path -LiteralPath $finalZip) {
    Remove-Item -LiteralPath $finalZip -Force
  }

  $parentDir = [System.IO.Path]::GetDirectoryName($finalZip)
  if ($parentDir) {
    $null = [System.IO.Directory]::CreateDirectory($parentDir)
  }

  [System.IO.Compression.ZipFile]::CreateFromDirectory($processedDir, $finalZip)

  Write-Output ""
  Write-Output ("完成：" + $zipName)
  Write-Output ("输出：" + $finalZip)
}
finally {
  if (Test-Path -LiteralPath $workspace) {
    Remove-Item -LiteralPath $workspace -Recurse -Force
  }
}
