// For dev/p31-t10-icons-window.ts: how many green pixels stand where the left bar has its Assimilations picture (the
// green cube), in each picture of the window given (1900 wide, the fleet-view-lcars look). None: the picture is missing.
import CoreGraphics
import Foundation
import ImageIO

for p in CommandLine.arguments.dropFirst() {
  guard let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: p) as CFURL, nil),
    let im = CGImageSourceCreateImageAtIndex(s, 0, nil)
  else { continue }
  let wide = Double(im.width)
  let high = Double(im.height)
  let x = Int(0.118 * wide)
  let y = Int(0.60 * high)
  let w = Int(0.1375 * wide) - x
  let h = Int(0.645 * high) - y
  var d = [UInt8](repeating: 0, count: w * h * 4)
  let c = CGContext(
    data: &d, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  c.draw(
    im.cropping(to: CGRect(x: x, y: y, width: w, height: h))!, in: CGRect(x: 0, y: 0, width: w, height: h))
  var green = 0
  for i in 0..<w * h {
    let r = Int(d[i * 4])
    let g = Int(d[i * 4 + 1])
    let b = Int(d[i * 4 + 2])
    if g > r + 25 && g > b + 15 { green += 1 }
  }
  print("\(green)\t\(p)")
}
