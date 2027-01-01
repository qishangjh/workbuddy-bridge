package com.workbuddy.bridge

import android.content.Context
import android.util.Log
import java.io.File

/**
 * Manages the two directories the bridge uses under the app's private storage:
 *
 *  - files/bridge/  : JS sources + admin page, re-extracted whenever the APK is updated
 *  - files/data/    : account store, token, logs; seeded once from assets/seed and never
 *                     overwritten afterwards (so logins and switches survive updates)
 */
object BridgeFiles {
    private const val TAG = "WBBridge"

    fun bridgeDir(ctx: Context): File = File(ctx.filesDir, "bridge")
    fun dataDir(ctx: Context): File = File(ctx.filesDir, "data")
    fun script(ctx: Context): File = File(bridgeDir(ctx), "shim-runner.mjs")

    private fun versionCode(ctx: Context): Int {
        return try {
            val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
            if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt() else @Suppress("DEPRECATION") info.versionCode
        } catch (e: Exception) {
            1
        }
    }

    /** Returns true when the JS sources and the data directory are in place. */
    fun prepare(ctx: Context): Boolean {
        return try {
            val prefs = Prefs.get(ctx)
            val version = versionCode(ctx)
            if (prefs.getInt(Prefs.KEY_ASSETS_VERSION, 0) != version || !script(ctx).exists()) {
                Log.i(TAG, "extracting bridge assets for version $version")
                bridgeDir(ctx).deleteRecursively()
                copyAssetDir(ctx, "bridge", bridgeDir(ctx))
                prefs.edit().putInt(Prefs.KEY_ASSETS_VERSION, version).apply()
            }
            val dataDir = dataDir(ctx)
            val accountsDir = File(dataDir, "accounts")
            if (!accountsDir.exists()) {
                // Optional: an APK built for personal use can ship a seed/ folder
                // with pre-existing accounts. Public builds have none, in which
                // case the app starts signed-out and accounts are added via login.
                val seed = try {
                    ctx.assets.list("seed")
                } catch (e: Exception) {
                    null
                }
                if (seed != null && seed.isNotEmpty()) {
                    Log.i(TAG, "seeding data dir from bundled accounts")
                    copyAssetDir(ctx, "seed", dataDir)
                }
            }
            dataDir.mkdirs()
            script(ctx).exists()
        } catch (e: Exception) {
            Log.e(TAG, "prepare failed", e)
            false
        }
    }

    private fun copyAssetDir(ctx: Context, assetPath: String, dest: File) {
        val assets = ctx.assets
        val children = try {
            assets.list(assetPath)
        } catch (e: Exception) {
            null
        }
        if (children == null || children.isEmpty()) {
            dest.parentFile?.mkdirs()
            assets.open(assetPath).use { input ->
                dest.outputStream().use { output -> input.copyTo(output) }
            }
            return
        }
        dest.mkdirs()
        for (name in children) {
            // AAPT drops asset files whose names start with '.', so the seed files
            // that need a leading dot are stored as "_dot_<name>" and restored here.
            val outName = if (name.startsWith("_dot_")) "." + name.removePrefix("_dot_") else name
            copyAssetDir(ctx, "$assetPath/$name", File(dest, outName))
        }
    }
}
