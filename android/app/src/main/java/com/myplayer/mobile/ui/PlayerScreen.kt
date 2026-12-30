package com.myplayer.mobile.ui

import android.content.Context
import android.content.pm.ActivityInfo
import android.media.AudioManager
import android.view.LayoutInflater
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.FullscreenExit
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarBorder
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.myplayer.mobile.R
import com.myplayer.mobile.data.ActiveRoute
import com.myplayer.mobile.data.AppPreferences
import com.myplayer.mobile.data.RouteKind
import com.myplayer.mobile.data.StreamQuality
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
import kotlin.math.abs

@OptIn(UnstableApi::class)
@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerScreen(
    activity: ComponentActivity,
    prefs: AppPreferences,
    client: MyPlayerClient,
    activeRoute: ActiveRoute,
    videos: List<VideoItem>,
    playlist: List<String>,
    initialRequest: PlayerLaunchRequest,
    favRevision: Int,
    privacyRevision: Int,
    onToggleFavorite: (VideoItem) -> Unit,
    onRemoveFromPlaylist: (String) -> Unit,
    onClearPlaylist: (String) -> Unit,
    onShowMessage: (String) -> Unit,
    onExit: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val videoById = remember(videos) { videos.associateBy { it.id } }
    val activeQueueIds = remember(playlist, videos) {
        if (playlist.isNotEmpty()) playlist.filter { videoById.containsKey(it) }
        else videos.map { it.id }
    }

    val privacyMode = remember(privacyRevision) { prefs.privacyMode }
    val privacyBlurLevel = remember(privacyRevision) { prefs.privacyBlurLevel }
    val privacyBlurTitle = remember(privacyRevision) { prefs.privacyBlurTitle }
    var privacyPeeking by remember { mutableStateOf(false) }
    var peekingListItemId by remember { mutableStateOf<String?>(null) }

    // Immediately re-blur when app pauses or goes to background
    DisposableEffect(activity) {
        val obs = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
                privacyPeeking = false
                peekingListItemId = null
            }
        }
        activity.lifecycle.addObserver(obs)
        onDispose { activity.lifecycle.removeObserver(obs) }
    }

    var currentVideoId by remember { mutableStateOf(initialRequest.videoId) }
    val currentVideo = videoById[currentVideoId] ?: videos.firstOrNull() ?: return
    val currentIndex = activeQueueIds.indexOf(currentVideo.id)
    val hasPrev = currentIndex > 0
    val hasNext = currentIndex >= 0 && currentIndex < activeQueueIds.lastIndex

    var quality by remember {
        mutableStateOf(
            initialRequest.forcedQuality ?: chooseInitialQuality(activeRoute.kind, prefs.wanPolicy, currentVideo.bitrateMbps)
        )
    }
    var hlsSessionId by remember { mutableStateOf<String?>(null) }
    var hlsBaseOffsetSec by remember { mutableDoubleStateOf(0.0) }

    var isPlaying by remember { mutableStateOf(true) }
    var isBuffering by remember { mutableStateOf(true) }
    var positionSec by remember { mutableDoubleStateOf(0.0) }
    var durationSec by remember { mutableDoubleStateOf(currentVideo.duration.coerceAtLeast(1.0)) }
    var playbackError by remember { mutableStateOf<String?>(null) }

    var controlsVisible by remember { mutableStateOf(true) }
    var locked by remember { mutableStateOf(false) }
    var fullscreen by remember { mutableStateOf(false) }
    var aspectFill by remember { mutableStateOf(false) }
    var speed by remember { mutableFloatStateOf(1.0f) }
    var temp2x by remember { mutableStateOf(false) }
    var hudFlash by remember { mutableStateOf<String?>(null) }
    var draggingSeekSec by remember { mutableStateOf<Double?>(null) }
    var weakNetPrompt by remember { mutableStateOf(false) }

    // Portrait list collapsed by default (blank anti-mis-tap space below!)
    var portraitListExpanded by remember { mutableStateOf(false) }
    var showQualitySheet by remember { mutableStateOf(false) }
    var showQueueSheet by remember { mutableStateOf(false) }

    val audioManager = remember { activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

    val exoPlayer = remember {
        val maxBufMs = prefs.bufferSec * 1000
        val minBufMs = (maxBufMs / 2).coerceAtLeast(10_000)
        val extractors = DefaultExtractorsFactory()
            .setConstantBitrateSeekingEnabled(true)
            .setConstantBitrateSeekingAlwaysEnabled(true)
        val dsFactory = OkHttpDataSource.Factory(client.mediaClient)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(minBufMs, maxBufMs, 1_500, 3_000)
            .build()
        ExoPlayer.Builder(activity)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dsFactory, extractors))
            .setLoadControl(loadControl)
            .build()
    }

    fun flash(msg: String) {
        hudFlash = msg
        scope.launch {
            delay(950)
            if (hudFlash == msg) hudFlash = null
        }
    }

    fun releaseHlsSessionAsync() {
        val sid = hlsSessionId ?: return
        hlsSessionId = null
        scope.launch { client.deleteHls(activeRoute.baseUrl, sid) }
    }

    fun saveCurrentResume() {
        val v = videoById[currentVideoId] ?: return
        val cur = (hlsBaseOffsetSec + exoPlayer.currentPosition / 1000.0).coerceAtLeast(0.0)
        prefs.saveResumeSec(v.id, cur, durationSec)
    }

    fun loadVideoStream(video: VideoItem, targetQuality: StreamQuality, startAtSec: Double) {
        releaseHlsSessionAsync()
        playbackError = null
        weakNetPrompt = false
        isBuffering = true
        durationSec = video.duration.coerceAtLeast(1.0)
        val cleanStart = startAtSec.coerceIn(0.0, (video.duration - 2.0).coerceAtLeast(0.0))

        if (targetQuality == StreamQuality.DIRECT) {
            hlsBaseOffsetSec = 0.0
            positionSec = cleanStart
            exoPlayer.setMediaItem(MediaItem.fromUri(client.directStreamUrl(activeRoute.baseUrl, video.id)))
            exoPlayer.prepare()
            if (cleanStart > 1.0) exoPlayer.seekTo((cleanStart * 1000.0).toLong())
            exoPlayer.playbackParameters = PlaybackParameters(speed)
            exoPlayer.playWhenReady = true
        } else {
            hlsBaseOffsetSec = cleanStart
            positionSec = cleanStart
            exoPlayer.stop()
            scope.launch {
                runCatching { client.startHls(activeRoute.baseUrl, video.id, targetQuality.apiProfile, cleanStart) }
                    .onSuccess { sess ->
                        if (currentVideoId != video.id) {
                            client.deleteHls(activeRoute.baseUrl, sess.sessionId)
                            return@onSuccess
                        }
                        hlsSessionId = sess.sessionId
                        exoPlayer.setMediaItem(MediaItem.fromUri("${activeRoute.baseUrl}${sess.playlistUrl}"))
                        exoPlayer.prepare()
                        exoPlayer.playbackParameters = PlaybackParameters(speed)
                        exoPlayer.playWhenReady = true
                    }
                    .onFailure { err ->
                        isBuffering = false
                        playbackError = err.message ?: "启动转码流失败"
                    }
            }
        }
    }

    fun switchToVideo(targetId: String, forceZero: Boolean = false, explicitSec: Double? = null, forcedQ: StreamQuality? = null) {
        saveCurrentResume()
        val v = videoById[targetId] ?: return
        currentVideoId = v.id
        val nextQ = forcedQ ?: chooseInitialQuality(activeRoute.kind, prefs.wanPolicy, v.bitrateMbps)
        quality = nextQ
        val startSec = when {
            explicitSec != null -> explicitSec
            forceZero -> 0.0
            else -> prefs.getResumeSec(v.id).takeIf { it > 5.0 } ?: 0.0
        }
        if (startSec > 5.0 && explicitSec == null) {
            onShowMessage("已从本机断点续播 ${formatDuration(startSec)}")
        }
        loadVideoStream(v, nextQ, startSec)
    }

    fun seekToAbsolute(targetSec: Double) {
        val clamped = targetSec.coerceIn(0.0, durationSec)
        if (quality == StreamQuality.DIRECT) {
            exoPlayer.seekTo((clamped * 1000.0).toLong())
            positionSec = clamped
        } else {
            val relSec = clamped - hlsBaseOffsetSec
            val loadedDurSec = exoPlayer.duration.takeIf { it > 0 }?.div(1000.0) ?: 0.0
            if (relSec >= 0 && relSec <= loadedDurSec) {
                exoPlayer.seekTo((relSec * 1000.0).toLong())
                positionSec = clamped
            } else {
                loadVideoStream(currentVideo, quality, clamped)
            }
        }
    }

    LaunchedEffect(Unit) {
        val startSec = when {
            initialRequest.explicitStartSec != null -> initialRequest.explicitStartSec
            initialRequest.forceStartFromZero -> 0.0
            else -> prefs.getResumeSec(currentVideo.id).takeIf { it > 5.0 } ?: 0.0
        }
        if (startSec > 5.0 && initialRequest.explicitStartSec == null) {
            onShowMessage("已从本机断点续播 ${formatDuration(startSec)}")
        }
        loadVideoStream(currentVideo, quality, startSec)
    }

    DisposableEffect(exoPlayer) {
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                isBuffering = playbackState == Player.STATE_BUFFERING
                if (playbackState == Player.STATE_READY) {
                    val exoDur = exoPlayer.duration
                    if (exoDur > 0 && quality == StreamQuality.DIRECT) {
                        durationSec = exoDur / 1000.0
                    }
                    weakNetPrompt = false
                }
            }

            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
                if (!playing) saveCurrentResume()
            }

            override fun onPlayerError(error: PlaybackException) {
                isBuffering = false
                playbackError = "播放失败：${error.errorCodeName}"
            }
        }
        exoPlayer.addListener(listener)
        onDispose {
            saveCurrentResume()
            releaseHlsSessionAsync()
            exoPlayer.removeListener(listener)
            exoPlayer.release()
        }
    }

    DisposableEffect(fullscreen, currentVideo.isVertical) {
        val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
        if (fullscreen) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            activity.requestedOrientation = if (currentVideo.isVertical) {
                ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            } else {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
        onDispose {
            controller.show(WindowInsetsCompat.Type.systemBars())
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    LaunchedEffect(exoPlayer, quality, activeRoute.kind) {
        var bufferingTicks = 0
        while (true) {
            if (draggingSeekSec == null) {
                val cur = hlsBaseOffsetSec + (exoPlayer.currentPosition.coerceAtLeast(0L) / 1000.0)
                positionSec = cur.coerceIn(0.0, durationSec)
            }
            if (isBuffering && quality == StreamQuality.DIRECT && activeRoute.kind == RouteKind.TAILSCALE) {
                bufferingTicks++
                if (bufferingTicks >= 16) weakNetPrompt = true
            } else {
                bufferingTicks = 0
            }
            delay(500)
        }
    }

    LaunchedEffect(controlsVisible, isPlaying, locked) {
        if (controlsVisible && isPlaying && !locked) {
            delay(3500)
            if (draggingSeekSec == null) controlsVisible = false
        }
    }

    BackHandler {
        if (fullscreen) {
            fullscreen = false
        } else {
            saveCurrentResume()
            releaseHlsSessionAsync()
            onExit()
        }
    }

    val isFav = remember(currentVideo.id, favRevision) { prefs.isFavorite(currentVideo) }
    val displayPos = draggingSeekSec ?: positionSec
    val videoBlurred = privacyMode && !privacyPeeking
    val titleBlurred = privacyMode && privacyBlurTitle && !privacyPeeking

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark)
            .let { if (fullscreen) it else it.statusBarsPadding() }
    ) {
        val stageModifier = if (fullscreen) {
            Modifier.fillMaxSize()
        } else {
            Modifier.fillMaxWidth().height(if (currentVideo.isVertical) 340.dp else 236.dp)
        }

        Box(
            modifier = stageModifier
                .background(Color.Black)
                .pointerInput(locked, currentVideo.id, privacyMode) {
                    detectTapGestures(
                        onTap = {
                            if (!locked) controlsVisible = !controlsVisible
                        },
                        onDoubleTap = { offset ->
                            if (locked) return@detectTapGestures
                            val relX = offset.x / size.width.toFloat()
                            when {
                                relX < 0.35f -> {
                                    seekToAbsolute(positionSec - 10.0)
                                    flash("快退 -10s")
                                }
                                relX > 0.65f -> {
                                    seekToAbsolute(positionSec + 10.0)
                                    flash("快进 +10s")
                                }
                                else -> {
                                    if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play()
                                    flash(if (exoPlayer.isPlaying) "▶ 播放" else "⏸ 暂停")
                                }
                            }
                        },
                        onLongPress = {
                            if (privacyMode) {
                                // Privacy Mode ON: long-press anywhere unblurs video & title at normal speed (even if locked!)
                                privacyPeeking = true
                            } else if (!locked) {
                                temp2x = true
                                exoPlayer.playbackParameters = PlaybackParameters(2.0f)
                            }
                        },
                        onPress = {
                            try {
                                tryAwaitRelease()
                            } finally {
                                if (privacyPeeking) {
                                    privacyPeeking = false
                                }
                                if (temp2x) {
                                    temp2x = false
                                    exoPlayer.playbackParameters = PlaybackParameters(speed)
                                }
                            }
                        }
                    )
                }
                .pointerInput(locked, durationSec) {
                    var dragMode = ""
                    var accumX = 0f
                    var startSec = 0.0
                    detectDragGestures(
                        onDragStart = {
                            if (locked) return@detectDragGestures
                            dragMode = ""
                            accumX = 0f
                            startSec = positionSec
                        },
                        onDragEnd = {
                            if (dragMode == "seek") {
                                draggingSeekSec?.let { seekToAbsolute(it) }
                                draggingSeekSec = null
                            }
                            dragMode = ""
                        },
                        onDragCancel = {
                            draggingSeekSec = null
                            dragMode = ""
                        },
                        onDrag = { change, dragAmount ->
                            if (locked) return@detectDragGestures
                            change.consume()
                            if (dragMode.isEmpty()) {
                                dragMode = if (abs(dragAmount.x) > abs(dragAmount.y)) {
                                    "seek"
                                } else if (change.position.x < size.width / 2f) {
                                    "brightness"
                                } else {
                                    "volume"
                                }
                            }
                            when (dragMode) {
                                "seek" -> {
                                    accumX += dragAmount.x
                                    val deltaSec = (accumX / size.width.toFloat()) * 120.0
                                    val target = (startSec + deltaSec).coerceIn(0.0, durationSec)
                                    draggingSeekSec = target
                                    flash("${formatDuration(target)} / ${formatDuration(durationSec)}")
                                }
                                "brightness" -> {
                                    val lp = activity.window.attributes
                                    val cur = if (lp.screenBrightness < 0f) 0.5f else lp.screenBrightness
                                    val next = (cur - dragAmount.y / size.height.toFloat()).coerceIn(0.05f, 1.0f)
                                    lp.screenBrightness = next
                                    activity.window.attributes = lp
                                    flash("☀ 亮度 ${(next * 100).toInt()}%")
                                }
                                "volume" -> {
                                    val maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                                    val curVol = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
                                    val step = if (dragAmount.y < -18f) 1 else if (dragAmount.y > 18f) -1 else 0
                                    if (step != 0) {
                                        val nextVol = (curVol + step).coerceIn(0, maxVol)
                                        audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, nextVol, 0)
                                        flash("🔊 音量 ${(nextVol * 100 / maxVol)}%")
                                    }
                                }
                            }
                        }
                    )
                }
        ) {
            // TextureView-backed PlayerView so GPU RenderEffect blurs live moving video frames at 60fps!
            AndroidView(
                factory = { ctx ->
                    (LayoutInflater.from(ctx).inflate(R.layout.player_texture_view, null) as PlayerView).apply {
                        useController = false
                        keepScreenOn = true
                        player = exoPlayer
                        applyVideoBlurEffect(this, videoBlurred, privacyBlurLevel)
                    }
                },
                update = { view ->
                    view.resizeMode = if (aspectFill) AspectRatioFrameLayout.RESIZE_MODE_ZOOM else AspectRatioFrameLayout.RESIZE_MODE_FIT
                    applyVideoBlurEffect(view, videoBlurred, privacyBlurLevel)
                },
                modifier = Modifier.fillMaxSize()
            )

            // Veil sits directly above video, BELOW HUD controls (so buttons & timecode stay sharp!)
            PrivacyMediaVeil(videoBlurred, privacyBlurLevel)

            if (isBuffering && playbackError == null) {
                CircularProgressIndicator(color = AccentCyan, modifier = Modifier.align(Alignment.Center).size(36.dp))
            }

            if (playbackError != null) {
                Column(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .clip(RoundedCornerShape(12.dp))
                        .background(BgDark.copy(alpha = 0.9f))
                        .padding(16.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(playbackError!!, color = AccentRed, fontSize = 13.sp)
                    Text(
                        "改用 720p GPU 硬编重试",
                        color = BgDark,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(AccentCyan)
                            .clickable {
                                quality = StreamQuality.P720
                                loadVideoStream(currentVideo, StreamQuality.P720, positionSec)
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp)
                    )
                }
            }

            if (temp2x) {
                Text(
                    "2.0x 倍速播放中 ⏩",
                    color = AccentCyan,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .padding(top = 12.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(Color.Black.copy(alpha = 0.78f))
                        .padding(horizontal = 12.dp, vertical = 4.dp)
                )
            }

            if (hudFlash != null) {
                Text(
                    hudFlash!!,
                    color = Color.White,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .align(Alignment.Center)
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color.Black.copy(alpha = 0.8f))
                        .padding(horizontal = 14.dp, vertical = 8.dp)
                )
            }

            if (locked) {
                IconButton(
                    onClick = { locked = false; controlsVisible = true; flash("已解锁触控") },
                    modifier = Modifier
                        .align(Alignment.CenterStart)
                        .padding(start = 16.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.72f))
                ) {
                    Icon(Icons.Default.LockOpen, contentDescription = "解锁", tint = Color.White)
                }
            } else if (controlsVisible) {
                // Top Overlay Bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.TopCenter)
                        .background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.82f), Color.Transparent)))
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        IconButton(onClick = {
                            if (fullscreen) fullscreen = false else { saveCurrentResume(); releaseHlsSessionAsync(); onExit() }
                        }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = Color.White)
                        }
                        Text(
                            currentVideo.name,
                            color = privacyTitleColor(Color.White, titleBlurred),
                            fontSize = 13.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.privacyTitleBlur(titleBlurred, privacyBlurLevel)
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        HudPill("${quality.label} ▾") { showQualitySheet = true }
                        HudPill("${speed}x") {
                            val list = listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f)
                            speed = list[(list.indexOf(speed) + 1) % list.size]
                            exoPlayer.playbackParameters = PlaybackParameters(speed)
                            flash("倍速：${speed}x")
                        }
                        if (fullscreen) {
                            HudPill("☰ 列表") { showQueueSheet = true }
                        }
                        IconButton(onClick = { locked = true; controlsVisible = false; flash("已锁屏防误触") }, modifier = Modifier.size(32.dp)) {
                            Icon(Icons.Default.Lock, contentDescription = "锁屏", tint = Color.White, modifier = Modifier.size(18.dp))
                        }
                    }
                }

                // Subtle privacy reminder badge when blurred & HUD visible
                if (videoBlurred && playbackError == null) {
                    Text(
                        "隐私模糊 · 长按画面临时查看",
                        color = AccentAmber,
                        fontSize = 12.sp,
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 46.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color.Black.copy(alpha = 0.72f))
                            .padding(horizontal = 10.dp, vertical = 3.dp)
                    )
                }

                // Center Play/Pause
                if (!isBuffering && playbackError == null) {
                    IconButton(
                        onClick = { if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play() },
                        modifier = Modifier
                            .align(Alignment.Center)
                            .size(54.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.58f))
                            .border(1.dp, Color.White.copy(alpha = 0.25f), CircleShape)
                    ) {
                        Icon(
                            if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                            contentDescription = "播放暂停",
                            tint = Color.White,
                            modifier = Modifier.size(32.dp)
                        )
                    }
                }

                // Weak Network Self-Heal Banner
                if (weakNetPrompt) {
                    Row(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(start = 12.dp, end = 12.dp, bottom = 74.dp)
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(BgDark.copy(alpha = 0.92f))
                            .border(1.dp, AccentAmber, RoundedCornerShape(10.dp))
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("外网带宽波动，建议切换硬件转码", color = AccentAmber, fontSize = 12.sp)
                        Text(
                            "切 720p",
                            color = BgDark,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(AccentAmber)
                                .clickable {
                                    quality = StreamQuality.P720
                                    loadVideoStream(currentVideo, StreamQuality.P720, positionSec)
                                }
                                .padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                }

                // Bottom Seek Bar & Controls
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.BottomCenter)
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.90f))))
                        .padding(horizontal = 12.dp, vertical = 6.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(formatDuration(displayPos), color = Color.White, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                        Slider(
                            value = displayPos.toFloat().coerceIn(0f, durationSec.toFloat()),
                            onValueChange = { draggingSeekSec = it.toDouble() },
                            onValueChangeFinished = {
                                draggingSeekSec?.let { seekToAbsolute(it) }
                                draggingSeekSec = null
                            },
                            valueRange = 0f..durationSec.toFloat().coerceAtLeast(1f),
                            modifier = Modifier.weight(1f).height(26.dp),
                            colors = SliderDefaults.colors(thumbColor = AccentCyan, activeTrackColor = AccentCyan)
                        )
                        Text(formatDuration(durationSec), color = TextMuted, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (fullscreen) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                FullscreenNavButton("上一部", Icons.Default.SkipPrevious, hasPrev) {
                                    if (hasPrev) switchToVideo(activeQueueIds[currentIndex - 1])
                                }
                                FullscreenNavButton("下一部", Icons.Default.SkipNext, hasNext) {
                                    if (hasNext) switchToVideo(activeQueueIds[currentIndex + 1])
                                }
                                IconButton(onClick = { onToggleFavorite(currentVideo) }, modifier = Modifier.size(32.dp)) {
                                    Icon(
                                        if (isFav) Icons.Default.Star else Icons.Default.StarBorder,
                                        contentDescription = "收藏",
                                        tint = if (isFav) AccentAmber else Color.White,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        } else {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .clip(CircleShape)
                                        .background(if (activeRoute.kind == RouteKind.LAN) AccentGreen else AccentCyan)
                                )
                                Text("${activeRoute.kind.label} · ${quality.label}", color = TextPrimary, fontSize = 12.sp)
                            }
                        }

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            HudPill(if (aspectFill) "铺满" else "适应") {
                                aspectFill = !aspectFill
                                flash(if (aspectFill) "画面：铺满" else "画面：适应")
                            }
                            IconButton(onClick = { fullscreen = !fullscreen }, modifier = Modifier.size(32.dp)) {
                                Icon(
                                    if (fullscreen) Icons.Default.FullscreenExit else Icons.Default.Fullscreen,
                                    contentDescription = "全屏",
                                    tint = AccentCyan,
                                    modifier = Modifier.size(22.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        // Portrait Lower Half: Slim Control Bar + Collapsible List (100% Blank Empty Space When Collapsed!)
        if (!fullscreen) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(BgDark)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.Top) {
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 8.dp)
                            .privacyHoldToPeek(privacyMode && privacyBlurTitle, "player-title") { privacyPeeking = it }
                    ) {
                        Text(
                            currentVideo.name,
                            color = privacyTitleColor(TextPrimary, titleBlurred),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.privacyTitleBlur(titleBlurred, privacyBlurLevel)
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            "${currentVideo.resBadge.ifBlank { currentVideo.ext.uppercase().trimStart('.') }} · ${formatFileSize(currentVideo.size)} · ${"%.1f".format(currentVideo.bitrateMbps)} Mbps",
                            color = TextMuted,
                            fontSize = 12.sp
                        )
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (isFav) AccentAmber.copy(alpha = 0.16f) else ChipBg)
                            .border(1.dp, if (isFav) AccentAmber.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(8.dp))
                            .clickable { onToggleFavorite(currentVideo) }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            if (isFav) Icons.Default.Star else Icons.Default.StarBorder,
                            contentDescription = "收藏",
                            tint = if (isFav) AccentAmber else TextPrimary,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(if (isFav) "已收藏" else "收藏", color = if (isFav) AccentAmber else TextPrimary, fontSize = 12.sp)
                    }
                }

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        NavActionButton("⏮ 上一部", hasPrev) {
                            if (hasPrev) switchToVideo(activeQueueIds[currentIndex - 1])
                        }
                        NavActionButton("下一部 ⏭", hasNext) {
                            if (hasNext) switchToVideo(activeQueueIds[currentIndex + 1])
                        }
                    }

                    Text(
                        if (portraitListExpanded) "▴ 收起列表" else "▾ 展开列表 (${activeQueueIds.size})",
                        color = if (portraitListExpanded) AccentCyan else TextPrimary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (portraitListExpanded) AccentCyan.copy(alpha = 0.16f) else ChipBg)
                            .border(1.dp, if (portraitListExpanded) AccentCyan.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(8.dp))
                            .clickable { portraitListExpanded = !portraitListExpanded }
                            .padding(horizontal = 10.dp, vertical = 6.dp)
                    )
                }
            }

            HorizontalDivider(color = CardBorder)

            if (portraitListExpanded) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("当前播放列表 (${(currentIndex + 1).coerceAtLeast(1)} / ${activeQueueIds.size})", color = TextMuted, fontSize = 12.sp)
                    if (activeQueueIds.size > 1) {
                        Text(
                            "清空其他",
                            color = AccentRed,
                            fontSize = 12.sp,
                            modifier = Modifier.clickable { onClearPlaylist(currentVideo.id) }
                        )
                    }
                }
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    itemsIndexed(activeQueueIds, key = { _, id -> id }) { idx, id ->
                        val item = videoById[id] ?: return@itemsIndexed
                        val isCur = id == currentVideo.id
                        val isNext = currentIndex >= 0 && idx == currentIndex + 1
                        val itemTitleBlurred = privacyMode && privacyBlurTitle && peekingListItemId != id
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (isCur) AccentCyan.copy(alpha = 0.14f) else CardDark)
                                .border(1.dp, if (isCur) AccentCyan.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(10.dp))
                                .privacyHoldToPeek(privacyMode && privacyBlurTitle, "pl-$id") { active ->
                                    peekingListItemId = if (active) id else if (peekingListItemId == id) null else peekingListItemId
                                }
                                .clickable { if (!isCur) switchToVideo(id) }
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    (if (isCur) "▶ " else "") + item.name,
                                    color = privacyTitleColor(if (isCur) AccentCyan else TextPrimary, itemTitleBlurred),
                                    fontSize = 13.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.privacyTitleBlur(itemTitleBlurred, privacyBlurLevel)
                                )
                                Text(
                                    buildString {
                                        append("${formatDuration(item.duration)} · ${formatFileSize(item.size)}")
                                        if (isNext) append(" · 下一部")
                                    },
                                    color = TextMuted,
                                    fontSize = 12.sp
                                )
                            }
                            if (!isCur) {
                                IconButton(onClick = { onRemoveFromPlaylist(id) }, modifier = Modifier.size(28.dp)) {
                                    Icon(Icons.Default.Close, contentDescription = "移除", tint = TextMuted, modifier = Modifier.size(16.dp))
                                }
                            }
                        }
                    }
                }
            } else {
                // Completely empty dark space below to prevent accidental taps while holding phone!
                Box(modifier = Modifier.weight(1f).fillMaxWidth().background(BgDark))
            }
        }
    }

    // Quality Picker Sheet
    if (showQualitySheet) {
        ModalBottomSheet(onDismissRequest = { showQualitySheet = false }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("切换清晰度（无缝续接 ${formatDuration(positionSec)}）", color = TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                StreamQuality.entries.forEach { q ->
                    val sel = quality == q
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (sel) AccentCyan.copy(alpha = 0.15f) else ChipBg)
                            .border(1.dp, if (sel) AccentCyan.copy(alpha = 0.45f) else CardBorder, RoundedCornerShape(10.dp))
                            .clickable {
                                showQualitySheet = false
                                if (quality != q) {
                                    quality = q
                                    loadVideoStream(currentVideo, q, positionSec)
                                    onShowMessage("已切至 ${q.label}")
                                }
                            }
                            .padding(12.dp)
                    ) {
                        Text(q.label, color = if (sel) AccentCyan else TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                        Text(q.subtitle, color = TextMuted, fontSize = 12.sp)
                    }
                }
                Spacer(Modifier.height(18.dp))
            }
        }
    }

    // Fullscreen Queue Overlay Sheet
    if (showQueueSheet) {
        ModalBottomSheet(onDismissRequest = { showQueueSheet = false; peekingListItemId = null }, containerColor = CardDark) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("播放列表 (${activeQueueIds.size})", color = TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                LazyColumn(modifier = Modifier.height(260.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    itemsIndexed(activeQueueIds, key = { _, id -> id }) { _, id ->
                        val item = videoById[id] ?: return@itemsIndexed
                        val isCur = id == currentVideo.id
                        val itemTitleBlurred = privacyMode && privacyBlurTitle && peekingListItemId != id
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (isCur) AccentCyan.copy(alpha = 0.15f) else ChipBg)
                                .privacyHoldToPeek(privacyMode && privacyBlurTitle, "fs-$id") { active ->
                                    peekingListItemId = if (active) id else if (peekingListItemId == id) null else peekingListItemId
                                }
                                .clickable {
                                    showQueueSheet = false
                                    if (!isCur) switchToVideo(id)
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                (if (isCur) "▶ " else "") + item.name,
                                color = privacyTitleColor(if (isCur) AccentCyan else TextPrimary, itemTitleBlurred),
                                fontSize = 13.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f).privacyTitleBlur(itemTitleBlurred, privacyBlurLevel)
                            )
                            Text(formatDuration(item.duration), color = TextMuted, fontSize = 12.sp)
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

private fun chooseInitialQuality(routeKind: RouteKind, policy: WanPolicy, bitrateMbps: Double): StreamQuality {
    if (routeKind == RouteKind.LAN) return StreamQuality.DIRECT
    return when (policy) {
        WanPolicy.DIRECT -> StreamQuality.DIRECT
        WanPolicy.P720 -> StreamQuality.P720
        WanPolicy.P480 -> StreamQuality.P480
        WanPolicy.AUTO -> if (bitrateMbps > 3.0) StreamQuality.P720 else StreamQuality.DIRECT
    }
}

@Composable
private fun HudPill(label: String, onClick: () -> Unit) {
    Text(
        label,
        color = Color.White,
        fontSize = 12.sp,
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(Color.White.copy(alpha = 0.18f))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 4.dp)
    )
}

@Composable
private fun NavActionButton(label: String, enabled: Boolean, onClick: () -> Unit) {
    Text(
        label,
        color = if (enabled) TextPrimary else TextMuted.copy(alpha = 0.45f),
        fontSize = 12.sp,
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(ChipBg)
            .border(1.dp, CardBorder, RoundedCornerShape(8.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp)
    )
}

@Composable
private fun FullscreenNavButton(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    enabled: Boolean,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(Color.White.copy(alpha = if (enabled) 0.18f else 0.08f))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        Icon(icon, contentDescription = label, tint = if (enabled) Color.White else TextMuted.copy(alpha = 0.45f), modifier = Modifier.size(16.dp))
        Text(label, color = if (enabled) Color.White else TextMuted.copy(alpha = 0.45f), fontSize = 12.sp)
    }
}
