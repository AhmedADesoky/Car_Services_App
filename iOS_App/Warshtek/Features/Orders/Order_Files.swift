import SwiftUI
import PhotosUI
import AVFoundation

/// Photos and voice notes on an order: reserve -> PUT to a signed URL -> confirm.
struct Order_Files: View {
    @Environment(App_State.self) private var app
    let orderId: String
    let editable: Bool
    @State private var vm: Attachments_View_Model?
    @State private var pickerItem: PhotosPickerItem?
    @State private var showCamera = false
    @State private var recorder = Voice_Recorder()

    var body: some View {
        Glass_Card {
            if let vm {
                Text(l("Photos & voice notes · \(vm.items.count)", "صور وملاحظات صوتية · \(vm.items.count)")).font(Car_Font.bodyBold).foregroundStyle(Car_Colors.navy)
                if vm.uploading > 0 {
                    HStack { ProgressView(); Text(l("Uploading \(vm.uploading)…", "جارٍ الرفع \(vm.uploading)…")).font(Car_Font.small) }
                }
                if let e = vm.error { Error_Note(text: e.text) }
                if !vm.items.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(vm.items) { file in tile(vm, file) }
                        }
                    }
                }
                if editable {
                    HStack(spacing: 8) {
                        if Camera_Picker.isAvailable {
                            Ghost_Button(title: l("Camera", "كاميرا"), systemImage: "camera") { showCamera = true }
                        }
                        PhotosPicker(selection: $pickerItem, matching: .images) {
                            Label(l("Photo", "صورة"), systemImage: "photo").font(Car_Font.bodyBold)
                                .frame(maxWidth: .infinity, minHeight: 48).foregroundStyle(Car_Colors.navy)
                                .overlay(RoundedRectangle(cornerRadius: Car_Shape.button, style: .continuous).stroke(Car_Colors.divider, lineWidth: 1.5))
                        }
                        Ghost_Button(title: recorder.recording ? "■ \(Date_Format.clock(recorder.seconds))" : l("Voice", "صوت"),
                                     systemImage: recorder.recording ? "stop.circle" : "mic",
                                     color: recorder.recording ? Car_Colors.orange : Car_Colors.navy) {
                            if recorder.recording {
                                if let clip = recorder.stop() { Task { await vm.addVoice(m4a: clip.data, durationMs: clip.durationMs) } }
                            } else {
                                Task { await recorder.start() }
                            }
                        }
                    }
                }
            } else {
                Loading_View()
            }
        }
        .task {
            if vm == nil { vm = Attachments_View_Model(api: app.api, orderId: orderId) }
            await vm?.refresh()
        }
        .onChange(of: pickerItem) { _, item in
            guard let item else { return }
            Task {
                if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data), let jpeg = Image_Tools.jpeg(image) {
                    await vm?.addPhoto(jpeg: jpeg)
                }
                pickerItem = nil
            }
        }
        .onChange(of: recorder.autoStopped) { _, clip in
            if let clip { Task { await vm?.addVoice(m4a: clip.data, durationMs: clip.durationMs) }; recorder.autoStopped = nil }
        }
        .fullScreenCover(isPresented: $showCamera) {
            Camera_Picker { image in
                showCamera = false
                if let image, let jpeg = Image_Tools.jpeg(image) { Task { await vm?.addPhoto(jpeg: jpeg) } }
            }
            .ignoresSafeArea()
        }
    }

    @ViewBuilder private func tile(_ vm: Attachments_View_Model, _ file: Attachment) -> some View {
        VStack(spacing: 4) {
            ZStack {
                RoundedRectangle(cornerRadius: 14).fill(Car_Colors.blueTint)
                if file.kind == "photo", let s = file.url, let url = URL(string: s) {
                    AsyncImage(url: url) { img in img.resizable().scaledToFill() } placeholder: { ProgressView() }
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                } else if file.kind == "voice" {
                    if let s = file.url, let url = URL(string: s) {
                        Voice_Play_Button(url: url, durationMs: file.durationMs ?? 0)
                    } else {
                        Image(systemName: "waveform").foregroundStyle(Car_Colors.navy)
                    }
                } else {
                    Image(systemName: "doc").foregroundStyle(Car_Colors.navy)
                }
            }
            .frame(width: 84, height: 84)
            if editable {
                Button(role: .destructive) { Task { await vm.remove(file.id) } } label: {
                    Text(l("Delete", "حذف")).font(Car_Font.tiny)
                }
            }
        }
    }
}

/// Records a voice note: AAC in an .m4a (audio/mp4), at most 120 s.
@MainActor
@Observable
final class Voice_Recorder: NSObject, AVAudioRecorderDelegate {
    struct Clip: Equatable { let data: Data; let durationMs: Int }
    static let maxSeconds: TimeInterval = 120

    private(set) var recording = false
    private(set) var seconds = 0
    var autoStopped: Clip?
    private var recorder: AVAudioRecorder?
    private var ticker: Task<Void, Never>?
    private let file = FileManager.default.temporaryDirectory.appendingPathComponent("voice_note.m4a")

    func start() async {
        let granted = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            AVAudioApplication.requestRecordPermission { c.resume(returning: $0) }
        }
        guard granted else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 22050, AVNumberOfChannelsKey: 1,
                                           AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue]
            let r = try AVAudioRecorder(url: file, settings: settings)
            r.delegate = self
            r.record(forDuration: Self.maxSeconds)
            recorder = r
            recording = true
            seconds = 0
            ticker = Task { [weak self] in
                while let self, self.recording, !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    self.seconds += 1
                }
            }
        } catch {
            recording = false
        }
    }

    /// Stops and returns the clip (nil when nothing usable was recorded).
    func stop() -> Clip? {
        guard let r = recorder else { return nil }
        let duration = r.currentTime
        r.stop()
        return finish(duration: duration)
    }

    private func finish(duration: TimeInterval) -> Clip? {
        recording = false
        ticker?.cancel()
        recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        defer { try? FileManager.default.removeItem(at: file) }
        guard let data = try? Data(contentsOf: file), !data.isEmpty else { return nil }
        let ms = Int((duration > 0 ? duration : TimeInterval(seconds)) * 1000)
        return Clip(data: data, durationMs: min(ms, Int(Self.maxSeconds * 1000)))
    }

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        Task { @MainActor in
            // the 120 s limit was reached (a manual stop already cleared `recorder`)
            guard self.recorder != nil else { return }
            self.autoStopped = self.finish(duration: Self.maxSeconds)
        }
    }
}

/// Plays a voice note from its signed URL.
private struct Voice_Play_Button: View {
    let url: URL
    let durationMs: Int
    @State private var player: AVPlayer?

    var body: some View {
        Button {
            if let player, player.timeControlStatus == .playing { player.pause(); return }
            let p = AVPlayer(url: url)
            player = p
            p.play()
        } label: {
            VStack(spacing: 2) {
                Image(systemName: "play.circle.fill").font(.system(size: 28)).foregroundStyle(Car_Colors.teal)
                Text(Date_Format.clock(durationMs / 1000)).font(Car_Font.tiny).foregroundStyle(Car_Colors.navy)
            }
        }
    }
}
