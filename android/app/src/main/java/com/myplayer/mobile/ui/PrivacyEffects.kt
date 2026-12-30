package com.myplayer.mobile.ui

import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import com.myplayer.mobile.ui.theme.BgDark

/**
 * Maps user blur slider (10..100) to Compose media blur radius in dp (6dp..45dp).
 */
fun mediaBlurRadiusDp(level: Int): Float {
    val clamped = level.coerceIn(10, 100)
    return 6f + (clamped - 10) / 90f * 39f
}

/**
 * Maps user blur slider (10..100) to title blur radius in dp (4dp..12dp).
 */
fun titleBlurRadiusDp(level: Int): Float {
    val clamped = level.coerceIn(10, 100)
    return 4f + (clamped - 10) / 90f * 8f
}

/**
 * Applies hardware GPU RenderEffect blur directly to a TextureView-backed Media3 PlayerView (API 31+).
 * Calling with blurred=false immediately removes the RenderEffect (0ms instant reveal).
 */
fun applyVideoBlurEffect(view: View, blurred: Boolean, level: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    if (!blurred) {
        view.setRenderEffect(null)
        return
    }
    val density = view.resources.displayMetrics.density
    val radiusPx = (mediaBlurRadiusDp(level) * density).coerceAtLeast(4f)
    view.setRenderEffect(
        RenderEffect.createBlurEffect(radiusPx, radiusPx, Shader.TileMode.CLAMP)
    )
}

fun Modifier.privacyMediaBlur(blurred: Boolean, level: Int): Modifier {
    if (!blurred) return this
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        this.blur(mediaBlurRadiusDp(level).dp)
    } else {
        this
    }
}

fun Modifier.privacyTitleBlur(blurred: Boolean, level: Int): Modifier {
    if (!blurred) return this
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        this.blur(titleBlurRadiusDp(level).dp)
    } else {
        this
    }
}

/**
 * Subtle veil on API 31+ (prevents high-contrast silhouettes from leaking through blur)
 * and strong frosted dark cover fallback on Android 8–11 (API 26–30) where RenderEffect is unavailable.
 */
@Composable
fun PrivacyMediaVeil(blurred: Boolean, level: Int, modifier: Modifier = Modifier) {
    if (!blurred) return
    val clamped = level.coerceIn(10, 100)
    val alpha = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        0.08f + (clamped / 100f) * 0.22f
    } else {
        0.78f + (clamped / 100f) * 0.18f
    }
    Box(modifier = modifier.fillMaxSize().background(BgDark.copy(alpha = alpha)))
}

/**
 * Title scrim fallback on API 26–30 where Compose Modifier.blur is a no-op.
 */
fun titleFallbackAlpha(blurred: Boolean): Float {
    if (!blurred) return 1f
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) 1f else 0.08f
}

/**
 * Press-and-hold peek detector that does NOT break vertical scrolling or quick taps:
 * - Quick tap (< 140ms): unconsumed, lets clickable open player normally.
 * - Vertical scroll (> touchSlop within 140ms): unconsumed, lets LazyColumn/Grid scroll smoothly.
 * - Hold still (>= 140ms): triggers onPeekingChange(true), consumes UP event on release so onClick
 *   does not fire accidentally, and guarantees onPeekingChange(false) on release/scroll/cancel.
 */
fun Modifier.privacyHoldToPeek(
    enabled: Boolean,
    key: Any,
    onPeekingChange: (Boolean) -> Unit
): Modifier {
    if (!enabled) return this
    return this.pointerInput(enabled, key) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val startPos = down.position
            val slop = viewConfiguration.touchSlop
            val exitedEarly = withTimeoutOrNull(140L) {
                while (true) {
                    val ev = awaitPointerEvent()
                    val ch = ev.changes.firstOrNull { it.id == down.id } ?: return@withTimeoutOrNull true
                    if (!ch.pressed) return@withTimeoutOrNull true
                    if ((ch.position - startPos).getDistance() > slop) return@withTimeoutOrNull true
                }
            }
            if (exitedEarly == null) {
                onPeekingChange(true)
                try {
                    while (true) {
                        val ev = awaitPointerEvent()
                        val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                        if (!ch.pressed) {
                            ch.consume()
                            break
                        }
                        if ((ch.position - startPos).getDistance() > slop * 2.5f) {
                            break
                        }
                        ch.consume()
                    }
                } finally {
                    onPeekingChange(false)
                }
            }
        }
    }
}

/**
 * Masked title color helper for API < 31 fallback.
 */
fun privacyTitleColor(base: Color, blurred: Boolean): Color =
    base.copy(alpha = titleFallbackAlpha(blurred))
