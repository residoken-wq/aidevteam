# Tests for deploy/windows/pull-offsite-backup.ps1 (R-33 / OPS-02). Windows PowerShell 5.1+.
# Uses fake ssh/scp scripts that serve files from a local "remote" folder; no network, no real keys. Fake data.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$script = Join-Path $root 'deploy\windows\pull-offsite-backup.ps1'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('offsite-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$pass = 0; $fail = 0
function Ok($n) { Write-Output "PASS  $n"; $script:pass++ }
function Bad($n, $d) { Write-Output "FAIL  $n"; if ($d) { Write-Output "      $d" }; $script:fail++ }

try {
  $remote = Join-Path $tmp 'remote'; $dest = Join-Path $tmp 'dest'
  New-Item -ItemType Directory -Path $remote, $dest | Out-Null
  $id = Join-Path $tmp 'id_fake'; Set-Content -LiteralPath $id -Value 'fake identity (not a key)'

  # Fake ssh: last arg is the remote dir → list files of $remote.
  $fakeSsh = Join-Path $tmp 'fake-ssh.ps1'
  Set-Content -LiteralPath $fakeSsh -Value @"
Get-ChildItem -LiteralPath '$remote' -File | ForEach-Object { `$_.Name }
exit 0
"@
  # Fake scp: second-to-last arg host:/dir/name, last arg local path → copy from $remote.
  $fakeScp = Join-Path $tmp 'fake-scp.ps1'
  Set-Content -LiteralPath $fakeScp -Value @"
`$src = `$args[`$args.Count - 2]; `$dst = `$args[`$args.Count - 1]
`$name = `$src.Substring(`$src.LastIndexOf('/') + 1)
`$p = Join-Path '$remote' `$name
if (-not (Test-Path -LiteralPath `$p)) { exit 1 }
Copy-Item -LiteralPath `$p -Destination `$dst
exit 0
"@

  function Add-Remote([string] $name, [byte[]] $bytes, [string] $sumOverride) {
    $p = Join-Path $remote $name
    [IO.File]::WriteAllBytes($p, $bytes)
    $sum = if ($sumOverride) { $sumOverride } else { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }
    Set-Content -LiteralPath "$p.sha256" -Value "$sum  $name" -Encoding ascii
  }
  $enc = [Text.Encoding]::ASCII.GetBytes("age-encryption.org/v1`nfake-ciphertext")

  function Run-Pull([hashtable] $extra) {
    $params = @{ RemoteHost = 'aidevteam-offsite@vps.example.com'; IdentityFile = $id; DestDir = $dest; Ssh = $fakeSsh; Scp = $fakeScp }
    if ($extra) { foreach ($k in $extra.Keys) { $params[$k] = $extra[$k] } }
    $global:LASTEXITCODE = 0
    try {
      $out = & $script @params 2>&1
      $code = $global:LASTEXITCODE
    } catch {
      $out = @($_.Exception.Message); $code = 99
    }
    return @{ Out = ($out -join "`n"); Code = $code }
  }

  # 1. Copies new encrypted backups and ignores other files.
  Add-Remote 'aidevteam-20261201T193000Z.dump.age' $enc $null
  Add-Remote 'aidevteam-20261202T193000Z.dump.age' $enc $null
  Set-Content -LiteralPath (Join-Path $remote 'aidevteam-20261202T193000Z.dump') -Value 'PGDMP plaintext must never be copied'
  $r = Run-Pull @{}
  $names = @(Get-ChildItem -LiteralPath $dest -File | ForEach-Object Name | Sort-Object)
  if ($r.Code -eq 0 -and ($names -join ',') -eq 'aidevteam-20261201T193000Z.dump.age,aidevteam-20261202T193000Z.dump.age') { Ok 'copies only encrypted backups' } else { Bad 'copies only encrypted backups' ($r.Out + ' | ' + ($names -join ',')) }

  # 2. Idempotent.
  $r = Run-Pull @{}
  if ($r.Code -eq 0 -and $r.Out -match 'copied=0') { Ok 'second run copies nothing' } else { Bad 'second run copies nothing' $r.Out }

  # 3. Checksum mismatch → exit 1, nothing kept.
  Add-Remote 'aidevteam-20261203T193000Z.dump.age' $enc ('0' * 64)
  $r = Run-Pull @{}
  if ($r.Code -eq 1 -and -not (Test-Path (Join-Path $dest 'aidevteam-20261203T193000Z.dump.age')) -and -not (Test-Path (Join-Path $dest 'aidevteam-20261203T193000Z.dump.age.partial'))) { Ok 'rejects checksum mismatch' } else { Bad 'rejects checksum mismatch' $r.Out }
  Remove-Item -LiteralPath (Join-Path $remote 'aidevteam-20261203T193000Z.dump.age'), (Join-Path $remote 'aidevteam-20261203T193000Z.dump.age.sha256')

  # 4. Plaintext disguised as .age → refused.
  Add-Remote 'aidevteam-20261204T193000Z.dump.age' ([Text.Encoding]::ASCII.GetBytes('PGDMP fake plaintext')) $null
  $r = Run-Pull @{}
  if ($r.Code -eq 1 -and $r.Out -match 'not encrypted' -and -not (Test-Path (Join-Path $dest 'aidevteam-20261204T193000Z.dump.age'))) { Ok 'refuses unencrypted content' } else { Bad 'refuses unencrypted content' $r.Out }
  Remove-Item -LiteralPath (Join-Path $remote 'aidevteam-20261204T193000Z.dump.age'), (Join-Path $remote 'aidevteam-20261204T193000Z.dump.age.sha256')

  # 5. Retention keeps newest N, leaves other files.
  Add-Remote 'aidevteam-20261205T193000Z.dump.age' $enc $null
  Set-Content -LiteralPath (Join-Path $dest 'readme.txt') -Value 'keep me'
  $r = Run-Pull @{ Keep = 2 }
  $names = @(Get-ChildItem -LiteralPath $dest -File -Filter '*.dump.age' | ForEach-Object Name | Sort-Object)
  if ($r.Code -eq 0 -and ($names -join ',') -eq 'aidevteam-20261202T193000Z.dump.age,aidevteam-20261205T193000Z.dump.age' -and (Test-Path (Join-Path $dest 'readme.txt'))) { Ok 'retention keeps newest N' } else { Bad 'retention keeps newest N' ($r.Out + ' | ' + ($names -join ',')) }

  # 6. Private key in Drive folder → refused.
  Set-Content -LiteralPath (Join-Path $dest 'key.txt') -Value 'AGE-SECRET-KEY-1FAKEFAKEFAKE'
  $r = Run-Pull @{}
  if ($r.Code -ne 0 -and $r.Out -match 'private key') { Ok 'refuses age private key in DestDir' } else { Bad 'refuses age private key in DestDir' $r.Out }
  Remove-Item -LiteralPath (Join-Path $dest 'key.txt')

  # 7. P1-08F: audit anchors are pulled, never replaced and never removed by retention.
  $anchor = 'aidevteam-20261130T193000Z.anchor.jsonl.age'
  Add-Remote $anchor $enc $null
  Set-Content -LiteralPath (Join-Path $remote 'aidevteam-20261130T193000Z.anchor.jsonl') -Value 'plaintext must never be copied'
  $r = Run-Pull @{ Keep = 1 }
  if ($r.Code -eq 0 -and $r.Out -match 'anchors=1' -and (Test-Path (Join-Path $dest $anchor)) -and -not (Test-Path (Join-Path $dest 'aidevteam-20261130T193000Z.anchor.jsonl'))) { Ok 'copies encrypted anchors' } else { Bad 'copies encrypted anchors' $r.Out }
  $r = Run-Pull @{ Keep = 1 }
  $dumps = @(Get-ChildItem -LiteralPath $dest -File -Filter '*.dump.age')
  if ($r.Code -eq 0 -and $dumps.Count -eq 1 -and (Test-Path (Join-Path $dest $anchor))) { Ok 'retention never removes anchors' } else { Bad 'retention never removes anchors' $r.Out }
  $before = (Get-FileHash -LiteralPath (Join-Path $dest $anchor)).Hash
  Add-Remote $anchor ([Text.Encoding]::ASCII.GetBytes("age-encryption.org/v1`nrewritten-on-the-vps")) $null
  $r = Run-Pull @{ Keep = 1 }
  if ($r.Code -eq 0 -and $r.Out -match 'anchors=0' -and $before -eq (Get-FileHash -LiteralPath (Join-Path $dest $anchor)).Hash) { Ok 'an anchor already pulled is never replaced' } else { Bad 'an anchor already pulled is never replaced' $r.Out }

  # 8. A bad anchor fails the run, but new dumps are still copied and old ones still removed.
  $badAnchor = 'aidevteam-20261206T193000Z.anchor.jsonl.age'
  Add-Remote $badAnchor ([Text.Encoding]::ASCII.GetBytes('{"format":"aidevteam.audit-anchor.v1"}')) $null
  Add-Remote 'aidevteam-20261206T193000Z.dump.age' $enc $null
  $r = Run-Pull @{ Keep = 1 }
  $dumps = @(Get-ChildItem -LiteralPath $dest -File -Filter '*.dump.age' | ForEach-Object Name)
  if ($r.Code -eq 1 -and $r.Out -match 'not encrypted' -and ($dumps -join ',') -eq 'aidevteam-20261206T193000Z.dump.age' -and -not (Test-Path (Join-Path $dest $badAnchor)) -and -not (Test-Path (Join-Path $dest "$badAnchor.partial"))) { Ok 'refuses an unencrypted anchor after handling dumps' } else { Bad 'refuses an unencrypted anchor after handling dumps' ($r.Out + ' | ' + ($dumps -join ',')) }

  # 9. Parameter validation.
  $r = Run-Pull @{ RemoteHost = 'bad host;rm' }
  if ($r.Code -ne 0) { Ok 'rejects invalid RemoteHost' } else { Bad 'rejects invalid RemoteHost' $r.Out }
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Output "pull-offsite tests: $pass passed, $fail failed"
if ($fail -gt 0) { exit 1 }
