package net.misterbowie.ompremote

import android.content.Intent
import android.net.Uri
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "ExternalLinks")
class ExternalLinks : Plugin() {
    @PluginMethod
    fun open(call: PluginCall) {
        val uri = Uri.parse(call.getString("url") ?: "")
        if (uri.scheme !in setOf("https", "http") || uri.host.isNullOrBlank() || uri.userInfo != null) {
            call.reject("Unsupported address")
            return
        }
        activity.runOnUiThread {
            try {
                check((activity as MainActivity).vaultForeground)
                val intent = Intent(Intent.ACTION_VIEW, uri)
                intent.selector = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_BROWSER)
                activity.startActivity(intent)
                call.resolve()
            } catch (_: Exception) {
                call.reject("Browser unavailable")
            }
        }
    }
}
