// Prints the words in a picture, one line of text per line, with the Mac's own text recognition (task P30.SS1.SH1.T63): a
// window proof can then tell a page that is still loading from one that shows its numbers.
//   swiftc -O dev/read-picture.swift -o <program> && <program> <picture.png>
import AppKit
import Vision

guard CommandLine.arguments.count > 1,
  let image = NSImage(contentsOfFile: CommandLine.arguments[1]),
  let picture = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
else {
  FileHandle.standardError.write("no picture\n".data(using: .utf8)!)
  exit(1)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-US"]
// Twice the size: the small words of a window are misread otherwise.
let (w, h) = (picture.width * 2, picture.height * 2)
let canvas = CGContext(
  data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
canvas.interpolationQuality = .high
canvas.draw(picture, in: CGRect(x: 0, y: 0, width: w, height: h))
try VNImageRequestHandler(cgImage: canvas.makeImage()!).perform([request])
for line in request.results ?? [] {
  if let words = line.topCandidates(1).first { print(words.string) }
}
