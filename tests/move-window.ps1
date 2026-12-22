param([Parameter(Mandatory)][int]$OwnerId, [Parameter(Mandatory)][string]$Title)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class OwnedWindow {
    delegate bool Visitor(IntPtr handle, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visitor, IntPtr param);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr handle, uint msg, IntPtr w, IntPtr l);

    static bool Matches(IntPtr handle, uint owner, string title) {
        uint pid;
        GetWindowThreadProcessId(handle, out pid);
        if (pid != owner || !IsWindowVisible(handle)) return false;
        var text = new StringBuilder(title.Length + 2);
        GetWindowText(handle, text, text.Capacity);
        return text.ToString() == title;
    }
    public static void Close(uint owner, string title) {
        IntPtr target = IntPtr.Zero;
        int count = 0;
        EnumWindows((handle, param) => {
            if (Matches(handle, owner, title)) {
                count++;
                target = handle;
            }
            return true;
        }, IntPtr.Zero);
        if (count != 1 || !Matches(target, owner, title))
            throw new Exception("Expected one visible " + title + " window, found " + count);
        if (!PostMessage(target, 16, IntPtr.Zero, IntPtr.Zero))
            throw new Exception("WM_CLOSE failed");
    }
}
"@
[OwnedWindow]::Close($OwnerId, $Title)
