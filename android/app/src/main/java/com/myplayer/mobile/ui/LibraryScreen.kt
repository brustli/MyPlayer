package com.myplayer.mobile.ui

import android.graphics.Bitmap
import android.view.LayoutInflater
import androidx.annotation.OptIn
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.QueueMusic
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.VerticalAlignTop
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.VolumeOff
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import coil.ImageLoader
import coil.compose.AsyncImage
import com.myplayer.mobile.R
import com.myplayer.mobile.data.ActiveRoute
import com.myplayer.mobile.data.AppPreferences
import com.myplayer.mobile.data.LayoutMode
import com.myplayer.mobile.data.RouteKind
import com.myplayer.mobile.data.SortOption
import com.myplayer.mobile.data.SourceItem
import com.myplayer.mobile.data.StreamQuality
import com.myplayer.mobile.data.TagItem
import com.myplayer.mobile.data.VideoItem
import com.myplayer.mobile.data.WanPolicy
import com.myplayer.mobile.data.formatDuration
import com.myplayer.mobile.data.formatFileSize
import com.myplayer.mobile.network.MyPlayerClient
import com.myplayer.mobile.ui.theme.AccentAmber
import com.myplayer.mobile.ui.theme.AccentCyan
import com.myplayer.mobile.ui.theme.AccentGreen
import com.myplayer.mobile.ui.theme.AccentRed
import com.myplayer.mobile.ui.theme.BgDark
import com.myplayer.mobile.ui.theme.CardBorder
import com.myplayer.mobile.ui.theme.CardDark
import com.myplayer.mobile.ui.theme.ChipBg
import com.myplayer.mobile.ui.theme.TextMuted
import com.myplayer.mobile.ui.theme.TextPrimary
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

data class PlayerLaunchRequest(
    val videoId: String,
    val forceStartFromZero: Boolean = false,
    val explicitStartSec: Double? = null,
    val forcedQuality: StreamQuality? = null
)

class LibraryBrowseState(
    val largeListState: LazyListState,
    val gridState: LazyGridState,
    val compactListState: LazyListState
) {
    var searchOpen by mutableStateOf(false)
    var query by mutableStateOf("")
    var filterMode by mutableStateOf("all")
    var selectedSourceId by mutableStateOf("")
    var selectedFolder by mutableStateOf("")
    var selectedTagId by mutableStateOf("")
    var sortOption by mutableStateOf(SortOption.ADDED)

    // Records the last filter/sort/search key applied so re-entering LibraryScreen from
    // PlayerScreen/SettingsScreen NEVER resets scroll, while genuine filter changes DO jump to top.
    var lastAppliedFilterKey by mutableStateOf<String?>(null)

    fun currentFilterKey(): String =
        "$filterMode|$selectedSourceId|$selectedFolder|$selectedTagId|${sortOption.name}|${query.trim().lowercase()}"

    suspend fun resetAllScrollToTop() {
        largeListState.scrollToItem(0)
        gridState.scrollToItem(0)
        compactListState.scrollToItem(0)
    }

    fun resetFilters() {
        searchOpen = false
        query = ""
        filterMode = "all"
        selectedSourceId = ""
        selectedFolder = ""
        selectedTagId = ""
        sortOption = SortOption.ADDED
        lastAppliedFilterKey = null
    }
}

@Composable
fun rememberLibraryBrowseState(): LibraryBrowseState {
    val largeListState = rememberLazyListState()
    val gridState = rememberLazyGridState()
    val compactListState = rememberLazyListState()
    return remember(largeListState, gridState, compactListState) {
        LibraryBrowseState(
            largeListState = largeListState,
            gridState = gridState,
            compactListState = compactListState
        )
    }
}

@OptIn(UnstableApi::class)
@kotlin.OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun LibraryScreen(
    prefs: AppPreferences,
    client: MyPlayerClient,
    imageLoader: ImageLoader,
    browseState: LibraryBrowseState,
    activeRoute: ActiveRoute?,
    probing: Boolean,
    refreshing: Boolean,
    loadError: String?,
    sources: List<SourceItem>,
    tags: List<TagItem>,
    videos: List<VideoItem>,
    playlist: List<String>,
    favRevision: Int,
    resumeRevision: Int,
    privacyRevision: Int,
    onRefresh: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenPair: () -> Unit,
    onToggleFavorite: (VideoItem) -> Unit,
    onAddToPlaylistEnd: (VideoItem) -> Unit,
    onSetPlayNext: (VideoItem) -> Unit,
    onRemoveFromPlaylist: (String) -> Unit,
    onClearPlaylist: () -> Unit,
    onClearResume: (String) -> Unit,
    onOpenPlayer: (PlayerLaunchRequest) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val privacyMode = remember(privacyRevision) { prefs.privacyMode }
    val privacyBlurLevel = remember(privacyRevision) { prefs.privacyBlurLevel }
    val privacyBlurTitle = remember(privacyRevision) { prefs.privacyBlurTitle }

    // Per-card hold-to-peek state (only the currently held card unblurs; released -> instant re-blur!)
    var peekingVideoId by remember { mutableStateOf<String?>(null) }
    var peekingQueueId by remember { mutableStateOf<String?>(null) }

    // Force-reblur immediately whenever the app goes to background
    DisposableEffect(context) {
        val owner = context as? LifecycleOwner
        val obs = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
                peekingVideoId = null
                peekingQueueId = null
            }
        }
        owner?.lifecycle?.addObserver(obs)
        onDispose { owner?.lifecycle?.removeObserver(obs) }
    }

    var layoutMode by remember { mutableStateOf(prefs.layoutMode) }

    // Bottom sheets
    var showSourceSheet by remember { mutableStateOf(false) }
    var showTagSheet by remember { mutableStateOf(false) }
    var showSortSheet by remember { mutableStateOf(false) }
    var showPlaylistSheet by remember { mutableStateOf(false) }
    var menuVideo by remember { mutableStateOf<VideoItem?>(null) }

    // 12-frame Sprite Scrubbing state
    var scrubVideoId by remember { mutableStateOf<String?>(null) }
    var scrubBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var scrubLoading by remember { mutableStateOf(false) }
    var scrubFrame by remember { mutableIntStateOf(0) }

    // Large-Card Inline Playback state (strictly single reusable ExoPlayer!)
    var inlineVideoId by remember { mutableStateOf<String?>(null) }
    var inlinePlaying by remember { mutableStateOf(false) }
    var inlineMuted by remember { mutableStateOf(prefs.defaultInlineMuted) }
    var inlinePositionSec by remember { mutableDoubleStateOf(0.0) }
    var inlineHlsSessionId by remember { mutableStateOf<String?>(null) }

    val largeListState = browseState.largeListState
    val gridState = browseState.gridState
    val compactListState = browseState.compactListState

    // Reset scroll to top ONLY when filter/sort/search genuinely changes (NOT when returning from Player/Settings)
    val filterKey = browseState.currentFilterKey()
    LaunchedEffect(filterKey) {
        val prev = browseState.lastAppliedFilterKey
        browseState.lastAppliedFilterKey = filterKey
        if (prev != null && prev != filterKey) {
            browseState.resetAllScrollToTop()
        }
    }

    // Floating Back-to-Top button visibility (Option B: appear while scrolling past threshold, auto-hide after 3s idle)
    val pastTopThreshold by remember(layoutMode, browseState) {
        derivedStateOf {
            when (layoutMode) {
                LayoutMode.LARGE -> largeListState.firstVisibleItemIndex >= 2
                LayoutMode.GRID -> gridState.firstVisibleItemIndex >= 4
                LayoutMode.LIST -> compactListState.firstVisibleItemIndex >= 6
            }
        }
    }
    val isListScrolling by remember(layoutMode, browseState) {
        derivedStateOf {
            when (layoutMode) {
                LayoutMode.LARGE -> largeListState.isScrollInProgress
                LayoutMode.GRID -> gridState.isScrollInProgress
                LayoutMode.LIST -> compactListState.isScrollInProgress
            }
        }
    }
    var showBackToTop by remember { mutableStateOf(false) }
    var returningToTop by remember { mutableStateOf(false) }

    LaunchedEffect(isListScrolling, pastTopThreshold, returningToTop) {
        if (!pastTopThreshold || returningToTop) {
            showBackToTop = false
        } else if (isListScrolling) {
            showBackToTop = true
        } else if (showBackToTop) {
            delay(3_000)
            showBackToTop = false
        }
    }

    val inlinePlayer = remember {
        val extractors = DefaultExtractorsFactory()
            .setConstantBitrateSeekingEnabled(true)
            .setConstantBitrateSeekingAlwaysEnabled(true)
        val dsFactory = OkHttpDataSource.Factory(client.mediaClient)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15_000, 30_000, 1_200, 2_500)
            .build()
        ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dsFactory, extractors))
            .setLoadControl(loadControl)
            .build()
    }

    fun stopInlinePlayback() {
        val vid = inlineVideoId
        val pos = inlinePlayer.currentPosition / 1000.0
        if (vid != null) {
            videos.firstOrNull { it.id == vid }?.let { v ->
                prefs.saveResumeSec(v.id, pos, v.duration)
            }
        }
        val oldHls = inlineHlsSessionId
        inlineHlsSessionId = null
        if (oldHls != null && activeRoute != null) {
            scope.launch { client.deleteHls(activeRoute.baseUrl, oldHls) }
        }
        inlinePlayer.stop()
        inlinePlayer.clearMediaItems()
        inlineVideoId = null
        inlinePlaying = false
    }

    fun startInlinePlayback(video: VideoItem, explicitStartSec: Double? = null) {
        val route = activeRoute ?: return
        scrubVideoId = null
        scrubBitmap = null

        if (inlineVideoId == video.id) {
            if (inlinePlayer.isPlaying) {
                inlinePlayer.pause()
                inlinePlaying = false
            } else {
                inlinePlayer.play()
                inlinePlaying = true
            }
            return
        }

        stopInlinePlayback()
        inlineVideoId = video.id
        inlineMuted = prefs.defaultInlineMuted
        inlinePlayer.volume = if (inlineMuted) 0f else 1f
        val startSec = explicitStartSec ?: prefs.getResumeSec(video.id).takeIf { it > 5.0 } ?: 0.0
        inlinePositionSec = startSec

        val useTranscode = route.kind == RouteKind.TAILSCALE &&
            ((prefs.wanPolicy == WanPolicy.P720) ||
                (prefs.wanPolicy == WanPolicy.P480) ||
                (prefs.wanPolicy == WanPolicy.AUTO && video.bitrateMbps > 3.0))

        if (useTranscode) {
            val prof = if (prefs.wanPolicy == WanPolicy.P480) "480p" else "720p"
            scope.launch {
                runCatching { client.startHls(route.baseUrl, video.id, prof, startSec) }
                    .onSuccess { sess ->
                        if (inlineVideoId != video.id) {
                            client.deleteHls(route.baseUrl, sess.sessionId)
                            return@onSuccess
                        }
                        inlineHlsSessionId = sess.sessionId
                        inlinePlayer.setMediaItem(MediaItem.fromUri("${route.baseUrl}${sess.playlistUrl}"))
                        inlinePlayer.prepare()
                        inlinePlayer.playWhenReady = true
                        inlinePlaying = true
                    }
                    .onFailure {
                        inlinePlayer.setMediaItem(MediaItem.fromUri(client.directStreamUrl(route.baseUrl, video.id)))
                        inlinePlayer.prepare()
                        if (startSec > 0) inlinePlayer.seekTo((startSec * 1000).toLong())
                        inlinePlayer.playWhenReady = true
                        inlinePlaying = true
                    }
            }
        } else {
            inlinePlayer.setMediaItem(MediaItem.fromUri(client.directStreamUrl(route.baseUrl, video.id)))
            inlinePlayer.prepare()
            if (startSec > 0) inlinePlayer.seekTo((startSec * 1000).toLong())
            inlinePlayer.playWhenReady = true
            inlinePlaying = true
        }
    }

    fun startScrub(video: VideoItem) {
        val route = activeRoute ?: return
        if (scrubVideoId == video.id) {
            scrubVideoId = null
            scrubBitmap = null
            return
        }
        stopInlinePlayback()
        scrubVideoId = video.id
        scrubBitmap = null
        scrubFrame = 3
        scrubLoading = true
        scope.launch {
            val bmp = client.fetchSpriteBitmap(route.baseUrl, video.id, video.revision)
            if (scrubVideoId == video.id) {
                scrubBitmap = bmp
                scrubLoading = false
            }
        }
    }

    LaunchedEffect(inlineVideoId, inlinePlaying) {
        while (inlineVideoId != null && inlinePlaying) {
            val pos = inlinePlayer.currentPosition / 1000.0
            if (pos >= 0) inlinePositionSec = pos
            delay(300)
        }
    }

    LaunchedEffect(largeListState, inlineVideoId, layoutMode) {
        if (layoutMode != LayoutMode.LARGE || inlineVideoId == null) return@LaunchedEffect
        snapshotFlow { largeListState.layoutInfo.visibleItemsInfo.map { it.key } }
            .collect { visibleKeys ->
                val cur = inlineVideoId
                if (cur != null && visibleKeys.isNotEmpty() && !visibleKeys.contains(cur)) {
                    stopInlinePlayback()
                }
            }
    }

    DisposableEffect(Unit) {
        onDispose {
            stopInlinePlayback()
            inlinePlayer.release()
        }
    }

    val resumeMap = remember(resumeRevision) { prefs.getResumeMap() }
    val filtered = remember(
        videos,
        browseState.query,
        browseState.filterMode,
        browseState.selectedSourceId,
        browseState.selectedFolder,
        browseState.selectedTagId,
        browseState.sortOption,
        favRevision
    ) {
        videos.filter { v ->
            if (browseState.filterMode == "favorite" && !prefs.isFavorite(v)) return@filter false
            if (browseState.filterMode == "candidate" && !v.candidate) return@filter false
            if (browseState.selectedSourceId.isNotBlank() && v.sourceId != browseState.selectedSourceId) return@filter false
            if (browseState.selectedFolder.isNotBlank() && !v.folder.equals(browseState.selectedFolder, ignoreCase = true) && !v.folder.startsWith("${browseState.selectedFolder}/", ignoreCase = true)) return@filter false
            if (browseState.selectedTagId.isNotBlank() && v.tags.none { it.id == browseState.selectedTagId }) return@filter false
            if (browseState.query.isNotBlank() && !v.name.contains(browseState.query.trim(), ignoreCase = true)) return@filter false
            true
        }.let { list ->
            when (browseState.sortOption) {
                SortOption.NAME -> list.sortedBy { it.name.lowercase() }
                SortOption.DURATION -> list.sortedByDescending { it.duration }
                SortOption.SIZE -> list.sortedByDescending { it.size }
                SortOption.MODIFIED -> list.sortedByDescending { it.modifiedMs }
                SortOption.ADDED -> list.sortedByDescending { it.addedAt }
            }
        }
    }

    fun scrollToTopSmoothly() {
        stopInlinePlayback()
        scrubVideoId = null
        scrubBitmap = null
        peekingVideoId = null
        returningToTop = true
        scope.launch {
            try {
                when (layoutMode) {
                    LayoutMode.LARGE -> {
                        if (largeListState.firstVisibleItemIndex > 15) {
                            largeListState.scrollToItem(8)
                        }
                        largeListState.animateScrollToItem(0)
                    }

                    LayoutMode.GRID -> {
                        if (gridState.firstVisibleItemIndex > 24) {
                            gridState.scrollToItem(12)
                        }
                        gridState.animateScrollToItem(0)
                    }

                    LayoutMode.LIST -> {
                        if (compactListState.firstVisibleItemIndex > 30) {
                            compactListState.scrollToItem(15)
                        }
                        compactListState.animateScrollToItem(0)
                    }
                }
            } finally {
                returningToTop = false
            }
        }
    }

    val favCount = remember(videos, favRevision) { videos.count { prefs.isFavorite(it) } }
    val currentSource = sources.firstOrNull { it.id == browseState.selectedSourceId }
    val currentTag = tags.firstOrNull { it.id == browseState.selectedTagId }

    Column(modifier = Modifier.fillMaxSize().background(BgDark)) {
        // Top Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text("MyPlayer", color = TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                val (badgeColor, badgeText) = when {
                    probing -> AccentCyan to "探测中"
                    activeRoute == null -> AccentRed to "离线"
                    activeRoute.kind == RouteKind.LAN -> AccentGreen to "局域网 ${activeRoute.latencyMs}ms"
                    else -> AccentCyan to "Tailscale ${activeRoute.latencyMs}ms"
                }
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(badgeColor.copy(alpha = 0.14f))
                        .border(1.dp, badgeColor.copy(alpha = 0.4f), RoundedCornerShape(999.dp))
                        .clickable { onRefresh() }
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(badgeColor))
                    Text(badgeText, color = TextPrimary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (privacyMode) {
                    // Subtle indicator jumping to Settings (never 1-tap toggle off to avoid accidental reveal!)
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(AccentAmber.copy(alpha = 0.16f))
                            .border(1.dp, AccentAmber.copy(alpha = 0.45f), RoundedCornerShape(999.dp))
                            .clickable { stopInlinePlayback(); onOpenSettings() }
                            .padding(horizontal = 7.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Icon(Icons.Default.VisibilityOff, contentDescription = "隐私模式已开启", tint = AccentAmber, modifier = Modifier.size(13.dp))
                        Text("隐私", color = AccentAmber, fontSize = 12.sp)
                    }
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(ChipBg)
                        .border(1.dp, CardBorder, RoundedCornerShape(8.dp))
                        .clickable { showPlaylistSheet = true }
                        .padding(horizontal = 7.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(Icons.AutoMirrored.Filled.QueueMusic, contentDescription = "播放列表", tint = TextPrimary, modifier = Modifier.size(16.dp))
                    Text(playlist.size.toString(), color = TextPrimary, fontSize = 12.sp)
                }
                IconButton(onClick = onRefresh, enabled = !refreshing, modifier = Modifier.size(38.dp)) {
                    if (refreshing) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(17.dp),
                            strokeWidth = 2.dp,
                            color = AccentCyan
                        )
                    } else {
                        Icon(Icons.Default.Refresh, contentDescription = "刷新视频库", tint = TextPrimary, modifier = Modifier.size(21.dp))
                    }
                }
                IconButton(onClick = { browseState.searchOpen = !browseState.searchOpen }, modifier = Modifier.size(38.dp)) {
                    Icon(Icons.Default.Search, contentDescription = "搜索", tint = TextPrimary, modifier = Modifier.size(21.dp))
                }
                IconButton(onClick = { stopInlinePlayback(); onOpenSettings() }, modifier = Modifier.size(38.dp)) {
                    Icon(Icons.Default.Settings, contentDescription = "设置", tint = TextPrimary, modifier = Modifier.size(21.dp))
                }
            }
        }

        if (browseState.searchOpen) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = browseState.query,
                    onValueChange = { browseState.query = it },
                    placeholder = { Text("搜索视频文件名...", color = TextMuted, fontSize = 13.sp) },
                    singleLine = true,
                    trailingIcon = {
                        if (browseState.query.isNotEmpty()) {
                            IconButton(onClick = { browseState.query = "" }) {
                                Icon(Icons.Default.Close, contentDescription = "清除", tint = TextMuted)
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = AccentCyan,
                        unfocusedBorderColor = CardBorder,
                        focusedTextColor = TextPrimary,
                        unfocusedTextColor = TextPrimary
                    )
                )
            }
        }

        // Quick Filter Chips
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterPill("全部", browseState.filterMode == "all") { browseState.filterMode = "all" }
            FilterPill("★ 收藏 ($favCount)", browseState.filterMode == "favorite", activeColor = AccentAmber) { browseState.filterMode = "favorite" }
            FilterPill("◆ 候选", browseState.filterMode == "candidate") { browseState.filterMode = "candidate" }
            FilterPill(
                label = when {
                    browseState.selectedFolder.isNotBlank() -> "📁 ${browseState.selectedFolder}"
                    currentSource != null -> "📁 ${currentSource.name}"
                    else -> "📁 来源 ▾"
                },
                selected = browseState.selectedSourceId.isNotBlank()
            ) { showSourceSheet = true }
            FilterPill(
                label = currentTag?.let { "🏷 ${it.name}" } ?: "🏷 标签 ▾",
                selected = browseState.selectedTagId.isNotBlank()
            ) { showTagSheet = true }
        }

        // Sort & Layout Strip
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                if (privacyMode) "显示 ${filtered.size} 部（按住卡片可临时看清）" else "显示 ${filtered.size} / ${videos.size} 部",
                color = TextMuted,
                fontSize = 12.sp
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SmallChip("${browseState.sortOption.label} ▾", false) { showSortSheet = true }
                SmallChip(layoutMode.label, layoutMode == LayoutMode.LARGE) {
                    val anchorIdx = when (layoutMode) {
                        LayoutMode.LARGE -> largeListState.firstVisibleItemIndex
                        LayoutMode.GRID -> gridState.firstVisibleItemIndex
                        LayoutMode.LIST -> compactListState.firstVisibleItemIndex
                    }
                    stopInlinePlayback()
                    scrubVideoId = null
                    scrubBitmap = null
                    peekingVideoId = null
                    showBackToTop = false
                    val nextLayout = layoutMode.next()
                    layoutMode = nextLayout
                    prefs.layoutMode = nextLayout
                    val targetIdx = if (filtered.isEmpty()) 0 else anchorIdx.coerceIn(0, filtered.lastIndex)
                    scope.launch {
                        when (nextLayout) {
                            LayoutMode.LARGE -> largeListState.scrollToItem(targetIdx)
                            LayoutMode.GRID -> gridState.scrollToItem(targetIdx)
                            LayoutMode.LIST -> compactListState.scrollToItem(targetIdx)
                        }
                    }
                }
            }
        }

        // Main Content Area (Pull-to-Refresh + auto-hiding floating Back-to-Top button)
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = onRefresh,
            modifier = Modifier.weight(1f).fillMaxWidth()
        ) {
            when {
                activeRoute == null && loadError != null -> {
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text("无法连接到 PC 服务端", color = TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                            Text(loadError, color = TextMuted, fontSize = 13.sp)
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = onRefresh,
                                    colors = ButtonDefaults.buttonColors(containerColor = AccentCyan, contentColor = BgDark)
                                ) {
                                    Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("重试探测")
                                }
                                OutlinedButton(onClick = onOpenPair) {
                                    Text("检查连接配置", color = TextPrimary)
                                }
                            }
                        }
                    }
                }

                probing && videos.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = AccentCyan)
                    }
                }

                filtered.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("没有符合条件的视频", color = TextMuted, fontSize = 14.sp)
                            OutlinedButton(onClick = {
                                browseState.query = ""
                                browseState.filterMode = "all"
                                browseState.selectedSourceId = ""
                                browseState.selectedFolder = ""
                                browseState.selectedTagId = ""
                            }) { Text("重置筛选", color = AccentCyan) }
                        }
                    }
                }

                layoutMode == LayoutMode.LARGE -> {
                    LazyColumn(
                        state = largeListState,
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 76.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        modifier = Modifier.fillMaxSize()
                    ) {
                        items(filtered, key = { it.id }) { video ->
                            val isPeeking = peekingVideoId == video.id
                            LargeVideoCard(
                                video = video,
                                coverUrl = activeRoute?.let { client.coverUrl(it.baseUrl, video) },
                                imageLoader = imageLoader,
                                isFavorite = prefs.isFavorite(video),
                                inQueue = playlist.contains(video.id),
                                resumeSec = resumeMap[video.id] ?: 0.0,
                                defaultInlineMuted = prefs.defaultInlineMuted,
                                privacyMode = privacyMode,
                                privacyBlurLevel = privacyBlurLevel,
                                privacyBlurTitle = privacyBlurTitle,
                                isPeeking = isPeeking,
                                onPeekingChange = { active ->
                                    peekingVideoId = if (active) video.id else if (peekingVideoId == video.id) null else peekingVideoId
                                },
                                isInlineActive = inlineVideoId == video.id,
                                inlinePlaying = inlinePlaying,
                                inlineMuted = inlineMuted,
                                inlinePositionSec = inlinePositionSec,
                                inlinePlayer = inlinePlayer,
                                isScrubActive = scrubVideoId == video.id,
                                scrubBitmap = scrubBitmap,
                                scrubLoading = scrubLoading,
                                scrubFrame = scrubFrame,
                                onOpenFull = {
                                    stopInlinePlayback()
                                    onOpenPlayer(PlayerLaunchRequest(video.id))
                                },
                                onOpenMenu = { menuVideo = video },
                                onStartInline = { startInlinePlayback(video) },
                                onStopInline = { stopInlinePlayback() },
                                onToggleInlineMute = {
                                    inlineMuted = !inlineMuted
                                    inlinePlayer.volume = if (inlineMuted) 0f else 1f
                                },
                                onHandoffInline = {
                                    val sec = inlinePlayer.currentPosition / 1000.0
                                    stopInlinePlayback()
                                    onOpenPlayer(PlayerLaunchRequest(video.id, explicitStartSec = sec))
                                },
                                onToggleScrub = { startScrub(video) },
                                onScrubFrameChange = { scrubFrame = it },
                                onPlayFromScrubInline = { sec -> startInlinePlayback(video, explicitStartSec = sec) },
                                onPlayFromScrubFull = { sec ->
                                    scrubVideoId = null
                                    scrubBitmap = null
                                    onOpenPlayer(PlayerLaunchRequest(video.id, explicitStartSec = sec))
                                }
                            )
                        }
                    }
                }

                layoutMode == LayoutMode.GRID -> {
                    LazyVerticalGrid(
                        state = gridState,
                        columns = GridCells.Fixed(2),
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 76.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxSize()
                    ) {
                        items(filtered, key = { it.id }) { video ->
                            GridVideoCard(
                                video = video,
                                coverUrl = activeRoute?.let { client.coverUrl(it.baseUrl, video) },
                                imageLoader = imageLoader,
                                isFavorite = prefs.isFavorite(video),
                                inQueue = playlist.contains(video.id),
                                resumeSec = resumeMap[video.id] ?: 0.0,
                                privacyMode = privacyMode,
                                privacyBlurLevel = privacyBlurLevel,
                                privacyBlurTitle = privacyBlurTitle,
                                isPeeking = peekingVideoId == video.id,
                                onPeekingChange = { active ->
                                    peekingVideoId = if (active) video.id else if (peekingVideoId == video.id) null else peekingVideoId
                                },
                                isScrubActive = scrubVideoId == video.id,
                                scrubBitmap = scrubBitmap,
                                scrubLoading = scrubLoading,
                                scrubFrame = scrubFrame,
                                onClick = { onOpenPlayer(PlayerLaunchRequest(video.id)) },
                                onOpenMenu = { menuVideo = video },
                                onToggleScrub = { startScrub(video) },
                                onScrubFrameChange = { scrubFrame = it }
                            )
                        }
                    }
                }

                else -> {
                    LazyColumn(
                        state = compactListState,
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 76.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxSize()
                    ) {
                        items(filtered, key = { it.id }) { video ->
                            CompactVideoRow(
                                video = video,
                                coverUrl = activeRoute?.let { client.coverUrl(it.baseUrl, video) },
                                imageLoader = imageLoader,
                                isFavorite = prefs.isFavorite(video),
                                inQueue = playlist.contains(video.id),
                                resumeSec = resumeMap[video.id] ?: 0.0,
                                privacyMode = privacyMode,
                                privacyBlurLevel = privacyBlurLevel,
                                privacyBlurTitle = privacyBlurTitle,
                                isPeeking = peekingVideoId == video.id,
                                onPeekingChange = { active ->
                                    peekingVideoId = if (active) video.id else if (peekingVideoId == video.id) null else peekingVideoId
                                },
                                onClick = { onOpenPlayer(PlayerLaunchRequest(video.id)) },
                                onOpenMenu = { menuVideo = video }
                            )
                        }
                    }
                }
            }

            val backToTopVisible = showBackToTop &&
                pastTopThreshold &&
                scrubVideoId == null &&
                peekingVideoId == null &&
                activeRoute != null &&
                filtered.isNotEmpty()

            BackToTopButton(
                visible = backToTopVisible,
                onClick = { scrollToTopSmoothly() },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 16.dp, bottom = 20.dp)
            )
        }
    }

    // Source & Subfolder Bottom Sheet
    if (showSourceSheet) {
        ModalBottomSheet(onDismissRequest = { showSourceSheet = false }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("按 PC 来源与子目录筛选", color = TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                SheetRow("📁 全部来源 (${videos.size})", browseState.selectedSourceId.isBlank()) {
                    browseState.selectedSourceId = ""; browseState.selectedFolder = ""; showSourceSheet = false
                }
                sources.forEach { src ->
                    SheetRow("📁 ${src.name} (${src.videoCount})", browseState.selectedSourceId == src.id) {
                        browseState.selectedSourceId = src.id; browseState.selectedFolder = ""; showSourceSheet = false
                    }
                }
                if (currentSource != null && currentSource.folders.isNotEmpty()) {
                    HorizontalDivider(color = CardBorder)
                    Text("${currentSource.name} · 子目录", color = TextMuted, fontSize = 12.sp)
                    Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterPill("全部子目录", browseState.selectedFolder.isBlank()) { browseState.selectedFolder = ""; showSourceSheet = false }
                        currentSource.folders.forEach { folder ->
                            FilterPill(folder, browseState.selectedFolder == folder) { browseState.selectedFolder = folder; showSourceSheet = false }
                        }
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }

    // Tag Filter Sheet
    if (showTagSheet) {
        ModalBottomSheet(onDismissRequest = { showTagSheet = false }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("按 PC 标签筛选（只读）", color = TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                SheetRow("全部标签", browseState.selectedTagId.isBlank()) { browseState.selectedTagId = ""; showTagSheet = false }
                if (tags.isEmpty()) {
                    Text("PC 端暂未创建标签", color = TextMuted, fontSize = 13.sp)
                } else {
                    tags.forEach { tag ->
                        SheetRow("🏷 ${tag.name} (${tag.count})", browseState.selectedTagId == tag.id) {
                            browseState.selectedTagId = tag.id; showTagSheet = false
                        }
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }

    // Sort Sheet
    if (showSortSheet) {
        ModalBottomSheet(onDismissRequest = { showSortSheet = false }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("排序方式", color = TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                SortOption.entries.forEach { opt ->
                    SheetRow(opt.label, browseState.sortOption == opt) { browseState.sortOption = opt; showSortSheet = false }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }

    // Card Action Sheet (⋮ / Long-press when privacy off)
    menuVideo?.let { target ->
        val isFav = prefs.isFavorite(target)
        val resumeSec = resumeMap[target.id] ?: 0.0
        val inQ = playlist.contains(target.id)
        var peekingMenuTitle by remember(target.id) { mutableStateOf(false) }
        val blurMenuTitle = privacyMode && privacyBlurTitle && !peekingMenuTitle
        ModalBottomSheet(onDismissRequest = { menuVideo = null }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    target.name,
                    color = privacyTitleColor(TextPrimary, blurMenuTitle),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .privacyHoldToPeek(privacyMode && privacyBlurTitle, target.id) { peekingMenuTitle = it }
                        .privacyTitleBlur(blurMenuTitle, privacyBlurLevel)
                )
                Text(
                    "${target.resBadge.ifBlank { target.ext.uppercase() }} · ${formatFileSize(target.size)} · ${"%.2f".format(target.bitrateMbps)} Mbps · ${target.sourceName}",
                    color = TextMuted,
                    fontSize = 12.sp
                )
                HorizontalDivider(color = CardBorder)
                SheetRow("⏭ 下一部播放（插队到当前之后）", selected = true) {
                    menuVideo = null; onSetPlayNext(target)
                }
                SheetRow(if (inQ) "✓ 已在播放列表中（点击查看）" else "＋ 加入播放列表（队尾）", selected = false) {
                    menuVideo = null
                    if (inQ) showPlaylistSheet = true else onAddToPlaylistEnd(target)
                }
                SheetRow(if (isFav) "★ 移出手机收藏夹" else "☆ 加入手机收藏夹", selected = isFav, activeColor = AccentAmber) {
                    menuVideo = null; onToggleFavorite(target)
                }
                HorizontalDivider(color = CardBorder)
                if (layoutMode != LayoutMode.LIST) {
                    SheetRow("🎞 擦看 12 帧预览图", selected = false) {
                        menuVideo = null; startScrub(target)
                    }
                }
                SheetRow("▶ 从头播放（原画直出）", selected = false) {
                    menuVideo = null; stopInlinePlayback(); onOpenPlayer(PlayerLaunchRequest(target.id, forceStartFromZero = true))
                }
                SheetRow("⚡ 以 720p GPU 硬编播放", selected = false) {
                    menuVideo = null; stopInlinePlayback(); onOpenPlayer(PlayerLaunchRequest(target.id, forcedQuality = StreamQuality.P720))
                }
                if (resumeSec > 5.0) {
                    SheetRow("✕ 清除手机本地断点 (${formatDuration(resumeSec)})", selected = false, activeColor = AccentRed) {
                        menuVideo = null; onClearResume(target.id)
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }

    // Play Queue Sheet
    if (showPlaylistSheet) {
        val byId = remember(videos) { videos.associateBy { it.id } }
        ModalBottomSheet(onDismissRequest = { showPlaylistSheet = false; peekingQueueId = null }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("当前播放列表 (${playlist.size})", color = TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    if (playlist.isNotEmpty()) {
                        Text(
                            "清空",
                            color = AccentRed,
                            fontSize = 13.sp,
                            modifier = Modifier.clickable { onClearPlaylist(); showPlaylistSheet = false }.padding(4.dp)
                        )
                    }
                }
                if (playlist.isEmpty()) {
                    Text("播放列表为空，点击首页视频卡片的 ⋮ 即可添加", color = TextMuted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 20.dp))
                } else {
                    LazyColumn(modifier = Modifier.height(320.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(playlist, key = { it }) { id ->
                            val item = byId[id] ?: return@items
                            val blurRowTitle = privacyMode && privacyBlurTitle && peekingQueueId != id
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(ChipBg)
                                    .privacyHoldToPeek(privacyMode && privacyBlurTitle, "q-$id") { active ->
                                        peekingQueueId = if (active) id else if (peekingQueueId == id) null else peekingQueueId
                                    }
                                    .clickable {
                                        showPlaylistSheet = false
                                        stopInlinePlayback()
                                        onOpenPlayer(PlayerLaunchRequest(item.id))
                                    }
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        item.name,
                                        color = privacyTitleColor(TextPrimary, blurRowTitle),
                                        fontSize = 13.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.privacyTitleBlur(blurRowTitle, privacyBlurLevel)
                                    )
                                    Text("${formatDuration(item.duration)} · ${formatFileSize(item.size)}", color = TextMuted, fontSize = 12.sp)
                                }
                                IconButton(onClick = { onRemoveFromPlaylist(id) }) {
                                    Icon(Icons.Default.Close, contentDescription = "移除", tint = TextMuted, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

@OptIn(UnstableApi::class)
@kotlin.OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LargeVideoCard(
    video: VideoItem,
    coverUrl: String?,
    imageLoader: ImageLoader,
    isFavorite: Boolean,
    inQueue: Boolean,
    resumeSec: Double,
    defaultInlineMuted: Boolean,
    privacyMode: Boolean,
    privacyBlurLevel: Int,
    privacyBlurTitle: Boolean,
    isPeeking: Boolean,
    onPeekingChange: (Boolean) -> Unit,
    isInlineActive: Boolean,
    inlinePlaying: Boolean,
    inlineMuted: Boolean,
    inlinePositionSec: Double,
    inlinePlayer: ExoPlayer,
    isScrubActive: Boolean,
    scrubBitmap: Bitmap?,
    scrubLoading: Boolean,
    scrubFrame: Int,
    onOpenFull: () -> Unit,
    onOpenMenu: () -> Unit,
    onStartInline: () -> Unit,
    onStopInline: () -> Unit,
    onToggleInlineMute: () -> Unit,
    onHandoffInline: () -> Unit,
    onToggleScrub: () -> Unit,
    onScrubFrameChange: (Int) -> Unit,
    onPlayFromScrubInline: (Double) -> Unit,
    onPlayFromScrubFull: (Double) -> Unit
) {
    val pct = if (resumeSec > 5.0 && video.duration > 1.0) (resumeSec / video.duration).toFloat().coerceIn(0f, 1f) else 0f
    val mediaBlurred = privacyMode && !isPeeking
    val titleBlurred = privacyMode && privacyBlurTitle && !isPeeking

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(CardDark)
            .border(1.dp, if (isPeeking) AccentCyan else CardBorder, RoundedCornerShape(16.dp))
            .privacyHoldToPeek(enabled = privacyMode && !isScrubActive, key = video.id, onPeekingChange = onPeekingChange)
            .combinedClickable(
                onClick = onOpenFull,
                onLongClick = if (privacyMode) null else onOpenMenu
            )
    ) {
        Box(modifier = Modifier.fillMaxWidth().height(205.dp).background(Color.Black)) {
            when {
                isScrubActive -> {
                    SpriteScrubOverlay(
                        video = video,
                        bitmap = scrubBitmap,
                        loading = scrubLoading,
                        frameIndex = scrubFrame,
                        showPlayButtons = true,
                        privacyMode = privacyMode,
                        privacyBlurLevel = privacyBlurLevel,
                        onFrameChange = onScrubFrameChange,
                        onClose = onToggleScrub,
                        onPlayInline = onPlayFromScrubInline,
                        onPlayFull = onPlayFromScrubFull
                    )
                }

                isInlineActive -> {
                    AndroidView(
                        factory = { ctx ->
                            (LayoutInflater.from(ctx).inflate(R.layout.player_texture_view, null) as PlayerView).apply {
                                useController = false
                                resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
                                player = inlinePlayer
                                applyVideoBlurEffect(this, mediaBlurred, privacyBlurLevel)
                            }
                        },
                        update = { pv ->
                            pv.player = inlinePlayer
                            applyVideoBlurEffect(pv, mediaBlurred, privacyBlurLevel)
                        },
                        modifier = Modifier.fillMaxSize().clickable { onStartInline() }
                    )
                    PrivacyMediaVeil(mediaBlurred, privacyBlurLevel)

                    // Top inline status & stop
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.TopCenter)
                            .padding(8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            if (inlinePlaying) "● 卡片内播放" else "⏸ 已暂停",
                            color = AccentGreen,
                            fontSize = 12.sp,
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(Color.Black.copy(alpha = 0.72f))
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                        Text(
                            "✕ 停止",
                            color = TextPrimary,
                            fontSize = 12.sp,
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(Color.Black.copy(alpha = 0.72f))
                                .clickable { onStopInline() }
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                    // Bottom inline bar: progress + time + Mute/Unmute + Full player handoff
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.BottomCenter)
                            .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.88f))))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        val inlinePct = if (video.duration > 1.0) (inlinePositionSec / video.duration).toFloat().coerceIn(0f, 1f) else 0f
                        Box(modifier = Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(Color.White.copy(alpha = 0.25f))) {
                            Box(modifier = Modifier.fillMaxWidth(inlinePct).height(3.dp).background(AccentCyan))
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "${formatDuration(inlinePositionSec)} / ${formatDuration(video.duration)}",
                                color = Color.White,
                                fontSize = 12.sp,
                                fontFamily = FontFamily.Monospace
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(if (inlineMuted) Color.White.copy(alpha = 0.2f) else AccentCyan)
                                        .clickable { onToggleInlineMute() }
                                        .padding(horizontal = 8.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Icon(
                                        if (inlineMuted) Icons.Default.VolumeOff else Icons.Default.VolumeUp,
                                        contentDescription = "静音切换",
                                        tint = if (inlineMuted) Color.White else BgDark,
                                        modifier = Modifier.size(15.dp)
                                    )
                                    Text(
                                        if (inlineMuted) "静音" else "有声",
                                        color = if (inlineMuted) Color.White else BgDark,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium
                                    )
                                }
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(Color.White.copy(alpha = 0.2f))
                                        .clickable { onHandoffInline() }
                                        .padding(horizontal = 8.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                                ) {
                                    Icon(Icons.Default.Fullscreen, contentDescription = "完整播放", tint = Color.White, modifier = Modifier.size(15.dp))
                                    Text("完整播", color = Color.White, fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }

                else -> {
                    if (video.hasCover && coverUrl != null) {
                        AsyncImage(
                            model = coverUrl,
                            imageLoader = imageLoader,
                            contentDescription = video.name,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().privacyMediaBlur(mediaBlurred, privacyBlurLevel)
                        )
                    }
                    PrivacyMediaVeil(mediaBlurred, privacyBlurLevel)

                    Row(
                        modifier = Modifier.align(Alignment.TopStart).padding(8.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        if (video.resBadge.isNotBlank()) BadgePill(video.resBadge, AccentCyan)
                        if (video.isVertical) BadgePill("竖屏", Color(0xFFF472B6))
                        if (inQueue) BadgePill("队列", AccentCyan)
                    }
                    BadgePill(formatDuration(video.duration), Color.White, modifier = Modifier.align(Alignment.TopEnd).padding(8.dp))

                    // Bottom triggers: Inline Play + Scrub
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.BottomCenter)
                            .padding(10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .background(BgDark.copy(alpha = 0.86f))
                                .border(1.dp, AccentCyan.copy(alpha = 0.55f), RoundedCornerShape(10.dp))
                                .clickable { onStartInline() }
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(Icons.Default.PlayArrow, contentDescription = null, tint = AccentCyan, modifier = Modifier.size(16.dp))
                            Text(
                                "卡片内播 (${if (defaultInlineMuted) "静音" else "有声"})",
                                color = TextPrimary,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium
                            )
                        }
                        Text(
                            "擦看",
                            color = TextPrimary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .background(BgDark.copy(alpha = 0.86f))
                                .border(1.dp, Color.White.copy(alpha = 0.25f), RoundedCornerShape(10.dp))
                                .clickable { onToggleScrub() }
                                .padding(horizontal = 12.dp, vertical = 6.dp)
                        )
                    }

                    if (pct > 0f) {
                        Box(modifier = Modifier.fillMaxWidth().height(3.dp).align(Alignment.BottomCenter).background(Color.White.copy(alpha = 0.2f))) {
                            Box(modifier = Modifier.fillMaxWidth(pct).height(3.dp).background(AccentCyan))
                        }
                    }
                }
            }
        }

        // Card Footer
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, top = 10.dp, bottom = 10.dp, end = 4.dp),
            verticalAlignment = Alignment.Top
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    video.name,
                    color = privacyTitleColor(TextPrimary, titleBlurred),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.privacyTitleBlur(titleBlurred, privacyBlurLevel)
                )
                Spacer(Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${formatFileSize(video.size)} · ${"%.1f".format(video.bitrateMbps)}M · ${video.ext.uppercase().trimStart('.')}",
                        color = if (video.bitrateMbps > 3.0) AccentAmber else TextMuted,
                        fontSize = 12.sp
                    )
                    if (isFavorite) Text("★ 收藏", color = AccentAmber, fontSize = 12.sp)
                }
            }
            IconButton(onClick = onOpenMenu) {
                Icon(Icons.Default.MoreVert, contentDescription = "更多", tint = TextMuted)
            }
        }
    }
}

@kotlin.OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GridVideoCard(
    video: VideoItem,
    coverUrl: String?,
    imageLoader: ImageLoader,
    isFavorite: Boolean,
    inQueue: Boolean,
    resumeSec: Double,
    privacyMode: Boolean,
    privacyBlurLevel: Int,
    privacyBlurTitle: Boolean,
    isPeeking: Boolean,
    onPeekingChange: (Boolean) -> Unit,
    isScrubActive: Boolean,
    scrubBitmap: Bitmap?,
    scrubLoading: Boolean,
    scrubFrame: Int,
    onClick: () -> Unit,
    onOpenMenu: () -> Unit,
    onToggleScrub: () -> Unit,
    onScrubFrameChange: (Int) -> Unit
) {
    val pct = if (resumeSec > 5.0 && video.duration > 1.0) (resumeSec / video.duration).toFloat().coerceIn(0f, 1f) else 0f
    val mediaBlurred = privacyMode && !isPeeking
    val titleBlurred = privacyMode && privacyBlurTitle && !isPeeking

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(CardDark)
            .border(1.dp, if (isPeeking) AccentCyan else CardBorder, RoundedCornerShape(12.dp))
            .privacyHoldToPeek(enabled = privacyMode && !isScrubActive, key = video.id, onPeekingChange = onPeekingChange)
            .combinedClickable(
                onClick = onClick,
                onLongClick = if (privacyMode) null else onOpenMenu
            )
    ) {
        Box(modifier = Modifier.fillMaxWidth().height(112.dp).background(Color.Black)) {
            if (isScrubActive) {
                // 2-column grid mode: scrub-only (NO "play from here" button)
                SpriteScrubOverlay(
                    video = video,
                    bitmap = scrubBitmap,
                    loading = scrubLoading,
                    frameIndex = scrubFrame,
                    showPlayButtons = false,
                    privacyMode = privacyMode,
                    privacyBlurLevel = privacyBlurLevel,
                    onFrameChange = onScrubFrameChange,
                    onClose = onToggleScrub,
                    onPlayInline = {},
                    onPlayFull = {}
                )
            } else {
                if (video.hasCover && coverUrl != null) {
                    AsyncImage(
                        model = coverUrl,
                        imageLoader = imageLoader,
                        contentDescription = video.name,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().privacyMediaBlur(mediaBlurred, privacyBlurLevel)
                    )
                }
                PrivacyMediaVeil(mediaBlurred, privacyBlurLevel)

                Row(modifier = Modifier.align(Alignment.TopStart).padding(5.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (video.resBadge.isNotBlank()) BadgePill(video.resBadge, AccentCyan)
                    if (inQueue) BadgePill("队列", AccentCyan)
                }
                Text(
                    "擦看",
                    color = TextPrimary,
                    fontSize = 12.sp,
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(5.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color.Black.copy(alpha = 0.75f))
                        .clickable { onToggleScrub() }
                        .padding(horizontal = 6.dp, vertical = 2.dp)
                )
                BadgePill(formatDuration(video.duration), Color.White, modifier = Modifier.align(Alignment.BottomEnd).padding(5.dp))
                if (pct > 0f) {
                    Box(modifier = Modifier.fillMaxWidth().height(3.dp).align(Alignment.BottomCenter).background(Color.White.copy(alpha = 0.2f))) {
                        Box(modifier = Modifier.fillMaxWidth(pct).height(3.dp).background(AccentCyan))
                    }
                }
            }
        }
        Column(modifier = Modifier.padding(start = 8.dp, top = 6.dp, bottom = 8.dp, end = 2.dp)) {
            Row(verticalAlignment = Alignment.Top) {
                Text(
                    video.name,
                    color = privacyTitleColor(TextPrimary, titleBlurred),
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).privacyTitleBlur(titleBlurred, privacyBlurLevel)
                )
                Icon(
                    Icons.Default.MoreVert,
                    contentDescription = "更多",
                    tint = TextMuted,
                    modifier = Modifier
                        .size(22.dp)
                        .clickable { onOpenMenu() }
                        .padding(2.dp)
                )
            }
            Spacer(Modifier.height(3.dp))
            Row(modifier = Modifier.fillMaxWidth().padding(end = 6.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    "${formatFileSize(video.size)} · ${"%.1f".format(video.bitrateMbps)}M",
                    color = if (video.bitrateMbps > 3.0) AccentAmber else TextMuted,
                    fontSize = 12.sp
                )
                if (isFavorite) Text("★", color = AccentAmber, fontSize = 12.sp)
            }
        }
    }
}

@kotlin.OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CompactVideoRow(
    video: VideoItem,
    coverUrl: String?,
    imageLoader: ImageLoader,
    isFavorite: Boolean,
    inQueue: Boolean,
    resumeSec: Double,
    privacyMode: Boolean,
    privacyBlurLevel: Int,
    privacyBlurTitle: Boolean,
    isPeeking: Boolean,
    onPeekingChange: (Boolean) -> Unit,
    onClick: () -> Unit,
    onOpenMenu: () -> Unit
) {
    val pct = if (resumeSec > 5.0 && video.duration > 1.0) (resumeSec / video.duration).toFloat().coerceIn(0f, 1f) else 0f
    val mediaBlurred = privacyMode && !isPeeking
    val titleBlurred = privacyMode && privacyBlurTitle && !isPeeking

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(CardDark)
            .border(1.dp, if (isPeeking) AccentCyan else CardBorder, RoundedCornerShape(12.dp))
            .privacyHoldToPeek(enabled = privacyMode, key = video.id, onPeekingChange = onPeekingChange)
            .combinedClickable(
                onClick = onClick,
                onLongClick = if (privacyMode) null else onOpenMenu
            )
            .padding(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Box(modifier = Modifier.width(116.dp).height(66.dp).clip(RoundedCornerShape(8.dp)).background(Color.Black)) {
            if (video.hasCover && coverUrl != null) {
                AsyncImage(
                    model = coverUrl,
                    imageLoader = imageLoader,
                    contentDescription = video.name,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().privacyMediaBlur(mediaBlurred, privacyBlurLevel)
                )
            }
            PrivacyMediaVeil(mediaBlurred, privacyBlurLevel)
            BadgePill(formatDuration(video.duration), Color.White, modifier = Modifier.align(Alignment.BottomEnd).padding(4.dp))
            if (pct > 0f) {
                Box(modifier = Modifier.fillMaxWidth().height(2.5.dp).align(Alignment.BottomCenter).background(Color.White.copy(alpha = 0.2f))) {
                    Box(modifier = Modifier.fillMaxWidth(pct).height(2.5.dp).background(AccentCyan))
                }
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                video.name,
                color = privacyTitleColor(TextPrimary, titleBlurred),
                fontSize = 13.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.privacyTitleBlur(titleBlurred, privacyBlurLevel)
            )
            Spacer(Modifier.height(4.dp))
            Text(
                buildString {
                    append("${formatFileSize(video.size)} · ${"%.1f".format(video.bitrateMbps)}M")
                    if (isFavorite) append(" · ★")
                    if (inQueue) append(" · 队列")
                },
                color = TextMuted,
                fontSize = 12.sp
            )
        }
        IconButton(onClick = onOpenMenu) {
            Icon(Icons.Default.MoreVert, contentDescription = "更多", tint = TextMuted)
        }
    }
}

@Composable
private fun SpriteScrubOverlay(
    video: VideoItem,
    bitmap: Bitmap?,
    loading: Boolean,
    frameIndex: Int,
    showPlayButtons: Boolean,
    privacyMode: Boolean,
    privacyBlurLevel: Int,
    onFrameChange: (Int) -> Unit,
    onClose: () -> Unit,
    onPlayInline: (Double) -> Unit,
    onPlayFull: (Double) -> Unit
) {
    val targetSec = ((frameIndex.toDouble() / 11.0) * (video.duration - 0.5).coerceAtLeast(0.0)).coerceAtLeast(0.0)
    val imageBitmap = remember(bitmap) { bitmap?.asImageBitmap() }
    // While privacyMode is ON, scrubbing is clear ONLY while actively dragging/holding; releasing re-blurs immediately!
    var activelyScrubbing by remember(video.id) { mutableStateOf(false) }
    val scrubBlurred = privacyMode && !activelyScrubbing

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .pointerInput(video.id) {
                detectHorizontalDragGestures(
                    onDragStart = { activelyScrubbing = true },
                    onDragEnd = { activelyScrubbing = false },
                    onDragCancel = { activelyScrubbing = false }
                ) { change, _ ->
                    change.consume()
                    val ratio = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                    onFrameChange((ratio * 11f).roundToInt().coerceIn(0, 11))
                }
            }
    ) {
        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = AccentCyan)
                    Text("生成 12 帧擦看图...", color = TextMuted, fontSize = 12.sp)
                }
            }
        } else if (imageBitmap != null) {
            val cols = 4
            val rows = 3
            val tileW = imageBitmap.width / cols
            val tileH = imageBitmap.height / rows
            val col = frameIndex % cols
            val row = frameIndex / cols
            Canvas(modifier = Modifier.fillMaxSize().privacyMediaBlur(scrubBlurred, privacyBlurLevel)) {
                drawImage(
                    image = imageBitmap,
                    srcOffset = IntOffset(col * tileW, row * tileH),
                    srcSize = IntSize(tileW, tileH),
                    dstSize = IntSize(size.width.toInt(), size.height.toInt())
                )
            }
            PrivacyMediaVeil(scrubBlurred, privacyBlurLevel)
        } else {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("擦看图生成失败", color = TextMuted, fontSize = 12.sp)
            }
        }

        // Top timestamp + close
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .align(Alignment.TopCenter)
                .padding(6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                formatDuration(targetSec),
                color = AccentCyan,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(Color.Black.copy(alpha = 0.8f))
                    .padding(horizontal = 6.dp, vertical = 2.dp)
            )
            Text(
                "✕",
                color = Color.White,
                fontSize = 12.sp,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(Color.Black.copy(alpha = 0.8f))
                    .clickable { onClose() }
                    .padding(horizontal = 7.dp, vertical = 2.dp)
            )
        }

        // Bottom scrub slider (+ optional Play buttons ONLY in Large-Card mode)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .align(Alignment.BottomCenter)
                .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.88f))))
                .padding(horizontal = 8.dp, vertical = 4.dp)
        ) {
            Slider(
                value = frameIndex.toFloat(),
                onValueChange = {
                    activelyScrubbing = true
                    onFrameChange(it.roundToInt().coerceIn(0, 11))
                },
                onValueChangeFinished = { activelyScrubbing = false },
                valueRange = 0f..11f,
                steps = 10,
                modifier = Modifier.height(24.dp),
                colors = SliderDefaults.colors(thumbColor = AccentCyan, activeTrackColor = AccentCyan)
            )
            if (showPlayButtons) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(bottom = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        if (privacyMode) "按住拖动看清 (${frameIndex + 1}/12)" else "左右拖动擦看 (${frameIndex + 1}/12)",
                        color = TextMuted,
                        fontSize = 12.sp
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            "卡片播",
                            color = Color.White,
                            fontSize = 12.sp,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(Color.White.copy(alpha = 0.18f))
                                .clickable { onPlayInline(targetSec) }
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                        Text(
                            "▶ 从此处播",
                            color = BgDark,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(AccentCyan)
                                .clickable { onPlayFull(targetSec) }
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BackToTopButton(
    visible: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(180)) + scaleIn(tween(180), initialScale = 0.85f),
        exit = fadeOut(tween(220)) + scaleOut(tween(220), targetScale = 0.85f),
        modifier = modifier
    ) {
        Box(
            modifier = Modifier
                .size(46.dp)
                .shadow(8.dp, CircleShape)
                .clip(CircleShape)
                .background(CardDark.copy(alpha = 0.90f))
                .border(1.dp, AccentCyan.copy(alpha = 0.50f), CircleShape)
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Default.VerticalAlignTop,
                contentDescription = "返回顶部",
                tint = AccentCyan,
                modifier = Modifier.size(22.dp)
            )
        }
    }
}

@Composable
private fun FilterPill(
    label: String,
    selected: Boolean,
    activeColor: Color = AccentCyan,
    onClick: () -> Unit
) {
    Text(
        label,
        color = if (selected) activeColor else TextPrimary,
        fontSize = 12.sp,
        fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) activeColor.copy(alpha = 0.15f) else ChipBg)
            .border(1.dp, if (selected) activeColor.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 5.dp)
    )
}

@Composable
private fun SmallChip(label: String, active: Boolean, onClick: () -> Unit) {
    Text(
        label,
        color = if (active) AccentCyan else TextPrimary,
        fontSize = 12.sp,
        modifier = Modifier
            .clip(RoundedCornerShape(7.dp))
            .background(if (active) AccentCyan.copy(alpha = 0.15f) else ChipBg)
            .border(1.dp, if (active) AccentCyan.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(7.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 4.dp)
    )
}

@Composable
private fun BadgePill(text: String, color: Color, modifier: Modifier = Modifier) {
    Text(
        text,
        color = color,
        fontSize = 12.sp,
        fontFamily = FontFamily.Monospace,
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .background(Color.Black.copy(alpha = 0.72f))
            .padding(horizontal = 6.dp, vertical = 2.dp)
    )
}

@Composable
private fun SheetRow(
    label: String,
    selected: Boolean,
    activeColor: Color = AccentCyan,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(if (selected) activeColor.copy(alpha = 0.15f) else ChipBg)
            .border(1.dp, if (selected) activeColor.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = if (selected) activeColor else TextPrimary, fontSize = 13.sp, fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal)
    }
}
