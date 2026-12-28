// What a GIF shows, in a few words, by this Mac's own model. A few of its frames come in, in
// order, each led by its length in four bytes, and `{"printed": …, "seen": …}` goes out. The
// words printed in it are read by the text reader, as the model makes some up. Nothing leaves
// the Mac: only the model on it is asked.

import Foundation
import FoundationModels
import Vision

let asked = """
  You describe reaction GIFs for someone who cannot see them. You are given moments of one GIF, \
  in order. Answer in one or two short plain sentences: what is seen, what moves, and the \
  feeling or reply it is usually sent to express.
  """

let frames_max = 4
let frame_bytes_max = 768 * 1024

// Printed large is said by the GIF; printed small is a sign on a wall, or whose it is.
let tall_share = 0.6
let lines_max = 6

func frames(of input: Data) -> [Data]? {
  var frames: [Data] = []
  var at = input.startIndex

  while at < input.endIndex {
    guard frames.count < frames_max, input.endIndex - at > 4 else { return nil }
    let length = input[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }
    at += 4
    guard length > 0, length <= frame_bytes_max, input.endIndex - at >= length else { return nil }
    frames.append(Data(input[at..<at + length]))
    at += length
  }

  return frames.isEmpty ? nil : frames
}

func printed(in frames: [Data]) async -> String {
  var request = RecognizeTextRequest()
  request.recognitionLevel = .accurate
  var found: [(line: String, height: Double)] = []

  for frame in frames {
    for one in (try? await request.perform(on: frame)) ?? [] {
      guard let best = one.topCandidates(1).first, best.confidence >= 0.5 else { continue }
      let line = best.string.trimmingCharacters(in: .whitespacesAndNewlines)
      // A mark alone is mostly a smudge misread, but for these.
      let said = line.contains { $0.isLetter || $0.isNumber } || ["?", "!"].contains(line)
      if said { found.append((line, one.boundingBox.height)) }
    }
  }

  let tallest = found.map(\.height).max() ?? 0
  var lines: [String] = []

  for one in found where one.height >= tallest * tall_share && !lines.contains(one.line) {
    lines.append(one.line)
  }

  return lines.prefix(lines_max).joined(separator: " ")
}

func seen(in frames: [Data], printed: String) async throws -> String {
  let model = SystemLanguageModel.default
  guard case .available = model.availability else { return "" }
  let folder = FileManager.default.temporaryDirectory
    .appendingPathComponent("yink-gif-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
  defer { try? FileManager.default.removeItem(at: folder) }
  var files: [URL] = []

  for (index, frame) in frames.enumerated() {
    let file = folder.appendingPathComponent("\(index).png")
    try frame.write(to: file)
    files.append(file)
  }

  let session = LanguageModelSession(model: model, instructions: asked)
  let options = GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 100)
  let words = printed.isEmpty ? "No words are printed in it." : "Printed in it: \(printed)"
  let answer = try await session.respond(options: options) {
    "Describe this GIF. \(words)"
    for file in files { Attachment(imageURL: file) }
  }
  return answer.content
}

@main struct Gif {
  static func main() async {
    guard let shown = frames(of: FileHandle.standardInput.readDataToEndOfFile()) else { exit(2) }
    let words = await printed(in: shown)
    // The model may be off, or refuse: the words printed are still worth saying.
    let sight = (try? await seen(in: shown, printed: words)) ?? ""
    guard let said = try? JSONEncoder().encode(["printed": words, "seen": sight]) else { exit(3) }
    FileHandle.standardOutput.write(said)
  }
}
