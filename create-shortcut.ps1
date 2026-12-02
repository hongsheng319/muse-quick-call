# Create desktop shortcut "Muse快捷通话助手.lnk" pointing to launch-silent.vbs
$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $scriptDir "launch-silent.vbs"
$desktopDir = [Environment]::GetFolderPath("Desktop")

# Build Chinese shortcut name via Unicode escapes so encoding is always 100% safe
$shortcutName = "Muse" + ((
    [char]0x5FEB, [char]0x6377, [char]0x901A, [char]0x8BDD, [char]0x52A9, [char]0x624B
) -join "")
$lnkPath = Join-Path $desktopDir ($shortcutName + ".lnk")

$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($lnkPath)
$shortcut.TargetPath = "wscript.exe"
$shortcut.Arguments = "`"$vbsPath`""
$shortcut.WorkingDirectory = $scriptDir

$customIco = Join-Path $scriptDir "app-icon.ico"
if (Test-Path $customIco) {
    $shortcut.IconLocation = "$customIco,0"
} else {
    $chromeIcon = @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1

    if ($chromeIcon) {
        $shortcut.IconLocation = "$chromeIcon,0"
    } else {
        $shortcut.IconLocation = "$env:SystemRoot\System32\shell32.dll,24"
    }
}

$shortcut.Description = "Muse.ai Always-On-Top Mini Voice Assistant"
$shortcut.Save()

Write-Output "CREATED_SHORTCUT: $lnkPath"
