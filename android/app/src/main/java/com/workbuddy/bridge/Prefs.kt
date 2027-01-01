package com.workbuddy.bridge

import android.content.Context

/** SharedPreferences keys shared between the UI process and the :node service process. */
object Prefs {
    const val FILE = "bridge"
    const val KEY_ENABLED = "enabled"
    const val KEY_AUTO_START = "auto_start"
    const val KEY_ASSETS_VERSION = "assets_version"
    const val KEY_CRASHES = "crashes"
    const val KEY_CRASH_WINDOW_START = "crash_window_start"

    fun get(ctx: Context) = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}
