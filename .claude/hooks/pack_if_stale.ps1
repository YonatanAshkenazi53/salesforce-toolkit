# Stop hook - runs after every Claude turn in this repo.
# The owner's Chrome loads dist/store-staging, so a code change that is not packed is not what a reload shows.
# When a file that ships in the extension is newer than the last pack, this runs scripts/pack_store.py.
# Always exits 0: a failed pack is said in a message, it never blocks the turn.

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$dist = Join-Path $root 'dist'

$zip = Get-ChildItem -Path $dist -Filter 'salesforce-toolkit-v*-store.zip' -File -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
$packedAt = if ($zip) { $zip.LastWriteTime } else { [datetime]::MinValue }

# what ships: the files at the top of the repo, and the icons
$shipped = @(Get-ChildItem -Path $root -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Extension -in '.js', '.html', '.css' -or $_.Name -in 'manifest.json', 'CHANGELOG.md' })
$shipped += @(Get-ChildItem -Path (Join-Path $root 'icons') -File -ErrorAction SilentlyContinue)

$newest = $shipped | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $newest -or $newest.LastWriteTime -le $packedAt) { exit 0 }

Push-Location $root
try {
  $out = & py -3 -X utf8 scripts/pack_store.py 2>&1
  $ok = ($LASTEXITCODE -eq 0)
} catch { $ok = $false; $out = $_.Exception.Message }
Pop-Location

$msg = if ($ok) { "Store build repacked ($($newest.Name) had changed) - reload the extension at chrome://extensions." }
       else { "The store build could NOT be repacked: $(($out | Select-Object -Last 1))" }
Write-Output (@{ systemMessage = $msg } | ConvertTo-Json -Compress)
exit 0
