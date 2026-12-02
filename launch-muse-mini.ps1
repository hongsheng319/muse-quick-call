# Launch Muse.ai in a frameless mini Chrome app window and pin it Always-On-Top (HWND_TOPMOST)
param(
    [string]$Url = "https://muse.ai/#mini=1",
    [int]$Width = 260,
    [int]$Height = 400,
    [int]$Margin = 20
)

$ErrorActionPreference = "SilentlyContinue"

Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WinTopMost {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(
        IntPtr hWnd, IntPtr hWndInsertAfter,
        int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const int SW_RESTORE = 9;

    public static List<IntPtr> GetChromeWindows() {
        var result = new List<IntPtr>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            var cls = new StringBuilder(256);
            GetClassName(hWnd, cls, cls.Capacity);
            if (cls.ToString() == "Chrome_WidgetWin_1") {
                result.Add(hWnd);
            }
            return true;
        }, IntPtr.Zero);
        return result;
    }

    public static string GetTitle(IntPtr hWnd) {
        var sb = new StringBuilder(512);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }
}
"@

function Find-BrowserExe {
    $candidates = @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    try {
        $reg = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" -ErrorAction Stop)."(default)"
        if ($reg -and (Test-Path $reg)) { return $reg }
    } catch {}
    return $null
}

function Pin-WindowBottomRight([IntPtr]$hwnd) {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $x = [Math]::Max(0, $area.Right - $Width - $Margin)
    $y = [Math]::Max(0, $area.Bottom - $Height - $Margin)

    [WinTopMost]::ShowWindow($hwnd, [WinTopMost]::SW_RESTORE) | Out-Null
    [WinTopMost]::SetWindowPos(
        $hwnd,
        [WinTopMost]::HWND_TOPMOST,
        $x, $y, $Width, $Height,
        [WinTopMost]::SWP_SHOWWINDOW
    ) | Out-Null
    [WinTopMost]::SetForegroundWindow($hwnd) | Out-Null
}

$callTitle = ([char]0x901A) + ([char]0x8BDD) # "通话"

# 1. If a mini Muse window is already open, bring it to front and re-pin it
$beforeList = [WinTopMost]::GetChromeWindows()
foreach ($h in $beforeList) {
    $title = [WinTopMost]::GetTitle($h)
    $rect = New-Object WinTopMost+RECT
    [WinTopMost]::GetWindowRect($h, [ref]$rect) | Out-Null
    $w = $rect.Right - $rect.Left
    if (($title -match "muse" -or $title -match $callTitle) -and $w -gt 100 -and $w -le 520) {
        Pin-WindowBottomRight $h
        exit 0
    }
}

# 2. Launch Chrome in frameless app mode (reusing user's default Chrome profile & login)
$browser = Find-BrowserExe
if (-not $browser) {
    [System.Windows.Forms.MessageBox]::Show("Chrome not found on this PC.", "Muse Mini Launcher")
    exit 1
}

$beforeSet = New-Object 'System.Collections.Generic.HashSet[Int64]'
foreach ($h in $beforeList) { [void]$beforeSet.Add($h.ToInt64()) }

$argsList = @(
    "--app=$Url",
    "--window-size=$Width,$Height",
    "--autoplay-policy=no-user-gesture-required"
)
Start-Process -FilePath $browser -ArgumentList $argsList

# 3. Wait up to 15 seconds for the newly created Chrome mini window
$targetHwnd = [IntPtr]::Zero
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 250
    $nowList = [WinTopMost]::GetChromeWindows()
    foreach ($h in $nowList) {
        if (-not $beforeSet.Contains($h.ToInt64())) {
            $rect = New-Object WinTopMost+RECT
            [WinTopMost]::GetWindowRect($h, [ref]$rect) | Out-Null
            if (($rect.Right - $rect.Left) -gt 80) {
                $targetHwnd = $h
                break
            }
        }
    }
    if ($targetHwnd -ne [IntPtr]::Zero) { break }
}

if ($targetHwnd -ne [IntPtr]::Zero) {
    Pin-WindowBottomRight $targetHwnd
    # Re-assert topmost after initial redirect/render settles
    Start-Sleep -Milliseconds 1500
    Pin-WindowBottomRight $targetHwnd
    Start-Sleep -Milliseconds 1500
    [WinTopMost]::SetWindowPos(
        $targetHwnd,
        [WinTopMost]::HWND_TOPMOST,
        0, 0, 0, 0,
        0x0001 -bor 0x0002 -bor 0x0010 # SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
    ) | Out-Null
}
