# Checks that the pinned tools have the versions in versions.json. Prints a line for each problem, then VERSIONS_FAILED
# or VERSIONS_OK. action.yml runs it in CI, and a cloud session runs it on its own computer (the repo-work skill).
param(
  # agent-setup's versions.json, which the repository's copy must equal.
  [string]$MasterVersionsFile,
  [string]$VersionsFile = $MasterVersionsFile,
  # Separated by commas. Without it: every tool that the cloud setup script installs.
  [string[]]$Tools,
  [string]$RepoRoot = '.',
  # What the cloud setup script logged.
  [string]$SetupLog,
  # Fail when a file of the repository has Windows line endings.
  [switch]$CheckEol
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

function Get-CloudTool {
  $versions.tools.PSObject.Properties | Where-Object { $_.Value.files.PSObject.Properties.Name -like 'linux-x64*' } | ForEach-Object Name
}

function Get-InstalledVersion([string]$Tool) {
  $answer = try { "$(& $Tool --version)" } catch { 'missing' }
  $answer -match '\d+\.\d+\.\S+' ? $Matches[0] : $answer
}

function Find-WrongVersion([string]$Tool) {
  $pin = $versions.tools.$Tool
  $want = $IsWindows -and $pin.windowsVersion ? $pin.windowsVersion : $pin.version
  $got = Get-InstalledVersion $Tool
  if ($got -cne $want) { "VERSIONS_MISMATCH tool=$Tool want=$want got=$got" }
}

function Find-ChangedCopy {
  $copy, $master = "$RepoRoot/versions.json", $MasterVersionsFile | Get-FileHash
  if ($copy.Hash -ne $master.Hash) { "VERSIONS_FILE_DIFF repo=$RepoRoot" }
}

function Find-SetupProblem([string]$Tool) {
  $failure = $setupLines -like "PINNED_FAIL tool=$Tool *"
  $success = "PINNED_OK tool=$Tool version=$($versions.tools.$Tool.version)"
  if ($failure) { $failure -replace '^PINNED_FAIL', 'SETUP_FAILED' }
  elseif ($success -cnotin $setupLines) { "SETUP_STALE tool=$Tool" }
}

function Find-WindowsLineEnding {
  git -C $RepoRoot -c core.quotepath=off ls-files --eol |
    Where-Object { $_ -match '^\S+\s+w/crlf\s' } |
    ForEach-Object { "EOL_CRLF file=$(($_ -split "`t", 2)[1])" }
}

$versions = Get-Content $VersionsFile -Raw | ConvertFrom-Json
$toolNames = $Tools ? $Tools -split ',' : (Get-CloudTool)
if ($SetupLog) {
  $setupLines = @(Get-Content $SetupLog -ErrorAction Ignore)
  # The cloud setup script keeps this folder out of PATH.
  $env:PATH = (Import-PowerShellDataFile "$PSScriptRoot/config.psd1").CloudBin + [IO.Path]::PathSeparator + $env:PATH
}

$problems = @(
  $toolNames | ForEach-Object { Find-WrongVersion $_ }
  if ($MasterVersionsFile) { Find-ChangedCopy }
  if ($SetupLog) { $toolNames | ForEach-Object { Find-SetupProblem $_ } }
  if ($CheckEol) { Find-WindowsLineEnding }
)
$problems
if ($problems) { 'VERSIONS_FAILED'; exit 1 }
"VERSIONS_OK tools=$($toolNames -join ',')"
