param([switch]$Reset)

$ErrorActionPreference = 'Stop'

function Read-HiddenPassword([string]$Prompt) {
    $secret = Read-Host $Prompt -AsSecureString
    $pointer = [IntPtr]::Zero
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    }
    finally {
        if ($pointer -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        }
        $secret.Dispose()
    }
}

$previousEncoding = $OutputEncoding
$credentials = @{}
try {
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $credentials.username = Read-Host 'TechnovaHub administrator username'
    if ($Reset) {
        $credentials.password = Read-HiddenPassword 'New password (at least 6 characters, at most 72 UTF-8 bytes)'
        $credentials.confirmation = Read-HiddenPassword 'Confirm new password'
    }
    else {
        $credentials.password = Read-HiddenPassword 'Current password'
    }
    $nodeArgs = @((Join-Path $PSScriptRoot 'resetTechnovaHubAdmin.js'))
    if ($Reset) { $nodeArgs += '--reset' }
    $credentials | ConvertTo-Json -Compress | & node @nodeArgs
    if ($LASTEXITCODE -ne 0) { throw 'TechnovaHub password operation did not complete.' }
}
finally {
    $credentials.Clear()
    $OutputEncoding = $previousEncoding
}
