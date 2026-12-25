// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "abfMobileWire", platforms: [.macOS(.v14), .iOS(.v15)], targets: [
    .target(name: "MobileWire", path: "abfMobile", exclude: ["App.swift", "Client.swift", "Scanner.swift", "Keychain.swift", "Assets.xcassets", "Demo.swift"], sources: ["Protocol.swift"]),
    .testTarget(name: "MobileWireTests", dependencies: ["MobileWire"], path: "Tests")
])
