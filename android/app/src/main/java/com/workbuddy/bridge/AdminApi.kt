package com.workbuddy.bridge

import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

data class AccountInfo(
    val hash: String,
    val nickname: String,
    val active: Boolean,
    val expired: Boolean
)

data class EditionInfo(
    val edition: String,
    val title: String,
    val baseUrl: String,
    val accounts: List<AccountInfo>,
    val activeHash: String,
    val modelCount: Int,
    val creditsTotal: Double?,
    val signedIn: Boolean
)

data class BridgeStatus(
    val editions: List<EditionInfo>,
    val apiKey: String?
)

/** Talks to the bridge's own admin API on 127.0.0.1:39320 (no auth, same device only). */
object AdminApi {
    private const val TAG = "WBBridge"

    const val ADMIN_BASE = "http://127.0.0.1:39320"
    const val CN_BASE = "http://127.0.0.1:39319/v1"
    const val GLOBAL_BASE = "http://127.0.0.1:39321/v1"

    private fun request(url: String, method: String, body: String?, timeoutMs: Int): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                setRequestProperty("Accept", "application/json")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code in 200..299) text else null
        } catch (e: Exception) {
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    private fun str(o: JSONObject, key: String): String = if (o.isNull(key)) "" else o.optString(key, "")

    suspend fun status(): BridgeStatus? = withContext(Dispatchers.IO) {
        val raw = request("$ADMIN_BASE/api/status", "GET", null, 1500) ?: return@withContext null
        try {
            val root = JSONObject(raw)
            val editions = ArrayList<EditionInfo>()
            val arr = root.optJSONArray("editions") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val accArr = o.optJSONArray("accounts") ?: JSONArray()
                val accounts = ArrayList<AccountInfo>()
                for (j in 0 until accArr.length()) {
                    val a = accArr.getJSONObject(j)
                    accounts.add(
                        AccountInfo(
                            hash = str(a, "hash"),
                            nickname = str(a, "nickname"),
                            active = a.optBoolean("active", false),
                            expired = a.optBoolean("expired", false)
                        )
                    )
                }
                val credits = o.optJSONObject("credits")
                val total = if (credits != null && credits.has("total") && !credits.isNull("total")) {
                    credits.optDouble("total", Double.NaN).takeIf { !it.isNaN() }
                } else null
                editions.add(
                    EditionInfo(
                        edition = str(o, "edition"),
                        title = str(o, "title"),
                        baseUrl = str(o, "baseUrl"),
                        accounts = accounts,
                        activeHash = str(o, "activeHash"),
                        modelCount = o.optInt("modelCount", 0),
                        creditsTotal = total,
                        signedIn = o.optBoolean("signedIn", false)
                    )
                )
            }
            var key: String? = null
            val shims = root.optJSONArray("shims")
            if (shims != null && shims.length() > 0) {
                val k = str(shims.getJSONObject(0), "apiKey")
                if (k.isNotEmpty()) key = k
            }
            BridgeStatus(editions, key)
        } catch (e: Exception) {
            Log.w(TAG, "parse status failed", e)
            null
        }
    }

    suspend fun switchAccount(edition: String, hash: String): Boolean = withContext(Dispatchers.IO) {
        val body = JSONObject().put("edition", edition).put("hash", hash).toString()
        request("$ADMIN_BASE/api/switch", "POST", body, 8000) != null
    }

    suspend fun checkinNow(edition: String): String? = withContext(Dispatchers.IO) {
        val body = JSONObject().put("edition", edition).toString()
        val raw = request("$ADMIN_BASE/api/checkin-now", "POST", body, 20000) ?: return@withContext null
        try {
            JSONObject(raw).optString("message", "")
        } catch (e: Exception) {
            null
        }
    }

    suspend fun readToken(dataDir: File): String? = withContext(Dispatchers.IO) {
        try {
            File(dataDir, "bridge-token").takeIf { it.exists() }?.readText()?.trim()?.ifEmpty { null }
        } catch (e: Exception) {
            null
        }
    }

    suspend fun tailLog(dataDir: File, lines: Int): String = withContext(Dispatchers.IO) {
        try {
            val f = File(dataDir, "shim.log")
            if (!f.exists()) "" else f.readLines().takeLast(lines).joinToString("\n")
        } catch (e: Exception) {
            ""
        }
    }
}
