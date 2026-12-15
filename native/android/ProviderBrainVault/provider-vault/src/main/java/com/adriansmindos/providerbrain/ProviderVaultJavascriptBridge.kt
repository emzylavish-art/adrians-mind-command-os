package com.adriansmindos.providerbrain

import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Async JavaScript bridge. Only the configured HTTPS origin can call it.
 * The Keystore key remains inside Android Keystore and never enters JavaScript.
 */
class ProviderVaultJavascriptBridge(
    activity: FragmentActivity,
    private val webView: WebView,
    private val store: ProviderVaultStore,
    private val allowedHost: String
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    @JavascriptInterface
    fun write(providerId: String, plaintextBase64: String, callbackId: String) {
        dispatch(callbackId) {
            require(plaintextBase64.length <= 14_000_000) { "Provider vault payload exceeds size limit" }
            val bytes = android.util.Base64.decode(plaintextBase64, android.util.Base64.NO_WRAP)
            store.write(providerId, bytes)
            JSONObject().put("ok", true)
        }
    }

    @JavascriptInterface
    fun read(providerId: String, callbackId: String) {
        dispatch(callbackId) {
            val bytes = store.read(providerId)
            JSONObject().put("ok", true).put("plaintextBase64", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
        }
    }

    @JavascriptInterface
    fun remove(providerId: String, callbackId: String) {
        dispatch(callbackId) {
            store.remove(providerId)
            JSONObject().put("ok", true)
        }
    }

    private fun dispatch(callbackId: String, operation: suspend () -> JSONObject) {
        if (!callbackId.matches(Regex("^[A-Za-z0-9_-]{1,64}$"))) return
        scope.launch {
            if (!isTrustedOrigin()) return@launch
            val response = try {
                JSONObject().put("callbackId", callbackId).put("result", operation()).put("error", JSONObject.NULL)
            } catch (error: Throwable) {
                JSONObject().put("callbackId", callbackId).put("result", JSONObject.NULL)
                    .put("error", error.message ?: "Native provider vault operation failed")
            }
            val encoded = JSONObject.quote(response.toString())
            webView.evaluateJavascript("window.__mindOSNativeVaultComplete && window.__mindOSNativeVaultComplete($encoded);", null)
        }
    }

    private fun isTrustedOrigin(): Boolean {
        val uri = Uri.parse(webView.url ?: return false)
        return uri.scheme == "https" && uri.host == allowedHost
    }

    fun close() { scope.coroutineContext[kotlinx.coroutines.Job]?.cancel() }

    companion object {
        fun install(activity: FragmentActivity, webView: WebView, store: ProviderVaultStore, allowedHost: String) {
            require(allowedHost.isNotBlank() && !allowedHost.contains("/")) { "A hostname is required" }
            webView.addJavascriptInterface(ProviderVaultJavascriptBridge(activity, webView, store, allowedHost), "MindOSProviderVault")
        }
    }
}
