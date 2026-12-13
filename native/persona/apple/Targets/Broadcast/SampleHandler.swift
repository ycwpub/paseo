import ReplayKit
import CoreMedia
import Foundation

/// The parent must initialize these callbacks INSIDE the extension process.
/// No default IPC token, socket or global capture permission is created here.
enum BroadcastSession {
    static var authorized: (() -> Bool)?
    static var sample: ((CMSampleBuffer, RPSampleBufferType) throws -> Void)?
}
final class SampleHandler: RPBroadcastSampleHandler {
    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        guard BroadcastSession.authorized?() == true, BroadcastSession.sample != nil else {
            finishBroadcastWithError(NSError(domain: "PaseoPersona", code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Paseo extension session unavailable; parent registration required"]))
            return
        }
    }
    override func processSampleBuffer(_ buffer: CMSampleBuffer, with type: RPSampleBufferType) {
        guard BroadcastSession.authorized?() == true, let deliver = BroadcastSession.sample else {
            finishBroadcastWithError(NSError(domain: "PaseoPersona", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Paseo screen permission revoked"]))
            return
        }
        do { try deliver(buffer, type) } catch { finishBroadcastWithError(error) }
    }
}
