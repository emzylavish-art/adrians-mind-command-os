package com.adriansmindos.providerbrain

import android.net.Uri
import android.webkit.WebView
import androidx.fragment.app.FragmentActivity
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Origin-scoped, main-frame-only WebMessageListener. Unlike addJavascriptInterface,
 * this bridge is not exposed to arbitrary cross-origin frames.
 */
class ProviderVaultJavascriptBridge(
    private val activity: FragmentActivity,
    private val store: ProviderVaultStore,
    private val allowedHost: String
) : WebViewCompat.WebMessageListener {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy
    ) {
        if (!isMainFrame || sourceOrigin.scheme != "https" || sourceOrigin.host != allowedHost) return
        val request = try { JSONObject(message.data ?: return) } catch (_: Exception) { return }
        val callbackId = request.optString("callbackId")
        val operation = request.optString("operation")
        val providerId = request.optString("providerId")
        if (!callbackId.matches(Regex("^[A-Za-z0-9_-]{1,64}$"))) return

        scope.launch {
            val response = try {
                val result = when (operation) {
                    "write" -> {
                        val encoded = request.optString("plaintextBase64")
                        require(encoded.length <= 14_000_000) { "Provider vault payload exceeds size limit" }
                        val bytes = android.util.Base64.decode(encoded, android.util.Base64.NO_WRAP)
                        store.write(providerId, bytes)
                        JSONObject().put("ok", true)
                    }
                    "read" -> {
                        val bytes = store.read(providerId)
                        JSONObject().put("ok", true).put("plaintextBase64", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
                    }
                    "remove" -> {
                        store.remove(providerId)
                        JSONObject().put("ok", true)
                    }
                    else -> throw IllegalArgumentException("Unsupported provider vault operation")
                }
                JSONObject().put("callbackId", callbackId).put("result", result).put("error", JSONObject.NULL)
            } catch (error: Throwable) {
                JSONObject().put("callbackId", callbackId).put("result", JSONObject.NULL)
                    .put("error", error.message ?: "Native provider vault operation failed")
            }
            replyProxy.postMessage(response.toString())
        }
    }

    fun close() { scope.coroutineContext[kotlinx.coroutines.Job]?.cancel() }

    companion object {
        fun install(activity: FragmentActivity, webView: WebView, store: ProviderVaultStore, allowedHost: String) {
            require(allowedHost.isNotBlank() && !allowedHost.contains("/")) { "A hostname is required" }
            WebViewCompat.addWebMessageListener(
                webView,
                "MindOSProviderVault",
                setOf("https://$allowedHost"),
                ProviderVaultJavascriptBridge(activity, store, allowedHost)
            )
        }
    }
}
