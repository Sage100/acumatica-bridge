param(
    [string]$Version = "latest",
    [switch]$AllowUnsigned
)

$ErrorActionPreference = "Stop"

$Repository = "Sage100/acumatica-bridge"
$BaseUrl = if ($Version -eq "latest") {
    "https://github.com/$Repository/releases/latest/download"
} else {
    "https://github.com/$Repository/releases/download/$Version"
}
$Asset = "acu-windows-x64.exe"
$InstallDir = if ($env:ACU_INSTALL_DIR) { $env:ACU_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\Acumatica Bridge" }

if ($env:PROCESSOR_ARCHITECTURE -notin @("AMD64", "ARM64")) {
    throw "Unsupported Windows architecture: $env:PROCESSOR_ARCHITECTURE"
}
if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") {
    Write-Warning "Installing the x64 build under Windows ARM64 emulation."
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("acu-install-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $TempDir | Out-Null
try {
    $Download = Join-Path $TempDir $Asset
    $Checksums = Join-Path $TempDir "checksums.txt"
    Invoke-WebRequest -Uri "$BaseUrl/$Asset" -OutFile $Download -UseBasicParsing
    Invoke-WebRequest -Uri "$BaseUrl/checksums.txt" -OutFile $Checksums -UseBasicParsing

    $Line = Get-Content $Checksums | Where-Object { $_ -match "^[0-9a-fA-F]{64}\s+$([regex]::Escape($Asset))$" } | Select-Object -First 1
    if (-not $Line) { throw "No checksum found for $Asset." }
    $Expected = ($Line -split "\s+")[0].ToLowerInvariant()
    $Actual = (Get-FileHash -Path $Download -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) { throw "Checksum verification failed." }

    $Signature = Get-AuthenticodeSignature -FilePath $Download
    if ($Signature.Status -ne "Valid") {
        if (-not $AllowUnsigned) {
            throw "The pilot binary is not Authenticode signed. Use -AllowUnsigned only after company approval."
        }
        Write-Warning "Installing an unsigned pilot binary."
    }
    if ($env:ACU_EXPECTED_PUBLISHER) {
        if ($Signature.Status -ne "Valid" -or -not $Signature.SignerCertificate -or
            $Signature.SignerCertificate.Subject -notlike "*$env:ACU_EXPECTED_PUBLISHER*") {
            throw "The binary signer does not match ACU_EXPECTED_PUBLISHER."
        }
    }

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $Destination = Join-Path $InstallDir "acu.exe"
    Copy-Item $Download $Destination -Force

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $PathParts = @($UserPath -split ";" | Where-Object { $_ })
    if ($PathParts -notcontains $InstallDir) {
        $NewPath = (@($PathParts) + $InstallDir) -join ";"
        [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
        Write-Host "Added $InstallDir to your user PATH. Open a new terminal before using acu."
    }
    & $Destination --version
    Write-Host "Installed acu to $Destination"
}
finally {
    Remove-Item $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
