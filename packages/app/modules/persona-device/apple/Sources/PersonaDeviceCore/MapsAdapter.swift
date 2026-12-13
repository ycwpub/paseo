// Public MapKit/Core Location APIs; see Persona MapsTool and BackgroundLocation, LICENSE.persona.
import Foundation
#if canImport(MapKit) && canImport(CoreLocation)
import MapKit
import CoreLocation
#endif
#if canImport(UIKit) && os(iOS)
import UIKit
#elseif canImport(AppKit) && os(macOS)
import AppKit
#endif

struct MapDestination {
    let latitude: Double
    let longitude: Double
    let name: String?
    let mode: String
    static func coordinate(_ args: [String: Any], latitude: String, longitude: String) throws -> (Double, Double) {
        let a = ExtensionArguments(args)
        let lat = try a.number(latitude), lon = try a.number(longitude)
        guard (-90...90).contains(lat), (-180...180).contains(lon) else { throw NativeFailure("invalid_request", "Coordinate outside latitude/longitude bounds") }
        return (lat, lon)
    }
    static func parse(_ args: [String: Any]) throws -> MapDestination {
        let a = ExtensionArguments(args)
        let (lat, lon) = try coordinate(args, latitude: "latitude", longitude: "longitude")
        let mode = try a.optionalText("mode", max: 20) ?? "driving"
        guard ["driving", "walking", "transit"].contains(mode) else { throw NativeFailure("invalid_request", "mode must be driving, walking or transit") }
        return MapDestination(latitude: lat, longitude: lon, name: try a.optionalText("name", max: 500), mode: mode)
    }
    static func origin(_ args: [String: Any]) throws -> (Double, Double)? {
        if args["from_latitude"] == nil && args["from_longitude"] == nil { return nil }
        return try coordinate(args, latitude: "from_latitude", longitude: "from_longitude")
    }
}

@MainActor public final class MapsAdapter {
    public static var tools: [String] {
        #if canImport(MapKit) && canImport(CoreLocation) && (os(macOS) || os(iOS))
        var tools = ["maps.search", "maps.route", "maps.navigate"]
        #if os(iOS)
        tools += ["location.request_always", "location.background.start", "location.background.stop", "location.background.status", "location.current_background"]
        #endif
        return tools
        #else
        return []
        #endif
    }
    #if canImport(MapKit) && canImport(CoreLocation)
    private let location = LocationAdapter()
    #if os(iOS)
    private let background = MapsBackgroundLocation()
    #endif
    #endif
    public init() {}
    public func reset() {
        #if canImport(MapKit) && canImport(CoreLocation) && os(iOS)
        background.stop()
        #endif
    }
    public func execute(_ tool: String, args: [String: Any], context: ExecutionContext, onEffect: (() -> Void)? = nil) async throws -> [String: Any] {
        try context.check()
        guard Self.tools.contains(tool) else { throw unsupported("MapKit operation unavailable on this target") }
        #if canImport(MapKit) && canImport(CoreLocation) && (os(macOS) || os(iOS))
        let a = ExtensionArguments(args)
        #if os(iOS)
        if tool.hasPrefix("location.") {
            try a.keys([])
            switch tool {
            case "location.request_always":
                guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "Always permission requires foreground") }
                try requireUsage("NSLocationWhenInUseUsageDescription"); try requireUsage("NSLocationAlwaysAndWhenInUseUsageDescription")
                try context.check(); background.requestAlways()
                return ["promptRequested": true, "authorization": background.authorization, "permissionGranted": background.authorization == "always"]
            case "location.background.start": try background.start(context); return background.status
            case "location.background.stop": background.stop(); return background.status
            case "location.background.status": return background.status
            case "location.current_background":
                guard CLLocationManager().authorizationStatus == .authorizedAlways else { throw denied("Background fix requires Always location authorization") }
                // Retain an iOS 18 Always service session for the duration of this lease, not indefinitely.
                let session = MapsBackgroundLocation()
                try session.start(context)
                defer { session.stop() }
                let output = try await location.current(Arguments([:], context: context))
                try context.check(); return output.merging(["source": "Core Location", "backgroundDeliveryGuaranteed": false]) { _, new in new }
            default: throw unsupported("Unknown background location operation")
            }
        }
        #endif
        if tool == "maps.search" {
            try a.keys(["query", "latitude", "longitude", "radius_meters", "limit"])
            let query = try a.text("query", max: 1000)
            let radius = try a.integer("radius_meters", default: 1500, range: 100...50_000)
            let limit = try a.integer("limit", default: 8, range: 1...20)
            let center: CLLocation
            let source: String
            if args["latitude"] != nil || args["longitude"] != nil {
                let (lat, lon) = try MapDestination.coordinate(args, latitude: "latitude", longitude: "longitude")
                center = CLLocation(latitude: lat, longitude: lon); source = "given"
            } else {
                let fix = try await location.current(Arguments([:], context: context))
                center = CLLocation(latitude: fix["latitude"] as! Double, longitude: fix["longitude"] as! Double); source = "Core Location"
            }
            try context.check()
            let request = MKLocalSearch.Request(); request.naturalLanguageQuery = query
            request.region = MKCoordinateRegion(center: center.coordinate, latitudinalMeters: Double(radius * 2), longitudinalMeters: Double(radius * 2))
            request.resultTypes = .pointOfInterest
            let search = MKLocalSearch(request: request)
            let response = try await withTaskCancellationHandler(operation: { try await search.start() }, onCancel: { Task { @MainActor in search.cancel() } })
            try context.check()
            let places = response.mapItems.map { item -> (Double, [String: Any]) in
                let (coordinate, address) = Self.place(item)
                let distance = center.distance(from: CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude))
                return (distance, ["name": item.name as Any? ?? NSNull(), "address": address as Any? ?? NSNull(),
                    "latitude": coordinate.latitude, "longitude": coordinate.longitude, "distanceMeters": distance,
                    "category": item.pointOfInterestCategory?.rawValue as Any? ?? NSNull(), "phone": item.phoneNumber as Any? ?? NSNull(), "url": item.url?.absoluteString as Any? ?? NSNull()])
            }.filter { $0.0 <= Double(radius) }.sorted { $0.0 < $1.0 }.prefix(limit).map(\.1)
            return ["places": places, "source": "Apple Maps (MapKit local search)", "centerSource": source,
                    "center": ["latitude": center.coordinate.latitude, "longitude": center.coordinate.longitude], "openingHoursAvailable": false]
        }
        try a.keys(tool == "maps.route" ? ["latitude", "longitude", "name", "mode", "from_latitude", "from_longitude"] : ["latitude", "longitude", "name", "mode"])
        let destination = try MapDestination.parse(args)
        let target = Self.item(destination.latitude, destination.longitude)
        target.name = destination.name
        if tool == "maps.navigate" {
            #if os(iOS)
            guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "Open Maps requires foreground") }
            #elseif os(macOS)
            guard NSApplication.shared.isActive else { throw NativeFailure("unavailable", "Open Maps requires foreground") }
            #endif
            let modes = ["driving": MKLaunchOptionsDirectionsModeDriving, "walking": MKLaunchOptionsDirectionsModeWalking, "transit": MKLaunchOptionsDirectionsModeTransit]
            try context.check()
            onEffect?()
            let opened: Bool
            #if os(macOS)
            if #available(macOS 14.4, *) {
                opened = await target.openInMaps(launchOptions: [MKLaunchOptionsDirectionsModeKey: modes[destination.mode]!])
            } else {
                let openSynchronously: ([String: Any]?) -> Bool = target.openInMaps(launchOptions:)
                opened = openSynchronously([MKLaunchOptionsDirectionsModeKey: modes[destination.mode]!])
            }
            #else
            opened = await target.openInMaps(launchOptions: [MKLaunchOptionsDirectionsModeKey: modes[destination.mode]!], from: nil)
            #endif
            guard opened else { throw NativeFailure("unavailable", "No application accepted Maps navigation") }
            return ["mapsOpened": true, "navigationStarted": false, "completionKnown": false, "source": "Apple Maps handoff"]
        }
        let request = MKDirections.Request(); request.destination = target
        if let (lat, lon) = try MapDestination.origin(args) {
            request.source = Self.item(lat, lon)
        } else {
            let fix = try await location.current(Arguments([:], context: context))
            // MapKit's current-location source avoids pretending WGS84 and Maps coordinates always coincide.
            guard fix["latitude"] != nil else { throw NativeFailure("unavailable", "Current location unavailable") }
            request.source = .forCurrentLocation()
        }
        request.transportType = destination.mode == "walking" ? .walking : destination.mode == "transit" ? .transit : .automobile
        let directions = MKDirections(request: request)
        try context.check()
        if destination.mode == "transit" {
            let eta = try await withTaskCancellationHandler(operation: { try await directions.calculateETA() }, onCancel: { Task { @MainActor in directions.cancel() } })
            try context.check()
            return ["source": "Apple Maps (MapKit ETA)", "distanceMeters": eta.distance, "expectedTravelSeconds": eta.expectedTravelTime, "polyline": NSNull(), "mode": destination.mode]
        }
        let response = try await withTaskCancellationHandler(operation: { try await directions.calculate() }, onCancel: { Task { @MainActor in directions.cancel() } })
        try context.check()
        let routes = response.routes.prefix(3).map { route -> [String: Any] in
            let count = route.polyline.pointCount
            var coordinates = [CLLocationCoordinate2D](repeating: .init(), count: count)
            route.polyline.getCoordinates(&coordinates, range: NSRange(location: 0, length: count))
            let strideSize = max(1, Int(ceil(Double(count) / 200)))
            var points = Swift.stride(from: 0, to: count, by: strideSize).map { ["latitude": coordinates[$0].latitude, "longitude": coordinates[$0].longitude] }
            if let last = coordinates.last, (count - 1) % strideSize != 0 { points.append(["latitude": last.latitude, "longitude": last.longitude]) }
            return ["name": route.name, "distanceMeters": route.distance, "expectedTravelSeconds": route.expectedTravelTime, "polyline": points, "geometrySimplified": strideSize > 1]
        }
        return ["source": "Apple Maps (MapKit directions)", "mode": destination.mode, "routes": routes, "mapsOpened": false]
        #else
        throw unsupported("MapKit unavailable")
        #endif
    }
    #if canImport(MapKit) && canImport(CoreLocation) && (os(macOS) || os(iOS))
    private static func item(_ latitude: Double, _ longitude: Double) -> MKMapItem {
        if #available(macOS 26.0, iOS 26.0, *) { return MKMapItem(location: CLLocation(latitude: latitude, longitude: longitude), address: nil) }
        return MKMapItem(placemark: MKPlacemark(coordinate: .init(latitude: latitude, longitude: longitude)))
    }
    private static func place(_ item: MKMapItem) -> (CLLocationCoordinate2D, String?) {
        if #available(macOS 26.0, iOS 26.0, *) { return (item.location.coordinate, item.address?.fullAddress) }
        return (item.placemark.coordinate, item.placemark.title)
    }
    #endif
}

#if canImport(CoreLocation) && os(iOS)
@MainActor private final class MapsBackgroundLocation: NSObject, @preconcurrency CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var lease: ExecutionContext?
    private var monitor: Task<Void, Never>?
    private var invalidateSession: (() -> Void)?
    override init() { super.init(); manager.delegate = self }
    var authorization: String {
        switch manager.authorizationStatus {
        case .authorizedAlways: return "always"
        case .authorizedWhenInUse: return "when_in_use"
        case .denied, .restricted: return "denied"
        default: return "not_determined"
        }
    }
    var status: [String: Any] {
        ["active": lease != nil, "authorization": authorization, "continuousTracking": false,
         "locationHistoryStored": false, "backgroundDeliveryGuaranteed": false, "source": "Core Location significant changes"]
    }
    func requestAlways() { manager.requestAlwaysAuthorization() }
    func start(_ context: ExecutionContext) throws {
        try context.check()
        guard CLLocationManager.locationServicesEnabled(), manager.authorizationStatus == .authorizedAlways else { throw denied("Background location requires enabled services and Always authorization") }
        guard CLLocationManager.significantLocationChangeMonitoringAvailable() else { throw unsupported("Significant-change location unavailable") }
        stop()
        if #available(iOS 18.0, *) {
            let session = CLServiceSession(authorization: .always)
            invalidateSession = { session.invalidate() }
        }
        lease = context; manager.startMonitoringSignificantLocationChanges()
        monitor = Task { [weak self] in
            while !Task.isCancelled {
                guard (try? context.check()) != nil else { self?.stop(); return }
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
        }
    }
    func stop() {
        monitor?.cancel(); monitor = nil; lease = nil
        manager.stopMonitoringSignificantLocationChanges(); invalidateSession?(); invalidateSession = nil
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus != .authorizedAlways { stop() }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        // Wake signal only. No trail is stored or transmitted.
        if let lease, (try? lease.check()) == nil { stop() }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) { stop() }
}
#endif
