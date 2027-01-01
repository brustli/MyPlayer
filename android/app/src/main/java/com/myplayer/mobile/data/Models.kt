package com.myplayer.mobile.data

import android.net.Uri
import kotlin.math.floor

enum class RouteKind(val label: String) {
    LAN("局域网"),
    TAILSCALE("Tailscale"),
    OFFLINE("离线")
}

enum class WanPolicy(val key: String, val label: String) {
    AUTO("auto", "智能自动（≤3M 原画，>3M 自动 720p）"),
    DIRECT("direct", "始终原画直出（Zero GPU）"),
    P720("720p", "外网固定 720p · 2.5M"),
    P480("480p", "外网固定 480p · 1.0M");

    companion object {
        fun fromKey(k: String?): WanPolicy = entries.firstOrNull { it.key == k } ?: AUTO
    }
}

enum class LayoutMode(val key: String, val label: String) {
    LARGE("large", "单列大图"),
    GRID("grid", "双列"),
    LIST("list", "列表");

    fun next(): LayoutMode = when (this) {
        LARGE -> GRID
        GRID -> LIST
        LIST -> LARGE
    }

    companion object {
        fun fromKey(k: String?): LayoutMode = entries.firstOrNull { it.key == k } ?: LARGE
    }
}

enum class StreamQuality(val apiProfile: String, val label: String, val subtitle: String) {
    DIRECT("direct", "原画直出", "零转码，局域网与低码率外网首选"),
    REMUX("remux", "Remux", "视频零重编码，解决极少数 .ts 拖动偏移"),
    P720("720p", "720p 硬编", "PC GPU 实时硬编 · 2.5 Mbps，外网流畅均衡"),
    P480("480p", "480p 硬编", "弱网 / DERP 中转 / 省流专用 · 1.0 Mbps")
}

enum class SortOption(val key: String, val label: String) {
    ADDED("added", "最近加入"),
    NAME("name", "文件名"),
    DURATION("duration", "时长"),
    SIZE("size", "体积"),
    MODIFIED("modified", "修改时间")
}

data class TagItem(
    val id: String,
    val name: String,
    val count: Int = 0
)

data class SourceItem(
    val id: String,
    val name: String,
    val status: String,
    val videoCount: Int,
    val folders: List<String>
)

data class VideoItem(
    val id: String,
    val name: String,
    val ext: String,
    val size: Long,
    val modifiedMs: Double,
    val addedAt: String,
    val duration: Double,
    val width: Int,
    val height: Int,
    val bitrateMbps: Double,
    val sourceId: String,
    val sourceName: String,
    val relativePath: String,
    val folder: String,
    val revision: Int,
    val availability: String,
    val pcFavorite: Boolean,
    val candidate: Boolean,
    val tags: List<TagItem>,
    val hasCover: Boolean,
    val coverVersion: String
) {
    val isVertical: Boolean
        get() = height > width && width > 0

    val resBadge: String
        get() {
            val maxDim = maxOf(width, height)
            return when {
                maxDim >= 3800 -> "4K"
                maxDim >= 2500 -> "2K"
                maxDim >= 1800 -> "1080p"
                maxDim >= 1200 -> "720p"
                else -> ""
            }
        }
}

data class VideoPage(
    val total: Int,
    val offset: Int,
    val limit: Int,
    val items: List<VideoItem>
)

data class RefreshSummary(
    val totalVideos: Int,
    val dbVideos: Int,
    val diskExtraVideos: Int,
    val addedSinceLast: Int,
    val sourcesScanned: Int,
    val elapsedMs: Long
)

data class HealthInfo(
    val version: String,
    val videoCount: Int,
    val sourceCount: Int,
    val hwEncoder: String,
    val activeTranscodes: Int
)

data class ActiveRoute(
    val baseUrl: String,
    val kind: RouteKind,
    val latencyMs: Long,
    val health: HealthInfo
)

data class SingleProbe(
    val url: String,
    val ok: Boolean,
    val latencyMs: Long,
    val error: String? = null
)

data class HlsSession(
    val sessionId: String,
    val videoId: String,
    val profile: String,
    val encoder: String,
    val startSec: Double,
    val duration: Double,
    val playlistUrl: String
)

data class PairingPayload(
    val lanUrl: String,
    val tsUrl: String,
    val token: String
)

fun parsePairingUri(raw: String): PairingPayload? {
    val trimmed = raw.trim()
    if (!trimmed.startsWith("myplayer://pair", ignoreCase = true)) return null
    val uri = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return null
    val lan = uri.getQueryParameter("l")?.trim().orEmpty()
    val ts = uri.getQueryParameter("s")?.trim().orEmpty()
    val tok = uri.getQueryParameter("t")?.trim().orEmpty()
    if (lan.isEmpty() && ts.isEmpty()) return null
    return PairingPayload(
        lanUrl = normalizeServerUrl(lan),
        tsUrl = normalizeServerUrl(ts),
        token = tok
    )
}

fun normalizeServerUrl(input: String): String {
    val trimmed = input.trim().trimEnd('/')
    if (trimmed.isEmpty()) return ""
    return if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) {
        trimmed
    } else {
        "http://$trimmed"
    }
}

fun formatDuration(seconds: Double): String {
    val total = maxOf(0L, floor(if (seconds.isFinite()) seconds else 0.0).toLong())
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) {
        "%d:%02d:%02d".format(h, m, s)
    } else {
        "%02d:%02d".format(m, s)
    }
}

fun formatFileSize(bytes: Long): String {
    val mb = bytes.toDouble() / (1024.0 * 1024.0)
    return if (mb >= 1024.0) {
        "%.1fGB".format(mb / 1024.0)
    } else {
        "%.0fMB".format(mb)
    }
}
