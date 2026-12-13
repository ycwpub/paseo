#if os(iOS)
import ReplayKit
import UIKit
import CoreMedia
import PersonaDeviceCore

@MainActor public final class IOSScreen {
    private let authority: ScreenAuthority
    public init(authority: ScreenAuthority) { self.authority = authority }
    /// ReplayKit displays the OS consent flow. It captures this app, not arbitrary other apps.
    public func startAppCapture(deliver: @escaping (CMSampleBuffer, RPSampleBufferType) -> Void) async throws {
        try authority.require("screen.capture")
        let recorder = RPScreenRecorder.shared()
        guard recorder.isAvailable, !recorder.isRecording else { throw NativeFailure("unavailable", "ReplayKit unavailable or already recording") }
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            recorder.startCapture(handler: { sample, type, error in
                Task { @MainActor in
                    do {
                        try self.authority.require("screen.capture")
                        guard error == nil else { return }
                        deliver(sample, type)
                    } catch { recorder.stopCapture(completionHandler: nil) }
                }
            }, completionHandler: { error in if let error { cont.resume(throwing: error) } else { cont.resume() } })
        }
    }
    public func stopAppCapture() async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            RPScreenRecorder.shared().stopCapture { error in if let error { cont.resume(throwing: error) } else { cont.resume() } }
        }
    }
    public func insertText(_ text: String, into responder: UIResponder) throws {
        try authority.require("screen.input")
        guard UIApplication.shared.applicationState == .active, responder.isFirstResponder,
              let input = responder as? UIKeyInput,
              (responder as? UITextField)?.isSecureTextEntry != true,
              (responder as? UITextView)?.isSecureTextEntry != true else { throw NativeFailure("permission_denied", "Input requires this app's focused non-secure responder") }
        input.insertText(text)
    }
    public func injectGlobalTouch() throws {
        throw NativeFailure("unsupported", "iOS has no public cross-app touch or keyboard injection API; Switch Control is user-operated")
    }
}
#endif
