package com.myplayer.mobile

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import coil.ImageLoader
import coil.disk.DiskCache
import coil.memory.MemoryCache
import com.myplayer.mobile.data.ActiveRoute
import com.myplayer.mobile.data.AppPreferences
import com.myplayer.mobile.data.SourceItem
import com.myplayer.mobile.data.StreamQuality
import com.myplayer.mobile.data.TagItem
import com.myplayer.mobile.data.VideoItem
import com.myplayer.mobile.data.parsePairingUri
import com.myplayer.mobile.network.MyPlayerClient
import com.myplayer.mobile.ui.LibraryScreen
import com.myplayer.mobile.ui.PairScreen
import com.myplayer.mobile.ui.PlayerLaunchRequest
import com.myplayer.mobile.ui.PlayerScreen
import com.myplayer.mobile.ui.SettingsScreen
import com.myplayer.mobile.ui.rememberLibraryBrowseState
import com.myplayer.mobile.ui.theme.BgDark
import com.myplayer.mobile.ui.theme.MyPlayerTheme
import kotlinx.coroutines.launch
import java.io.File

private enum class AppScreen { PAIR, HOME, PLAYER, SETTINGS }

class MainActivity : ComponentActivity() {
    private lateinit var prefs: AppPreferences
    private lateinit var client: MyPlayerClient
    private lateinit var imageLoader: ImageLoader

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = AppPreferences(applicationContext)
        client = MyPlayerClient(applicationContext, prefs)
        imageLoader = ImageLoader.Builder(applicationContext)
            .okHttpClient { client.mediaClient }
            .memoryCache { MemoryCache.Builder(applicationContext).maxSizePercent(0.20).build() }
            .diskCache {
                DiskCache.Builder()
                    .directory(File(applicationContext.cacheDir, "covers_cache"))
                    .maxSizeBytes(128L * 1024L * 1024L)
                    .build()
            }
            .crossfade(true)
            .build()

        handlePairIntent(intent)

        setContent {
            MyPlayerTheme {
                MyPlayerApp(
                    activity = this,
                    prefs = prefs,
                    client = client,
                    imageLoader = imageLoader
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handlePairIntent(intent)
    }

    private fun handlePairIntent(intent: Intent?) {
        val data = intent?.dataString ?: return
        val parsed = parsePairingUri(data) ?: return
        prefs.lanUrl = parsed.lanUrl
        prefs.tsUrl = parsed.tsUrl
        prefs.authToken = parsed.token
    }
}

@Composable
private fun MyPlayerApp(
    activity: ComponentActivity,
    prefs: AppPreferences,
    client: MyPlayerClient,
    imageLoader: ImageLoader
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }

    var screen by remember {
        mutableStateOf(if (prefs.hasConnectionConfig()) AppScreen.HOME else AppScreen.PAIR)
    }
    var activeRoute by remember { mutableStateOf<ActiveRoute?>(null) }
    var probing by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var sources by remember { mutableStateOf<List<SourceItem>>(emptyList()) }
    var tags by remember { mutableStateOf<List<TagItem>>(emptyList()) }
    var videos by remember { mutableStateOf<List<VideoItem>>(emptyList()) }
    var playlist by remember { mutableStateOf(prefs.getPlaylist()) }
    var favRevision by remember { mutableIntStateOf(0) }
    var resumeRevision by remember { mutableIntStateOf(0) }
    var privacyRevision by remember { mutableIntStateOf(0) }
    var playerLaunch by remember { mutableStateOf<PlayerLaunchRequest?>(null) }
    val libraryBrowseState = rememberLibraryBrowseState()

    // Apply or clear FLAG_SECURE (hides recent-apps thumbnail & blocks screenshots when Privacy Mode is ON)
    LaunchedEffect(privacyRevision) {
        if (prefs.privacyMode && prefs.privacyFlagSecure) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
    }

    fun showMessage(msg: String) {
        scope.launch {
            snackbarHostState.currentSnackbarData?.dismiss()
            snackbarHostState.showSnackbar(msg)
        }
    }

    fun updatePlaylist(next: List<String>) {
        val cleaned = next.distinct()
        playlist = cleaned
        prefs.savePlaylist(cleaned)
    }

    fun refreshRouteAndLibrary(
        silent: Boolean = false,
        triggerDiskScan: Boolean = false,
        userInitiated: Boolean = false
    ) {
        if (!prefs.hasConnectionConfig()) {
            screen = AppScreen.PAIR
            return
        }
        if (refreshing && userInitiated) return
        scope.launch {
            probing = !userInitiated || activeRoute == null
            if (userInitiated) refreshing = true
            if (!silent && !userInitiated) loadError = null
            val prevCount = videos.size
            val res = client.probeBestRoute()
            res.onSuccess { route ->
                activeRoute = route
                probing = false
                runCatching {
                    val scanRes = if (triggerDiskScan) {
                        runCatching { client.refreshLibrary(route.baseUrl) }.getOrNull()
                    } else null
                    val s = client.listSources(route.baseUrl)
                    val t = client.listTags(route.baseUrl)
                    val allVideos = client.listAllVideos(route.baseUrl)
                    sources = s
                    tags = t
                    videos = allVideos
                    loadError = null
                    if (userInitiated) {
                        val diff = allVideos.size - prevCount
                        val msg = when {
                            diff > 0 -> "已刷新 · 新增 $diff 部视频（共 ${allVideos.size} 部）"
                            diff < 0 -> "已刷新 · 视频库已更新（共 ${allVideos.size} 部）"
                            scanRes != null && scanRes.addedSinceLast > 0 -> "已扫描 · 新增 ${scanRes.addedSinceLast} 部视频（共 ${allVideos.size} 部）"
                            else -> "已是最新（共 ${allVideos.size} 部）"
                        }
                        showMessage(msg)
                    }
                }.onFailure { err ->
                    val msg = err.message ?: "加载视频库失败"
                    if (videos.isEmpty()) loadError = msg
                    if (userInitiated) showMessage("刷新失败：$msg")
                }
            }.onFailure { err ->
                probing = false
                val msg = err.message ?: "无法连接到 PC 服务端"
                if (videos.isEmpty()) {
                    activeRoute = null
                    loadError = msg
                }
                if (userInitiated) showMessage("连接失败：$msg")
            }
            refreshing = false
        }
    }

    // Initial load when entering HOME
    LaunchedEffect(screen) {
        if (screen == AppScreen.HOME && activeRoute == null && !probing) {
            refreshRouteAndLibrary()
        }
    }

    // Auto re-probe when switching Wi-Fi <-> 4G/5G/Tailscale VPN
    DisposableEffect(activity) {
        val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (prefs.hasConnectionConfig()) {
                    scope.launch {
                        client.probeBestRoute().onSuccess { route ->
                            activeRoute = route
                            if (videos.isEmpty()) refreshRouteAndLibrary(silent = true)
                        }
                    }
                }
            }
        }
        val req = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        runCatching { cm?.registerNetworkCallback(req, callback) }
        onDispose { runCatching { cm?.unregisterNetworkCallback(callback) } }
    }

    BackHandler(enabled = screen != AppScreen.HOME && screen != AppScreen.PAIR) {
        screen = AppScreen.HOME
        resumeRevision++
    }

    Scaffold(
        containerColor = BgDark,
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { padding ->
        val mod = if (screen == AppScreen.PLAYER) {
            Modifier.fillMaxSize().background(BgDark)
        } else {
            Modifier.fillMaxSize().background(BgDark).statusBarsPadding().padding(padding)
        }
        Box(modifier = mod) {
            when (screen) {
                AppScreen.PAIR -> PairScreen(
                    prefs = prefs,
                    client = client,
                    onPaired = {
                        activeRoute = null
                        libraryBrowseState.resetFilters()
                        scope.launch { libraryBrowseState.resetAllScrollToTop() }
                        screen = AppScreen.HOME
                        refreshRouteAndLibrary()
                    }
                )

                AppScreen.SETTINGS -> SettingsScreen(
                    prefs = prefs,
                    client = client,
                    imageLoader = imageLoader,
                    onBack = { screen = AppScreen.HOME },
                    onOpenPair = { screen = AppScreen.PAIR },
                    onPrivacyChanged = { privacyRevision++ },
                    onShowMessage = ::showMessage
                )

                AppScreen.HOME -> LibraryScreen(
                    prefs = prefs,
                    client = client,
                    imageLoader = imageLoader,
                    browseState = libraryBrowseState,
                    activeRoute = activeRoute,
                    probing = probing,
                    refreshing = refreshing,
                    loadError = loadError,
                    sources = sources,
                    tags = tags,
                    videos = videos,
                    playlist = playlist,
                    favRevision = favRevision,
                    resumeRevision = resumeRevision,
                    privacyRevision = privacyRevision,
                    onRefresh = { refreshRouteAndLibrary(triggerDiskScan = true, userInitiated = true) },
                    onOpenSettings = { screen = AppScreen.SETTINGS },
                    onOpenPair = { screen = AppScreen.PAIR },
                    onToggleFavorite = { video ->
                        val nowFav = prefs.toggleFavorite(video)
                        favRevision++
                        showMessage(if (nowFav) "★ 已加入手机收藏夹" else "☆ 已移出收藏夹")
                    },
                    onAddToPlaylistEnd = { video ->
                        if (playlist.contains(video.id)) {
                            showMessage("该视频已在播放列表中")
                        } else {
                            updatePlaylist(playlist + video.id)
                            showMessage("已加入播放列表队尾")
                        }
                    },
                    onSetPlayNext = { video ->
                        val curId = playerLaunch?.videoId
                        val filtered = playlist.filterNot { it == video.id }.toMutableList()
                        if (curId != null && curId != video.id) {
                            val idx = filtered.indexOf(curId)
                            if (idx >= 0) filtered.add(idx + 1, video.id) else filtered.add(0, video.id)
                        } else {
                            filtered.add(0, video.id)
                        }
                        updatePlaylist(filtered)
                        showMessage("已设为下一部播放")
                    },
                    onRemoveFromPlaylist = { id ->
                        updatePlaylist(playlist.filterNot { it == id })
                    },
                    onClearPlaylist = {
                        updatePlaylist(emptyList())
                        showMessage("已清空播放列表")
                    },
                    onClearResume = { id ->
                        prefs.clearResumeSec(id)
                        resumeRevision++
                        showMessage("已清除本机续播断点")
                    },
                    onOpenPlayer = { req ->
                        if (!playlist.contains(req.videoId)) {
                            updatePlaylist(listOf(req.videoId) + playlist)
                        }
                        playerLaunch = req
                        screen = AppScreen.PLAYER
                    }
                )

                AppScreen.PLAYER -> {
                    val req = playerLaunch
                    val route = activeRoute
                    if (req == null || route == null) {
                        screen = AppScreen.HOME
                    } else {
                        PlayerScreen(
                            activity = activity,
                            prefs = prefs,
                            client = client,
                            activeRoute = route,
                            videos = videos,
                            playlist = playlist,
                            initialRequest = req,
                            favRevision = favRevision,
                            privacyRevision = privacyRevision,
                            onToggleFavorite = { video ->
                                val nowFav = prefs.toggleFavorite(video)
                                favRevision++
                                showMessage(if (nowFav) "★ 已加入手机收藏夹" else "☆ 已移出收藏夹")
                            },
                            onRemoveFromPlaylist = { id ->
                                updatePlaylist(playlist.filterNot { it == id })
                            },
                            onClearPlaylist = { curId ->
                                updatePlaylist(listOf(curId))
                                showMessage("已清空其他待播条目")
                            },
                            onShowMessage = ::showMessage,
                            onExit = {
                                resumeRevision++
                                screen = AppScreen.HOME
                            }
                        )
                    }
                }
            }
        }
    }
}
