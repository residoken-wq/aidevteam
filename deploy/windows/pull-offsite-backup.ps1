<#
.SYNOPSIS
  R-33 / OPS-02: pull ENCRYPTED Control Center backups from the production VPS into a local folder that
  Google Drive for Desktop syncs. Run by Windows Task Scheduler on machine 1 (set up by the Owner).

.DESCRIPTION
  - Connects with Windows OpenSSH as a dedicated read-only user (default: aidevteam-offsite) that can read only
    the VPS folder of age-encrypted backups (deploy/backup-offsite-encrypt.sh). It never sees plaintext dumps.
  - Copies each aidevteam-<UTC>.dump.age that is not yet in -DestDir, verifies its .sha256, then publishes it
    (download to .partial, verify, rename). A file that fails verification is deleted and the run exits 1.
  - Keeps the newest -Keep encrypted copies in -DestDir; only files matching the exact backup name are deleted.
  - P1-08F: then copies aidevteam-<UTC>.anchor.jsonl.age (audit anchors) the same way. An anchor already in -DestDir is
    never replaced or deleted, so a later change on the VPS cannot rewrite it.
  - The SSH private key is read by ssh.exe from -IdentityFile; this script never reads or prints it.
  - The age private key is NOT needed here and must NOT be stored in -DestDir (the Drive folder).

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File pull-offsite-backup.ps1 `
    -RemoteHost aidevteam-offsite@192.168.250.40 -IdentityFile C:\Users\me\.ssh\aidevteam_offsite_ed25519 `
    -DestDir "G:\My Drive\aidevteam-backup"
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [ValidatePattern('^[a-z_][a-z0-9_-]{0,31}@[A-Za-z0-9.-]{1,253}$')] [string] $RemoteHost,
  [Parameter(Mandatory = $true)] [string] $IdentityFile,
  [Parameter(Mandatory = $true)] [string] $DestDir,
  [ValidatePattern('^/[A-Za-z0-9._/-]{1,200}$')] [string] $RemoteDir = '/var/backups/aidevteam-offsite',
  [ValidateRange(1, 365)] [int] $Keep = 14,
  [string] $LogFile = '',
  [string] $Ssh = "$env:WINDIR\System32\OpenSSH\ssh.exe",
  [string] $Scp = "$env:WINDIR\System32\OpenSSH\scp.exe",
  [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
$NameRe = '^aidevteam-[0-9]{8}T[0-9]{6}Z\.dump\.age$'
$AnchorRe = '^aidevteam-[0-9]{8}T[0-9]{6}Z\.anchor\.jsonl\.age$'

function Write-Log([string] $msg) {
  $line = '{0} {1}' -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $msg
  Write-Output $line
  if ($LogFile) { Add-Content -LiteralPath $LogFile -Value $line -Encoding utf8 }
}

function Invoke-Native([string] $exe, [string[]] $argv) {
  $out = & $exe @argv 2>&1
  if ($LASTEXITCODE -ne 0) { throw ('{0} exited {1}: {2}' -f (Split-Path $exe -Leaf), $LASTEXITCODE, ($out -join ' ')) }
  return $out
}

if (-not (Test-Path -LiteralPath $IdentityFile -PathType Leaf)) { throw "IdentityFile not found: $IdentityFile" }
if (-not (Test-Path -LiteralPath $DestDir -PathType Container)) { throw "DestDir not found: $DestDir" }
foreach ($exe in @($Ssh, $Scp)) { if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "not found: $exe" } }
if (Get-ChildItem -LiteralPath $DestDir -File | Where-Object { (Get-Content -LiteralPath $_.FullName -TotalCount 1 -ErrorAction SilentlyContinue) -match 'AGE-SECRET-KEY' }) {
  throw "DestDir contains an age private key; remove it (the key must stay offline, never in the Drive folder)"
}

$sshOpts = @('-i', $IdentityFile, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=20')

# List remote encrypted backups (names only, strictly filtered).
$listing = Invoke-Native $Ssh ($sshOpts + @($RemoteHost, 'ls', '-1', '--', $RemoteDir))
$names = @($listing | ForEach-Object { "$_".Trim() })
$remote = @($names | Where-Object { $_ -match $NameRe } | Sort-Object)
$anchors = @($names | Where-Object { $_ -match $AnchorRe } | Sort-Object)
Write-Log ("remote encrypted backups: {0}, anchors: {1}" -f $remote.Count, $anchors.Count)

$script:copied = 0
# Copy one remote file that is not in DestDir yet. Ends the run with exit 1 when it cannot be verified.
function Copy-Encrypted([string] $name) {
  $dest = Join-Path $DestDir $name
  if (Test-Path -LiteralPath $dest) { return }
  if ($DryRun) { Write-Log "DRY-RUN would copy $name"; return }

  $partial = "$dest.partial"
  $sumFile = Join-Path $env:TEMP ("$name.sha256." + [guid]::NewGuid().ToString('N'))
  try {
    Invoke-Native $Scp ($sshOpts + @('-q', "${RemoteHost}:$RemoteDir/$name", $partial)) | Out-Null
    Invoke-Native $Scp ($sshOpts + @('-q', "${RemoteHost}:$RemoteDir/$name.sha256", $sumFile)) | Out-Null
    $want = ((Get-Content -LiteralPath $sumFile -TotalCount 1) -split '\s+')[0].ToLowerInvariant()
    $got = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($want -notmatch '^[0-9a-f]{64}$' -or $want -ne $got) { throw "checksum mismatch for $name" }
    $head = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($partial)[0..4])
    if ($head -eq 'PGDMP' -or $head.StartsWith('{')) { throw "$name is not encrypted; refusing to keep it" }
    Move-Item -LiteralPath $partial -Destination $dest
    $script:copied++
    Write-Log ("copied file={0} sha256={1}" -f $name, $got)
  } catch {
    Remove-Item -LiteralPath $partial -ErrorAction SilentlyContinue
    Write-Log ("ERROR {0}" -f $_.Exception.Message)
    exit 1
  } finally {
    Remove-Item -LiteralPath $sumFile -ErrorAction SilentlyContinue
  }
}

foreach ($name in $remote) { Copy-Encrypted $name }
$copiedDumps = $script:copied

# Retention in DestDir: newest $Keep matching files only.
$local = @(Get-ChildItem -LiteralPath $DestDir -File | Where-Object { $_.Name -match $NameRe } | Sort-Object Name -Descending)
if ($local.Count -gt $Keep) {
  foreach ($old in $local[$Keep..($local.Count - 1)]) {
    if ($DryRun) { Write-Log "DRY-RUN would remove $($old.Name)"; continue }
    Remove-Item -LiteralPath $old.FullName
    Write-Log "retention removed file=$($old.Name)"
  }
}

# Last, so that a bad anchor cannot hold back dumps or their retention.
$script:copied = 0
foreach ($name in $anchors) { Copy-Encrypted $name }
Write-Log ("done copied={0} kept={1} anchors={2}" -f $copiedDumps, [Math]::Min($local.Count, $Keep), $script:copied)
