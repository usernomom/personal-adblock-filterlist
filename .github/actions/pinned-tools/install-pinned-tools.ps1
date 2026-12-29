# Installs the pinned PowerShell and Git on a CI computer. action.yml runs it.
param(
  [Parameter(Mandatory)][string]$VersionsFile,
  [Parameter(Mandatory)][string[]]$Tools,
  [Parameter(Mandatory)][string]$Destination,
  [Parameter(Mandatory)][string]$PathFile
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$ProgressPreference = 'SilentlyContinue'

function Save-Download($File) {
  $path = Join-Path $Destination (Split-Path $File.url -Leaf)
  Invoke-WebRequest $File.url -OutFile $path
  if ((Get-FileHash $path).Hash -ne $File.sha256) { throw "Wrong checksum: $($File.url)" }
  $path
}

function Install-PowerShell {
  $pin = $versions.tools.pwsh
  $folder = Join-Path $Destination 'pwsh' $pin.version
  if ($IsWindows) {
    Expand-Archive (Save-Download $pin.files.'win-x64-zip') $folder
  }
  else {
    New-Item -ItemType Directory $folder | Out-Null
    tar -xf (Save-Download $pin.files.'linux-x64-tar') -C $folder
    chmod +x "$folder/pwsh"
  }
  Add-Content $PathFile $folder
}

# Git stays in the folder where the computer already has it, so PATH needs no change.
function Install-GitOnWindows {
  $pin = $versions.tools.git
  if ((git --version) -eq "git version $($pin.windowsVersion)") { return }
  # https://gitforwindows.org/silent-or-unattended-installation
  $options = '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-', '/CLOSEAPPLICATIONS'
  $installer = Start-Process (Save-Download $pin.files.'win-x64-installer') $options -Wait -PassThru
  if ($installer.ExitCode) { throw "The Git installer failed with exit code $($installer.ExitCode)." }
}

function Install-GitOnLinux {
  $folder = Join-Path $Destination 'git' $versions.tools.git.version
  # action.yml may have restored an earlier build from the cache.
  if (-not (Test-Path $folder)) { Build-Git $folder }
  Add-Content $PathFile "$folder/bin"
}

function Build-Git([string]$Folder) {
  $pin = $versions.tools.git
  $packages = 'build-essential', 'libcurl4-openssl-dev', 'libexpat1-dev', 'libssl-dev', 'zlib1g-dev', 'xz-utils'
  sudo apt-get update --snapshot $versions.aptSnapshot
  sudo apt-get install -y --allow-downgrades --no-install-recommends --snapshot $versions.aptSnapshot @packages
  tar -xf (Save-Download $pin.files.source) -C $Destination
  $source = Join-Path $Destination "git-$($pin.version)"
  make -C $source "-j$(nproc)" "prefix=$Folder" NO_TCLTK=1 NO_GETTEXT=1 NO_PERL=1 NO_PYTHON=1 all install
}

$versions = Get-Content $VersionsFile -Raw | ConvertFrom-Json
New-Item -ItemType Directory $Destination -Force | Out-Null
$wanted = $Tools -split ','
if ('pwsh' -in $wanted) { Install-PowerShell }
if ('git' -in $wanted) {
  if ($IsWindows) { Install-GitOnWindows } else { Install-GitOnLinux }
}
