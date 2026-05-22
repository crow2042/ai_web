$ErrorActionPreference = "Stop"

param(
  [string]$FfmpegPath,
  [string]$InputPath,
  [string]$FramesDir,
  [string]$ZipPath,
  [string]$StatusFile,
  [string]$JobId
)

function Write-Status($Status, $FrameCount = 0, $Error = "") {
  [ordered]@{
    jobId = $JobId
    status = $Status
    frameCount = $FrameCount
    zipUrl = $(if ($Status -eq "done") { "/api/video/download?jobId=$JobId" } else { "" })
    error = $Error
  } | ConvertTo-Json -Depth 10 | Set-Content -Path $StatusFile -Encoding UTF8
}

try {
  Write-Status "extracting"
  & $FfmpegPath -y -i $InputPath (Join-Path $FramesDir "frame-%06d.png") | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg 逐帧导出失败" }

  $frameFiles = @(Get-ChildItem -Path $FramesDir -Filter *.png -File)
  if (!$frameFiles.Count) { throw "未导出任何帧图片" }

  Write-Status "zipping" $frameFiles.Count
  if (Test-Path $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
  Compress-Archive -Path (Join-Path $FramesDir "*") -DestinationPath $ZipPath -Force

  Write-Status "done" $frameFiles.Count
} catch {
  Write-Status "failed" 0 $_.Exception.Message
}
