param([int]$OwnerId,[string]$Action)
$ErrorActionPreference='Stop'
function Get-RestartBounds([int]$Left,[int]$Top,[int]$Right,[int]$Bottom) {
 # Stay inside recovery.rs fit's client limits even with the outer frame.
 # Keep the split probe's width and allow for the 320px minimum plus a title bar.
 $availableWidth = $Right - $Left - 20
 $availableHeight = $Bottom - $Top - 64
 $width = 780
 $height = [Math]::Min(640, $availableHeight)
 if ($availableWidth -lt $width -or $height -lt (320 + 64)) {
   throw 'Work area too small for the restart split fixture'
 }
 @{
   X = $Left + [int][Math]::Floor(($availableWidth - $width) / 2)
   Y = $Top + [int][Math]::Floor(($availableHeight - $height) / 2)
   Width = $width
   Height = $height
 }
}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class NativeWindow {
 [StructLayout(LayoutKind.Sequential)]
 public struct Rect { public int Left,Top,Right,Bottom; }
 [StructLayout(LayoutKind.Sequential)]
 public struct MonitorInfo { public int Size; public Rect Monitor,Work; public uint Flags; }
 [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h,uint flags);
 [DllImport("user32.dll",EntryPoint="GetMonitorInfoW",ExactSpelling=true)]
 public static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect rect);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
}
"@
$handle=(Get-Process -Id $OwnerId).MainWindowHandle
if(!$handle){throw 'No visible Canopy window'}
if($Action -match '^capture(100|150)$'){
 # Capture only the owned test window, including its native frame.
 $root = if ($env:CANOPY_EVIDENCE_DIR) { $env:CANOPY_EVIDENCE_DIR } else { Join-Path (Get-Location) "evidence" }
 $output = Join-Path $root "window-$($Matches[1]).png"
 Add-Type -AssemblyName System.Drawing
 $original = [NativeWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
 try {
   $rect = [NativeWindow+Rect]::new()
   if(![NativeWindow]::GetWindowRect($handle,[ref]$rect)){throw 'Window bounds unavailable'}
   $image = [System.Drawing.Bitmap]::new(($rect.Right-$rect.Left),($rect.Bottom-$rect.Top))
   try {
     $graphics = [System.Drawing.Graphics]::FromImage($image)
     try {
       $dc = $graphics.GetHdc()
       try {
         if(![NativeWindow]::PrintWindow($handle,$dc,2)){throw 'PrintWindow failed'}
       } finally { $graphics.ReleaseHdc($dc) }
     } finally { $graphics.Dispose() }
     $image.Save($output,[System.Drawing.Imaging.ImageFormat]::Png)
   } finally { $image.Dispose() }
 } finally { [void][NativeWindow]::SetThreadDpiAwarenessContext($original) }
}elseif($Action -eq 'close'){
 if(![NativeWindow]::PostMessage($handle,16,0,0)){throw 'WM_CLOSE failed'}
}elseif($Action -eq 'restart'){
 $original = [NativeWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
 if($original -eq [IntPtr]::Zero){throw 'Per-monitor DPI context unavailable'}
 try {
   $monitor = [NativeWindow]::MonitorFromWindow($handle,2)
   $info = [NativeWindow+MonitorInfo]::new()
   $info.Size = [Runtime.InteropServices.Marshal]::SizeOf($info)
   if(![NativeWindow]::GetMonitorInfo($monitor,[ref]$info)){throw 'Monitor work area unavailable'}
   $work = $info.Work
   $bounds = Get-RestartBounds $work.Left $work.Top $work.Right $work.Bottom
   if(![NativeWindow]::SetWindowPos($handle,0,$bounds.X,$bounds.Y,$bounds.Width,$bounds.Height,4)){
     throw 'Restart window placement failed'
   }
 } finally { [void][NativeWindow]::SetThreadDpiAwarenessContext($original) }
}else{
 if(![NativeWindow]::SetWindowPos($handle,0,0,0,780,740,6)){throw 'Resize failed'}
}
