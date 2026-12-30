package com.myplayer.mobile.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val BgDark = Color(0xFF0D1117)
val CardDark = Color(0xFF161B22)
val CardBorder = Color(0xFF262C36)
val ChipBg = Color(0xFF1C222B)
val TextPrimary = Color(0xFFE6EDF3)
val TextMuted = Color(0xFF8B949E)
val AccentCyan = Color(0xFF38BDF8)
val AccentAmber = Color(0xFFFBBF24)
val AccentGreen = Color(0xFF34D399)
val AccentRed = Color(0xFFF87171)

private val DarkPalette = darkColorScheme(
    primary = AccentCyan,
    onPrimary = BgDark,
    secondary = AccentAmber,
    onSecondary = BgDark,
    background = BgDark,
    onBackground = TextPrimary,
    surface = CardDark,
    onSurface = TextPrimary,
    surfaceVariant = ChipBg,
    onSurfaceVariant = TextMuted,
    outline = CardBorder,
    error = AccentRed
)

@Composable
fun MyPlayerTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkPalette,
        content = content
    )
}
