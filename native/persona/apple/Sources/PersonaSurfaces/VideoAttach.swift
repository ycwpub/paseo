import Foundation
import Combine
import AVFoundation
import AVKit
#if canImport(SwiftUI)
import SwiftUI
#endif
#if canImport(PhotosUI)
import PhotosUI
#endif

/// A video carried with a message (`<persona-file kind="video" path="…"/>`), parsed
/// from the original text contract. The path is the conversation machine's; local
/// playback needs a local copy, which the parent supplies.
public struct AttachedVideo: Codable, Hashable, Sendable {
    public var path: String
    public var name: String
    public var size: Int64
    public var duration: Double?
    public init(path: String, name: String, size: Int64, duration: Double?) {
        self.path = path; self.name = name; self.size = size; self.duration = duration
    }
    public var xml: String {
        let d = duration.map { String(format: " duration=\"%.1f\"", $0) } ?? ""
        return "<persona-file kind=\"video\" path=\"\(path)\" name=\"\(name)\" size=\"\(size)\"\(d)/>"
    }
    /// The video tags in a message; a tag without a path is dropped.
    public static func parse(_ text: String) -> [AttachedVideo] {
        guard text.contains("<persona-file") else { return [] }
        var out: [AttachedVideo] = []
        let pattern = #"<persona-file\b([^>]*?)/?>"#
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [] }
        let ns = text as NSString
        for match in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let attrs = ns.substring(with: match.range(at: 1))
            var table: [String: String] = [:]
            let attrRe = try? NSRegularExpression(pattern: #"(\w+)="([^"]*)""#)
            attrRe?.enumerateMatches(in: attrs, range: NSRange(location: 0, length: (attrs as NSString).length)) { m, _, _ in
                guard let m else { return }
                table[(attrs as NSString).substring(with: m.range(at: 1))] = (attrs as NSString).substring(with: m.range(at: 2))
            }
            guard let path = table["path"], !path.isEmpty else { continue }
            out.append(AttachedVideo(path: path, name: table["name"] ?? (path as NSString).lastPathComponent,
                                     size: Int64(table["size"] ?? "") ?? 0, duration: Double(table["duration"] ?? "")))
        }
        return out
    }
}

/// Upload-cap-aware H.264 MP4 preparation: as-is up to the cap, else the largest of
/// 1080p / 720p / 540p that fits, with export progress. A video too long for 540p is
/// refused honestly.
nonisolated public enum VideoPrep {
    public static let limit: Int64 = 200 << 20
    public static let presets = [AVAssetExportPreset1920x1080, AVAssetExportPreset1280x720, AVAssetExportPreset960x540]
    public static let headroom = 0.9

    static func size(_ url: URL) -> Int64 { Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
    static func candidates(_ estimates: [(preset: String, bytes: Int64)]) -> [String] {
        estimates.filter { $0.bytes <= 0 || Double($0.bytes) <= Double(limit) * headroom }.map(\.preset)
    }
    static func estimate(_ url: URL, preset: String) async -> Int64? {
        guard let session = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: preset) else { return nil }
        session.outputFileType = .mp4
        return (try? await session.estimatedOutputFileLengthInBytes) ?? 0
    }
    static func export(_ url: URL, preset: String, to out: URL, progress: @escaping @Sendable (Double) -> Void) async throws {
        try Task.checkCancellation()
        guard let session = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: preset) else {
            throw SurfaceFailure("native_error", "This video can't be compressed")
        }
        session.shouldOptimizeForNetworkUse = true
        session.outputURL = out
        session.outputFileType = .mp4
        nonisolated(unsafe) let exporter = session
        let watch = Task {
            while !Task.isCancelled {
                progress(Double(exporter.progress))
                do { try await Task.sleep(nanoseconds: 250_000_000) } catch { break }
            }
        }
        do {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
                    exporter.exportAsynchronously {
                        switch exporter.status {
                        case .completed: done.resume()
                        case .cancelled: done.resume(throwing: CancellationError())
                        default: done.resume(throwing: exporter.error ?? SurfaceFailure("native_error", "This video can't be compressed"))
                        }
                    }
                }
            } onCancel: { exporter.cancelExport() }
        } catch {
            watch.cancel(); await watch.value; throw error
        }
        watch.cancel(); await watch.value
        progress(1)
    }
    /// A file of the video that fits `limit`: `url` itself, else an H.264 MP4 beside it.
    public static func fit(_ url: URL, progress: @escaping @Sendable (Double) -> Void) async throws -> URL {
        guard size(url) > limit else { return url }
        var estimates: [(preset: String, bytes: Int64)] = []
        for preset in presets {
            guard let bytes = await estimate(url, preset: preset) else { continue }
            estimates.append((preset, bytes))
        }
        let dir = url.deletingLastPathComponent().appendingPathComponent("compressed")
        let out = dir.appendingPathComponent((url.lastPathComponent as NSString).deletingPathExtension + ".mp4")
        for preset in candidates(estimates) {
            try Task.checkCancellation()
            try? FileManager.default.removeItem(at: dir)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try await export(url, preset: preset, to: out, progress: progress)
            if size(out) <= limit { return out }
        }
        try? FileManager.default.removeItem(at: dir)
        throw SurfaceFailure("invalid_request", "Video is still over the cap at 540p; trim it first")
    }
}

/// One video being prepared: picked from Photos, copied locally, optionally compressed.
@MainActor public final class VideoAttachment: ObservableObject, Identifiable {
    public enum Step: Equatable { case reading, compressing(Double), ready }
    public let id = UUID()
    public var name: String
    @Published public private(set) var step: Step = .reading
    @Published public private(set) var size: Int64 = 0
    public private(set) var url: URL?
    public init(name: String) { self.name = name }
    public func prepare(from picked: URL) async {
        do {
            name = picked.lastPathComponent
            size = VideoPrep.size(picked)
            let fitted = try await VideoPrep.fit(picked) { [weak self] progress in
                Task { @MainActor in
                    if let self, self.step != .ready { self.step = .compressing(progress) }
                }
            }
            url = fitted
            name = fitted.lastPathComponent
            size = VideoPrep.size(fitted)
            step = .ready
        } catch {
            step = .compressing(1)
        }
    }
}

/// The video cards above the composer: Photos selection, cap-aware preparation and
/// playback of the local copy. Screen H264 frames are never presented as attachments.
@MainActor public final class VideoAttachStore: ObservableObject {
    @Published public private(set) var items: [VideoAttachment] = []
    public init() {}
    public func add(picked url: URL) {
        let item = VideoAttachment(name: url.lastPathComponent)
        items.append(item)
        Task { [weak self, weak item] in
            await item?.prepare(from: url)
            self?.items = self?.items ?? []
        }
    }
    public func remove(_ item: VideoAttachment) { items.removeAll { $0.id == item.id } }
}

#if canImport(SwiftUI) && canImport(PhotosUI)
/// A video card that plays a local file. A remote machine path without a local copy
/// is stated, never pretended to play.
public struct VideoCardView: View {
    public let video: AttachedVideo
    public let localURL: URL?
    public init(video: AttachedVideo, localURL: URL?) { self.video = video; self.localURL = localURL }
    public var body: some View {
        Group {
            if let localURL {
                VideoPlayer(player: AVPlayer(url: localURL))
                    .frame(height: 160)
                    .cornerRadius(12)
            } else {
                Text("视频 \(video.name)（无本地副本，无法播放）").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

/// Photos picker plus preparation progress. Upload is the parent's existing file
/// capability; this view only selects and prepares a local playable copy.
public struct VideoAttachView: View {
    @ObservedObject private var store = VideoAttachStore()
    @State private var picks: [PhotosPickerItem] = []
    public init() {}
    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            PhotosPicker(selection: $picks, maxSelectionCount: 4, matching: .videos) {
                Text("选择视频")
            }
            .onChange(of: picks) { _, items in
                for item in items {
                    Task {
                        if let data = try? await item.loadTransferable(type: Data.self) {
                            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("video-attach-" + UUID().uuidString)
                            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                            let dest = dir.appendingPathComponent(item.supportedContentTypes.first?.preferredFilenameExtension.map { "video." + $0 } ?? "video.mov")
                            try? data.write(to: dest)
                            store.add(picked: dest)
                        }
                    }
                }
                picks = []
            }
            ForEach(store.items) { item in
                HStack {
                    switch item.step {
                    case .reading: Text("读取 \(item.name)")
                    case .compressing(let p): ProgressView(value: p); Text("压缩 \(Int(p * 100))%")
                    case .ready:
                        if let url = item.url {
                            VideoPlayer(player: AVPlayer(url: url)).frame(height: 120).cornerRadius(8)
                        }
                    }
                    Button("移除") { store.remove(item) }
                }
            }
        }
        .padding()
    }
}
#endif
