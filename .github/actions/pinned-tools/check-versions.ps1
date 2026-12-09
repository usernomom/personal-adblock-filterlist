# Verifies pinned tool versions against versions.json, optional master-vs-repo copy equality,
# cloud setup log failures, and working-tree LF line endings.
# Run: pwsh -NoProfile -ExecutionPolicy Bypass -File .github/actions/pinned-tools/check-versions.ps1 [-VersionsFile <path>] [-Tools pwsh,git,python,node] [-RepoRoot <path>] [-MasterVersionsFile <path>] [-SetupLog <path>] [-PinnedBin <dir>] [-CheckEol]
# With -SetupLog and no -Tools, checks every tool the cloud setup script installs; every tool except pwsh and git is read from -PinnedBin.
param(
  [string]$VersionsFile,
  [string[]]$Tools = @('pwsh', 'git', 'python', 'node'),
  [string]$RepoRoot,
  [string]$MasterVersionsFile,
  [string]$SetupLog,
  # Where the cloud setup script links every tool except pwsh and git (-SetupLog mode only); pwsh and git come from PATH.
  [string]$PinnedBin = '/opt/pinned/bin',
  [switch]$CheckEol
)
$ErrorActionPreference = 'Stop'
$Utf8NoBom = [Text.UTF8Encoding]::new($false)

# Every tool the cloud setup script (cloud/setup-environment.sh) installs; scripts/tests/test-build-cloud-setup.ps1 keeps this list equal to the script's.
$SetupTools = @('pwsh', 'git', 'python', 'node', 'agy')
if ($SetupLog -and -not $PSBoundParameters.ContainsKey('Tools')) { $Tools = $SetupTools }

$toolList = @(
  foreach ($entry in $Tools) {
    foreach ($part in ($entry -split ',')) {
      $trimmed = $part.Trim().ToLowerInvariant()
      if ($trimmed) { $trimmed }
    }
  }
)

if (-not $VersionsFile) {
  if ($MasterVersionsFile -and (Test-Path -LiteralPath $MasterVersionsFile -PathType Leaf)) {
    $VersionsFile = $MasterVersionsFile
  }
  elseif ($RepoRoot -and (Test-Path -LiteralPath (Join-Path $RepoRoot 'versions.json') -PathType Leaf)) {
    $VersionsFile = Join-Path $RepoRoot 'versions.json'
  }
  else {
    $VersionsFile = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..' '..' '..')).Path 'versions.json'
  }
}

$failed = $false
$versions = Get-Content -LiteralPath $VersionsFile -Raw -Encoding UTF8 | ConvertFrom-Json

function Invoke-VersionProbe([string]$CommandName, [string[]]$CommandArgs) {
  $cmd = Get-Command -Name $CommandName -CommandType Application, ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cmd) { return $null }
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = @(& $cmd.Source @CommandArgs 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $saved
  }
  if ($code -ne 0) { return $null }
  return ($lines -join "`n").Trim()
}

function Test-FilesIdentical([string]$PathA, [string]$PathB) {
  if (-not (Test-Path -LiteralPath $PathA -PathType Leaf)) { return $false }
  if (-not (Test-Path -LiteralPath $PathB -PathType Leaf)) { return $false }
  $a = [IO.File]::ReadAllBytes($PathA)
  $b = [IO.File]::ReadAllBytes($PathB)
  if ($a.Length -ne $b.Length) { return $false }
  for ($i = 0; $i -lt $a.Length; $i++) {
    if ($a[$i] -ne $b[$i]) { return $false }
  }
  return $true
}

foreach ($tool in $toolList) {
  switch ($tool) {
    'pwsh' {
      $want = [string]$versions.tools.pwsh.version
      $selfVer = $PSVersionTable.PSVersion.ToString()
      $raw = Invoke-VersionProbe 'pwsh' @('-NoProfile', '-c', '$PSVersionTable.PSVersion.ToString()')
      $pathVer = 'missing'
      if ($null -ne $raw) {
        if ($raw -match '(\d+\.\d+\.\d+(?:-[^\s]+)?)') { $pathVer = $Matches[1] }
        else { $pathVer = ($raw -split "`r?`n")[0].Trim() }
      }
      if ($pathVer -cne $want) {
        Write-Output "VERSIONS_MISMATCH tool=pwsh want=$want got=$pathVer"
        $failed = $true
      }
      elseif ($selfVer -cne $want) {
        Write-Output "VERSIONS_MISMATCH tool=pwsh want=$want got=$selfVer"
        $failed = $true
      }
    }

    'git' {
      $want = if ($IsWindows -and $versions.tools.git.PSObject.Properties['windowsVersion'] -and $versions.tools.git.windowsVersion) {
        [string]$versions.tools.git.windowsVersion
      }
      else {
        [string]$versions.tools.git.version
      }
      $raw = Invoke-VersionProbe 'git' @('--version')
      $got = 'missing'
      if ($null -ne $raw) {
        if ($raw -match 'git version\s+(\S+)') { $got = $Matches[1] }
        else { $got = $raw }
      }
      if ($got -cne $want) {
        Write-Output "VERSIONS_MISMATCH tool=git want=$want got=$got"
        $failed = $true
      }
    }

    'python' {
      $want = [string]$versions.tools.python.version
      $pyCmd = if ($SetupLog) { Join-Path $PinnedBin 'python3' } elseif ($IsWindows) { 'python' } else { 'python3' }
      $raw = Invoke-VersionProbe $pyCmd @('--version')
      $got = 'missing'
      if ($null -ne $raw) {
        if ($raw -match 'Python\s+(\d+\.\d+\.\d+\S*)') { $got = $Matches[1] }
        else { $got = $raw }
      }
      if ($got -cne $want) {
        Write-Output "VERSIONS_MISMATCH tool=python want=$want got=$got"
        $failed = $true
      }
    }

    'node' {
      $want = [string]$versions.tools.node.version
      $nodeCmd = if ($SetupLog) { Join-Path $PinnedBin 'node' } else { 'node' }
      $raw = Invoke-VersionProbe $nodeCmd @('--version')
      $got = 'missing'
      if ($null -ne $raw) {
        if ($raw -match 'v?(\d+\.\d+\.\d+\S*)') { $got = $Matches[1] }
        else { $got = $raw }
      }
      if ($got -cne $want) {
        Write-Output "VERSIONS_MISMATCH tool=node want=$want got=$got"
        $failed = $true
      }
    }

    'agy' {
      $want = [string]$versions.tools.agy.version
      $raw = Invoke-VersionProbe (Join-Path $PinnedBin 'agy') @('--version')
      $got = if ($null -ne $raw) { $raw } else { 'missing' }
      if ($got -cne $want) {
        Write-Output "VERSIONS_MISMATCH tool=agy want=$want got=$got"
        $failed = $true
      }
    }

    default {
      Write-Output "VERSIONS_MISMATCH tool=$tool want=known got=unknown"
      $failed = $true
    }
  }
}

if ($RepoRoot -and $MasterVersionsFile) {
  $repoVersionsFile = Join-Path $RepoRoot 'versions.json'
  if (-not (Test-FilesIdentical $repoVersionsFile $MasterVersionsFile)) {
    Write-Output "VERSIONS_FILE_DIFF repo=$RepoRoot"
    $failed = $true
  }
}

if ($SetupLog) {
  $setupLines = if (Test-Path -LiteralPath $SetupLog -PathType Leaf) { [IO.File]::ReadAllLines($SetupLog, $Utf8NoBom) } else { @() }
  $setupOk = @{}
  $setupFailedTools = @{}
  foreach ($line in $setupLines) {
    if ($line -match '^PINNED_FAIL\s+tool=(\S+)\s+reason=(\S+)') {
      Write-Output "SETUP_FAILED tool=$($Matches[1]) reason=$($Matches[2])"
      $setupFailedTools[$Matches[1]] = $true
      $failed = $true
    }
    elseif ($line -match '^PINNED_OK\s+tool=(\S+)\s+version=(\S+)') { $setupOk[$Matches[1]] = $Matches[2] }
  }
  foreach ($tool in $toolList) {
    if ($tool -notin $SetupTools -or $setupFailedTools.ContainsKey($tool)) { continue }
    $want = [string]$versions.tools.$tool.version
    if ($setupOk[$tool] -cne $want) {
      Write-Output "SETUP_STALE tool=$tool"
      $failed = $true
    }
  }
}

if ($CheckEol) {
  $eolRoot = if ($RepoRoot) { $RepoRoot } else { (Get-Location).Path }
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $eolLines = @(& git -C $eolRoot -c core.quotepath=off ls-files --eol 2>&1 | ForEach-Object { "$_" })
    $eolCode = $LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $saved
  }
  if ($eolCode -ne 0) {
    Write-Output "EOL_CRLF file=<git-ls-files-failed>"
    $failed = $true
  }
  else {
    foreach ($line in $eolLines) {
      if ($line -match '^\S+\s+w/crlf\s+[^\t]*\t(?<file>.+)$') {
        Write-Output "EOL_CRLF file=$($Matches['file'])"
        $failed = $true
      }
    }
  }
}

if ($failed) {
  Write-Output 'VERSIONS_FAILED'
  exit 1
}

Write-Output ("VERSIONS_OK tools=" + ($toolList -join ','))
exit 0
