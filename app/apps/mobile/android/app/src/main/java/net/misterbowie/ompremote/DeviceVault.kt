package net.misterbowie.ompremote

import android.os.Build
import android.os.SystemClock
import android.security.keystore.KeyPermanentlyInvalidatedException
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher

@CapacitorPlugin(name = "DeviceVault")
class DeviceVault : Plugin() {
    private val host get() = activity as MainActivity
    private val record by lazy { SealedRecord(context.noBackupFilesDir) }
    private val biometric get() = BiometricManager.from(context)
    private val strong = BiometricManager.Authenticators.BIOMETRIC_STRONG
    private val credential = BiometricManager.Authenticators.DEVICE_CREDENTIAL
    private var prompt: BiometricPrompt? = null
    private var pending: PluginCall? = null
    private var plaintext: ByteArray? = null
    private var prepared: VaultMode? = null
    private var deadline = 0L

    private fun pairingMode(): VaultMode {
        check(host.keyguard.isDeviceSecure)
        return when {
            Build.VERSION.SDK_INT >= 30 -> {
                check(biometric.canAuthenticate(strong or credential) == BiometricManager.BIOMETRIC_SUCCESS)
                VaultMode.STRONG_OR_CREDENTIAL
            }
            biometric.canAuthenticate(strong) == BiometricManager.BIOMETRIC_SUCCESS -> VaultMode.STRONG
            else -> VaultMode.DEVICE_CREDENTIAL_WINDOW
        }
    }

    private fun readMode(data: ByteArray): VaultMode {
        val mode = record.storedMode(data)
        if (!host.keyguard.isDeviceSecure || (mode == VaultMode.DEVICE_CREDENTIAL_WINDOW &&
                biometric.canAuthenticate(strong) == BiometricManager.BIOMETRIC_SUCCESS)) throw UnrecoverableKeyException()
        return mode
    }

    @PluginMethod fun status(call: PluginCall) = activity.runOnUiThread {
        try {
            val secure = host.keyguard.isDeviceSecure
            val strongResult = biometric.canAuthenticate(strong)
            val available = secure && (Build.VERSION.SDK_INT < 30 ||
                biometric.canAuthenticate(strong or credential) == BiometricManager.BIOMETRIC_SUCCESS)
            val mode = if (record.exists()) readMode(record.read()).name else null
            call.resolve(JSObject().put("paired", mode != null).put("mode", mode).put("available", available)
                .put("secure", secure).put("strongResult", strongResult).put("credentialResult", biometric.canAuthenticate(credential)))
        } catch (failure: Exception) { reject(call, failure) }
    }

    private fun clearCall() {
        pending = null
        prompt = null
        plaintext?.fill(0)
        plaintext = null
    }
    private fun cancel() {
        val old = prompt
        prepared = null
        deadline = 0
        pending?.reject("Locked", "LOCKED")
        clearCall()
        old?.cancelAuthentication()
    }
    override fun handleOnStop() { if (!host.hasCredentialPrompt) cancel() }
    override fun handleOnDestroy() { cancel() }

    @PluginMethod fun erase(call: PluginCall) = activity.runOnUiThread {
        cancel()
        try { record.erase(); call.resolve() } catch (_: Exception) { call.reject("Storage unavailable", "UNAVAILABLE") }
    }

    private fun begin(call: PluginCall, work: () -> Unit) = activity.runOnUiThread {
        if (pending != null || !host.vaultForeground || !host.keyguard.isDeviceSecure) {
            call.reject("Device authentication required", "LOCKED")
            return@runOnUiThread
        }
        pending = call
        try { work() } catch (failure: Exception) { fail(call, failure) }
    }

    private fun confirm(call: PluginCall, done: () -> Unit) {
        host.confirmDeviceCredential(requireNotNull(call.getString("title"))) { accepted ->
            if (pending === call) {
                try { check(accepted); done() } catch (failure: Exception) { fail(call, failure) }
            }
        }
    }

    @PluginMethod fun prepareSeal(call: PluginCall) = begin(call) {
        require(!record.exists())
        prepared = null
        val mode = pairingMode()
        record.key(mode, true)
        val ready = {
            prepared = mode
            deadline = SystemClock.elapsedRealtime() + VaultMode.WINDOW_SECONDS * 1000
            clearCall()
            call.resolve()
        }
        // Confirm before consuming a QR so the legacy credential sheet never holds a bearer.
        if (mode == VaultMode.DEVICE_CREDENTIAL_WINDOW) confirm(call, ready) else ready()
    }

    @PluginMethod fun seal(call: PluginCall) = begin(call) {
        val mode = requireNotNull(prepared)
        prepared = null
        require(!record.exists() && pairingMode() == mode)
        val data = requireNotNull(call.getString("record"))
        require(data.length in 1..2048)
        val clear = data.toByteArray(Charsets.UTF_8)
        call.data.remove("record")
        plaintext = clear
        val cipher = record.forWrite(mode)
        val write: (Cipher) -> Unit = { authorized ->
            record.save(authorized, mode, clear)
            clearCall()
            call.resolve()
        }
        if (mode == VaultMode.DEVICE_CREDENTIAL_WINDOW) {
            check(SystemClock.elapsedRealtime() <= deadline)
            write(cipher)
        } else perUse(call, mode, cipher, write)
    }

    @PluginMethod fun unlock(call: PluginCall) = begin(call) {
        val sealed = record.read()
        val mode = readMode(sealed)
        val read: (Cipher) -> Unit = { authorized ->
            val clear = record.decrypt(authorized, mode, sealed)
            try { call.resolve(JSObject().put("record", String(clear, Charsets.UTF_8))) }
            finally { clear.fill(0); clearCall() }
        }
        if (mode == VaultMode.DEVICE_CREDENTIAL_WINDOW) {
            confirm(call) { read(record.forRead(mode, sealed)) }
        } else perUse(call, mode, record.forRead(mode, sealed), read)
    }

    private fun perUse(call: PluginCall, mode: VaultMode, cipher: Cipher, done: (Cipher) -> Unit) {
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationError(code: Int, message: CharSequence) {
                if (pending === call) fail(call, IllegalStateException())
            }
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                if (pending !== call) return
                try {
                    check(host.vaultForeground && host.keyguard.isDeviceSecure)
                    check(result.cryptoObject?.cipher === cipher)
                    done(cipher)
                } catch (failure: Exception) { fail(call, failure) }
            }
        }
        val builder = BiometricPrompt.PromptInfo.Builder().setTitle(requireNotNull(call.getString("title")))
        if (mode == VaultMode.STRONG_OR_CREDENTIAL) builder.setAllowedAuthenticators(strong or credential)
        else builder.setAllowedAuthenticators(strong).setNegativeButtonText(requireNotNull(call.getString("cancel")))
        prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(context), callback)
        prompt!!.authenticate(builder.build(), BiometricPrompt.CryptoObject(cipher))
    }

    private fun fail(call: PluginCall, failure: Exception) {
        clearCall()
        reject(call, failure)
    }
    private fun reject(call: PluginCall, failure: Exception) {
        if (failure is KeyPermanentlyInvalidatedException || failure is UnrecoverableKeyException || failure is AEADBadTagException) {
            record.erase()
            call.reject("Pair again", "INVALIDATED")
        } else call.reject("Device authentication required", "LOCKED")
    }
}
