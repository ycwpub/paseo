// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "PersonaDevice", platforms: [.macOS(.v14), .iOS(.v17), .watchOS(.v10), .visionOS(.v1)],
    products: [.library(name: "PersonaDeviceCore", targets: ["PersonaDeviceCore"]), .executable(name: "persona-device-check", targets: ["PersonaDeviceCheck"])],
    targets: [
        .target(name: "PersonaDeviceCore", path: "apple/Sources/PersonaDeviceCore"),
        .testTarget(name: "PersonaDeviceCoreTests", dependencies: ["PersonaDeviceCore"], path: "apple/Tests"),
        .executableTarget(name: "PersonaDeviceCheck", dependencies: ["PersonaDeviceCore"], path: "apple/Check")
    ]
)
