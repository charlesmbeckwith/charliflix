// swift-tools-version: 5.9
import Foundation
import PackageDescription

// Keep the platform-independent API contract tests separate from the tvOS UI.
// Newly added app files are excluded without requiring a second source list.
let directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let excluded = ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [])
    .filter { $0 != "CharliflixCore.swift" && $0 != "Package.swift" }
    .sorted()

let package = Package(
    name: "CharliflixCore",
    platforms: [.macOS(.v13), .tvOS(.v17)],
    products: [.library(name: "CharliflixCore", targets: ["CharliflixCore"])],
    targets: [
        .target(name: "CharliflixCore", path: ".", exclude: excluded, sources: ["CharliflixCore.swift"]),
        .testTarget(name: "CharliflixCoreTests", dependencies: ["CharliflixCore"], path: "Tests")
    ],
    swiftLanguageVersions: [.v5]
)
