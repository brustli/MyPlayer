package com.myplayer.mobile.network

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.myplayer.mobile.data.ActiveRoute
import com.myplayer.mobile.data.AppPreferences
import com.myplayer.mobile.data.HealthInfo
import com.myplayer.mobile.data.HlsSession
import com.myplayer.mobile.data.RefreshSummary
import com.myplayer.mobile.data.RouteKind
import com.myplayer.mobile.data.SingleProbe
import com.myplayer.mobile.data.SourceItem
import com.myplayer.mobile.data.TagItem
import com.myplayer.mobile.data.VideoItem
import com.myplayer.mobile.data.VideoPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.Proxy
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Dual-address LAN + Tailscale HTTP client modeled after SaveHubClient.
 * Explicitly enforces Proxy.NO_PROXY so phone rule-mode VPN proxies never hijack LAN IP traffic.
 */
class MyPlayerClient(
    private val context: Context,
    private val prefs: AppPreferences
) {
    private val fastClient: OkHttpClient = OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY)
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(5000, TimeUnit.MILLISECONDS)
        .writeTimeout(5000, TimeUnit.MILLISECONDS)
        .build()

    // Shared authenticated client for REST API, Coil covers, Sprite downloads, and Media3 ExoPlayer.
    val mediaClient: OkHttpClient = OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            val token = prefs.authToken
            val req = if (token.isNotBlank()) {
                chain.request().newBuilder()
                    .header("Authorization", "Bearer $token")
                    .build()
            } else {
                chain.request()
            }
            chain.proceed(req)
        }
        .build()

    private val spriteCacheDir: File = File(context.cacheDir, "sprites").apply { mkdirs() }

    private fun classifyRoute(url: String, lanUrl: String, tsUrl: String): RouteKind {
        val clean = url.trimEnd('/')
        if (clean.equals(lanUrl.trimEnd('/'), ignoreCase = true)) return RouteKind.LAN
        if (clean.equals(tsUrl.trimEnd('/'), ignoreCase = true)) return RouteKind.TAILSCALE
        val host = clean.toHttpUrlOrNull()?.host.orEmpty()
        if (host.startsWith("100.")) return RouteKind.TAILSCALE
        return RouteKind.LAN
    }

    private fun probeSingleSync(baseUrl: String, token: String, lanUrl: String, tsUrl: String): ActiveRoute {
        val clean = baseUrl.trim().trimEnd('/')
        val t0 = System.nanoTime()
        val reqBuilder = Request.Builder().url("$clean/api/health").get()
        if (token.isNotBlank()) reqBuilder.header("Authorization", "Bearer $token")
        fastClient.newCall(reqBuilder.build()).execute().use { resp ->
            val latencyMs = ((System.nanoTime() - t0) / 1_000_000L).coerceAtLeast(1L)
            if (resp.code == 401) throw IOException("HTTP 401（访问密钥错误）")
            if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
            val obj = JSONObject(resp.body?.string().orEmpty())
            val health = HealthInfo(
                version = obj.optString("version", ""),
                videoCount = obj.optInt("videoCount", 0),
                sourceCount = obj.optInt("sourceCount", 0),
                hwEncoder = obj.optString("hwEncoder", ""),
                activeTranscodes = obj.optInt("activeTranscodes", 0)
            )
            return ActiveRoute(
                baseUrl = clean,
                kind = classifyRoute(clean, lanUrl, tsUrl),
                latencyMs = latencyMs,
                health = health
            )
        }
    }

    /**
     * Races LAN URL and Tailscale URL concurrently and returns the first reachable endpoint immediately.
     */
    suspend fun probeBestRoute(
        lanUrl: String = prefs.lanUrl,
        tsUrl: String = prefs.tsUrl,
        token: String = prefs.authToken
    ): Result<ActiveRoute> = withContext(Dispatchers.IO) {
        val candidates = listOf(lanUrl, tsUrl)
            .map { it.trim().trimEnd('/') }
            .filter { it.isNotBlank() }
            .distinct()
        if (candidates.isEmpty()) {
            return@withContext Result.failure(IOException("请先扫码配对或填写 PC 地址"))
        }
        if (candidates.size == 1) {
            return@withContext runCatching { probeSingleSync(candidates[0], token, lanUrl, tsUrl) }
        }

        val winner = AtomicReference<ActiveRoute?>(null)
        val authErr = AtomicReference<IOException?>(null)
        val lastErr = AtomicReference<Exception?>(null)
        val doneOne = CountDownLatch(1)
        val doneAll = CountDownLatch(candidates.size)

        for (candidate in candidates) {
            Thread({
                try {
                    val res = probeSingleSync(candidate, token, lanUrl, tsUrl)
                    if (winner.compareAndSet(null, res)) {
                        doneOne.countDown()
                    }
                } catch (e: IOException) {
                    if (e.message?.contains("401") == true) {
                        authErr.compareAndSet(null, e)
                    }
                    lastErr.set(e)
                } catch (e: Exception) {
                    lastErr.set(e)
                } finally {
                    doneAll.countDown()
                    if (doneAll.count == 0L) doneOne.countDown()
                }
            }, "MyPlayerProbe").start()
        }

        doneOne.await(5, TimeUnit.SECONDS)
        winner.get()?.let { return@withContext Result.success(it) }
        doneAll.await(2, TimeUnit.SECONDS)
        winner.get()?.let { return@withContext Result.success(it) }
        authErr.get()?.let { return@withContext Result.failure(it) }
        Result.failure(lastErr.get() ?: IOException("局域网与 Tailscale 均无法连接"))
    }

    suspend fun probeEachRoute(lanUrl: String, tsUrl: String, token: String): Pair<SingleProbe?, SingleProbe?> =
        withContext(Dispatchers.IO) {
            val lanJob = if (lanUrl.isNotBlank()) async {
                runCatching { probeSingleSync(lanUrl, token, lanUrl, tsUrl) }.fold(
                    onSuccess = { SingleProbe(lanUrl, true, it.latencyMs) },
                    onFailure = { SingleProbe(lanUrl, false, 0, it.message) }
                )
            } else null
            val tsJob = if (tsUrl.isNotBlank()) async {
                runCatching { probeSingleSync(tsUrl, token, lanUrl, tsUrl) }.fold(
                    onSuccess = { SingleProbe(tsUrl, true, it.latencyMs) },
                    onFailure = { SingleProbe(tsUrl, false, 0, it.message) }
                )
            } else null
            Pair(lanJob?.await(), tsJob?.await())
        }

    suspend fun listSources(baseUrl: String): List<SourceItem> = withContext(Dispatchers.IO) {
        val req = Request.Builder().url("${baseUrl.trimEnd('/')}/api/sources").get().build()
        mediaClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("加载来源失败 HTTP ${resp.code}")
            val arr = JSONObject(resp.body?.string().orEmpty()).optJSONArray("sources") ?: JSONArray()
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                val fArr = o.optJSONArray("folders") ?: JSONArray()
                SourceItem(
                    id = o.optString("id"),
                    name = o.optString("name"),
                    status = o.optString("status"),
                    videoCount = o.optInt("videoCount"),
                    folders = List(fArr.length()) { j -> fArr.optString(j) }
                )
            }
        }
    }

    suspend fun listTags(baseUrl: String): List<TagItem> = withContext(Dispatchers.IO) {
        val req = Request.Builder().url("${baseUrl.trimEnd('/')}/api/tags").get().build()
        mediaClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("加载标签失败 HTTP ${resp.code}")
            val arr = JSONObject(resp.body?.string().orEmpty()).optJSONArray("tags") ?: JSONArray()
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                TagItem(id = o.optString("id"), name = o.optString("name"), count = o.optInt("count"))
            }
        }
    }

    suspend fun listVideos(
        baseUrl: String,
        sourceId: String = "",
        folder: String = "",
        tagId: String = "",
        candidateOnly: Boolean = false,
        query: String = "",
        sort: String = "added",
        offset: Int = 0,
        limit: Int = 500
    ): VideoPage = withContext(Dispatchers.IO) {
        val builder = "${baseUrl.trimEnd('/')}/api/videos".toHttpUrlOrNull()!!.newBuilder()
            .addQueryParameter("sort", sort)
            .addQueryParameter("offset", offset.toString())
            .addQueryParameter("limit", limit.toString())
        if (sourceId.isNotBlank()) builder.addQueryParameter("sourceId", sourceId)
        if (folder.isNotBlank()) builder.addQueryParameter("folder", folder)
        if (tagId.isNotBlank()) builder.addQueryParameter("tagId", tagId)
        if (candidateOnly) builder.addQueryParameter("candidate", "1")
        if (query.isNotBlank()) builder.addQueryParameter("q", query)

        val req = Request.Builder().url(builder.build()).get().build()
        mediaClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("加载视频列表失败 HTTP ${resp.code}")
            val obj = JSONObject(resp.body?.string().orEmpty())
            val arr = obj.optJSONArray("items") ?: JSONArray()
            val items = List(arr.length()) { i -> parseVideo(arr.getJSONObject(i)) }
            VideoPage(
                total = obj.optInt("total", items.size),
                offset = obj.optInt("offset", offset),
                limit = obj.optInt("limit", limit),
                items = items
            )
        }
    }

    /**
     * Triggers a read-only disk discovery pass on the PC daemon across all registered sources.
     * Gracefully returns null if connected to an older PC server without this endpoint.
     */
    suspend fun refreshLibrary(baseUrl: String): RefreshSummary? = withContext(Dispatchers.IO) {
        val emptyBody = "".toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/api/library/refresh")
            .post(emptyBody)
            .build()
        mediaClient.newCall(req).execute().use { resp ->
            if (resp.code == 404 || resp.code == 405) return@withContext null
            if (!resp.isSuccessful) throw IOException("PC 刷新扫描失败 HTTP ${resp.code}")
            val obj = JSONObject(resp.body?.string().orEmpty())
            RefreshSummary(
                totalVideos = obj.optInt("totalVideos", 0),
                dbVideos = obj.optInt("dbVideos", 0),
                diskExtraVideos = obj.optInt("diskExtraVideos", 0),
                addedSinceLast = obj.optInt("addedSinceLast", 0),
                sourcesScanned = obj.optInt("sourcesScanned", 0),
                elapsedMs = obj.optLong("elapsedMs", 0L)
            )
        }
    }

    /**
     * Fetches the full video library across pages so libraries exceeding 500 videos are never truncated.
     */
    suspend fun listAllVideos(baseUrl: String, pageSize: Int = 500): List<VideoItem> {
        val all = mutableListOf<VideoItem>()
        var offset = 0
        var pages = 0
        while (pages < 40) {
            val page = listVideos(baseUrl = baseUrl, offset = offset, limit = pageSize)
            if (page.items.isEmpty()) break
            all.addAll(page.items)
            offset += page.items.size
            pages++
            if (all.size >= page.total) break
        }
        return all
    }

    suspend fun startHls(baseUrl: String, videoId: String, profile: String, startSec: Double): HlsSession =
        withContext(Dispatchers.IO) {
            val payload = JSONObject()
                .put("profile", profile)
                .put("startSec", startSec)
                .toString()
                .toRequestBody("application/json; charset=utf-8".toMediaType())
            val req = Request.Builder()
                .url("${baseUrl.trimEnd('/')}/api/videos/$videoId/hls")
                .post(payload)
                .build()
            mediaClient.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) throw IOException("启动转码失败 HTTP ${resp.code}: $body")
                val o = JSONObject(body)
                HlsSession(
                    sessionId = o.optString("sessionId"),
                    videoId = o.optString("videoId"),
                    profile = o.optString("profile"),
                    encoder = o.optString("encoder"),
                    startSec = o.optDouble("startSec", 0.0),
                    duration = o.optDouble("duration", 0.0),
                    playlistUrl = o.optString("playlistUrl")
                )
            }
        }

    suspend fun deleteHls(baseUrl: String, sessionId: String) = withContext(Dispatchers.IO) {
        if (sessionId.isBlank() || baseUrl.isBlank()) return@withContext
        val req = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/api/hls/$sessionId")
            .delete()
            .build()
        runCatching { mediaClient.newCall(req).execute().close() }
    }

    /**
     * Fetches the 4x3 (12-frame) JPEG scrub sprite sheet with persistent local disk cache.
     */
    suspend fun fetchSpriteBitmap(baseUrl: String, videoId: String, revision: Int): Bitmap? =
        withContext(Dispatchers.IO) {
            val cacheFile = File(spriteCacheDir, "${videoId}_r${revision}.jpg")
            if (cacheFile.exists() && cacheFile.length() > 500) {
                BitmapFactory.decodeFile(cacheFile.absolutePath)?.let { return@withContext it }
            }
            val req = Request.Builder()
                .url("${baseUrl.trimEnd('/')}/api/videos/$videoId/sprite")
                .get()
                .build()
            mediaClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@withContext null
                val bytes = resp.body?.bytes() ?: return@withContext null
                if (bytes.size < 500) return@withContext null
                runCatching { cacheFile.writeBytes(bytes) }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }
        }

    fun clearSpriteCache() {
        spriteCacheDir.listFiles()?.forEach { it.delete() }
    }

    fun coverUrl(baseUrl: String, video: VideoItem): String =
        "${baseUrl.trimEnd('/')}/api/videos/${video.id}/cover?v=${video.coverVersion}"

    fun directStreamUrl(baseUrl: String, videoId: String): String =
        "${baseUrl.trimEnd('/')}/api/videos/$videoId/stream"

    private fun parseVideo(o: JSONObject): VideoItem {
        val tArr = o.optJSONArray("tags") ?: JSONArray()
        val tags = List(tArr.length()) { i ->
            val t = tArr.getJSONObject(i)
            TagItem(id = t.optString("id"), name = t.optString("name"))
        }
        return VideoItem(
            id = o.optString("id"),
            name = o.optString("name"),
            ext = o.optString("ext"),
            size = o.optLong("size", 0L),
            modifiedMs = o.optDouble("modifiedMs", 0.0),
            addedAt = o.optString("addedAt"),
            duration = o.optDouble("duration", 0.0),
            width = o.optInt("width", 0),
            height = o.optInt("height", 0),
            bitrateMbps = o.optDouble("bitrateMbps", 0.0),
            sourceId = o.optString("sourceId"),
            sourceName = o.optString("sourceName"),
            relativePath = o.optString("relativePath"),
            folder = o.optString("folder"),
            revision = o.optInt("revision", 1),
            availability = o.optString("availability", "available"),
            pcFavorite = o.optBoolean("favorite", false),
            candidate = o.optBoolean("candidate", false),
            tags = tags,
            hasCover = o.optBoolean("hasCover", false),
            coverVersion = o.optString("coverVersion")
        )
    }
}
