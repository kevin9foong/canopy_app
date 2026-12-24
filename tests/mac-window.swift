// Requires an unlocked macOS desktop and the US input source.
// Never send global key events, even if Canopy is frontmost.
import AppKit
import ApplicationServices

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let args = CommandLine.arguments
guard AXIsProcessTrusted() else { fail("Grant Accessibility to the test runner") }
guard CGPreflightScreenCaptureAccess() else { fail("Grant Screen Recording to the test runner") }
if args[1] == "check" { exit(0) }

let pid = pid_t(args[1])!
let executable = URL(fileURLWithPath: args[2]).resolvingSymlinksInPath()
let action = args[3]
guard let app = NSRunningApplication(processIdentifier: pid),
      app.executableURL?.resolvingSymlinksInPath().path == executable.path
else { fail("Unexpected app executable for target PID") }

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success
    else { return nil }
    return value
}

let target = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(target, 2)
if action == "activate" {
    _ = app.activate(options: [.activateIgnoringOtherApps])
    exit(0)
}
guard let windows = attribute(target, kAXWindowsAttribute) as? [AXUIElement]
else { fail("Cannot inspect Canopy windows") }
if action == "closed" {
    exit(windows.isEmpty ? 0 : 75)
}
guard windows.count == 1, let window = windows.first,
      attribute(window, kAXTitleAttribute) as? String == "Canopy"
else { fail("Expected exactly one Canopy window") }

func verifyFocus() {
    guard !app.isTerminated, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          let focused = attribute(target, kAXFocusedWindowAttribute), CFEqual(focused, window)
    else { fail("Canopy lost focus") }
}
verifyFocus()

func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
    verifyFocus()
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        else { fail("Cannot create keyboard event") }
        event.flags = flags
        event.postToPid(pid)
        usleep(10000)
    }
}

switch action {
case "close":
    guard let close = attribute(window, kAXCloseButtonAttribute),
          AXUIElementPerformAction(close as! AXUIElement, kAXPressAction as CFString) == .success
    else { fail("Cannot press native close button") }
case "resize":
    var size = CGSize(width: 740, height: 750)
    guard let value = AXValueCreate(.cgSize, &size),
          AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, value) == .success
    else { fail("Cannot resize Canopy") }
case "capture":
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                               kCGNullWindowID) as? [[String: Any]]
    else { fail("Cannot enumerate windows") }
    let matches = list.filter {
        $0[kCGWindowOwnerPID as String] as? pid_t == pid &&
        $0[kCGWindowLayer as String] as? Int == 0 &&
        $0[kCGWindowName as String] as? String == "Canopy"
    }
    guard matches.count == 1, let id = matches[0][kCGWindowNumber as String] as? UInt32,
          id > 0 else { fail("Cannot identify Canopy capture window") }
    print(id)
case "quit":
    // Quit Canopy in the menu bar. While a shell runs, Canopy asks first,
    // and Return confirms. With no shell that runs, it quits at once.
    key(12, .maskCommand)
    if args.count > 4 && args[4] == "confirm" {
        usleep(600000)
        key(36)
    }
case "type":
    // US ANSI virtual key codes, including gaps for unused keys.
    let layout = Array("asdfhgzxcv bqweryt123465=97-80]ou[ip lj'k;\\,/nm. ")
    for char in args[4] {
        if char == " " {
            key(49)
        } else if char == "_" {
            key(27, .maskShift)
        } else if let code = layout.firstIndex(of: Character(char.lowercased())) {
            key(CGKeyCode(code), char.isUppercase ? .maskShift : [])
        } else {
            fail("Unsupported fixture key")
        }
    }
    key(36)
default:
    fail("Unknown native action")
}

