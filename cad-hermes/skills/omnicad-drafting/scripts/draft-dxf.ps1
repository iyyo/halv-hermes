[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $InputFile,
    [Parameter(Mandatory)] [string] $OutputDirectory,
    [Parameter(Mandatory)] [ValidateSet('Manifest', 'MechanicalRecipe')] [string] $InputKind,
    [string] $ReviewFile
)

$ErrorActionPreference = 'Stop'
$python = $env:OMNICAD_PYTHON
if (-not $python) {
    $bundledPython = Join-Path $PSScriptRoot '../../../../runtime/primary-runtime/dependencies/python/python.exe'
    if (Test-Path -LiteralPath $bundledPython -PathType Leaf) {
        $python = $bundledPython
    }
}
if (-not $python -and $env:LOCALAPPDATA) {
    $localPython = Join-Path $env:LOCALAPPDATA 'OmniCAD/.venv/Scripts/python.exe'
    if (Test-Path -LiteralPath $localPython -PathType Leaf) {
        $python = $localPython
    }
}
if (-not $python) {
    throw 'Set OMNICAD_PYTHON to the Python executable with OmniCAD installed.'
}

$inputPath = (Get-Item -LiteralPath $InputFile).FullName
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$kind = if ($InputKind -eq 'MechanicalRecipe') { 'recipe' } else { 'manifest' }
$entrypoint = Join-Path $PSScriptRoot 'draft_dxf.py'
$draftArguments = @($inputPath, $outputPath, '--kind', $kind)
$reviewArguments = @()
if ($ReviewFile) {
    $reviewArguments = @('--review', (Get-Item -LiteralPath $ReviewFile).FullName)
}
$isolationImage = $env:HALV_CAD_DRAFT_IMAGE
if ($isolationImage) {
    if ($ReviewFile) {
        throw 'The configured CAD container supports drafting without a review file.'
    }
    $entrypoint = Join-Path $PSScriptRoot '../isolation/submit_draft.py'
    $draftArguments = @($isolationImage) + $draftArguments
}
$summary = & {
    # Windows PowerShell converts native stderr to error records when redirected.
    $ErrorActionPreference = 'Continue'
    & $python $entrypoint @draftArguments @reviewArguments
}
if ($LASTEXITCODE -ne 0) {
    throw "OmniCAD exited with code $LASTEXITCODE. Check the stage diagnostics and files in $outputPath."
}
$summary | ConvertFrom-Json
