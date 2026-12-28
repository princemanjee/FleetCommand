import Foundation
import Vision
import AppKit

// `fleetctl window check` (task P30.SS2.SH1.T1): reads the text of each picture named on the command line with the
// Mac's own text reader. One JSON line for each picture: every line of text with its box, in pixels from the top left,
// and how sure the reader is. dev/window-check-read.ts builds and runs it; nothing leaves this computer.
//
// Read whole, the reader leaves out small texts (on the run of 25 Dec it left out a pull request's title, which was
// plainly in the picture). So the picture is read three times: whole ("whole"), in bands across its full width, each
// enlarged twice ("band"), and in half-width bands ("half"). Every line says which reading it is from and the piece of
// the picture that was read (tx, ty, tw, th): src/window-check-proof.ts (mergeRead) drops a line that touches the cut
// edge of its piece and joins the three readings into one.

func read(_ cg: CGImage, _ pass: String, _ ox: Int, _ oy: Int, _ k: Double, _ out: inout [[String: Any]]) {
  var use = cg
  if k > 1 {
    let w = Int(Double(cg.width) * k), h = Int(Double(cg.height) * k)
    if let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    {
      ctx.interpolationQuality = .high
      ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
      if let big = ctx.makeImage() { use = big }
    }
  }
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.usesLanguageCorrection = false
  req.minimumTextHeight = 0.005
  try? VNImageRequestHandler(cgImage: use, options: [:]).perform([req])
  let W = Double(cg.width)
  let H = Double(cg.height)
  for o in req.results ?? [] {
    guard let c = o.topCandidates(1).first else { continue }
    let b = o.boundingBox
    out.append([
      "text": c.string,
      "x": ox + Int(b.minX * W), "y": oy + Int((1 - b.maxY) * H),
      "w": Int(b.width * W), "h": Int(b.height * H),
      "sure": Double(c.confidence),
      "pass": pass, "tx": ox, "ty": oy, "tw": cg.width, "th": cg.height,
    ])
  }
}

let BAND = 200
let STEP = 140
let LAP = 150

// `--scale <k>` before the pictures reads each at k times its size (a second look: the reader makes the same mistake each
// time in the same pixels). The boxes and the size given are then those of the larger picture.
var paths = Array(CommandLine.arguments.dropFirst())
var scale = 1.0
if paths.count >= 2, paths[0] == "--scale", let k = Double(paths[1]) {
  scale = k
  paths.removeFirst(2)
}

func resized(_ cg: CGImage, _ k: Double) -> CGImage {
  if k == 1 { return cg }
  let w = Int(Double(cg.width) * k), h = Int(Double(cg.height) * k)
  guard
    let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { return cg }
  ctx.interpolationQuality = .high
  ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
  return ctx.makeImage() ?? cg
}

for path in paths {
  guard let img = NSImage(contentsOfFile: path),
    let own = img.cgImage(forProposedRect: nil, context: nil, hints: nil)
  else {
    print("{\"file\":\"\(path)\",\"error\":\"not read\"}")
    continue
  }
  let cg = resized(own, scale)
  var lines: [[String: Any]] = []
  read(cg, "whole", 0, 0, 1, &lines)
  var y = 0
  while y < cg.height {
    let h = min(BAND, cg.height - y)
    if let band = cg.cropping(to: CGRect(x: 0, y: y, width: cg.width, height: h)) {
      read(band, "band", 0, y, 2, &lines)
    }
    let half = cg.width / 2
    for c in 0..<2 {
      let x0 = max(0, c * half - (c > 0 ? LAP : 0))
      let x1 = min(cg.width, (c + 1) * half + LAP)
      if let piece = cg.cropping(to: CGRect(x: x0, y: y, width: x1 - x0, height: h)) {
        read(piece, "half", x0, y, 2, &lines)
      }
    }
    if y + h >= cg.height { break }
    y += STEP
  }
  let obj: [String: Any] = ["file": path, "width": cg.width, "height": cg.height, "lines": lines]
  let data = try! JSONSerialization.data(withJSONObject: obj)
  print(String(data: data, encoding: .utf8)!)
}
