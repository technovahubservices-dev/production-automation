# Build Starlit with its native Attendance interface and face models.
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$starlitRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $SkipBuild) {
  $previousApiUrl = [Environment]::GetEnvironmentVariable('VITE_API_URL', 'Process')
  try {
    $env:VITE_API_URL = 'https://production-automation-5ss0.onrender.com'
    npm --prefix (Join-Path $starlitRoot 'frontend') run build
    if ($LASTEXITCODE -ne 0) { throw 'Starlit build failed.' }
  } finally {
    [Environment]::SetEnvironmentVariable('VITE_API_URL', $previousApiUrl, 'Process')
  }
}
$destination = Join-Path $starlitRoot 'frontend\dist'
if (-not (Test-Path -LiteralPath (Join-Path $destination 'index.html')) -or
    -not (Test-Path -LiteralPath (Join-Path $destination 'attendance-models\face_recognition_model-shard2'))) {
  throw 'Build Starlit first: its production page or attendance models are missing.'
}
Write-Host "Starlit static artifact ready at $destination. No deployment performed."
