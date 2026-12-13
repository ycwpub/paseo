#if canImport(CarPlay) && os(iOS)
import CarPlay
import UIKit

@MainActor public final class CarPlayScene: UIResponder, CPTemplateApplicationSceneDelegate {
    private var controller: CPInterfaceController?
    private var voiceKey: SessionKey?
    public func templateApplicationScene(_ templateApplicationScene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController) {
        controller = interfaceController
        Task { await refresh() }
    }
    public func templateApplicationScene(_ templateApplicationScene: CPTemplateApplicationScene, didDisconnectInterfaceController interfaceController: CPInterfaceController) {
        controller = nil
        if let key = voiceKey { Task { try? await SurfaceSession.native().voice(key: key, start: false, origin: "carplay") } }
        voiceKey = nil
    }
    public func sceneDidBecomeActive(_ scene: UIScene) { Task { await refresh() } }
    private func refresh() async {
        var items: [CPListItem] = []
        do {
            try await StandaloneRuntime.shared.prepare()
            for row in try await SurfaceSession.native().list() {
                let item = CPListItem(text: row.title, detailText: row.summary)
                item.handler = { [weak self] _, done in
                    Task { @MainActor in
                        defer { done() }
                        do { try SurfaceSession.native().restore(row.key); try await self?.show(row.key) }
                        catch { self?.showError(error) }
                    }
                }; items.append(item)
            }
        } catch { items = [CPListItem(text: "Paseo unavailable", detailText: error.localizedDescription)] }
        let template = CPListTemplate(title: "Paseo", sections: [CPListSection(items: items)])
        controller?.setRootTemplate(template, animated: false, completion: nil)
    }
    private func show(_ key: SessionKey) async throws {
        let row = try await SurfaceSession.native().load(key)
        let voice = CPListItem(text: "Start voice session", detailText: row.summary)
        voice.handler = { [weak self] _, done in
            Task { @MainActor in
                defer { done() }
                do { try await SurfaceSession.native().voice(key: key, start: true, origin: "carplay"); self?.voiceKey = key }
                catch { self?.showError(error) }
            }
        }
        let end = CPListItem(text: "End voice session", detailText: nil)
        end.handler = { [weak self] _, done in
            Task { @MainActor in
                defer { done() }
                do { try await SurfaceSession.native().voice(key: key, start: false, origin: "carplay"); self?.voiceKey = nil }
                catch { self?.showError(error) }
            }
        }
        let seen = CPListItem(text: "Mark seen", detailText: nil)
        seen.handler = { [weak self] _, done in
            Task { @MainActor in
                defer { done() }
                do { let client = try SurfaceSession.native(); try client.enqueue(key: key, kind: .seen, text: String(row.revision)); try await client.flush() }
                catch { self?.showError(error) }
            }
        }
        controller?.pushTemplate(CPListTemplate(title: row.title, sections: [CPListSection(items: [voice, end, seen])]), animated: true, completion: nil)
    }
    private func showError(_ error: Error) {
        let alert = CPAlertTemplate(titleVariants: [error.localizedDescription], actions: [CPAlertAction(title: "OK", style: .default) { [weak self] _ in self?.controller?.dismissTemplate(animated: true, completion: nil) }])
        controller?.presentTemplate(alert, animated: true, completion: nil)
    }
}
#endif
