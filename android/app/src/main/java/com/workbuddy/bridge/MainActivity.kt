package com.workbuddy.bridge

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            BridgeTheme {
                BridgeScreen()
            }
        }
    }
}

@Composable
fun BridgeTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    MaterialTheme(
        colorScheme = if (dark) darkColorScheme() else lightColorScheme(),
        content = content
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BridgeScreen() {
    val ctx = LocalContext.current
    val prefs = remember { Prefs.get(ctx) }
    val scope = rememberCoroutineScope()

    var enabled by remember { mutableStateOf(prefs.getBoolean(Prefs.KEY_ENABLED, false)) }
    var autoStart by remember { mutableStateOf(prefs.getBoolean(Prefs.KEY_AUTO_START, true)) }
    var status by remember { mutableStateOf<BridgeStatus?>(null) }
    var token by remember { mutableStateOf<String?>(null) }
    var logText by remember { mutableStateOf("") }
    var reachable by remember { mutableStateOf(false) }
    var probed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var showKey by remember { mutableStateOf(false) }
    var logExpanded by remember { mutableStateOf(false) }
    var lastMessage by remember { mutableStateOf<String?>(null) }
    var refreshNonce by remember { mutableStateOf(0) }

    fun toast(msg: String) {
        Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show()
    }

    fun copy(label: String, text: String) {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText(label, text))
        toast("已复制$label")
    }

    val notifPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        // If the bridge was left on, make sure the service is up.
        if (prefs.getBoolean(Prefs.KEY_ENABLED, false)) {
            BridgeService.start(ctx)
        }
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner, refreshNonce) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive) {
                val s = AdminApi.status()
                reachable = s != null
                probed = true
                if (s != null) status = s
                val dataDir = BridgeFiles.dataDir(ctx)
                token = AdminApi.readToken(dataDir)
                logText = AdminApi.tailLog(dataDir, 40)
                delay(2500)
            }
        }
    }

    fun setRunning(on: Boolean) {
        enabled = on
        prefs.edit().putBoolean(Prefs.KEY_ENABLED, on).apply()
        if (on) {
            lastMessage = null
            BridgeService.start(ctx)
        } else {
            BridgeService.stop(ctx)
            reachable = false
            status = null
        }
    }

    val stateText = when {
        reachable -> "运行中"
        enabled -> "启动中…"
        else -> "已停止"
    }
    val stateColor = when {
        reachable -> Color(0xFF2E9E5B)
        enabled -> Color(0xFFC98A1B)
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("WorkBuddy 桥") },
                actions = {
                    IconButton(onClick = { refreshNonce++ }) {
                        Icon(Icons.Default.Refresh, contentDescription = "刷新")
                    }
                }
            )
        }
    ) { inner ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(inner)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // ---------- 服务开关 ----------
            SectionCard("桥服务") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(stateText, style = MaterialTheme.typography.titleMedium, color = stateColor)
                        Spacer(Modifier.height(2.dp))
                        Text(
                            if (reachable) "本机接口 39319 / 39321 · 管理 39320"
                            else if (enabled) "正在拉起 Node 运行时（约 2–5 秒）"
                            else "打开后小爱即可通过 127.0.0.1 调用你的账号",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Switch(checked = enabled, onCheckedChange = { setRunning(it) })
                }
                if (enabled && probed && !reachable) {
                    Text(
                        "端口 39320 暂未就绪。若持续如此，展开下方「运行日志」查看原因，或关闭再重新打开开关。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error
                    )
                }
                lastMessage?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }

            // ---------- 接口信息 ----------
            SectionCard("接口信息") {
                CopyRow("国内版（WorkBuddy）", AdminApi.CN_BASE) {
                    TextButton(onClick = { copy("国内版地址", AdminApi.CN_BASE) }) { Text("复制") }
                }
                CopyRow("国际版（WorkBuddy AI）", AdminApi.GLOBAL_BASE) {
                    TextButton(onClick = { copy("国际版地址", AdminApi.GLOBAL_BASE) }) { Text("复制") }
                }
                HorizontalDivider()
                val key = token ?: status?.apiKey
                CopyRow(
                    "API Key",
                    when {
                        key == null -> "（服务启动后生成）"
                        showKey -> key
                        else -> "•".repeat(24)
                    }
                ) {
                    if (key != null) {
                        TextButton(onClick = { showKey = !showKey }) { Text(if (showKey) "隐藏" else "显示") }
                        TextButton(onClick = { copy("API Key", key) }) { Text("复制") }
                    }
                }
                Text(
                    "在 XiaoAi-plug → AI 接入 里选「OpenAI 兼容」：接口地址填上面的地址，API Key 填这里的内容。只监听 127.0.0.1，同机 App 均可直接访问管理接口。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(
                        onClick = {
                            if (!reachable) toast("桥还没就绪") else ctx.startActivity(Intent(ctx, AdminWebActivity::class.java))
                        }
                    ) { Text("打开管理页") }
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                busy = true
                                val s = AdminApi.status()
                                reachable = s != null
                                if (s != null) status = s
                                token = AdminApi.readToken(BridgeFiles.dataDir(ctx))
                                logText = AdminApi.tailLog(BridgeFiles.dataDir(ctx), 40)
                                busy = false
                                if (s == null) toast("桥未响应")
                            }
                        },
                        enabled = !busy
                    ) { Text("刷新") }
                }
            }

            // ---------- 账号 ----------
            SectionCard("账号") {
                val st = status
                if (st == null) {
                    Text(
                        if (enabled) "正在读取账号…" else "桥未运行，打开服务后显示",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                } else {
                    st.editions.forEachIndexed { index, ed ->
                        if (index > 0) HorizontalDivider()
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(ed.title.ifEmpty { ed.edition }, style = MaterialTheme.typography.titleSmall)
                                Text(
                                    "${ed.accounts.size} 个账号 · ${ed.modelCount} 个模型" +
                                        (ed.creditsTotal?.let { " · 剩余额度 ${formatCredits(it)}" } ?: ""),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            TextButton(
                                enabled = !busy && ed.accounts.isNotEmpty(),
                                onClick = {
                                    scope.launch {
                                        busy = true
                                        val msg = AdminApi.checkinNow(ed.edition)
                                        busy = false
                                        lastMessage = msg?.let { "签到：$it" } ?: "签到请求失败"
                                        toast(lastMessage ?: "签到失败")
                                    }
                                }
                            ) { Text("立即签到") }
                        }
                        if (ed.accounts.isEmpty()) {
                            Text(
                                "暂无账号。可在管理页里添加账号，或重新登录。",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        ed.accounts.forEach { acc ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = !busy && !acc.active) {
                                        scope.launch {
                                            busy = true
                                            val ok = AdminApi.switchAccount(ed.edition, acc.hash)
                                            val s = AdminApi.status()
                                            if (s != null) status = s
                                            busy = false
                                            toast(if (ok) "已切换到 ${acc.nickname.ifEmpty { acc.hash.take(8) }}" else "切换失败")
                                        }
                                    }
                                    .padding(vertical = 2.dp)
                            ) {
                                RadioButton(
                                    selected = acc.active,
                                    enabled = !busy,
                                    onClick = {
                                        if (!acc.active) {
                                            scope.launch {
                                                busy = true
                                                val ok = AdminApi.switchAccount(ed.edition, acc.hash)
                                                val s = AdminApi.status()
                                                if (s != null) status = s
                                                busy = false
                                                toast(if (ok) "已切换" else "切换失败")
                                            }
                                        }
                                    }
                                )
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        acc.nickname.ifEmpty { "账号 ${acc.hash.take(8)}" },
                                        style = MaterialTheme.typography.bodyMedium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        acc.hash.take(12) + if (acc.expired) " · 凭证已过期" else "",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (acc.expired) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                if (acc.active) {
                                    Text(
                                        "当前",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.primary
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // ---------- 设置 ----------
            SectionCard("设置") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("开机自启", style = MaterialTheme.typography.bodyLarge)
                        Text(
                            "重启后自动拉起桥服务（需先打开过总开关）",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Switch(checked = autoStart, onCheckedChange = {
                        autoStart = it
                        prefs.edit().putBoolean(Prefs.KEY_AUTO_START, it).apply()
                    })
                }
                HorizontalDivider()
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("电池优化", style = MaterialTheme.typography.bodyLarge)
                        Text(
                            "设为「不优化」可避免后台被系统冻结",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    OutlinedButton(onClick = { requestIgnoreBattery(ctx) }) { Text("去设置") }
                }
                HorizontalDivider()
                Text(
                    "端口：OpenAI 39319（国内）/ 39321（国际），管理页 39320；均只监听 127.0.0.1。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            // ---------- 日志 ----------
            SectionCard("运行日志") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "data/shim.log（最近 40 行）",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(onClick = { logExpanded = !logExpanded }) { Text(if (logExpanded) "收起" else "展开") }
                }
                if (logExpanded) {
                    SelectionContainer {
                        Text(
                            logText.ifEmpty { "暂无日志" },
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            lineHeight = 15.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            Text(
                "WorkBuddy 桥 1.0.0 · Node 18.20.4 (nodejs-mobile) · arm64-v8a",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 8.dp)
            )
        }
    }
}

@Composable
private fun SectionCard(title: String, content: @Composable ColumnScope.() -> Unit) {
    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.elevatedCardColors()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            content()
        }
    }
}

@Composable
private fun CopyRow(label: String, value: String, trailing: @Composable () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                value,
                style = MaterialTheme.typography.bodyMedium,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.width(4.dp))
        trailing()
    }
}

private fun formatCredits(v: Double): String {
    return if (v == v.toLong().toDouble()) v.toLong().toString() else String.format("%.1f", v)
}

private fun requestIgnoreBattery(ctx: Context) {
    val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
    if (pm.isIgnoringBatteryOptimizations(ctx.packageName)) {
        Toast.makeText(ctx, "已在电池优化白名单中", Toast.LENGTH_SHORT).show()
        return
    }
    try {
        val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
    } catch (e: Exception) {
        try {
            val i = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
        } catch (_: Exception) {
            Toast.makeText(ctx, "无法打开电池优化设置", Toast.LENGTH_SHORT).show()
        }
    }
}
