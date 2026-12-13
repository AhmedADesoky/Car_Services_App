package com.carservices.core.designsystem

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/**
 * Warshtek brand: a hex nut (the workshop) and an amber W whose right tip turns into a wire that breaks
 * out through the nut to a spark (the tech). The same motion as the websites: the nut spins in and tightens,
 * the W is drawn, the wire runs out and the spark lights, "Warsh" slides in and "tek" types itself.
 */
object WarshtekColors {
    val Ink = Color(0xFF0D1B2A)
    val Steel = Color(0xFF14324F)
    val Circuit = Color(0xFF19C3B5)
    val Spark = Color(0xFFF2B544)
    val Muted = Color(0xFF9FB3C8)
}

private fun clamp01(v: Float) = v.coerceIn(0f, 1f)
private fun span(p: Float, from: Float, to: Float) = clamp01((p - from) / (to - from))
private fun easeOutBack(t: Float): Float { val c = 1.9f; val x = t - 1f; return 1f + (c + 1f) * x * x * x + c * x * x }
private fun easeOut(t: Float) = 1f - (1f - t) * (1f - t)

/** Build progress 0..1 (and the loop's fade), from one clock. */
@Composable
private fun rememberBuild(loop: Boolean, onceMillis: Int = 2600, loopMillis: Int = 6000): Pair<Float, Float> {
    if (loop) {
        val t = rememberInfiniteTransition(label = "wk")
        val p by t.animateFloat(0f, 1f, infiniteRepeatable(tween(loopMillis, easing = LinearEasing), RepeatMode.Restart), label = "wk-p")
        val fade = when { p < 0.03f -> p / 0.03f; p > 0.92f -> 1f - (p - 0.92f) / 0.08f; else -> 1f }
        return p to fade
    }
    val a = remember { Animatable(0f) }
    LaunchedEffect(Unit) { a.animateTo(1f, tween(onceMillis, easing = LinearEasing)) }
    return a.value to 1f
}

private fun pathOf(vararg pts: Pair<Float, Float>, close: Boolean = false) = Path().apply {
    moveTo(pts[0].first, pts[0].second); for (i in 1 until pts.size) lineTo(pts[i].first, pts[i].second); if (close) close()
}

private fun DrawScope.drawPartial(path: Path, fraction: Float, color: Color, width: Float) {
    if (fraction <= 0f) return
    val measure = PathMeasure().apply { setPath(path, false) }
    val out = Path()
    measure.getSegment(0f, measure.length * fraction, out, true)
    drawPath(out, color, style = Stroke(width, cap = StrokeCap.Round, join = StrokeJoin.Round))
}

// Mark geometry on a 512 grid: the same numbers as Docs/Brand_Logos/Warshtek_Icon.svg and the websites.
private val NUT = (0 until 6).map { i ->
    val a = Math.toRadians(60.0 * i - 90.0)
    (256f + 168f * kotlin.math.cos(a).toFloat()) to (262f + 168f * kotlin.math.sin(a).toFloat())
}
private fun onTopEdge(x: Float): Pair<Float, Float> {
    val (x0, y0) = NUT[0]; val (x1, y1) = NUT[1]
    return x to (y0 + (x - x0) * (y1 - y0) / (x1 - x0))
}
/** The nut outline, open on the top-right edge where the wire breaks out. */
private val NUT_OPEN = listOf(onTopEdge(388f), NUT[1], NUT[2], NUT[3], NUT[4], NUT[5], NUT[0], onTopEdge(350f))
private val W_PTS = listOf(168f to 204f, 212f to 336f, 256f to 246f, 300f to 336f, 344f to 204f)
private val WIRE = listOf(344f to 204f, 378f to 146f, 430f to 146f)
private val NODE = Offset(444f, 146f)
private val NUT_CENTRE = Offset(256f, 262f)

private val FaceBrush = Brush.linearGradient(listOf(Color(0xFF1A4467), Color(0xFF0D2236)), Offset(200f, 94f), Offset(300f, 430f))
private val RimBrush = Brush.linearGradient(listOf(Color(0xFF6EF0E4), WarshtekColors.Circuit, Color(0xFF0B7F7A)), Offset(88f, 94f), Offset(424f, 430f))
private val GoldBrush = Brush.linearGradient(listOf(Color(0xFFFFD98A), WarshtekColors.Spark, Color(0xFFDE9026)), Offset(180f, 140f), Offset(220f, 340f))
private val TileBrush = Brush.radialGradient(listOf(Color(0xFF18395A), Color(0xFF0F2236), Color(0xFF0A1724)), Offset(154f, 113f), 486f)

private fun DrawScope.drawPartial(path: Path, fraction: Float, brush: Brush, width: Float) {
    if (fraction <= 0f) return
    val measure = PathMeasure().apply { setPath(path, false) }
    val out = Path()
    measure.getSegment(0f, measure.length * fraction, out, true)
    drawPath(out, brush, style = Stroke(width, cap = StrokeCap.Round, join = StrokeJoin.Round))
}

/**
 * Draws the mark in 512-grid units (the caller scales). [p] is the build progress 0..1: the nut spins in and
 * tightens, the W is drawn, the wire runs out through the gap and the spark pops. [pulse] 0..1 breathes the spark glow.
 */
private fun DrawScope.drawWarshtekMark(p: Float, pulse: Float = 0f, spark: Boolean = true) {
    val n = span(p, 0f, 0.30f); val b = easeOutBack(n); val a = clamp01(n / 0.5f)
    rotate(-120f * (1f - b), pivot = NUT_CENTRE) {
        scale(0.5f + 0.5f * b, pivot = NUT_CENTRE) {
            drawPath(pathOf(*NUT.toTypedArray(), close = true), FaceBrush, alpha = a)
            drawPath(pathOf(*NUT_OPEN.toTypedArray()), RimBrush, alpha = a, style = Stroke(22f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
    drawPartial(pathOf(*WIRE.toTypedArray()), easeOut(span(p, 0.44f, 0.58f)), GoldBrush, 14f)
    drawPartial(pathOf(*W_PTS.toTypedArray()), easeOut(span(p, 0.22f, 0.46f)), GoldBrush, 36f)
    val s = easeOutBack(span(p, 0.56f, 0.70f))
    if (s > 0f) {
        if (spark) {
            val g = 40f * (1f + 0.35f * pulse) * s
            drawCircle(Brush.radialGradient(listOf(Color(0xFFFFF4D6), WarshtekColors.Spark.copy(alpha = 0.8f), Color.Transparent), NODE, g), g, NODE, alpha = 0.75f)
        }
        drawCircle(Color(0xFFFFE2A0), 18f * s, NODE)
        drawCircle(WarshtekColors.Spark, 18f * s, NODE, style = Stroke(6f))
    }
}

/** The full mark (no tile): splash, sign-in, empty states. */
@Composable
fun WarshtekMark(modifier: Modifier = Modifier, size: Dp = 160.dp, loop: Boolean = false) {
    val (p, fade) = rememberBuild(loop)
    val pulse by rememberInfiniteTransition(label = "wk-pulse").animateFloat(0f, 1f, infiniteRepeatable(tween(1400, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "pulse")
    Canvas(modifier.size(size, size * (400f / 450f)).graphicsLayer { alpha = fade }) {
        val k = this.size.width / 450f
        scale(k, k, pivot = Offset.Zero) { translate(-40f, -60f) { drawWarshtekMark(p, pulse) } }
    }
}

/** App-icon tile for headers and small places: builds once. */
@Composable
fun WarshtekGlyph(modifier: Modifier = Modifier, size: Dp = 36.dp, animated: Boolean = true) {
    val (pAnim, _) = rememberBuild(loop = false, onceMillis = 2000)
    val p = if (animated) pAnim else 1f
    Canvas(modifier.size(size).clip(RoundedCornerShape(size * (116f / 512f)))) {
        val k = this.size.width / 512f
        scale(k, k, pivot = Offset.Zero) {
            drawRect(TileBrush, size = Size(512f, 512f))
            drawWarshtekMark(p, spark = size >= 40.dp)
        }
    }
}

/** "Warsh" slides in, then "tek" types itself in circuit teal (with an optional blinking caret). */
@Composable
fun WarshtekWordmark(modifier: Modifier = Modifier, dark: Boolean = true, fontSize: TextUnit = 18.sp, animated: Boolean = true, loop: Boolean = false, caret: Boolean = false) {
    val (pAnim, fade) = rememberBuild(loop, onceMillis = 2000)
    val p = if (animated) pAnim else 1f
    val blink by rememberInfiniteTransition(label = "caret").animateFloat(0f, 1f, infiniteRepeatable(tween(900, easing = LinearEasing)), label = "blink")
    val slide = easeOut(span(p, 0.18f, 0.40f))
    Row(modifier.graphicsLayer { alpha = if (animated) fade else 1f }, verticalAlignment = Alignment.CenterVertically) {
        Text("Warsh", color = if (dark) Color.White else WarshtekColors.Ink, fontSize = fontSize, fontWeight = FontWeight.ExtraBold,
            modifier = Modifier.graphicsLayer { alpha = slide; translationX = (1f - slide) * -24f })
        "tek".forEachIndexed { i, c ->
            Text(c.toString(), color = WarshtekColors.Circuit, fontSize = fontSize, fontWeight = FontWeight.ExtraBold,
                modifier = Modifier.graphicsLayer { alpha = if (p >= 0.47f + i * 0.04f) 1f else 0f })
        }
        if (caret) Box(Modifier.padding(start = 3.dp).width(3.dp).height(with(LocalDensity.current) { fontSize.toDp() * 0.8f })
            .graphicsLayer { alpha = if (blink < 0.5f) 1f else 0f }.background(WarshtekColors.Circuit))
    }
}

/** Header brand: tile + wordmark. */
@Composable
fun BrandMark(modifier: Modifier = Modifier, dark: Boolean = true) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        WarshtekGlyph(size = 36.dp)
        Spacer(Modifier.width(10.dp))
        WarshtekWordmark(dark = dark, fontSize = 19.sp)
    }
}

/** Shown once per app launch, on the first auth screen. */
object WarshtekIntro { var shown: Boolean = false; var startedAt: Long = 0L }

/** Suspends until the launch splash (if it is playing) has opened, so the screen's own motion starts in view. */
suspend fun awaitSplash(extraMillis: Long = 0L) {
    delay(40)
    val wait = if (WarshtekIntro.startedAt > 0) WarshtekIntro.startedAt + 2400 - System.currentTimeMillis() else 0L
    if (wait > 0) delay(wait)
    if (extraMillis > 0) delay(extraMillis)
}

/**
 * Brand splash: the mark builds, the name types in, ورشتك rises, then the mark bursts forward and the
 * curtain fades to reveal the screen underneath. Tap to skip.
 */
@Composable
fun WarshtekSplash(tagline: String? = null, holdMillis: Long = 2300) {
    var visible by remember { mutableStateOf(!WarshtekIntro.shown) }
    LaunchedEffect(Unit) {
        if (!visible) return@LaunchedEffect
        WarshtekIntro.shown = true
        WarshtekIntro.startedAt = System.currentTimeMillis()
        delay(holdMillis)
        visible = false
    }
    AnimatedVisibility(visible, exit = fadeOut(tween(550)) + scaleOut(tween(650), targetScale = 1.25f)) {
        Box(Modifier.fillMaxSize().background(WarshtekColors.Ink)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { visible = false },
            contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
                WarshtekMark(size = 170.dp)
                WarshtekWordmark(fontSize = 44.sp, caret = true)
                val (p, _) = rememberBuild(loop = false)
                val rise = easeOut(span(p, 0.55f, 0.75f))
                Text("ورشتك", color = WarshtekColors.Spark, fontSize = 26.sp, fontWeight = FontWeight.Bold,
                    modifier = Modifier.graphicsLayer { alpha = rise; translationY = (1f - rise) * 24f })
                if (tagline != null) Text(tagline, color = WarshtekColors.Muted, fontSize = 14.sp, textAlign = TextAlign.Center,
                    modifier = Modifier.graphicsLayer { alpha = rise })
            }
        }
    }
}

/**
 * Sign-in hero: the Warshtek nut sits on a circuit board. After the splash it spins in and the W is drawn,
 * traces run out to both edges and light their pads; then signals keep flowing in from the stations,
 * and the nut "tightens" a sixth of a turn with a spark every few seconds.
 */
@Composable
fun WarshtekCircuitHero(modifier: Modifier = Modifier) {
    val build = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        awaitSplash()
        build.animateTo(1f, tween(1900, easing = LinearEasing))
    }
    val t = rememberInfiniteTransition(label = "hero")
    val flow by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2600, easing = LinearEasing)), label = "flow")
    val beat by t.animateFloat(0f, 1f, infiniteRepeatable(tween(4200, easing = LinearEasing)), label = "beat")

    Canvas(modifier) {
        val p = build.value
        val w = size.width; val h = size.height
        val c = Offset(w / 2f, h * 0.46f)
        val r = h * 0.34f
        fun v(i: Int) = Offset(c.x + r * kotlin.math.cos(Math.toRadians(60.0 * i - 90.0)).toFloat(), c.y + r * kotlin.math.sin(Math.toRadians(60.0 * i - 90.0)).toFloat())

        // circuit traces: out from the nut to pads at both edges (symmetric, so RTL needs no mirror)
        val traces = buildList {
            for (side in listOf(1f, -1f)) {
                val ur = if (side > 0) v(1) else v(5); val lr = if (side > 0) v(2) else v(4)
                if (side > 0) {
                    // the mark's own wire carries on from its spark to the edge
                    val sp = Offset(c.x + r * (188f / 168f), c.y - r * (116f / 168f))
                    add(pathOf(sp.x to sp.y, sp.x + r * 0.16f to ur.y - r * 0.36f, c.x + w * 0.46f to ur.y - r * 0.36f))
                } else add(pathOf(ur.x to ur.y, ur.x + side * r * 0.42f to ur.y - r * 0.36f, c.x + side * w * 0.46f to ur.y - r * 0.36f))
                add(pathOf(lr.x to lr.y, lr.x + side * r * 0.42f to lr.y + r * 0.36f, c.x + side * w * 0.46f to lr.y + r * 0.36f))
                val mid = Offset((ur.x + lr.x) / 2f, c.y)
                add(pathOf(mid.x to mid.y, c.x + side * w * 0.30f to mid.y))
            }
            val b = v(3); add(pathOf(b.x to b.y, b.x to h * 0.95f))
        }
        val measures = traces.map { PathMeasure().apply { setPath(it, false) } }
        val ends = measures.map { it.getPosition(it.length) }

        // halo behind the nut, swelling on every "tighten"
        val kick = if (beat < 0.12f) 1f - beat / 0.12f else 0f
        // the glow fades out fully before the canvas edge, so it never shows as a clipped circle
        val glow = minOf(r * 2.2f, c.y, h - c.y, w / 2f)
        drawCircle(Brush.radialGradient(0f to WarshtekColors.Circuit.copy(alpha = (0.20f + 0.22f * kick) * p), 0.55f to WarshtekColors.Circuit.copy(alpha = 0.06f * p),
            1f to Color.Transparent, center = c, radius = glow), glow, c)

        // traces draw out, then stay dim; pads pop in
        val tp = span(p, 0.42f, 0.78f)
        traces.forEachIndexed { i, path -> drawPartial(path, clamp01(tp * 1.2f - i * 0.03f), WarshtekColors.Circuit.copy(alpha = 0.55f), 3f) }
        val np = span(p, 0.70f, 0.86f)
        ends.forEachIndexed { i, e ->
            val s = if (np <= 0f) 0f else easeOutBack(clamp01(np * 1.1f - i * 0.02f))
            if (s > 0f) {
                val isRoot = i == ends.lastIndex
                drawRoundRect(WarshtekColors.Steel, Offset(e.x - 11f * s, e.y - 8f * s), Size(22f * s, 16f * s), androidx.compose.ui.geometry.CornerRadius(5f * s))
                drawRoundRect(if (isRoot) WarshtekColors.Spark else WarshtekColors.Circuit, Offset(e.x - 11f * s, e.y - 8f * s), Size(22f * s, 16f * s),
                    androidx.compose.ui.geometry.CornerRadius(5f * s), style = Stroke(2f))
            }
        }

        // signals flowing in from the stations to the nut
        if (p >= 1f) measures.forEachIndexed { i, m ->
            val f = (flow + i * 0.137f) % 1f
            val pos = m.getPosition(m.length * (1f - f))
            val a = if (f < 0.1f) f / 0.1f else if (f > 0.9f) (1f - f) / 0.1f else 1f
            drawCircle(WarshtekColors.Circuit.copy(alpha = 0.35f * a), 9f, pos)
            drawCircle(Color.White.copy(alpha = 0.9f * a), 3.2f, pos)
        }

        // the mark: spins in and is drawn; afterwards a quick tightening twist (and spark ring) on every beat
        val twist = if (p >= 1f && beat < 0.14f) kotlin.math.sin(Math.PI * beat / 0.14f).toFloat() * 12f else 0f
        val k = r / 168f
        rotate(twist, pivot = c) {
            translate(c.x - 256f * k, c.y - 262f * k) { scale(k, k, pivot = Offset.Zero) { drawWarshtekMark(clamp01(p / 0.62f), pulse = flow) } }
        }
        if (p >= 1f && beat < 0.35f) {
            val e = beat / 0.35f
            drawCircle(WarshtekColors.Circuit.copy(alpha = 0.6f * (1f - e)), r * (1f + 0.9f * e), c, style = Stroke(3f))
        }

    }
}

/**
 * Sign-in name reveal: the letters of "Warsh" drop in one by one with a springy tilt, "tek" types itself in teal
 * behind a blinking caret, an underline circuit draws under the word and ورشتك rises beside it. Afterwards a
 * light sweep glides across the name every few seconds.
 */
@Composable
fun WarshtekNameReveal(modifier: Modifier = Modifier, fontSize: TextUnit = 30.sp) {
    val p = remember { Animatable(0f) }
    LaunchedEffect(Unit) { awaitSplash(250); p.animateTo(1f, tween(1700, easing = LinearEasing)) }
    val t = rememberInfiniteTransition(label = "name")
    val shine by t.animateFloat(-0.4f, 1.6f, infiniteRepeatable(tween(4200, easing = FastOutSlowInEasing)), label = "shine")
    val blink by t.animateFloat(0f, 1f, infiniteRepeatable(tween(900, easing = LinearEasing)), label = "blink")
    val v = p.value
    val density = LocalDensity.current
    var widthPx by remember { mutableStateOf(0f) }
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.onSizeChanged { widthPx = it.width.toFloat() }.drawWithContent {
                drawContent()
                if (v >= 1f && widthPx > 0f) {
                    val x = shine * widthPx
                    drawRect(Brush.horizontalGradient(listOf(Color.Transparent, Color.White.copy(alpha = 0.35f), Color.Transparent), x - 60f, x + 60f),
                        blendMode = BlendMode.SrcAtop)
                }
            }, verticalAlignment = Alignment.Bottom) {
                "Warsh".forEachIndexed { i, ch ->
                    val k = span(v, i * 0.07f, i * 0.07f + 0.28f)
                    val e = easeOutBack(k)
                    Text(ch.toString(), color = Color.White, fontSize = fontSize, fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.graphicsLayer { alpha = clamp01(k * 2f); translationY = (1f - e) * -42f; rotationZ = (1f - e) * -14f })
                }
                "tek".forEachIndexed { i, ch ->
                    Text(ch.toString(), color = WarshtekColors.Circuit, fontSize = fontSize, fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.graphicsLayer { alpha = if (v >= 0.52f + i * 0.07f) 1f else 0f })
                }
            }
            if (v > 0.45f) Box(Modifier.padding(start = 3.dp).width(3.dp).height(with(density) { fontSize.toDp() * 0.85f })
                .graphicsLayer { alpha = if (blink < 0.5f) 1f else 0f }.background(WarshtekColors.Circuit))
            Spacer(Modifier.width(14.dp))
            val r = easeOut(span(v, 0.72f, 0.95f))
            Text("ورشتك", color = WarshtekColors.Spark, fontSize = fontSize * 0.72f, fontWeight = FontWeight.Bold,
                modifier = Modifier.graphicsLayer { alpha = r; translationY = (1f - r) * 18f })
        }
        // circuit underline: draws left to right and ends in a glowing node
        Canvas(Modifier.padding(top = 6.dp).width(with(density) { (widthPx / density.density).dp.coerceAtLeast(1.dp) }).height(10.dp)) {
            val u = easeOut(span(v, 0.55f, 0.90f))
            if (u <= 0f) return@Canvas
            val y = size.height / 2f
            val end = size.width * u
            drawLine(Brush.horizontalGradient(listOf(WarshtekColors.Circuit.copy(alpha = 0.1f), WarshtekColors.Circuit), 0f, end), Offset(0f, y), Offset(end, y), 3f, StrokeCap.Round)
            drawCircle(WarshtekColors.Circuit, 4f + 2f * (1f - u), Offset(end, y))
        }
    }
}
