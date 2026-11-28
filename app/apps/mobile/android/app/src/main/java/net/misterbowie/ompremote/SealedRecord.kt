package net.misterbowie.ompremote

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal enum class VaultMode(val id: Byte) {
    STRONG(1), STRONG_OR_CREDENTIAL(2), DEVICE_CREDENTIAL_WINDOW(3);
    companion object {
        const val WINDOW_SECONDS = 15
        fun from(id: Byte) = entries.firstOrNull { it.id == id } ?: throw java.security.UnrecoverableKeyException()
    }
}

internal class SealedRecord(directory: File) {
    private val file = AtomicFile(File(directory, "paired-desktop"))
    private val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun alias(mode: VaultMode) = "net.misterbowie.ompremote.device.v1." + mode.id
    fun exists() = file.baseFile.exists()
    fun erase() {
        file.delete()
        VaultMode.entries.forEach { keys.deleteEntry(alias(it)) }
    }
    private fun header(mode: VaultMode) = byteArrayOf(1, mode.id)
    fun storedMode(sealed: ByteArray): VaultMode {
        require(sealed.size in 31..4096 && sealed[0] == 1.toByte())
        return VaultMode.from(sealed[1])
    }

    @Suppress("DEPRECATION")
    fun key(mode: VaultMode, create: Boolean): SecretKey {
        (keys.getKey(alias(mode), null) as? SecretKey)?.let { return it }
        if (!create) throw java.security.UnrecoverableKeyException()
        val spec = KeyGenParameterSpec.Builder(alias(mode), KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        when (mode) {
            VaultMode.STRONG -> spec.setUserAuthenticationValidityDurationSeconds(-1)
            VaultMode.DEVICE_CREDENTIAL_WINDOW -> spec.setUserAuthenticationValidityDurationSeconds(VaultMode.WINDOW_SECONDS)
            VaultMode.STRONG_OR_CREDENTIAL -> {
                require(Build.VERSION.SDK_INT >= 30)
                spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
            }
        }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec.build())
            generateKey()
        }
    }

    fun forWrite(mode: VaultMode) = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(Cipher.ENCRYPT_MODE, key(mode, false))
    }
    fun forRead(mode: VaultMode, sealed: ByteArray) = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(Cipher.DECRYPT_MODE, key(mode, false), GCMParameterSpec(128, sealed, 2, 12))
    }
    fun read(): ByteArray = file.readFully()
    fun decrypt(cipher: Cipher, mode: VaultMode, sealed: ByteArray): ByteArray {
        cipher.updateAAD(header(mode))
        return cipher.doFinal(sealed, 14, sealed.size - 14)
    }
    fun save(cipher: Cipher, mode: VaultMode, plaintext: ByteArray) {
        cipher.updateAAD(header(mode))
        val encrypted = cipher.doFinal(plaintext)
        require(cipher.iv.size == 12)
        val out = file.startWrite()
        try {
            out.write(header(mode)); out.write(cipher.iv); out.write(encrypted)
            file.finishWrite(out)
        } catch (failure: Exception) { file.failWrite(out); throw failure }
    }
}
