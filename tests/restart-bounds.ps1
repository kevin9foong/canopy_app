$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Load just the geometry helper. Running window.ps1 itself would require a live HWND.
$tokens = $errors = $null
$scriptAst = [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot 'window.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }
$helper = $scriptAst.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -eq 'Get-RestartBounds'
}, $false)
if (!$helper) { throw 'Missing Get-RestartBounds in window.ps1' }
. ([scriptblock]::Create($helper.Extent.Text))

function Test-RestartPlacement($name, $left, $top, $right, $bottom, $x, $y, $height) {
    $bounds = Get-RestartBounds $left $top $right $bottom
    $actual = $bounds.X, $bounds.Y, $bounds.Width, $bounds.Height -join ','
    $expected = $x, $y, 780, $height -join ','
    if ($actual -ne $expected) { throw "$name expected $expected, got $actual" }

    # recovery.rs fit uses the outer origin and saved client dimensions.
    # The hosted frame measured 16 x 39. A thinner frame can only grow the client.
    $clientWidth = $bounds.Width - 16
    $clientHeight = $bounds.Height - 39
    if ($bounds.X -lt $left -or $bounds.Y -lt $top -or
        $clientWidth -lt 450 -or $clientHeight -lt 320 -or
        $bounds.X + $bounds.Width + 20 -gt $right -or
        $bounds.Y + $bounds.Height + 64 -gt $bottom) {
        throw "$name would be clamped on restore"
    }
}

# The former 780 x 740 outer window saved 764 x 701 on the hosted runner.
# A 728px work area restores at most 664px of client height.
Test-RestartPlacement hosted     0 0 1024 728 112 12 640
Test-RestartPlacement desktop    0 0 1920 1040 560 168 640
Test-RestartPlacement secondary -1280 -800 0 0 -1040 -752 640
Test-RestartPlacement taskbar    0 40 1025 769 112 52 640
Test-RestartPlacement compact    0 0 800 560 0 0 496
Test-RestartPlacement minimum    0 0 800 448 0 0 384

function Test-UnsupportedArea($width, $height) {
    try { $null = Get-RestartBounds 0 0 $width $height }
    catch {
        if ($_.Exception.Message -notlike 'Work area too small*') { throw }
        return
    }
    throw "Expected rejection of ${width}x${height} work area"
}

Test-UnsupportedArea 799 728
Test-UnsupportedArea 1024 447
Write-Output 'Restart bounds passed (6 placements, 2 undersized work areas)'
