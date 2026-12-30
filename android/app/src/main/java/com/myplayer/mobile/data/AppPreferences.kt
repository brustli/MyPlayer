package com.myplayer.mobile.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

class AppPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("myplayer_mobile_prefs", Context.MODE_PRIVATE)

    var lanUrl: String
        get() = prefs.getString("lan_url", "").orEmpty()
        set(value) { prefs.edit().putString("lan_url", normalizeServerUrl(value)).apply() }

    var tsUrl: String
        get() = prefs.getString("ts_url", "").orEmpty()
        set(value) { prefs.edit().putString("ts_url", normalizeServerUrl(value)).apply() }

    var authToken: String
        get() = prefs.getString("auth_token", "").orEmpty()
        set(value) { prefs.edit().putString("auth_token", value.trim()).apply() }

    var wanPolicy: WanPolicy
        get() = WanPolicy.fromKey(prefs.getString("wan_policy", WanPolicy.AUTO.key))
        set(value) { prefs.edit().putString("wan_policy", value.key).apply() }

    var bufferSec: Int
        get() = prefs.getInt("buffer_sec", 45).coerceIn(15, 120)
        set(value) { prefs.edit().putInt("buffer_sec", value.coerceIn(15, 120)).apply() }

    var layoutMode: LayoutMode
        get() = LayoutMode.fromKey(prefs.getString("layout_mode", LayoutMode.LARGE.key))
        set(value) { prefs.edit().putString("layout_mode", value.key).apply() }

    var defaultInlineMuted: Boolean
        get() = prefs.getBoolean("default_inline_muted", true)
        set(value) { prefs.edit().putBoolean("default_inline_muted", value).apply() }

    // Privacy Mode (blur covers, video frames, and optional titles; hold to peek, release to re-blur)
    var privacyMode: Boolean
        get() = prefs.getBoolean("privacy_mode", false)
        set(value) { prefs.edit().putBoolean("privacy_mode", value).apply() }

    var privacyBlurLevel: Int
        get() = prefs.getInt("privacy_blur_level", 65).coerceIn(10, 100)
        set(value) { prefs.edit().putInt("privacy_blur_level", value.coerceIn(10, 100)).apply() }

    var privacyBlurTitle: Boolean
        get() = prefs.getBoolean("privacy_blur_title", true)
        set(value) { prefs.edit().putBoolean("privacy_blur_title", value).apply() }

    var privacyFlagSecure: Boolean
        get() = prefs.getBoolean("privacy_flag_secure", true)
        set(value) { prefs.edit().putBoolean("privacy_flag_secure", value).apply() }

    fun hasConnectionConfig(): Boolean = lanUrl.isNotBlank() || tsUrl.isNotBlank()

    // Plan A: Mobile-only favorite overrides layered over PC read-only favorite state.
    private fun getStringSetCopy(key: String): MutableSet<String> =
        prefs.getStringSet(key, emptySet())?.toMutableSet() ?: mutableSetOf()

    fun isFavorite(video: VideoItem): Boolean {
        val added = prefs.getStringSet("fav_added", emptySet()) ?: emptySet()
        val removed = prefs.getStringSet("fav_removed", emptySet()) ?: emptySet()
        return when {
            added.contains(video.id) -> true
            removed.contains(video.id) -> false
            else -> video.pcFavorite
        }
    }

    fun toggleFavorite(video: VideoItem): Boolean {
        val next = !isFavorite(video)
        val added = getStringSetCopy("fav_added")
        val removed = getStringSetCopy("fav_removed")
        if (next) {
            removed.remove(video.id)
            if (!video.pcFavorite) added.add(video.id) else added.remove(video.id)
        } else {
            added.remove(video.id)
            if (video.pcFavorite) removed.add(video.id) else removed.remove(video.id)
        }
        prefs.edit()
            .putStringSet("fav_added", added)
            .putStringSet("fav_removed", removed)
            .apply()
        return next
    }

    // Mobile-local resume points (never sent back to PC).
    fun getResumeMap(): Map<String, Double> {
        val raw = prefs.getString("resume_map_json", "{}").orEmpty()
        return runCatching {
            val obj = JSONObject(raw)
            val out = mutableMapOf<String, Double>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                out[k] = obj.optDouble(k, 0.0)
            }
            out
        }.getOrDefault(emptyMap())
    }

    fun getResumeSec(videoId: String): Double = getResumeMap()[videoId] ?: 0.0

    fun saveResumeSec(videoId: String, sec: Double, duration: Double) {
        val map = getResumeMap().toMutableMap()
        if (sec < 5.0 || (duration > 10.0 && sec >= duration - 5.0)) {
            map.remove(videoId)
        } else {
            map[videoId] = sec
        }
        val obj = JSONObject()
        for ((k, v) in map) obj.put(k, v)
        prefs.edit().putString("resume_map_json", obj.toString()).apply()
    }

    fun clearResumeSec(videoId: String) {
        val map = getResumeMap().toMutableMap()
        map.remove(videoId)
        val obj = JSONObject()
        for ((k, v) in map) obj.put(k, v)
        prefs.edit().putString("resume_map_json", obj.toString()).apply()
    }

    fun clearAllResume() {
        prefs.edit().remove("resume_map_json").apply()
    }

    // Mobile-local Play Queue (ordered video IDs).
    fun getPlaylist(): List<String> {
        val raw = prefs.getString("playlist_json", "[]").orEmpty()
        return runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
        }.getOrDefault(emptyList())
    }

    fun savePlaylist(ids: List<String>) {
        val arr = JSONArray()
        ids.distinct().forEach { arr.put(it) }
        prefs.edit().putString("playlist_json", arr.toString()).apply()
    }
}
