$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$localEnv = Join-Path (Get-Location) '.env.local'
if (-not (Test-Path -LiteralPath $localEnv)) {
    throw 'backend/.env.local is required. Configure the local TechnovaHub secret and local database first.'
}
$mongoLine = Get-Content -LiteralPath $localEnv | Where-Object { $_ -match '^MONGO_URI=' } | Select-Object -First 1
if (-not $mongoLine) { throw 'MONGO_URI is missing from backend/.env.local.' }
$mongoUri = $mongoLine.Substring('MONGO_URI='.Length).Trim().Trim('"').Trim("'")
$target = $null
if (-not [Uri]::TryCreate($mongoUri, [UriKind]::Absolute, [ref]$target) -or
    $target.Scheme -ne 'mongodb' -or -not $target.IsLoopback -or $target.AbsolutePath.Trim('/') -ne 'starlit_local') {
    throw 'Refusing account setup: backend/.env.local must point to the loopback starlit_local database.'
}

$adminName = Read-Host 'TechnovaHub administrator name'
$adminUsername = Read-Host 'TechnovaHub administrator username'
$securePassword = Read-Host 'Password (hidden; at least 6 characters, at most 72 UTF-8 bytes)' -AsSecureString
$passwordPointer = [IntPtr]::Zero
$password = $null
try {
    if (-not $adminName.Trim() -or -not $adminUsername.Trim()) { throw 'Name and username are required.' }
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    $characterCount = [Globalization.StringInfo]::ParseCombiningCharacters($password).Length
    $byteCount = [Text.Encoding]::UTF8.GetByteCount($password)
    if ($characterCount -lt 6) { throw 'Password must contain at least 6 characters.' }
    if ($byteCount -gt 72) { throw 'Password must not exceed 72 UTF-8 bytes.' }

    $env:TECHNOVAHUB_ADMIN_NAME = $adminName.Trim()
    $env:TECHNOVAHUB_ADMIN_USERNAME = $adminUsername.Trim()
    $env:TECHNOVAHUB_ADMIN_PASSWORD = $password
    node ./scripts/createTechnovaHubAdmin.js
    if ($LASTEXITCODE -ne 0) { throw 'The administrator initializer did not complete successfully.' }
    Write-Host 'Initial TechnovaHub administrator created successfully. The password was not displayed.' -ForegroundColor Green

    $body = @{ username = $adminUsername.Trim(); password = $password } | ConvertTo-Json -Compress
    $login = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/technovahub/auth/login' -Method Post -ContentType 'application/json' -Body $body
    if (-not $login.success -or $login.user.role -ne 'technovahub_admin' -or -not $login.token) { throw 'TechnovaHub login verification failed.' }
    $sessionHeaders = @{ Authorization = "Bearer $($login.token)" }
    $session = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/technovahub/auth/session' -Headers $sessionHeaders
    if (-not $session.success -or $session.user.role -ne 'technovahub_admin') { throw 'Protected session verification failed.' }
    Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/technovahub/auth/logout' -Method Post -Headers $sessionHeaders | Out-Null
    try {
        Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/technovahub/auth/session' -Headers $sessionHeaders | Out-Null
        throw 'Logout did not revoke the session.'
    }
    catch {
        if ([int]$_.Exception.Response.StatusCode -ne 401) { throw }
    }
    Write-Host 'Phase 1 login, protected session, and logout revocation checks passed.' -ForegroundColor Green

    foreach ($route in @('/technovahub/login', '/technovahub/dashboard', '/technovahub/api-management', '/technovahub/api-logs', '/technovahub/api-documentation')) {
        $page = Invoke-WebRequest -Uri "http://127.0.0.1:5173$route" -Method Head -UseBasicParsing
        if ($page.StatusCode -ne 200) { throw "Local portal route did not load: $route" }
    }
    Write-Host 'TechnovaHub frontend routes loaded locally.' -ForegroundColor Green
}
finally {
    Remove-Item Env:TECHNOVAHUB_ADMIN_NAME -ErrorAction SilentlyContinue
    Remove-Item Env:TECHNOVAHUB_ADMIN_USERNAME -ErrorAction SilentlyContinue
    Remove-Item Env:TECHNOVAHUB_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    if ($passwordPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer) }
    $password = $null
    $securePassword = $null
    $body = $null
    $login = $null
    $sessionHeaders = $null
}
