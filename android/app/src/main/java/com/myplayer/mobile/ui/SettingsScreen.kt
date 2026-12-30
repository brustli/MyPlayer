package com.myplayer.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.ImageLoader
import com.myplayer.mobile.data.AppPreferences
import com.myplayer.mobile.data.WanPolicy
import com.myplayer.mobile.network.MyPlayerClient
import com.myplayer.mobile.ui.theme.AccentAmber
import com.myplayer.mobile.ui.theme.AccentCyan
import com.myplayer.mobile.ui.theme.AccentGreen
import com.myplayer.mobile.ui.theme.BgDark
import com.myplayer.mobile.ui.theme.CardBorder
import com.myplayer.mobile.ui.theme.CardDark
import com.myplayer.mobile.ui.theme.ChipBg
import com.myplayer.mobile.ui.theme.TextMuted
import com.myplayer.mobile.ui.theme.TextPrimary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

@Composable
fun SettingsScreen(
    prefs: AppPreferences,
    client: MyPlayerClient,
    imageLoader: ImageLoader,
    onBack: () -> Unit,
    onOpenPair: () -> Unit,
    onPrivacyChanged: () -> Unit,
    onShowMessage: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var wanPolicy by remember { mutableStateOf(prefs.wanPolicy) }
    var bufferSec by remember { mutableIntStateOf(prefs.bufferSec) }
    var defaultInlineMuted by remember { mutableStateOf(prefs.defaultInlineMuted) }
    var privacyMode by remember { mutableStateOf(prefs.privacyMode) }
    var privacyBlurLevel by remember { mutableIntStateOf(prefs.privacyBlurLevel) }
    var privacyBlurTitle by remember { mutableStateOf(prefs.privacyBlurTitle) }
    var privacyFlagSecure by remember { mutableStateOf(prefs.privacyFlagSecure) }
    var previewPeeking by remember { mutableStateOf(false) }
    var probeSummary by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = TextPrimary)
            }
            Text("连接与播放设置", color = TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Privacy Mode Settings Card (with live blur preview & hold-to-peek test!)
            SettingsCard(title = "隐私保护（防窥模糊）") {
                SwitchRow(
                    title = "开启隐私模式",
                    subtitle = "卡片封面与播放窗口默认模糊，按住画面临时看清、松手立刻恢复模糊",
                    checked = privacyMode,
                    onCheckedChange = { enabled ->
                        privacyMode = enabled
                        prefs.privacyMode = enabled
                        onPrivacyChanged()
                        onShowMessage(if (enabled) "已开启隐私模式（按住卡片/画面可临时查看）" else "已关闭隐私模式")
                    }
                )

                if (privacyMode) {
                    HorizontalDivider(color = CardBorder)

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("模糊程度", color = TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            Text(
                                "${privacyBlurLevel}%",
                                color = AccentCyan,
                                fontSize = 13.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                        Slider(
                            value = privacyBlurLevel.toFloat(),
                            onValueChange = { v ->
                                val rounded = v.roundToInt().coerceIn(10, 100)
                                privacyBlurLevel = rounded
                                prefs.privacyBlurLevel = rounded
                                onPrivacyChanged()
                            },
                            valueRange = 10f..100f,
                            colors = SliderDefaults.colors(thumbColor = AccentCyan, activeTrackColor = AccentCyan)
                        )

                        // Interactive Live Preview Card (hold to test unblur feel!)
                        val sampleBlurred = !previewPeeking
                        val sampleTitleBlurred = privacyBlurTitle && !previewPeeking
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(BgDark)
                                .border(1.dp, if (previewPeeking) AccentCyan else CardBorder, RoundedCornerShape(12.dp))
                                .privacyHoldToPeek(enabled = true, key = "settings-preview") { previewPeeking = it }
                                .padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(82.dp)
                                    .clip(RoundedCornerShape(8.dp))
                            ) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .privacyMediaBlur(sampleBlurred, privacyBlurLevel)
                                        .background(
                                            Brush.linearGradient(
                                                listOf(Color(0xFF1D4ED8), Color(0xFF9333EA), Color(0xFFEC4899), Color(0xFFF59E0B))
                                            )
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Icon(Icons.Default.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(30.dp))
                                        Text("预览画面样本 1080p", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                                PrivacyMediaVeil(sampleBlurred, privacyBlurLevel)
                                Text(
                                    if (previewPeeking) "已解除模糊（松手恢复）" else "按住此示例卡片试看手感",
                                    color = if (previewPeeking) AccentGreen else Color.White,
                                    fontSize = 12.sp,
                                    modifier = Modifier
                                        .align(Alignment.BottomEnd)
                                        .padding(6.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(Color.Black.copy(alpha = 0.72f))
                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                )
                            }
                            Text(
                                "示例视频文件名_演示标题模糊效果.ts",
                                color = privacyTitleColor(TextPrimary, sampleTitleBlurred),
                                fontSize = 13.sp,
                                modifier = Modifier.privacyTitleBlur(sampleTitleBlurred, privacyBlurLevel)
                            )
                        }
                    }

                    HorizontalDivider(color = CardBorder)

                    SwitchRow(
                        title = "同时模糊视频标题",
                        subtitle = "关闭则仅模糊封面与视频画面，保留文件名清晰方便找片",
                        checked = privacyBlurTitle,
                        onCheckedChange = { enabled ->
                            privacyBlurTitle = enabled
                            prefs.privacyBlurTitle = enabled
                            onPrivacyChanged()
                        }
                    )

                    SwitchRow(
                        title = "后台缩略图保护（FLAG_SECURE）",
                        subtitle = "切后台/多任务界面自动隐藏画面，同时禁止系统截屏",
                        checked = privacyFlagSecure,
                        onCheckedChange = { enabled ->
                            privacyFlagSecure = enabled
                            prefs.privacyFlagSecure = enabled
                            onPrivacyChanged()
                        }
                    )

                    Text(
                        "提示：隐私模式下播放页长按画面改为「临时解除模糊」（保持原倍速），倍速请点顶部 [1.0x] 切换。",
                        color = AccentAmber,
                        fontSize = 12.sp,
                        lineHeight = 17.sp
                    )
                }
            }

            // Dual-route connection card
            SettingsCard(title = "双线路连接（Proxy.NO_PROXY）") {
                Text(
                    "LAN: ${prefs.lanUrl.ifBlank { "未配置" }}\nTS : ${prefs.tsUrl.ifBlank { "未配置" }}",
                    color = TextMuted,
                    fontSize = 12.sp,
                    fontFamily = FontFamily.Monospace
                )
                if (probeSummary != null) {
                    Text(probeSummary!!, color = AccentGreen, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(
                        onClick = {
                            probeSummary = "正在探测双线路..."
                            scope.launch {
                                val (lanP, tsP) = client.probeEachRoute(prefs.lanUrl, prefs.tsUrl, prefs.authToken)
                                val lines = buildList {
                                    if (lanP != null) add(if (lanP.ok) "局域网 ${lanP.latencyMs}ms ✓" else "局域网不可达")
                                    if (tsP != null) add(if (tsP.ok) "Tailscale ${tsP.latencyMs}ms ✓" else "Tailscale不可达")
                                }
                                probeSummary = lines.joinToString(" · ")
                            }
                        },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp)
                    ) { Text("测速双线路", color = TextPrimary, fontSize = 13.sp) }

                    Button(
                        onClick = onOpenPair,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = AccentCyan, contentColor = BgDark)
                    ) { Text("重新扫码 / 编辑", fontWeight = FontWeight.SemiBold, fontSize = 13.sp) }
                }
            }

            // Large-card inline playback mute default
            SettingsCard(title = "单列大图 · 卡片内播放默认声音") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OptionChip(
                        label = "默认静音（推荐）",
                        selected = defaultInlineMuted,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            defaultInlineMuted = true
                            prefs.defaultInlineMuted = true
                            onShowMessage("大图卡片内播已设为默认静音")
                        }
                    )
                    OptionChip(
                        label = "默认有声",
                        selected = !defaultInlineMuted,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            defaultInlineMuted = false
                            prefs.defaultInlineMuted = false
                            onShowMessage("大图卡片内播已设为默认有声")
                        }
                    )
                }
            }

            // WAN default quality policy
            SettingsCard(title = "外网（Tailscale）默认清晰度策略") {
                WanPolicy.entries.forEach { policy ->
                    OptionChip(
                        label = policy.label,
                        selected = wanPolicy == policy,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            wanPolicy = policy
                            prefs.wanPolicy = policy
                            onShowMessage("已更新外网策略：${policy.label}")
                        }
                    )
                }
            }

            // Buffer size
            SettingsCard(title = "预读缓冲（抗 4G/5G/Tailscale 抖动）") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    listOf(20 to "省流 20s", 45 to "平衡 45s", 90 to "抗抖 90s").forEach { (sec, label) ->
                        OptionChip(
                            label = label,
                            selected = bufferSec == sec,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                bufferSec = sec
                                prefs.bufferSec = sec
                                onShowMessage("预读缓冲已设为 ${sec} 秒")
                            }
                        )
                    }
                }
            }

            // Data & Cache
            SettingsCard(title = "本地数据与缓存（方案 A · PC 只读）") {
                Text(
                    "手机端仅本地保存续播断点、播放列表与手机收藏夹叠加状态，绝不回写 PC 数据库。",
                    color = TextMuted,
                    fontSize = 12.sp,
                    lineHeight = 18.sp
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(
                        onClick = {
                            prefs.clearAllResume()
                            onShowMessage("已清空手机全部本地断点")
                        },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp)
                    ) { Text("清空本机断点", color = TextPrimary, fontSize = 13.sp) }

                    OutlinedButton(
                        onClick = {
                            scope.launch(Dispatchers.IO) {
                                imageLoader.memoryCache?.clear()
                                imageLoader.diskCache?.clear()
                                client.clearSpriteCache()
                            }
                            onShowMessage("已清理封面与擦看雪碧图缓存")
                        },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp)
                    ) { Text("清理图片缓存", color = TextPrimary, fontSize = 13.sp) }
                }
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun SwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = TextMuted, fontSize = 12.sp, lineHeight = 17.sp)
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = BgDark,
                checkedTrackColor = AccentCyan,
                uncheckedThumbColor = TextMuted,
                uncheckedTrackColor = ChipBg
            )
        )
    }
}

@Composable
private fun SettingsCard(title: String, content: @Composable () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(CardDark)
            .border(1.dp, CardBorder, RoundedCornerShape(16.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Text(title, color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        content()
    }
}

@Composable
private fun OptionChip(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val bg = if (selected) AccentCyan.copy(alpha = 0.16f) else ChipBg
    val border = if (selected) AccentCyan.copy(alpha = 0.5f) else CardBorder
    val txt = if (selected) AccentCyan else TextPrimary
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(bg)
            .border(1.dp, border, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = txt, fontSize = 13.sp, fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal)
    }
}
