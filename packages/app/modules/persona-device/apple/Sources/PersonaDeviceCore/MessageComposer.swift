#if os(iOS)
import UIKit
import MessageUI
import Foundation

@MainActor final class MessageComposer: NSObject, MFMessageComposeViewControllerDelegate {
    static let shared = MessageComposer()
    private var pending: CheckedContinuation<[String: Any], Error>?
    func compose(to: String, body: String, context: ExecutionContext) async throws -> [String: Any] {
        guard pending == nil, MFMessageComposeViewController.canSendText() else { throw NativeFailure("unavailable", "Message composer unavailable") }
        guard UIApplication.shared.applicationState == .active,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive }),
              let root = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController else { throw NativeFailure("unavailable", "Message composer requires foreground scene") }
        var presenter = root
        while let presented = presenter.presentedViewController { presenter = presented }
        try context.check()
        return try await withCheckedThrowingContinuation { cont in
            pending = cont
            let composer = MFMessageComposeViewController(); composer.recipients = [to]; composer.body = body; composer.messageComposeDelegate = self
            presenter.present(composer, animated: true)
        }
    }
    func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
        controller.dismiss(animated: true)
        let cont = pending; pending = nil
        if result == .failed { cont?.resume(throwing: NativeFailure("native_error", "Message composer failed")) }
        else { cont?.resume(returning: ["composerResult": result == .sent ? "sent" : "cancelled", "deliveryConfirmed": false]) }
    }
}
#endif
