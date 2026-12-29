# Windows x64 release. Only the build machine needs PowerShell and network
# access. Pass -NodeArchive for a fully offline build from a verified ZIP.
[CmdletBinding()]
param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\release'),
    [string]$NodeArchive
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $package.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected Pbot version.' }
if ($package.PSObject.Properties['dependencies'] -and $package.dependencies.PSObject.Properties.Name) {
    throw 'The portable package relies on Node built-ins only. Review new runtime dependencies.'
}
$destination = [IO.Directory]::CreateDirectory($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)).FullName
$zipPath = Join-Path $destination "PBot-v$version.zip"
$shaPath = "$zipPath.sha256"
if ((Test-Path -LiteralPath $zipPath) -or (Test-Path -LiteralPath $shaPath)) {
    throw "Release v$version already exists. Choose a separate -OutputDirectory."
}

# Official checksums from https://nodejs.org/en/blog/release/v24.24.0
$nodeVersion = '24.24.0'
$archiveHash = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$exeHash = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
$dist = "node-v$nodeVersion-win-x64"
if (-not $NodeArchive) {
    $cache = [IO.Directory]::CreateDirectory((Join-Path $destination '.cache')).FullName
    $NodeArchive = Join-Path $cache "$dist.zip"
    if (-not (Test-Path -LiteralPath $NodeArchive -PathType Leaf)) {
        $ProgressPreference = 'SilentlyContinue'
        $url = "https://nodejs.org/dist/v$nodeVersion/$dist.zip"
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $NodeArchive -TimeoutSec 180
    }
}
$NodeArchive = (Get-Item -LiteralPath $NodeArchive).FullName
if ((Get-FileHash -LiteralPath $NodeArchive -Algorithm SHA256).Hash -ne $archiveHash) {
    throw "Wrong SHA256 for $dist.zip. Use the original Node.js distribution."
}

# Build from runtime files, never from a recursive copy of the user's project.
$files = @(
    'package.json', 'package-lock.json', 'start-ui.bat', 'import-players.bat', 'README.md', 'RUN-FIRST.txt',
    'scripts/ui-server.js', 'scripts/api-cli.js', 'scripts/import-player-directory.js',
    'scripts/data/boss-catalog-seed.json', 'LICENSE'
)
$files += Get-ChildItem -LiteralPath (Join-Path $root 'scripts/lib') -File -Filter '*.js' |
    ForEach-Object { 'scripts/lib/' + $_.Name }
$files += Get-ChildItem -LiteralPath (Join-Path $root 'ui') -File |
    Where-Object { $_.Extension -in @('.js', '.css', '.html') } | ForEach-Object { 'ui/' + $_.Name }
$files += Get-ChildItem -LiteralPath (Join-Path $root 'ui/assets') -Recurse -File |
    Where-Object { $_.Extension -in @('.png', '.webp', '.svg') } |
    ForEach-Object { $_.FullName.Substring($root.Length + 1).Replace('\', '/') }

$optimal = [IO.Compression.CompressionLevel]::Optimal
$temp = Join-Path $destination ("pbot-" + [guid]::NewGuid().ToString('N') + '.tmp')
try {
    $zip = [IO.Compression.ZipFile]::Open($temp, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in ($files | Sort-Object -Unique)) {
            $source = Get-Item -LiteralPath (Join-Path $root $name)
            if ($source.Attributes -band [IO.FileAttributes]::ReparsePoint -or $name -match '\.test\.js$') {
                throw "Unexpected source file $name."
            }
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $source.FullName, $name, $optimal) | Out-Null
        }
        $stamp = $zip.CreateEntry('VERSION').Open()
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes("v$version")
            $stamp.Write($bytes, 0, $bytes.Length)
        } finally { $stamp.Dispose() }

        $distribution = [IO.Compression.ZipFile]::OpenRead($NodeArchive)
        try {
            foreach ($name in 'node.exe', 'LICENSE') {
                $entry = $distribution.GetEntry("$dist/$name")
                if (-not $entry -or $entry.Length -eq 0) { throw "Missing $name in Node.js distribution." }
                $inputStream = $entry.Open()
                try {
                    $outputStream = $zip.CreateEntry("runtime/$name", $optimal).Open()
                    try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Dispose() }
                } finally { $inputStream.Dispose() }
            }
        } finally { $distribution.Dispose() }
    } finally { $zip.Dispose() }

    $zip = [IO.Compression.ZipFile]::OpenRead($temp)
    try {
        # A new installation builds its own catalog. Fail the build even if
        # a future change to the file list accidentally includes local data.
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName.Replace('\', '/')
            if ($name -match '(^|/)(artifacts|friend-rosters|friend-invites|damage-history)/' -or
                $name -match '\.pbot$|(^|/)(player-directory[^/]*|auth-accounts|session-latest)\.json($|\.)') {
                throw 'Private account or player data found in the portable package.'
            }
        }
        $runtime = $zip.GetEntry('runtime/node.exe').Open()
        try {
            if ((Get-FileHash -InputStream $runtime -Algorithm SHA256).Hash -ne $exeHash) {
                throw 'Packaged node.exe failed SHA256 verification.'
            }
        } finally { $runtime.Dispose() }
    } finally { $zip.Dispose() }

    $hash = (Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash
    [IO.File]::Move($temp, $zipPath)
    [IO.File]::WriteAllText($shaPath, $hash, [Text.Encoding]::ASCII)
    [pscustomobject]@{ Zip = $zipPath; Sha = $shaPath; Version = $version; Node = $nodeVersion; SHA256 = $hash }
} finally {
    if (Test-Path -LiteralPath $temp -PathType Leaf) { Remove-Item -LiteralPath $temp }
}
