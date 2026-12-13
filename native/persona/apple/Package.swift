// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "PaseoPersonaNative", platforms: [.macOS(.v14), .iOS(.v17), .watchOS(.v10), .visionOS(.v1)],
    products: [
        .library(name: "PersonaScreen", targets: ["PersonaScreen"]),
        .library(name: "PersonaSurfaces", targets: ["PersonaSurfaces"]),
        .executable(name: "persona-screen-check", targets: ["PersonaScreenCheck"]),
        .executable(name: "persona-session-check", targets: ["PersonaSessionCheck"]),
        .executable(name: "persona-desktop", targets: ["PersonaDesktop"]),
        .executable(name: "persona-transport-check", targets: ["PersonaTransportCheck"]),
    ],
    dependencies: [.package(path: "../../../packages/app/modules/persona-device")],
    targets: [
        .target(name: "PersonaScreen", dependencies: [.product(name: "PersonaDeviceCore", package: "persona-device")]),
        .target(name: "PersonaSurfaces"),
        .executableTarget(name: "PersonaDesktop", dependencies: ["PersonaSurfaces", "PersonaScreen"], path: "Targets/Mac"),
        .executableTarget(name: "PersonaSessionCheck", dependencies: ["PersonaSurfaces"], path: "SessionCheck"),
        .executableTarget(name: "PersonaScreenCheck", dependencies: ["PersonaScreen", "PersonaSurfaces", .product(name: "PersonaDeviceCore", package: "persona-device")], path: "Check"),
        .testTarget(name: "PersonaScreenTests", dependencies: ["PersonaScreen"]),
        .executableTarget(name: "PersonaTransportCheck", dependencies: ["PersonaSurfaces"], path: "Tests/PersonaTransportTests")
    ]
)
