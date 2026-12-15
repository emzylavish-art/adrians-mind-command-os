package com.adriansmindos.app

import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.fragment.app.FragmentActivity
import com.adriansmindos.providerbrain.ProviderVaultJavascriptBridge
import com.adriansmindos.providerbrain.ProviderVaultStore
import java.io.File

class MainActivity : FragmentActivity() {
    private lateinit var webView: WebView
    private var vaultBridge: ProviderVaultJavascriptBridge? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = false
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                return request.url.scheme != "https"
            }
        }

        val vaultDirectory = File(filesDir, "provider-vault")
        val vaultStore = ProviderVaultStore(this, vaultDirectory)
        vaultBridge = ProviderVaultJavascriptBridge.install(
            webView = webView,
            store = vaultStore,
            allowedHost = "adrians-mind.vercel.app"
        )

        setContentView(webView)
        if (savedInstanceState == null) {
            webView.loadUrl("https://adrians-mind.vercel.app")
        } else {
            webView.restoreState(savedInstanceState)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        webView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        vaultBridge?.close()
        vaultBridge = null
        webView.destroy()
        super.onDestroy()
    }
}
