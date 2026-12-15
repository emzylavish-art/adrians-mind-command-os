// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ProviderBrainVault",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "ProviderBrainVault", targets: ["ProviderBrainVault"])],
    targets: [
        .target(name: "ProviderBrainVault"),
        .testTarget(name: "ProviderBrainVaultTests", dependencies: ["ProviderBrainVault"])
    ]
)
