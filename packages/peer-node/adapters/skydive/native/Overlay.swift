import Cocoa
import ScreenCaptureKit
import Vision

struct Overlay: Encodable {
    let lines: [String]
}

// Skydive puts its replies in transparent annotation windows on each display.
// Crop the transparent border before OCR so small text retains its resolution.
private func cropWithBounds(_ image: CGImage) -> (image: CGImage, bounds: CGRect)? {
    let w = image.width, h = image.height
    guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
        bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
        let pixels = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
    let frame = CGRect(x: 0, y: 0, width: w, height: h)
    context.draw(image, in: frame)
    var left = w, right = -1, top = h, bottom = -1
    var intensity = 0, opacity = 0
    for y in 0..<h {
        let row = pixels.advanced(by: y * w * 4)
        for x in 0..<w where row[x * 4 + 3] > 32 {
            let pixel = row.advanced(by: x * 4)
            intensity += Int(pixel[0]) + 2 * Int(pixel[1]) + Int(pixel[2])
            opacity += Int(pixel[3])
            left = min(left, x)
            right = max(right, x)
            top = min(top, y)
            bottom = max(bottom, y)
        }
    }
    guard left <= right, top <= bottom else { return nil }
    let box = CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1)
        .insetBy(dx: -16, dy: -16).intersection(frame)
    context.setBlendMode(.destinationOver)
    // Text switches between black and white. Measure premultiplied RGB
    // against alpha so the same crop works with either appearance.
    context.setFillColor(CGColor(gray: intensity < 2 * opacity ? 0.98 : 0.06, alpha: 1))
    context.fill(frame)
    guard let result = context.makeImage()?.cropping(to: box) else { return nil }
    return (result, box)
}

func recognize(_ image: CGImage) throws -> [String] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
}

@MainActor func readOverlays(pid: pid_t) async throws -> [Overlay] {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    var results: [Overlay] = []
    for window in content.windows where window.owningApplication?.processID == pid &&
        window.owningApplication?.bundleIdentifier == "com.openai.sky.dive" &&
        window.windowLayer == 102 && (window.title ?? "").isEmpty {
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let options = SCStreamConfiguration()
        let scale = min(Double(filter.pointPixelScale), 5120 / max(window.frame.width, window.frame.height))
        options.width = max(1, Int(window.frame.width * scale))
        options.height = max(1, Int(window.frame.height * scale))
        options.showsCursor = false
        options.ignoreShadowsSingleWindow = true
        options.shouldBeOpaque = false
        options.backgroundColor = CGColor.clear
        let shot = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: options)
        guard let image = cropWithBounds(shot)?.image else { continue }
        results.append(Overlay(lines: try recognize(image)))
    }
    return results
}
