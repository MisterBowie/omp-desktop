package net.misterbowie.ompremote

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.result.contract.ActivityResultContracts
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    private var suspended = false
    private var resumed = false
    private var confirmation: ((Boolean) -> Unit)? = null
    private var result: Boolean? = null
    val hasCredentialPrompt get() = confirmation != null
    val keyguard get() = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    val vaultForeground get() = resumed && !keyguard.isKeyguardLocked

    private val credential = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        result = it.resultCode == RESULT_OK
        deliverCredential()
    }
    private val screenOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            cancelConfirmation()
            suspendPage()
        }
    }

    override fun onCreate(state: Bundle?) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        registerPlugin(DeviceVault::class.java)
        registerPlugin(ExternalLinks::class.java)
        super.onCreate(state)
        registerReceiver(screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF))
    }

    @Suppress("DEPRECATION")
    fun confirmDeviceCredential(title: String, done: (Boolean) -> Unit) {
        check(vaultForeground && !hasCredentialPrompt && keyguard.isDeviceSecure)
        val intent = requireNotNull(keyguard.createConfirmDeviceCredentialIntent(title, null))
        result = null
        confirmation = done
        try { credential.launch(intent) }
        catch (failure: Exception) { cancelConfirmation(); throw failure }
    }

    private fun deliverCredential() {
        val answer = result ?: return
        if (!resumed) return
        val callback = confirmation
        confirmation = null
        result = null
        callback?.invoke(answer && vaultForeground && keyguard.isDeviceSecure)
    }

    private fun cancelConfirmation() {
        val callback = confirmation
        confirmation = null
        result = null
        callback?.invoke(false)
    }

    private fun suspendPage() {
        if (suspended) return
        suspended = true
        bridge?.webView?.loadUrl("about:blank")
    }

    override fun onPause() {
        resumed = false
        super.onPause()
    }

    override fun onStop() {
        // Only an OS credential sheet opened before a connection exists can cover
        // the bundled document. An ordinary background transition disposes it.
        if (!hasCredentialPrompt) suspendPage()
        super.onStop()
    }

    override fun onPostResume() {
        super.onPostResume()
        resumed = true
        if (suspended) {
            suspended = false
            bridge?.webView?.loadUrl(bridge.localUrl)
        }
        deliverCredential()
    }

    override fun onDestroy() {
        cancelConfirmation()
        unregisterReceiver(screenOff)
        super.onDestroy()
    }
}
