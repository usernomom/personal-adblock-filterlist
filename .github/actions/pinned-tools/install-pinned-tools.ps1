# Installs pinned tools described in versions.json with SHA-256 verification.
# Run: pwsh -NoProfile -ExecutionPolicy Bypass -File .github/actions/pinned-tools/install-pinned-tools.ps1 -VersionsFile versions.json -Tools pwsh,git -Destination <dir> [-PathFile <path>] [-SourceDir <dir>]
param(
  [Parameter(Mandatory = $true)][string]$VersionsFile,
  [Parameter(Mandatory = $true)][string[]]$Tools,
  [Parameter(Mandatory = $true)][string]$Destination,
  [string]$PathFile,
  [string]$SourceDir
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Utf8NoBom = [Text.UTF8Encoding]::new($false)

if (-not $PathFile -and $env:GITHUB_PATH) { $PathFile = $env:GITHUB_PATH }

$toolList = @(
  foreach ($entry in $Tools) {
    foreach ($part in ($entry -split ',')) {
      $trimmed = $part.Trim().ToLowerInvariant()
      if ($trimmed) { $trimmed }
    }
  }
)

$versions = Get-Content -LiteralPath $VersionsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$aptSnapshot = [string]$versions.aptSnapshot
$script:AptUpdated = $false

function Add-ToPathFile([string]$Dir) {
  if (-not $PathFile) { return }
  $parent = Split-Path -Path $PathFile -Parent
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  [IO.File]::AppendAllText($PathFile, "$Dir`n", $Utf8NoBom)
}

function Fail-Install([string]$Tool, [string]$Reason, [string]$DestToolDir, [string]$StageDir) {
  if ($DestToolDir -and (Test-Path -LiteralPath $DestToolDir)) {
    Remove-Item -LiteralPath $DestToolDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($StageDir -and (Test-Path -LiteralPath $StageDir)) {
    Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Output "PINNED_INSTALL_FAILED tool=$Tool reason=$Reason"
  exit 1
}

function Get-VerifiedFile([string]$Tool, $FileSpec, [string]$StageDir, [string]$DestToolDir) {
  $uri = [Uri]$FileSpec.url
  $rawName = [IO.Path]::GetFileName($uri.AbsolutePath)
  $fileName = [Uri]::UnescapeDataString($rawName)
  $outFile = Join-Path $StageDir $fileName

  if ($SourceDir) {
    $srcPath = Join-Path $SourceDir $fileName
    if (-not (Test-Path -LiteralPath $srcPath -PathType Leaf)) {
      $altPath = Join-Path $SourceDir $rawName
      if (Test-Path -LiteralPath $altPath -PathType Leaf) { $srcPath = $altPath }
      else { Fail-Install $Tool 'download' $DestToolDir $StageDir }
    }
    try { Copy-Item -LiteralPath $srcPath -Destination $outFile -Force }
    catch { Fail-Install $Tool 'download' $DestToolDir $StageDir }
  }
  else {
    try { Invoke-WebRequest -UseBasicParsing -Uri $FileSpec.url -OutFile $outFile }
    catch { Fail-Install $Tool 'download' $DestToolDir $StageDir }
  }

  $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $outFile).Hash.ToLowerInvariant()
  $expectedHash = ([string]$FileSpec.sha256).ToLowerInvariant()
  if ($actualHash -cne $expectedHash) {
    Fail-Install $Tool 'checksum' $DestToolDir $StageDir
  }
  return $outFile
}

function Invoke-AptSnapshotInstall([string[]]$Packages) {
  $useSudo = $false
  if (-not $IsWindows) {
    $uid = (& id -u 2>$null)
    if ($LASTEXITCODE -eq 0 -and "$uid".Trim() -ne '0') { $useSudo = $true }
  }
  $env:DEBIAN_FRONTEND = 'noninteractive'
  if (-not $script:AptUpdated) {
    # apt's output goes to the log, not into this function's return value (a non-empty array would read as success).
    if ($useSudo) { & sudo -E apt-get update --snapshot $aptSnapshot | Out-Host }
    else { & apt-get update --snapshot $aptSnapshot | Out-Host }
    if ($LASTEXITCODE -ne 0) { return $false }
    $script:AptUpdated = $true
  }
  $aptArgs = @('install', '-y', '--allow-downgrades', '--no-install-recommends', '--snapshot', $aptSnapshot) + $Packages
  if ($useSudo) { & sudo -E apt-get @aptArgs | Out-Host }
  else { & apt-get @aptArgs | Out-Host }
  return ($LASTEXITCODE -eq 0)
}

function Move-StagedDir([string]$StageExtract, [string]$TargetDir) {
  $parent = Split-Path -Path $TargetDir -Parent
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  if (Test-Path -LiteralPath $TargetDir) {
    Remove-Item -LiteralPath $TargetDir -Recurse -Force
  }
  Move-Item -LiteralPath $StageExtract -Destination $TargetDir
}

foreach ($tool in $toolList) {
  $stageDir = Join-Path ([IO.Path]::GetTempPath()) ("pinned-install-$tool-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
  $destToolDir = Join-Path $Destination $tool

  try {
    switch ($tool) {
      'pwsh' {
        $ver = [string]$versions.tools.pwsh.version
        $targetDir = Join-Path $destToolDir $ver
        $exeName = if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' }
        if ($SourceDir -or -not (Test-Path -LiteralPath (Join-Path $targetDir $exeName) -PathType Leaf)) {
          $spec = if ($IsWindows) { $versions.tools.pwsh.files.'win-x64-zip' } else { $versions.tools.pwsh.files.'linux-x64-tar' }
          $pkg = Get-VerifiedFile 'pwsh' $spec $stageDir $destToolDir
          $stageExtract = Join-Path $stageDir 'extract'
          New-Item -ItemType Directory -Path $stageExtract -Force | Out-Null
          try {
            if ($IsWindows) {
              Expand-Archive -LiteralPath $pkg -DestinationPath $stageExtract -Force
            }
            else {
              & tar -xzf $pkg -C $stageExtract
              if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
              & chmod +x (Join-Path $stageExtract 'pwsh')
              if ($LASTEXITCODE -ne 0) { throw 'chmod failed' }
            }
            Move-StagedDir $stageExtract $targetDir
          }
          catch { Fail-Install 'pwsh' 'build' $destToolDir $stageDir }
        }
        Add-ToPathFile $targetDir
        Write-Output "PINNED_INSTALL tool=pwsh version=$ver"
      }

      'git' {
        if ($IsWindows) {
          $ver = [string]$versions.tools.git.windowsVersion
          $alreadyMatching = $false
          if (-not $SourceDir) {
            $gitCmd = Get-Command git -ErrorAction SilentlyContinue
            if ($gitCmd) {
              $gOut = (& $gitCmd.Source --version 2>&1 | Out-String).Trim()
              if ($LASTEXITCODE -eq 0 -and $gOut -eq "git version $ver") { $alreadyMatching = $true }
            }
          }
          if (-not $alreadyMatching) {
            $pkg = Get-VerifiedFile 'git' $versions.tools.git.files.'win-x64-installer' $stageDir ''
            # Inno Setup silent switches documented at https://jrsoftware.org/ishelp/index.php?topic=setupcmdline
            # and https://gitforwindows.org/silent-or-unattended-installation
            $innoArgs = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-', '/CLOSEAPPLICATIONS')
            $proc = Start-Process -FilePath $pkg -ArgumentList $innoArgs -Wait -PassThru
            if ($proc.ExitCode -ne 0) { Fail-Install 'git' 'build' '' $stageDir }
          }
          $gitCmdDir = 'C:\Program Files\Git\cmd'
          if (Test-Path -LiteralPath $gitCmdDir -PathType Container) { Add-ToPathFile $gitCmdDir }
          Write-Output "PINNED_INSTALL tool=git version=$ver"
        }
        else {
          $ver = [string]$versions.tools.git.version
          $targetDir = Join-Path $destToolDir $ver
          $gitBin = Join-Path $targetDir 'bin' 'git'
          $cacheHit = $false
          if (-not $SourceDir -and (Test-Path -LiteralPath $gitBin -PathType Leaf)) {
            $gOut = (& $gitBin --version 2>&1 | Out-String).Trim()
            if ($LASTEXITCODE -eq 0 -and $gOut -eq "git version $ver") { $cacheHit = $true }
          }
          if (-not $cacheHit) {
            $pkg = Get-VerifiedFile 'git' $versions.tools.git.files.source $stageDir $destToolDir
            $buildDeps = @('build-essential', 'libcurl4-openssl-dev', 'libexpat1-dev', 'libssl-dev', 'zlib1g-dev', 'xz-utils')
            if (-not (Invoke-AptSnapshotInstall $buildDeps)) {
              Fail-Install 'git' 'build' $destToolDir $stageDir
            }
            $stageExtract = Join-Path $stageDir 'extract'
            New-Item -ItemType Directory -Path $stageExtract -Force | Out-Null
            & tar -xJf $pkg -C $stageExtract
            if ($LASTEXITCODE -ne 0) { Fail-Install 'git' 'build' $destToolDir $stageDir }
            $srcDir = Join-Path $stageExtract "git-$ver"
            $jobs = [Math]::Max(1, [Environment]::ProcessorCount)
            New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
            & make -C $srcDir "-j$jobs" "prefix=$targetDir" 'NO_TCLTK=1' 'NO_GETTEXT=1' 'NO_PERL=1' 'NO_PYTHON=1' 'all' 'install'
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $gitBin -PathType Leaf)) {
              Fail-Install 'git' 'build' $destToolDir $stageDir
            }
          }
          Add-ToPathFile (Join-Path $targetDir 'bin')
          Write-Output "PINNED_INSTALL tool=git version=$ver"
        }
      }

      default {
        Fail-Install $tool 'build' '' $stageDir
      }
    }
  }
  finally {
    if (Test-Path -LiteralPath $stageDir) {
      Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
exit 0
