import AVFoundation
import UIKit
import SwiftUI

/// A small AVFoundation camera: live preview, about 3 analysed frames a second (latest only), still shots, torch.
/// Used by the plate scanner (back camera) and by the face check-in / enrolment (front camera).
final class Camera_Session: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "warshtek.camera")
    private let output = AVCaptureVideoDataOutput()
    private let context = CIContext()
    private var device: AVCaptureDevice?
    private var lastFrame = Date.distantPast
    private var latest: UIImage?
    private let lock = NSLock()
    private let position: AVCaptureDevice.Position
    /// Called on the camera queue with an upright frame (throttled to `frameInterval`).
    var onFrame: ((UIImage) -> Void)?
    var frameInterval: TimeInterval = 0.3

    init(position: AVCaptureDevice.Position) {
        self.position = position
        super.init()
    }

    static func requestAccess() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    /// Configures and starts the session. Returns false when no camera can be opened.
    func start() async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async {
                if self.session.isRunning { continuation.resume(returning: true); return }
                if self.session.inputs.isEmpty {
                    self.session.beginConfiguration()
                    self.session.sessionPreset = .high
                    guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: self.position),
                          let input = try? AVCaptureDeviceInput(device: device), self.session.canAddInput(input) else {
                        self.session.commitConfiguration()
                        continuation.resume(returning: false)
                        return
                    }
                    self.device = device
                    self.session.addInput(input)
                    self.output.alwaysDiscardsLateVideoFrames = true
                    self.output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
                    self.output.setSampleBufferDelegate(self, queue: self.queue)
                    if self.session.canAddOutput(self.output) { self.session.addOutput(self.output) }
                    if let connection = self.output.connection(with: .video) {
                        if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }    // portrait, upright
                        if self.position == .front && connection.isVideoMirroringSupported { connection.isVideoMirrored = true }
                    }
                    self.session.commitConfiguration()
                }
                self.session.startRunning()
                continuation.resume(returning: self.session.isRunning)
            }
        }
    }

    func stop() {
        queue.async { if self.session.isRunning { self.session.stopRunning() } }
    }

    func setTorch(_ on: Bool) {
        queue.async {
            guard let d = self.device, d.hasTorch, (try? d.lockForConfiguration()) != nil else { return }
            d.torchMode = on ? .on : .off
            d.unlockForConfiguration()
        }
    }

    /// The most recent upright frame (for "Read now" and the face shots).
    func snapshot() -> UIImage? { lock.lock(); defer { lock.unlock() }; return latest }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let image = CIImage(cvPixelBuffer: buffer)
        guard let cg = context.createCGImage(image, from: image.extent) else { return }
        let frame = UIImage(cgImage: cg)
        lock.lock(); latest = frame; lock.unlock()
        let now = Date()
        if now.timeIntervalSince(lastFrame) >= frameInterval {
            lastFrame = now
            onFrame?(frame)
        }
    }
}

/// The live preview layer in SwiftUI.
struct Camera_Preview: UIViewRepresentable {
    let session: AVCaptureSession

    final class Preview_View: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    func makeUIView(context: Context) -> Preview_View {
        let view = Preview_View()
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: Preview_View, context: Context) {}
}
