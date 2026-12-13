import Foundation
import Vision
import CoreImage
import UIKit

/// One read of a frame on the phone.
struct Plate_Read: Equatable {
    let plateKey: String
    let confidence: Double
    let ms: Int
}

/// On-device plate reading with Apple's Vision text recogniser (the Android app uses its own TFLite model).
/// The text is matched against the Kuwaiti plate rule (code 1-99, number up to 5 digits; Arabic-Indic digits accepted).
/// Frames are never saved. Below `confident` the photo goes to the server reader instead.
enum Plate_Reader {
    static let confident = 0.85
    static let version = "ios-vision-1"

    static func read(_ image: CGImage, orientation: CGImagePropertyOrientation = .up) -> Plate_Read? {
        let started = Date()
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["en-US", "ar-SA"]
        request.minimumTextHeight = 0.04
        let handler = VNImageRequestHandler(cgImage: image, orientation: orientation, options: [:])
        do { try handler.perform([request]) } catch { return nil }
        let observations = request.results ?? []
        let ms = Int(Date().timeIntervalSince(started) * 1000)

        // 1) a single line that is a whole plate ("12 34567", "12-34567")
        var best: Plate_Read?
        for obs in observations {
            for candidate in obs.topCandidates(3) {
                if let p = Plate_Key.parse(candidate.string, ordered: true), let key = Plate_Key.of(code: p.code, number: p.number) {
                    let conf = Double(candidate.confidence)
                    if best == nil || conf > best!.confidence { best = Plate_Read(plateKey: key, confidence: conf, ms: ms) }
                }
            }
        }
        if let best { return best }

        // 2) Kuwaiti plates print the code and the number apart: a short digit group left of a longer one on the same row
        let groups: [(text: String, box: CGRect, conf: Double)] = observations.compactMap { obs in
            guard let top = obs.topCandidates(1).first else { return nil }
            let digits = Plate_Key.toWesternDigits(top.string).filter(\.isNumber)
            return digits.isEmpty ? nil : (digits, obs.boundingBox, Double(top.confidence))
        }
        for number in groups where (3...5).contains(number.text.count) {
            let codes = groups.filter { g in
                (1...2).contains(g.text.count) && abs(g.box.midY - number.box.midY) < max(g.box.height, number.box.height)
            }
            if let code = codes.min(by: { abs($0.box.midX - number.box.midX) < abs($1.box.midX - number.box.midX) }),
               let key = Plate_Key.of(code: code.text, number: number.text) {
                return Plate_Read(plateKey: key, confidence: min(code.conf, number.conf), ms: ms)
            }
        }
        return Plate_Read(plateKey: "", confidence: 0, ms: ms)
    }

    static func read(_ image: UIImage) -> Plate_Read? {
        guard let cg = image.cgImage else { return nil }
        return read(cg, orientation: CGImagePropertyOrientation(image.imageOrientation))
    }
}

extension CGImagePropertyOrientation {
    init(_ o: UIImage.Orientation) {
        switch o {
        case .up: self = .up
        case .down: self = .down
        case .left: self = .left
        case .right: self = .right
        case .upMirrored: self = .upMirrored
        case .downMirrored: self = .downMirrored
        case .leftMirrored: self = .leftMirrored
        case .rightMirrored: self = .rightMirrored
        @unknown default: self = .up
        }
    }
}
