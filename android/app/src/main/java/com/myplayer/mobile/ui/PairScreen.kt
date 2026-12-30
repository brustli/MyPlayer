package com.myplayer.mobile.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.myplayer.mobile.data.AppPreferences
import com.myplayer.mobile.data.normalizeServerUrl
import com.myplayer.mobile.data.parsePairingUri
import com.myplayer.mobile.network.MyPlayerClient
import com.myplayer.mobile.ui.theme.AccentCyan
import com.myplayer.mobile.ui.theme.AccentGreen
import com.myplayer.mobile.ui.theme.AccentRed
import com.myplayer.mobile.ui.theme.BgDark
import com.myplayer.mobile.ui.theme.CardBorder
import com.myplayer.mobile.ui.theme.CardDark
import com.myplayer.mobile.ui.theme.TextMuted
import com.myplayer.mobile.ui.theme.TextPrimary
import kotlinx.coroutines.launch

@Composable
fun PairScreen(
    prefs: AppPreferences,
    client: MyPlayerClient,
    onPaired: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var lanUrl by remember { mutableStateOf(prefs.lanUrl) }
    var tsUrl by remember { mutableStateOf(prefs.tsUrl) }
    var token by remember { mutableStateOf(prefs.authToken) }
    var showToken by remember { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var statusOk by remember { mutableStateOf(false) }

    val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@rememberLauncherForActivityResult
        val parsed = parsePairingUri(raw)
        if (parsed == null) {
            statusOk = false
            statusText = "无法识别该二维码，请扫描 PC 托盘配对页中的 MyPlayer 二维码"
            return@rememberLauncherForActivityResult
        }
        lanUrl = parsed.lanUrl
        tsUrl = parsed.tsUrl
        token = parsed.token
        prefs.lanUrl = lanUrl
        prefs.tsUrl = tsUrl
        prefs.authToken = token
        testing = true
        statusText = "已识别二维码，正在并发探测局域网 / Tailscale..."
        scope.launch {
            val probe = client.probeBestRoute(lanUrl, tsUrl, token)
            testing = false
            probe.onSuccess { route ->
                statusOk = true
                statusText = "连接成功：${route.kind.label} (${route.latencyMs}ms)，共 ${route.health.videoCount} 部视频"
                onPaired()
            }.onFailure { err ->
                statusOk = false
                statusText = "配置已保存，但暂未连上 PC：${err.message}"
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark)
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(Brush.linearGradient(listOf(AccentCyan, AccentCyan.copy(alpha = 0.65f)))),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Default.PlayArrow, contentDescription = null, tint = BgDark, modifier = Modifier.size(28.dp))
            }
            Column {
                Text("MyPlayer Mobile", color = TextPrimary, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                Text("连接 Windows PC 本地视频库（局域网 + Tailscale）", color = TextMuted, fontSize = 12.sp)
            }
        }

        // QR Pairing Card
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(CardDark)
                .border(1.dp, CardBorder, RoundedCornerShape(16.dp))
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                "在电脑上双击系统托盘中的 MyPlayer 共享服务图标打开配对页，扫码一次即可自动填入局域网地址、Tailscale 地址与访问密钥。",
                color = TextMuted,
                fontSize = 13.sp,
                lineHeight = 19.sp
            )
            Button(
                onClick = {
                    val opts = ScanOptions().apply {
                        setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                        setPrompt("请对准 PC 配对页的 MyPlayer 二维码")
                        setBeepEnabled(false)
                        setOrientationLocked(true)
                    }
                    qrLauncher.launch(opts)
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = AccentCyan, contentColor = BgDark)
            ) {
                Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.size(8.dp))
                Text("扫描 PC 配对二维码", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            }
        }

        // Manual Connection Form
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(CardDark)
                .border(1.dp, CardBorder, RoundedCornerShape(16.dp))
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text("手动配置（双地址自动切换）", color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)

            val fieldColors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = AccentCyan,
                unfocusedBorderColor = CardBorder,
                focusedTextColor = TextPrimary,
                unfocusedTextColor = TextPrimary,
                focusedLabelColor = AccentCyan,
                unfocusedLabelColor = TextMuted
            )

            OutlinedTextField(
                value = lanUrl,
                onValueChange = { lanUrl = it },
                label = { Text("局域网地址（在家直连，自动绕过代理）", fontSize = 12.sp) },
                placeholder = { Text("http://192.168.0.101:9765", color = TextMuted) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                colors = fieldColors
            )

            OutlinedTextField(
                value = tsUrl,
                onValueChange = { tsUrl = it },
                label = { Text("Tailscale 外网地址（出门自动切换）", fontSize = 12.sp) },
                placeholder = { Text("http://100.78.105.103:9765", color = TextMuted) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                colors = fieldColors
            )

            OutlinedTextField(
                value = token,
                onValueChange = { token = it },
                label = { Text("访问密钥（Auth Token）", fontSize = 12.sp) },
                singleLine = true,
                visualTransformation = if (showToken) VisualTransformation.None else PasswordVisualTransformation(),
                trailingIcon = {
                    IconButton(onClick = { showToken = !showToken }) {
                        Icon(
                            if (showToken) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                            contentDescription = null,
                            tint = TextMuted
                        )
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                colors = fieldColors
            )

            if (statusText != null) {
                Text(
                    statusText!!,
                    color = if (statusOk) AccentGreen else AccentRed,
                    fontSize = 12.sp,
                    fontFamily = FontFamily.Monospace
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                    enabled = !testing,
                    onClick = {
                        val l = normalizeServerUrl(lanUrl)
                        val s = normalizeServerUrl(tsUrl)
                        lanUrl = l; tsUrl = s
                        testing = true
                        statusText = "正在分别探测局域网与 Tailscale..."
                        scope.launch {
                            val (lanP, tsP) = client.probeEachRoute(l, s, token.trim())
                            testing = false
                            val parts = buildList {
                                if (lanP != null) add(if (lanP.ok) "局域网 ${lanP.latencyMs}ms ✓" else "局域网失败(${lanP.error})")
                                if (tsP != null) add(if (tsP.ok) "Tailscale ${tsP.latencyMs}ms ✓" else "Tailscale失败(${tsP.error})")
                            }
                            statusOk = (lanP?.ok == true) || (tsP?.ok == true)
                            statusText = if (parts.isEmpty()) "请先填写至少一个地址" else parts.joinToString("\n")
                        }
                    },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    if (testing) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = AccentCyan)
                    } else {
                        Text("测试双线路", color = TextPrimary, fontSize = 13.sp)
                    }
                }

                Button(
                    enabled = !testing && (lanUrl.isNotBlank() || tsUrl.isNotBlank()),
                    onClick = {
                        prefs.lanUrl = lanUrl
                        prefs.tsUrl = tsUrl
                        prefs.authToken = token
                        onPaired()
                    },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = AccentGreen, contentColor = BgDark)
                ) {
                    Text("保存并进入", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                }
            }
        }

        Text(
            "安全提示：PC 端严格只读运行，不回写电脑进度或修改视频文件；所有播放列表、收藏与续播断点均保存在手机本地。",
            color = TextMuted,
            fontSize = 12.sp,
            lineHeight = 18.sp
        )
    }
}
