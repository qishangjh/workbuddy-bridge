package com.workbuddy.bridge

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.system.Os
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.net.InetSocketAddress
import java.net.Socket

/**
 * Runs the WorkBuddy bridge (Node) in its own `:node` process.
 *
 * The Node event loop never returns, so "stopping" means killing this process;
 * the UI process detects the service through the admin port instead of shared state.
 */
class BridgeService : Service() {

    private var nodeThread: Thread? = null

    @Volatile
    private var wanted = false

    @Volatile
    private var nodeStarted = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                Log.i(TAG, "stop requested")
                wanted = false
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            else -> {
                wanted = true
                startForegroundCompat(getString(R.string.notif_starting))
                ensureNode()
                return START_STICKY
            }
        }
    }

    private fun ensureNode() {
        if (nodeStarted) return
        nodeStarted = true

        if (!BridgeFiles.prepare(this)) {
            Log.e(TAG, "bridge files are not ready")
            updateNotification(getString(R.string.notif_prepare_failed))
            return
        }

        val dataDir = BridgeFiles.dataDir(this)
        val bridgeDir = BridgeFiles.bridgeDir(this)
        val script = BridgeFiles.script(this)

        try {
            Os.setenv("DSH_WORKBUDDY_DATA_DIR", dataDir.absolutePath, true)
            Os.setenv("HOME", filesDir.absolutePath, true)
            Os.setenv("TMPDIR", cacheDir.absolutePath, true)
        } catch (e: Exception) {
            Log.e(TAG, "env setup failed", e)
        }

        val body = Runnable {
            Log.i(TAG, "starting node: ${script.absolutePath}")
            val code = try {
                NodeBridge.startNode(arrayOf("node", script.absolutePath, "global"))
            } catch (t: Throwable) {
                Log.e(TAG, "node start threw", t)
                -1
            }
            Log.w(TAG, "node exited with code $code")
            if (wanted) onNodeExited(code)
        }
        // 16 MB stack: V8/Node needs far more than Android's default Java thread stack.
        nodeThread = Thread(null, body, "node-main", 16L * 1024 * 1024).also { it.start() }

        Thread({ waitUntilReady() }, "node-ready").start()
    }

    /** Polls the admin port until Node is serving, then flips the notification to "running". */
    private fun waitUntilReady() {
        val deadline = System.currentTimeMillis() + 45_000
        while (wanted && System.currentTimeMillis() < deadline) {
            if (portOpen(ADMIN_PORT)) {
                Log.i(TAG, "admin port is up")
                updateNotification(getString(R.string.notif_running))
                return
            }
            try {
                Thread.sleep(400)
            } catch (e: InterruptedException) {
                return
            }
        }
        if (wanted && !portOpen(ADMIN_PORT)) {
            Log.w(TAG, "admin port did not open in time")
            updateNotification(getString(R.string.notif_timeout))
        }
    }

    private fun portOpen(port: Int): Boolean {
        return try {
            Socket().use { s ->
                s.connect(InetSocketAddress("127.0.0.1", port), 500)
                true
            }
        } catch (e: Exception) {
            false
        }
    }

    private fun onNodeExited(code: Int) {
        val prefs = Prefs.get(this)
        val now = System.currentTimeMillis()
        val windowStart = prefs.getLong(Prefs.KEY_CRASH_WINDOW_START, 0L)
        val freshWindow = now - windowStart > 10 * 60_000L
        val crashes = if (freshWindow) 1 else prefs.getInt(Prefs.KEY_CRASHES, 0) + 1
        prefs.edit()
            .putInt(Prefs.KEY_CRASHES, crashes)
            .putLong(Prefs.KEY_CRASH_WINDOW_START, if (freshWindow) now else windowStart)
            .apply()

        if (crashes > 4) {
            Log.e(TAG, "node keeps exiting ($crashes times), giving up")
            prefs.edit().putBoolean(Prefs.KEY_ENABLED, false).apply()
            postFinalNotification(getString(R.string.notif_crashed, code))
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }

        // Restarting in-process is unreliable for Node, so let the system restart the
        // sticky service in a brand-new process.
        Log.w(TAG, "restarting :node process (crash #$crashes)")
        postFinalNotification(getString(R.string.notif_restarting, code))
        android.os.Process.killProcess(android.os.Process.myPid())
    }

    override fun onDestroy() {
        wanted = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        // node::Start never returns; killing the process is the only way to release it.
        android.os.Process.killProcess(android.os.Process.myPid())
        super.onDestroy()
    }

    private fun startForegroundCompat(text: String) {
        val n = buildNotification(text)
        if (Build.VERSION.SDK_INT >= 34) {
            ServiceCompat.startForeground(this, NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            ServiceCompat.startForeground(this, NOTIF_ID, n, 0)
        }
    }

    private fun updateNotification(text: String) {
        try {
            val nm = getSystemService(NotificationManager::class.java)
            nm.notify(NOTIF_ID, buildNotification(text))
        } catch (e: Exception) {
            Log.w(TAG, "update notification failed", e)
        }
    }

    private fun postFinalNotification(text: String) {
        try {
            val nm = getSystemService(NotificationManager::class.java)
            val n = NotificationCompat.Builder(this, BridgeApp.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_bridge)
                .setContentTitle(getString(R.string.notif_title))
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setContentIntent(openAppIntent())
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build()
            nm.notify(NOTIF_ID, n)
        } catch (e: Exception) {
            Log.w(TAG, "final notification failed", e)
        }
    }

    private fun openAppIntent(): PendingIntent {
        val i = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun buildNotification(text: String): Notification {
        val open = openAppIntent()
        val admin = PendingIntent.getActivity(
            this, 1, Intent(this, AdminWebActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stop = PendingIntent.getService(
            this, 2, Intent(this, BridgeService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, BridgeApp.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_bridge)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.action_admin), admin)
            .addAction(0, getString(R.string.action_stop), stop)
            .build()
    }

    companion object {
        private const val TAG = "WBBridge"
        private const val NOTIF_ID = 1
        private const val ADMIN_PORT = 39320
        const val ACTION_START = "com.workbuddy.bridge.action.START"
        const val ACTION_STOP = "com.workbuddy.bridge.action.STOP"

        fun start(ctx: Context) {
            val i = Intent(ctx, BridgeService::class.java).setAction(ACTION_START)
            ContextCompat.startForegroundService(ctx, i)
        }

        fun stop(ctx: Context) {
            val i = Intent(ctx, BridgeService::class.java).setAction(ACTION_STOP)
            try {
                ctx.startService(i)
            } catch (e: Exception) {
                Log.w(TAG, "stop request failed", e)
            }
        }
    }
}
