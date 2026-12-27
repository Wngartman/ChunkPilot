[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('\Av?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(alpha|beta|rc)\.[1-9][0-9]*)?\z')]
    [string]$Version,

    [ValidatePattern('\A(?:|v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(alpha|beta|rc)\.[1-9][0-9]*)?)\z')]
    [string]$Supersedes = '',

    [ValidatePattern('\A(?:|v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(alpha|beta|rc)\.[1-9][0-9]*)?)\z')]
    [string]$PreviousRelease = '',

    # Public deployment origin only. Never pass an API key to a build or workflow.
    [ValidatePattern('\A(?:|https://[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::443)?/?)\z')]
    [string]$CurseForgeServiceEndpoint = '',

    [string]$Repository = 'Wngartman/ChunkPilot'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$tag = if ($Version.StartsWith('v', [StringComparison]::Ordinal)) { $Version } else { "v$Version" }
$supersedesTag = if (-not $Supersedes) { '' }
    elseif ($Supersedes.StartsWith('v', [StringComparison]::Ordinal)) { $Supersedes }
    else { "v$Supersedes" }
$previousReleaseTag = if (-not $PreviousRelease) { '' }
    elseif ($PreviousRelease.StartsWith('v', [StringComparison]::Ordinal)) { $PreviousRelease }
    else { "v$PreviousRelease" }
if ($CurseForgeServiceEndpoint) {
    $serviceUri = [Uri]$CurseForgeServiceEndpoint
    if ($serviceUri.IsLoopback -or $serviceUri.HostNameType -ne [UriHostNameType]::Dns -or
        $serviceUri.IdnHost.EndsWith('.localhost', [StringComparison]::OrdinalIgnoreCase) -or
        $serviceUri.IdnHost.EndsWith('.local', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'CurseForgeServiceEndpoint must be a public HTTPS DNS origin, not a local service.'
    }
    $CurseForgeServiceEndpoint = $serviceUri.AbsoluteUri.TrimEnd('/') + '/'
}

function Invoke-Git([Parameter(ValueFromRemainingArguments)][string[]]$Arguments) {
    $output = @(& git -C $repoRoot @Arguments)
    if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed." }
    return $output
}

function Invoke-GitSingleLine([Parameter(ValueFromRemainingArguments)][string[]]$Arguments) {
    $lines = @(Invoke-Git @Arguments)
    if ($lines.Count -ne 1) {
        throw "git $($Arguments -join ' ') returned $($lines.Count) lines; expected exactly one."
    }
    return ([string]$lines[0]).Trim()
}

function Wait-ReleaseRunVisible([string]$RunId, [string]$ExpectedHead) {
    # Dispatch may return the ID a few seconds before the Actions read API can see it.
    # Retry the lookup only, never the dispatch. An unknown run must not start a new release.
    for ($attempt = 1; $attempt -le 10; $attempt++) {
        $previousErrorActionPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $response = @(& gh run view $RunId --repo $Repository --json headSha 2>&1)
            $exitCode = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $previousErrorActionPreference
        }
        if ($exitCode -eq 0) {
            $visible = ($response -join "`n") | ConvertFrom-Json
            if ($visible.headSha -ne $ExpectedHead) { throw "Release run $RunId targets a different commit." }
            return
        }
        if (($response -join "`n") -notmatch 'HTTP 404' -or $attempt -eq 10) {
            throw "Could not verify release run $RunId. Check $runUrl before retrying."
        }
        Start-Sleep -Seconds 2
    }
}

function Assert-GitHubReleaseUnused([string]$ReleaseTag) {
    $previousErrorActionPreference = $ErrorActionPreference
    try {
        # Windows PowerShell 5.1 turns native stderr into an ErrorRecord. The expected 404 must be
        # captured and inspected without weakening stop-on-error behavior for the rest of the script.
        $ErrorActionPreference = 'Continue'
        $result = @(& gh api "repos/$Repository/releases/tags/$ReleaseTag" 2>&1)
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }
    if ($exitCode -eq 0) { throw "$ReleaseTag already has a GitHub release." }
    if (($result -join "`n") -notmatch '\(HTTP 404\)') {
        throw "Could not prove that $ReleaseTag is unused: $($result -join ' ')"
    }
    $global:LASTEXITCODE = 0
}

if ($tag -eq $supersedesTag) { throw 'A release cannot supersede itself.' }
if ($tag -eq $previousReleaseTag) { throw 'A release cannot be its own previous-version upgrade test.' }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'GitHub CLI (gh) is required.' }

Push-Location $repoRoot
try {
    & gh auth status
    if ($LASTEXITCODE -ne 0) { throw 'GitHub CLI is not authenticated.' }

    $changed = @(Invoke-Git status --porcelain)
    if ($changed.Count -ne 0) { throw 'The release worktree must be clean.' }
    $branch = Invoke-GitSingleLine branch --show-current
    if ($branch -ne 'main') { throw "Run hotfix publication from public main, not $branch." }

    Invoke-Git fetch origin main --tags | Out-Null
    $head = Invoke-GitSingleLine rev-parse HEAD
    $remoteMainRows = @(Invoke-Git ls-remote origin refs/heads/main)
    if ($remoteMainRows.Count -ne 1) { throw 'Could not resolve the exact public main commit.' }
    $remoteMain = ($remoteMainRows[0] -split '\s+')[0]
    if ($head -ne $remoteMain) {
        throw "Local main $head is not exact public main $remoteMain. Pull or fast-forward before release."
    }

    $existingTag = @(Invoke-Git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}")
    if ($existingTag.Count -ne 0) { throw "$tag already exists remotely; tags are immutable." }
    Assert-GitHubReleaseUnused $tag

    if ($supersedesTag) {
        $previous = & gh release view $supersedesTag --repo $Repository --json tagName,isDraft,isPrerelease | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or -not $previous -or $previous.isDraft -or -not $previous.isPrerelease) {
            throw 'Supersedes may edit only a public prerelease; use PreviousRelease for stable upgrade tests.'
        }
    }
    if ($previousReleaseTag) {
        $previous = & gh release view $previousReleaseTag --repo $Repository --json tagName,isDraft | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or -not $previous -or $previous.isDraft) {
            throw "Previous release $previousReleaseTag is not public."
        }
    }

    $template = Get-Content -LiteralPath (Join-Path $repoRoot 'release\RELEASE_NOTES.template.md') -Raw
    foreach ($placeholder in '{{RELEASE_TAG}}', '{{INSTALLER_NAME}}', '{{HOTFIX_NOTES}}') {
        if (-not $template.Contains($placeholder, [StringComparison]::Ordinal)) {
            throw "Release-note template is missing $placeholder."
        }
    }
    $hotfixNotes = Get-Content -LiteralPath (Join-Path $repoRoot 'release\HOTFIX_NOTES.md') -Raw
    if ([string]::IsNullOrWhiteSpace($hotfixNotes)) { throw 'release/HOTFIX_NOTES.md is empty.' }

    $dispatchStarted = [DateTimeOffset]::UtcNow.AddSeconds(-5)
    $dispatch = @(& gh workflow run release.yml --repo $Repository --ref main `
        -f "tag=$tag" -f "release_commit=$head" -f "supersedes=$supersedesTag" `
        -f "previous_release=$previousReleaseTag" -f "curseforge_service_endpoint=$CurseForgeServiceEndpoint")
    if ($LASTEXITCODE -ne 0) { throw 'Release workflow dispatch failed.' }
    $dispatchText = $dispatch -join "`n"
    $runId = if ($dispatchText -match '/actions/runs/(?<id>[0-9]+)') { $matches.id } else { $null }
    if (-not $runId) {
        for ($attempt = 0; $attempt -lt 10 -and -not $runId; $attempt++) {
            Start-Sleep -Seconds 2
            $runs = @(& gh run list --repo $Repository --workflow release.yml --event workflow_dispatch `
                --branch main --limit 10 --json databaseId,headSha,createdAt | ConvertFrom-Json)
            if ($LASTEXITCODE -ne 0) { throw 'Could not locate the dispatched release run.' }
            $match = $runs | Where-Object {
                $_.headSha -eq $head -and [DateTimeOffset]$_.createdAt -ge $dispatchStarted
            } | Sort-Object { [DateTimeOffset]$_.createdAt } -Descending | Select-Object -First 1
            if ($match) { $runId = [string]$match.databaseId }
        }
    }
    if (-not $runId) { throw 'The release workflow was dispatched, but its exact run ID was not found.' }

    $runUrl = "https://github.com/$Repository/actions/runs/$runId"
    Write-Host "Watching exact release run: $runUrl"
    Wait-ReleaseRunVisible $runId $head
    & gh run watch $runId --repo $Repository --exit-status
    if ($LASTEXITCODE -ne 0) { throw "Release workflow failed: $runUrl" }

    $run = & gh run view $runId --repo $Repository --json headSha,status,conclusion,url | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $run.headSha -ne $head -or $run.conclusion -ne 'success') {
        throw 'The completed workflow is not a successful run for the exact public main commit.'
    }

    Invoke-Git fetch origin "refs/tags/${tag}:refs/tags/${tag}" | Out-Null
    if ((Invoke-GitSingleLine cat-file -t "refs/tags/$tag") -ne 'tag') {
        throw 'Published release tag is not annotated.'
    }
    $tagCommit = Invoke-GitSingleLine rev-list -n 1 $tag
    if ($tagCommit -ne $head) { throw "Published tag targets $tagCommit instead of $head." }

    $release = & gh release view $tag --repo $Repository `
        --json name,url,isDraft,isPrerelease,tagName,assets | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $release.isDraft -or $release.isPrerelease -ne $tag.Contains('-')) {
        throw 'The GitHub release is not public or its channel does not match its exact tag.'
    }

    $verificationRoot = Join-Path $repoRoot "artifacts\release-verification\$tag-$runId"
    if (Test-Path -LiteralPath $verificationRoot) {
        throw "Verification directory already exists: $verificationRoot"
    }
    New-Item -ItemType Directory -Path $verificationRoot -Force | Out-Null
    & gh release download $tag --repo $Repository --dir $verificationRoot
    if ($LASTEXITCODE -ne 0) { throw 'Independent public asset download failed.' }
    foreach ($line in Get-Content -LiteralPath (Join-Path $verificationRoot 'SHA256SUMS.txt')) {
        if ($line -notmatch '^([0-9a-f]{64})  (.+)$') { throw "Invalid SHA256SUMS line: $line" }
        $path = Join-Path $verificationRoot $matches[2]
        if (-not (Test-Path -LiteralPath $path)) { throw "Missing public checksum target: $($matches[2])" }
        $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $matches[1]) { throw "Public asset hash mismatch: $($matches[2])" }
    }
    $metadata = Join-Path $verificationRoot "ChunkPilot-Release-Metadata-$tag.zip"
    $metadataRoot = Join-Path $verificationRoot 'metadata'
    Expand-Archive -LiteralPath $metadata -DestinationPath $metadataRoot
    $manifest = Get-Content -LiteralPath (Join-Path $metadataRoot 'build-manifest.json') -Raw | ConvertFrom-Json
    if ($manifest.ReleaseTag -ne $tag -or $manifest.GitSha -ne $head) {
        throw 'Public release metadata is not bound to the exact release request.'
    }

    [PSCustomObject]@{
        Tag = $tag
        Commit = $head
        Release = $release.url
        Workflow = $runUrl
        Superseded = $supersedesTag
        PreviousRelease = $previousReleaseTag
        CurseForgeServiceEndpoint = $CurseForgeServiceEndpoint
        Installer = "ChunkPilot-Setup-$tag.exe"
        ProductVersion = $manifest.ProductVersion
    }
}
finally {
    Pop-Location
}
