import ExpoModulesCore

public final class PersonaDeviceModule: Module {
    public func definition() -> ModuleDefinition {
        Name("PersonaDevice")
        AsyncFunction("configureHost") { (identity: [String: Any]) async throws in
            guard let owner = identity["ownerId"] as? String, let device = identity["deviceId"] as? String,
                  let health = identity["healthOptIn"] as? Bool, let scheme = identity["callbackScheme"] as? String else {
                throw NativeFailure("invalid_request", "Invalid native host configuration")
            }
            try await DeviceInstance.adapter.configureHost(ownerId: owner, deviceId: device, healthOptIn: health, callbackScheme: scheme)
        }
        AsyncFunction("resetHost") { () async throws in try await DeviceInstance.adapter.resetHost() }
        AsyncFunction("receiveURL") { (raw: String) async -> Bool in
            guard let url = URL(string: raw) else { return false }
            return await DeviceInstance.adapter.receiveURL(url)
        }
        AsyncFunction("capabilities") { () async -> [String] in
            await MainActor.run { DeviceInstance.adapter.capabilities }
        }
        Function("cancelExecution") { (id: String, expiresAt: Double) in
            ExecutionLeases.registry.cancel(id, expiresAt: expiresAt)
        }
        AsyncFunction("execute") { (call: [String: Any], lease: [String: Any]) async -> [String: Any] in
            guard let tool = call["tool"] as? String, let args = call["args"] as? [String: Any],
                  let id = lease["executionId"] as? String, !id.isEmpty,
                  let expiresAt = lease["expiresAt"] as? Double, expiresAt.isFinite else {
                return ["status": "failed", "error": ["code": "invalid_request", "message": "Invalid native call"]]
            }
            return await DeviceInstance.adapter.execute(tool: tool, args: args,
                context: ExecutionLeases.registry.context(id, expiresAt: expiresAt))
        }
    }
}
@MainActor private enum DeviceInstance { static let adapter = AppleDeviceAdapter() }
private enum ExecutionLeases { static let registry = ExecutionRegistry() }
