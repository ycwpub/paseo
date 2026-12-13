import Photos
import Foundation
import ImageIO
import UniformTypeIdentifiers

@MainActor final class PhotosAdapter {
    static let tools = ["photos.list", "photos.read"]
    private func wireID(_ id: String) -> String {
        Data(id.utf8).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    private func nativeID(_ id: String) throws -> String {
        let base = id.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let data = Data(base64Encoded: base + String(repeating: "=", count: (4 - base.count % 4) % 4)),
              let value = String(data: data, encoding: .utf8), wireID(value) == id else { throw NativeFailure("invalid_request", "Invalid photo identifier") }
        return value
    }
    private func authorize() async throws {
        if PHPhotoLibrary.authorizationStatus(for: .readWrite) == .notDetermined {
            try requireUsage("NSPhotoLibraryUsageDescription")
            _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        }
        let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        guard status == .authorized || status == .limited else { throw denied("Photo library access denied") }
    }
    func execute(_ tool: String, _ a: Arguments) async throws -> Any {
        try await authorize()
        if tool == "photos.list" {
            let options = PHFetchOptions(); options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
            options.predicate = NSPredicate(format: "mediaType = %d", PHAssetMediaType.image.rawValue)
            let assets = PHAsset.fetchAssets(with: options)
            var offset = 0
            if let after = a.values["after"] as? String {
                let id = try nativeID(after)
                guard let cursor = (0..<assets.count).first(where: { assets.object(at: $0).localIdentifier == id }) else { throw NativeFailure("invalid_request", "Photo cursor no longer visible") }
                offset = cursor + 1
            }
            var items: [[String: Any]] = []
            for index in offset..<min(assets.count, offset + a.limit) {
                let asset = assets.object(at: index)
                items.append(["id": wireID(asset.localIdentifier), "width": asset.pixelWidth, "height": asset.pixelHeight,
                              "createdAt": asset.creationDate.map(milliseconds) as Any? ?? NSNull()])
            }
            return ["photos": items, "after": items.last?["id"] as Any? ?? NSNull(), "limited": PHPhotoLibrary.authorizationStatus(for: .readWrite) == .limited]
        }
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [try nativeID(a.string("id"))], options: nil).firstObject else { throw NativeFailure("unavailable", "Photo is absent or outside limited access") }
        let options = PHImageRequestOptions(); options.isNetworkAccessAllowed = false; options.deliveryMode = .highQualityFormat
        let data: Data = try await withCheckedThrowingContinuation { cont in
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, info in
                if let error = info?[PHImageErrorKey] as? Error { cont.resume(throwing: error) }
                else if let data { cont.resume(returning: data) }
                else { cont.resume(throwing: NativeFailure("unavailable", "Photo bytes unavailable locally; download from iCloud first")) }
            }
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw NativeFailure("native_error", "Invalid photo image") }
        let maxPixels = min(16_000_000, max(1, (a.values["maxPixels"] as? NSNumber)?.intValue ?? 1_000_000))
        let ratio = Double(max(1, asset.pixelWidth)) / Double(max(1, asset.pixelHeight))
        let edge = max(1, Int(sqrt(Double(maxPixels) * max(ratio, 1 / ratio))))
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: edge, kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary) else { throw NativeFailure("native_error", "Photo resize failed") }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { throw NativeFailure("native_error", "Image encoder unavailable") }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw NativeFailure("native_error", "Photo encoding failed") }
        return ["id": wireID(asset.localIdentifier), "mimeType": "image/jpeg", "base64": (output as Data).base64EncodedString(), "width": image.width, "height": image.height]
    }
}
