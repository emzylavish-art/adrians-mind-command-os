package com.adriansmindos.providerbrain

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.biometric.BiometricPrompt
import androidx.fragment.app.FragmentActivity
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

class ProviderVaultStore(
    private val activity: FragmentActivity,
    private val directory: File,
    private val nowMillis: () -> Long = System::currentTimeMillis
) {
    companion object {
        private const val ANDROID_KEY_STORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val FAILURE_KEY = "providerBrain.biometricFailures"
        private const val LOCK_KEY = "providerBrain.biometricLockedUntil"
        private const val MAX_PAYLOAD_BYTES = 10 * 1024 * 1024

        private fun validProviderId(value: String): Boolean =
            Regex("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$").matches(value)
    }

    private val preferences = activity.getSharedPreferences("provider-brain-vault", 0)

    init { check(directory.exists() || directory.mkdirs()) { "Unable to create provider vault directory" } }

    suspend fun write(providerId: String, plaintextJson: ByteArray) {
        require(validProviderId(providerId)) { "Invalid provider id" }
        require(plaintextJson.size <= MAX_PAYLOAD_BYTES) { "Provider vault exceeds size limit" }
        val target = file(providerId)
        val key = if (target.exists()) getExistingKey(providerId) else getOrCreateKey(providerId)
        authenticate("Unlock Adrian's Mind OS to save the $providerId vault")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad(providerId))
        val encrypted = cipher.doFinal(plaintextJson)
        val document = JSONObject()
            .put("format", "adrian-mindos-provider-vault")
            .put("version", 1)
            .put("providerId", providerId)
            .put("iv", cipher.iv.toBase64())
            .put("ciphertext", encrypted.toBase64())
        val temporary = File(directory, "${target.name}.${SecureRandom().nextLong().toString(16)}.tmp")
        try {
            temporary.writeText(document.toString(), Charsets.UTF_8)
            if (!temporary.renameTo(target)) throw IllegalStateException("Atomic provider vault write failed")
        } finally {
            if (temporary.exists()) temporary.delete()
        }
    }

    suspend fun read(providerId: String): ByteArray {
        require(validProviderId(providerId)) { "Invalid provider id" }
        val target = file(providerId)
        if (!target.isFile) throw IllegalStateException("Provider vault does not exist")
        require(target.length() <= MAX_PAYLOAD_BYTES * 2L) { "Encrypted provider vault exceeds size limit" }
        val document = try { JSONObject(target.readText(Charsets.UTF_8)) } catch (_: Exception) {
            throw IllegalStateException("Provider vault is corrupt; it was not deleted")
        }
        if (document.optString("format") != "adrian-mindos-provider-vault" ||
            document.optInt("version") != 1 || document.optString("providerId") != providerId) {
            throw IllegalStateException("Unsupported or mismatched provider vault header")
        }
        val iv = document.optString("iv").fromBase64()
        val ciphertext = document.optString("ciphertext").fromBase64()
        if (iv.size != 12 || ciphertext.isEmpty()) throw IllegalStateException("Provider vault is corrupt; it was not deleted")
        authenticate("Unlock Adrian's Mind OS to open the $providerId vault")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getExistingKey(providerId), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad(providerId))
        val plaintext = cipher.doFinal(ciphertext)
        require(plaintext.size <= MAX_PAYLOAD_BYTES) { "Provider vault exceeds size limit" }
        return plaintext
    }

    suspend fun remove(providerId: String) {
        require(validProviderId(providerId)) { "Invalid provider id" }
        authenticate("Authenticate to remove the $providerId provider vault")
        file(providerId).takeIf { it.exists() }?.delete()
        val store = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        store.deleteEntry("adrians-mindos.provider.$providerId")
    }

    private suspend fun authenticate(reason: String) {
        val lockedUntil = preferences.getLong(LOCK_KEY, 0L)
        if (nowMillis() < lockedUntil) throw IllegalStateException("Provider vault locked until $lockedUntil")
        val biometricAvailable = androidx.biometric.BiometricManager.from(activity)
            .canAuthenticate(androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
            androidx.biometric.BiometricManager.BIOMETRIC_SUCCESS
        val requireDeviceCredential = lockedUntil > 0L || !biometricAvailable
        val authenticators = if (requireDeviceCredential) {
            androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
        } else {
            androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
        }
        val promptBuilder = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Adrian's Mind OS")
            .setSubtitle(reason)
            .setAllowedAuthenticators(authenticators)
        if (!requireDeviceCredential) promptBuilder.setNegativeButtonText("Cancel")
        val promptInfo = promptBuilder.build()

        return suspendCancellableCoroutine { continuation ->
            val executor = activity.mainExecutor
            lateinit var prompt: BiometricPrompt
            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    preferences.edit().putInt(FAILURE_KEY, 0).remove(LOCK_KEY).apply()
                    if (continuation.isActive) continuation.resume(Unit)
                }

                override fun onAuthenticationFailed() {
                    val failures = preferences.getInt(FAILURE_KEY, 0) + 1
                    preferences.edit().putInt(FAILURE_KEY, failures).apply()
                    if (failures >= 3) {
                        preferences.edit().putLong(LOCK_KEY, nowMillis() + 30 * 60 * 1000L).apply()
                        if (continuation.isActive) continuation.resumeWithException(IllegalStateException("Provider vault locked for thirty minutes"))
                        prompt.cancelAuthentication()
                    }
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (continuation.isActive) continuation.resumeWithException(IllegalStateException(errString.toString()))
                }
            }
            prompt = BiometricPrompt(activity, executor, callback)
            prompt.authenticate(promptInfo)
            continuation.invokeOnCancellation { prompt.cancelAuthentication() }
        }
    }

    private fun getExistingKey(providerId: String): SecretKey {
        val store = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        return store.getKey("adrians-mindos.provider.$providerId", null) as? SecretKey
            ?: throw IllegalStateException("The provider vault key is missing; encrypted data was preserved")
    }

    private fun getOrCreateKey(providerId: String): SecretKey {
        val store = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        val alias = "adrians-mindos.provider.$providerId"
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE)
        val authenticators = KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(5, authenticators)
                .setInvalidatedByBiometricEnrollment(true)
                .build()
        )
        return generator.generateKey()
    }

    private fun file(providerId: String) = File(directory, "$providerId.vault.enc")
    private fun aad(providerId: String) = "adrian-mindos-provider-vault:$providerId:1".toByteArray(Charsets.UTF_8)
}

private fun ByteArray.toBase64() = android.util.Base64.encodeToString(this, android.util.Base64.NO_WRAP)
private fun String.fromBase64() = android.util.Base64.decode(this, android.util.Base64.NO_WRAP)
