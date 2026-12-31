// Task P31.SS1.SH1.T35 proof helper (macOS): one real left click in the hidden proof window of <pid>, posted to that
// process alone: the pointer does not move and no window is brought to the front.
//   swift dev/p31-t35-click.swift <pid> <x> <y> <frame width>
// x, y: a point in the window's frame as `herdr-app shot` saves it; <frame width>: that picture's width in pixels.
import AppKit

let a = CommandLine.arguments.dropFirst().compactMap { Double($0) }
guard a.count == 4 else { print("usage: <pid> <x> <y> <frame width>"); exit(2) }
let pid = pid_t(a[0])
guard AXIsProcessTrusted() else { print("REFUSED: this program may not post events (Accessibility)"); exit(3) }
let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
let mine = all.compactMap { w -> (Int, CGRect)? in
  guard (w[kCGWindowOwnerPID as String] as? pid_t) == pid, (w[kCGWindowLayer as String] as? Int) == 0,
    let n = w[kCGWindowNumber as String] as? Int, let d = w[kCGWindowBounds as String] as? NSDictionary,
    let r = CGRect(dictionaryRepresentation: d)
  else { return nil }
  return (n, r)
}
guard let (number, bounds) = mine.max(by: { $0.1.width * $0.1.height < $1.1.width * $1.1.height }) else {
  print("no window for process \(pid)")
  exit(1)
}
let scale = a[3] / Double(bounds.width)
// The frame is the content; a title bar above it is the difference in height, none when the app draws its own.
let local = CGPoint(x: a[1] / scale, y: a[2] / scale)
let at = CGPoint(x: bounds.minX + local.x, y: bounds.minY + local.y)
let source = CGEventSource(stateID: .privateState)
for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
  guard let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: .left) else { exit(1) }
  if type != .mouseMoved { e.setIntegerValueField(.mouseEventClickState, value: 1) }
  e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(number))
  e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(number))
  e.postToPid(pid)
  usleep(150_000)
}
print("clicked window \(number) at (\(Int(local.x)),\(Int(local.y))) of \(bounds), scale \(scale)")
