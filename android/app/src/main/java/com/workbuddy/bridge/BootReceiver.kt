package com.workbuddy.bridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Restarts the bridge after reboot / app update when the user left it enabled. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != "android.intent.action.QUICKBOOT_POWERON" &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return

        val prefs = Prefs.get(context)
        val enabled = prefs.getBoolean(Prefs.KEY_ENABLED, false)
        val autoStart = prefs.getBoolean(Prefs.KEY_AUTO_START, true)
        Log.i("WBBridge", "boot receiver action=$action enabled=$enabled autoStart=$autoStart")
        if (enabled && autoStart) {
            try {
                BridgeService.start(context)
            } catch (e: Exception) {
                Log.e("WBBridge", "start from boot failed", e)
            }
        }
    }
}
