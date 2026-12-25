import Foundation
import Vision
import AppKit

// `fleetctl window check` (task P30.SS2.SH1.T1): reads the text of each picture named on the command line with the
// Mac's own text reader. One JSON line for each picture: every line of text with its box, in pixels from the top left,
// and how sure the reader is. dev/window-check-read.ts builds and runs it; nothing leaves this computer.
for path in CommandLine.arguments.dropFirst() {
  guard let img = NSImage(contentsOfFile: path),
    let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil)
  else {
    print("{\"file\":\"\(path)\",\"error\":\"not read\"}")
    continue
  }
  let W = Double(cg.width)
  let H = Double(cg.height)
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.usesLanguageCorrection = false
  req.minimumTextHeight = 0.005
  try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
  var lines: [[String: Any]] = []
  for o in req.results ?? [] {
    guard let c = o.topCandidates(1).first else { continue }
    let b = o.boundingBox
    lines.append([
      "text": c.string,
      "x": Int(b.minX * W), "y": Int((1 - b.maxY) * H),
      "w": Int(b.width * W), "h": Int(b.height * H),
      "sure": Double(c.confidence),
    ])
  }
  let obj: [String: Any] = ["file": path, "width": Int(W), "height": Int(H), "lines": lines]
  let data = try! JSONSerialization.data(withJSONObject: obj)
  print(String(data: data, encoding: .utf8)!)
}
