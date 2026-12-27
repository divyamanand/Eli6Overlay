param(
    [Parameter(Mandatory=$true)][string]$ElectronDist,
    [Parameter(Mandatory=$true)][string]$WorkDir,
    [Parameter(Mandatory=$true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$ElectronDist = (Resolve-Path $ElectronDist).Path
$expected = node -p "require(process.argv[1]).ELECTRON_VERSION" (Join-Path $root 'companion/runtime.js')
$actual = (Get-Content -LiteralPath (Join-Path $ElectronDist 'version') -Raw).Trim().TrimStart('v')
if ($actual -ne $expected) { throw "Unexpected Electron distribution: $actual; required $expected" }
# Use a fresh directory so obsolete or unrelated binaries cannot enter the package.
if ((Test-Path $WorkDir) -or (Test-Path $OutputDir)) { throw 'Use new work and output directories.' }
New-Item -ItemType Directory -Path $WorkDir,$OutputDir | Out-Null
$stage = Join-Path $WorkDir 'stage'
$helper = Join-Path $stage 'resources/companion-audio-recorder'
if (!(Test-Path (Join-Path $ElectronDist 'electron.exe'))) { throw 'Electron Windows distribution missing.' }
Copy-Item -LiteralPath $ElectronDist -Destination $stage -Recurse
Rename-Item -LiteralPath (Join-Path $stage 'electron.exe') -NewName 'CompanionHost.exe'
$application = Join-Path $stage 'resources/app'
New-Item -ItemType Directory -Path $application | Out-Null
# Copy the companion only, never the upstream capture-excluded overlay.
Copy-Item -Path (Join-Path $root 'companion/*.js') -Destination $application
foreach ($folder in @('native','web')) {
    $dest = Join-Path $application $folder
    New-Item -ItemType Directory -Path $dest | Out-Null
    foreach ($extension in @('js','html','css')) {
        Copy-Item -Path (Join-Path $root "companion/$folder/*.$extension") -Destination $dest
    }
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Destination $application
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $stage 'PROJECT-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $root 'docs/companion-windows-preview.md') -Destination (Join-Path $stage 'SETUP.md')
dotnet publish (Join-Path $root 'companion/audio-recorder/Companion.AudioRecorder.csproj') --configuration Release --runtime win-x64 --self-contained true --output $helper
if (!(Test-Path (Join-Path $helper 'Companion.AudioRecorder.exe'))) { throw 'Published audio recorder missing.' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'NAudio-LICENSE.txt') -Destination $helper
# The self-contained runtime carries its own notices in the runtime pack.
$runtimeRoot = Join-Path $env:USERPROFILE '.nuget/packages/microsoft.netcore.app.runtime.win-x64'
if (Test-Path $runtimeRoot) {
    $runtimeVersion = (Get-Content (Join-Path $helper 'Companion.AudioRecorder.runtimeconfig.json') -Raw | ConvertFrom-Json).runtimeOptions.includedFrameworks | Where-Object name -eq 'Microsoft.NETCore.App' | Select-Object -First 1 -ExpandProperty version
    if ($runtimeVersion) {
        foreach ($name in @('LICENSE.TXT','THIRD-PARTY-NOTICES.TXT')) {
            $file = Join-Path $runtimeRoot "$runtimeVersion/$name"
            if (Test-Path $file) { Copy-Item -LiteralPath $file -Destination (Join-Path $helper "DOTNET-$name") }
        }
    }
}
$compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe'
if (!(Test-Path $compiler)) { throw 'Install Inno Setup 6 from its official publisher before packaging.' }
& $compiler "/DStageDir=$stage" "/DOutputDir=$OutputDir" (Join-Path $PSScriptRoot 'windows.iss')
$zip = Join-Path $OutputDir 'CompanionHost-0.1.1-preview-win-x64.zip'
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
$setup = Join-Path $OutputDir 'CompanionHost-0.1.1-preview-win-x64-Setup.exe'
if (!(Test-Path $setup) -or !(Test-Path $zip)) { throw 'Distribution files missing.' }
Get-Item -LiteralPath $setup,$zip | ForEach-Object {
    $hash = Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256
    "$($hash.Hash.ToLowerInvariant())  $($_.Name)"
} | Set-Content -LiteralPath (Join-Path $OutputDir 'SHA256SUMS.txt') -Encoding ascii
