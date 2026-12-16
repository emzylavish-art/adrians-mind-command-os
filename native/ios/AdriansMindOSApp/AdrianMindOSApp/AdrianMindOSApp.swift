import SwiftUI

@main
struct AdrianMindOSApp: App {
    var body: some Scene {
        WindowGroup {
            ProviderBrainWebView()
                .ignoresSafeArea()
        }
    }
}
