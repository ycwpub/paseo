import CoreLocation
import Foundation

@MainActor final class LocationAdapter: NSObject, @preconcurrency CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var pending: CheckedContinuation<[String: Any], Error>?
    private var timeout: Task<Void, Never>?
    override init() { super.init(); manager.delegate = self }
    func current(_ a: Arguments) async throws -> [String: Any] {
        guard CLLocationManager.locationServicesEnabled() else { throw denied("Location services disabled") }
        guard pending == nil else { throw NativeFailure("unavailable", "Another location request is active") }
        if manager.authorizationStatus == .notDetermined {
            try requireUsage("NSLocationWhenInUseUsageDescription")
        }
        return try await withCheckedThrowingContinuation { cont in
            pending = cont
            manager.desiredAccuracy = (a.values["accuracy"] as? String) == "high" ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
            timeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                guard !Task.isCancelled else { return }
                self?.finish(.failure(NativeFailure("unavailable", "Location request timed out")))
            }
            if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
            else { requestIfAuthorized() }
        }
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { if pending != nil { requestIfAuthorized() } }
    private func requestIfAuthorized() {
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: manager.requestLocation()
        case .restricted, .denied: finish(.failure(denied("Location access denied")))
        default: break
        }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0 else { return }
        finish(.success(["latitude": location.coordinate.latitude, "longitude": location.coordinate.longitude,
                         "accuracyMeters": location.horizontalAccuracy, "at": milliseconds(location.timestamp)]))
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) { finish(.failure(error)) }
    private func finish(_ result: Result<[String: Any], Error>) {
        let cont = pending; pending = nil; timeout?.cancel(); timeout = nil
        manager.stopUpdatingLocation(); cont?.resume(with: result)
    }
}
