import Cocoa
import Vision

@main enum Offline {
    static func main() throws {
        let expected = "任务完成 742"
        // Off-screen synthetic text. No window, camera, microphone, or screen capture.
        let w = 720, h = 160
        let cg = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 4*w, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        cg.setFillColor(CGColor(gray: 1, alpha: 1))
        cg.fill(CGRect(x: 0,y: 0,width:w,height:h))
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 64), .foregroundColor: NSColor.black]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: expected,attributes:attrs))
        cg.textPosition = CGPoint(x:64,y:54)
        CTLineDraw(line,cg)
        let input = cg.makeImage()!
        let original = VNRecognizeTextRequest()
        original.recognitionLevel = .fast
        original.recognitionLanguages = ["en-US"]
        original.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: input, options: [:]).perform([original])
        let old = (original.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        let new = try recognize(input)
        print("Fixture:", expected, "Original:", old, "Bilingual:", new)
        guard new.joined().filter({ !$0.isWhitespace }) == expected.filter({ !$0.isWhitespace }) else { exit(2) }
    }
}
