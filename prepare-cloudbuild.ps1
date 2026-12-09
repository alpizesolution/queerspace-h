$ErrorActionPreference = 'Stop'

# Build only committed code from the branch the live site is released from, so an image tag names what is in it.
$releaseBranch = 'live/cloud-run'
$branch = "$(& git -C $PSScriptRoot rev-parse --abbrev-ref HEAD 2>$null)".Trim()
if ($LASTEXITCODE -ne 0 -or $branch -ne $releaseBranch) {
  throw "Build from the $releaseBranch branch; this checkout is on '$branch'. No build config was generated."
}
$changes = @(& git -C $PSScriptRoot status --porcelain)
if ($LASTEXITCODE -ne 0 -or $changes.Count -gt 0) {
  throw "Commit or set aside local changes first ($($changes.Count) found); no build config was generated."
}
$commit = "$(& git -C $PSScriptRoot rev-parse --short=7 HEAD)".Trim()
if ($LASTEXITCODE -ne 0 -or -not $commit) {
  throw 'Could not read the current commit; no build config was generated.'
}

$buildNames = @(
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'VITE_FIREBASE_MEASUREMENT_ID',
  'VITE_ATLAS_TILE_URL',
  'VITE_ATLAS_TILE_TONE',
  'VITE_ATLAS_LABELS_URL',
  'VITE_ATLAS_TILE_ATTRIBUTION'
)
$optionalNames = @('VITE_ATLAS_TILE_TONE', 'VITE_ATLAS_LABELS_URL', 'VITE_ATLAS_TILE_ATTRIBUTION')

function Read-HiddenValue([string] $Name) {
  $secure = Read-Host -Prompt "$Name (press Enter only if intentionally empty)" -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $secure.Dispose()
  }
}

function ConvertFrom-DotEnvValue([string] $RawValue) {
  $value = $RawValue.Trim()
  if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
    try { return (ConvertFrom-Json -InputObject $value -ErrorAction Stop) }
    catch { throw 'A local dotenv value has invalid quoting; no value was displayed.' }
  }
  if ($value.Length -ge 2 -and $value.StartsWith("'") -and $value.EndsWith("'")) {
    return $value.Substring(1, $value.Length - 2)
  }
  return $value
}

function ConvertTo-CloudBuildYamlScalar([string] $Value) {
  # Cloud Build treats $$ as a literal dollar sign. YAML single-quoted scalars
  # preserve punctuation; embedded single quotes are doubled per YAML.
  $escaped = $Value.Replace('$', '$$').Replace("'", "''")
  return "'$escaped'"
}

$values = @{}
# Existing process values take precedence, followed by dotenv files in Vite's
# production precedence order. Read values silently; never echo them.
foreach ($name in $buildNames) {
  $existing = [Environment]::GetEnvironmentVariable($name, 'Process')
  if (-not [string]::IsNullOrWhiteSpace($existing)) { $values[$name] = $existing }
}

$dotenvFiles = @(
  '.env.production.local',
  '.env.production',
  '.env.local',
  '.env',
  '.vercel/.env.production.local'
)
foreach ($relativePath in $dotenvFiles) {
  $filePath = Join-Path $PSScriptRoot $relativePath
  if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) { continue }
  foreach ($line in [IO.File]::ReadAllLines($filePath)) {
    if ($line -match '^\s*(?:export\s+)?(?<name>VITE_[A-Z0-9_]+)\s*=\s*(?<value>.*)$') {
      $name = $Matches['name']
      if ($buildNames -contains $name -and -not $values.ContainsKey($name)) {
        $values[$name] = ConvertFrom-DotEnvValue $Matches['value']
      }
    }
  }
}

# This checkout builds for Firebase project queerkscape. Keep that value if
# present locally, reject a different project, and supply the known ID if absent.
if (-not $values.ContainsKey('VITE_FIREBASE_PROJECT_ID') -or
    [string]::IsNullOrWhiteSpace($values['VITE_FIREBASE_PROJECT_ID'])) {
  $values['VITE_FIREBASE_PROJECT_ID'] = 'queerkscape'
}
if ($values['VITE_FIREBASE_PROJECT_ID'] -ne 'queerkscape') {
  throw 'VITE_FIREBASE_PROJECT_ID must remain queerkscape; no build config was generated.'
}

foreach ($name in $buildNames) {
  if ($values.ContainsKey($name) -and
      ($name -in $optionalNames -or -not [string]::IsNullOrWhiteSpace($values[$name]))) { continue }
  $entered = Read-HiddenValue $name
  if ([string]::IsNullOrWhiteSpace($entered) -and $name -notin $optionalNames) {
    throw "Missing required value for $name; no build config was generated."
  }
  $values[$name] = $entered
}

$requiredNonEmpty = @(
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'VITE_FIREBASE_MEASUREMENT_ID',
  'VITE_ATLAS_TILE_URL'
)
$missing = @($requiredNonEmpty | Where-Object { [string]::IsNullOrWhiteSpace($values[$_]) })
if ($missing.Count -gt 0) {
  throw "Missing required value(s): $($missing -join ', '); no build config was generated."
}

foreach ($name in $buildNames) {
  if ($values[$name] -match '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]') {
    throw "$name contains a control character; values must be single-line. No build config was generated."
  }
}

if ($values['VITE_FIREBASE_MEASUREMENT_ID'] -notmatch '^G-[A-Z0-9]+$') {
  throw 'VITE_FIREBASE_MEASUREMENT_ID must be a Google Analytics ID (G-...); no build config was generated.'
}

$tileUrl = $values['VITE_ATLAS_TILE_URL']
if ($tileUrl -notmatch '^https://basemaps\.cartocdn\.com/(?:[^?#]*/)?dark_nolabels/.*\{z\}.*\{x\}.*\{y\}') {
  throw 'VITE_ATLAS_TILE_URL must be the existing HTTPS Carto dark_nolabels template with {z}, {x}, and {y}; no build config was generated.'
}
if (-not [string]::IsNullOrWhiteSpace($values['VITE_ATLAS_LABELS_URL']) -and
    $values['VITE_ATLAS_LABELS_URL'] -notmatch '^https://[^\s]+\{z\}[^\s]*\{x\}[^\s]*\{y\}') {
  throw 'VITE_ATLAS_LABELS_URL must remain the existing HTTPS tile template; no build config was generated.'
}

# CARTO answers a missing or wrong key with HTTP 200 and a tile that says "API KEY REQUIRED", so a placeholder
# (for example key=x) builds and deploys fine and only shows up as a watermarked map. Refuse it here.
foreach ($tileName in @('VITE_ATLAS_TILE_URL', 'VITE_ATLAS_LABELS_URL')) {
  $tileValue = $values[$tileName]
  if ([string]::IsNullOrWhiteSpace($tileValue)) { continue }
  if ($tileValue -match '^https://basemaps\.cartocdn\.com/' -and $tileValue -notmatch '[?&]key=[A-Za-z0-9_-]{20,}(?:&|$)') {
    throw "$tileName is a CARTO URL without a real key=... value (CARTO would draw API KEY REQUIRED on every tile); no build config was generated."
  }
}

# The time keeps a rebuild of the same commit (say with a changed setting) from replacing an earlier image.
$tag = "$commit-$([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))"
$image = "asia-southeast1-docker.pkg.dev/queerkscape/queerspace/queerspace:$tag"
$lines = @(
  'steps:'
  "- name: 'gcr.io/cloud-builders/docker'"
  '  args:'
  "  - 'build'"
  "  - '$('--tag=' + $image)'"
)
foreach ($name in $buildNames) {
  $argument = "--build-arg=$name=$($values[$name])"
  $lines += "  - $(ConvertTo-CloudBuildYamlScalar $argument)"
}
$lines += @(
  "  - '.'"
  'images:'
  "- '$image'"
)

$configPath = Join-Path ([IO.Path]::GetTempPath()) ("queerspace-cloudbuild-{0}.yaml" -f [Guid]::NewGuid().ToString('N'))
$encoding = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList @($false)
[IO.File]::WriteAllText($configPath, ($lines -join "`n") + "`n", $encoding)

# Confirm all eleven argument names are in the actual generated file, without
# displaying or logging any value contained in it.
$generatedConfig = [IO.File]::ReadAllText($configPath)
$missingArgs = @($buildNames | Where-Object { $generatedConfig.IndexOf("--build-arg=$_=", [StringComparison]::Ordinal) -lt 0 })
$generatedConfig = $null
if ($missingArgs.Count -gt 0) {
  Remove-Item -LiteralPath $configPath -Force -ErrorAction SilentlyContinue
  throw "Generated config is missing build argument name(s): $($missingArgs -join ', ')."
}

$command = 'cd /d "{0}" && gcloud builds submit . --project=queerkscape --region=asia-southeast1 --config="{1}"' -f $PSScriptRoot, $configPath
Write-Host 'All eleven Firebase and Atlas build arguments are present. Values were not displayed.'
Write-Host "Image to be built: $image"
Write-Host "Temporary Cloud Build config: $configPath"
Write-Host 'Command to run separately (not executed):'
Write-Host $command
Write-Host "After the build finishes, remove the temporary config with: del /q `"$configPath`""
