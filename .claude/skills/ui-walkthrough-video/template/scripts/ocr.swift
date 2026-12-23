// ocr <image>...  -> JSON: { path: [{ t, x, y, w, h }] }, 0..1 from the top left. Exits 1 if an image cannot be read.
import Foundation
import Vision
import ImageIO
var out: [String: [[String: Any]]] = [:]
for path in CommandLine.arguments.dropFirst() {
  guard let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(s, 0, nil) else {
    FileHandle.standardError.write("cannot read \(path)\n".data(using: .utf8)!); exit(1)
  }
  var rows: [[String: Any]] = []
  for attempt in 0..<3 {
    let r = VNRecognizeTextRequest(); r.recognitionLevel = .accurate; r.usesLanguageCorrection = false; r.minimumTextHeight = 0
    do { try VNImageRequestHandler(cgImage: img).perform([r]) } catch {
      if attempt == 2 { FileHandle.standardError.write("text reading failed on \(path)\n".data(using: .utf8)!); exit(1) }
      continue
    }
    rows = (r.results ?? []).compactMap { o in
      guard let c = o.topCandidates(1).first else { return nil }
      let b = o.boundingBox
      func n(_ v: CGFloat) -> Double { (Double(v) * 10000).rounded() / 10000 }
      return ["t": c.string, "x": n(b.minX), "y": n(1 - b.maxY), "w": n(b.width), "h": n(b.height)]
    }
    if !rows.isEmpty { break }
  }
  out[path] = rows
}
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]))
