import SwiftUI
import WebKit
import ProviderBrainVault

struct ProviderBrainWebView: UIViewRepresentable {
    private let appURL = URL(string: "https://adrians-mind.vercel.app")!
    private let allowedHost = "adrians-mind.vercel.app"

    func makeCoordinator() -> Coordinator { Coordinator(allowedHost: allowedHost) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never

        do {
            let store = try ProviderVaultStore()
            ProviderVaultMessageHandler.install(on: webView, store: store, allowedHost: allowedHost)
        } catch {
            webView.loadHTMLString(
                "<main style='font:16px -apple-system;padding:32px'>Adrian's Mind OS could not initialize secure local storage. No insecure fallback was enabled.</main>",
                baseURL: nil
            )
            return webView
        }

        webView.load(URLRequest(url: appURL))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let allowedHost: String

        init(allowedHost: String) { self.allowedHost = allowedHost }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url, url.scheme == "https" else {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            guard navigationAction.targetFrame == nil, let url = navigationAction.request.url, url.scheme == "https" else { return nil }
            webView.load(URLRequest(url: url))
            return nil
        }
    }
}
