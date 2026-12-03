package com.carservices.feature.auth

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.sp
import java.time.LocalTime
import kotlin.math.cos
import kotlin.math.sin

import androidx.activity.compose.BackHandler
import androidx.compose.material.icons.outlined.Pin
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.ui.text.input.KeyboardType
import com.carservices.core.designsystem.Glyph
import com.carservices.core.designsystem.l
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.border
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.carservices.core.designsystem.AppLanguage
import com.carservices.core.designsystem.BrandMark
import com.carservices.core.designsystem.paperBackground
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPrimaryButton
import com.carservices.core.designsystem.CarTextField
import com.carservices.core.designsystem.LanguageToggle
import com.carservices.core.designsystem.LocalAppLanguage
import com.carservices.core.designsystem.tr

/**
 * 01 - Sign in. A night service bay: a neon car outline is "scanned" by a sweeping light (the AI the app runs on),
 * wheels turn, the road moves, and the form sits on a frosted glass card. The greeting follows the time of day.
 */
@Composable
fun LoginScreen(viewModel: LoginViewModel, stationName: String, onSignedIn: () -> Unit, onStationChanged: () -> Unit, onNeedsSetup: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val language = LocalAppLanguage.current
    LaunchedEffect(state.signedIn) { if (state.signedIn) onSignedIn() }
    LaunchedEffect(state.needsSetup) { if (state.needsSetup) { viewModel.setupHandled(); onNeedsSetup() } }
    if (state.mfaToken != null) { CodeStep(viewModel, state, stationName); return }

    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    val rise by animateFloatAsState(if (shown) 0f else 1f, tween(900, easing = FastOutSlowInEasing), label = "rise")
    val hour = remember { LocalTime.now().hour }
    val greeting = when (hour) {
        in 5..11 -> l("Good morning", "صباح الخير")
        in 12..16 -> l("Good afternoon", "مساء الخير")
        else -> l("Good evening", "مساء النور")
    }

    Box(Modifier.fillMaxSize().auroraBackground()) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    BrandMark()
                    Row(Modifier.padding(top = 8.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.08f)).padding(horizontal = 10.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(6.dp).clip(CircleShape).background(CarColors.TealGlow))
                        Text("  ${tr("station")} · $stationName", color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                }
                LanguageToggle(language, onChange = { viewModel.setLanguage(it.code) })
            }

            Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp), verticalArrangement = Arrangement.Center) {
                Text(greeting.uppercase(), color = CarColors.Amber, style = MaterialTheme.typography.labelLarge.copy(letterSpacing = 2.sp))
                Text(tr("welcome_back"), style = MaterialTheme.typography.displaySmall, color = Color.White, fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.padding(top = 4.dp))
                Text(tr("signin_subtitle"), style = MaterialTheme.typography.bodyMedium, color = CarColors.OnNavyMuted, modifier = Modifier.padding(top = 4.dp))
                ScanningCar(Modifier.fillMaxWidth().padding(top = 18.dp).aspectRatio(2.5f))
            }

            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 12.dp)
                    .graphicsLayer { translationY = rise * 260f; alpha = 1f - rise }
                    .clip(RoundedCornerShape(30.dp))
                    .background(Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.12f), Color.White.copy(alpha = 0.05f))))
                    .border(1.dp, Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.30f), Color.White.copy(alpha = 0.06f))), RoundedCornerShape(30.dp))
                    .padding(horizontal = 20.dp, vertical = 22.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                GlassField(state.username, viewModel::onUsernameChange, tr("username"), Icons.Outlined.Person)
                GlassField(state.password, viewModel::onPasswordChange, tr("password"), Icons.Outlined.Lock, password = true, onDone = viewModel::signIn)
                errorText(state.errorCode, language == AppLanguage.Arabic)?.let {
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(CarColors.Orange.copy(alpha = 0.16f)).padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.ErrorOutline, null, tint = CarColors.Amber, modifier = Modifier.size(18.dp))
                        Text("  $it", color = CarColors.OrangeLight, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                IgnitionButton(tr("sign_in"), loading = state.loading, onClick = viewModel::signIn)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    // Face sign-in comes later (the face check is used for attendance now); shown, not active
                    Row(Modifier.clip(CircleShape).border(1.dp, CarColors.TealGlow.copy(alpha = 0.25f), CircleShape).padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Face, null, tint = CarColors.TealGlow.copy(alpha = 0.55f), modifier = Modifier.size(18.dp))
                        Text("  " + tr("unlock_face"), color = CarColors.TealGlow.copy(alpha = 0.55f), style = MaterialTheme.typography.labelLarge)
                        Text("  " + l("soon", "قريباً"), color = CarColors.Amber.copy(alpha = 0.8f), style = MaterialTheme.typography.labelSmall)
                    }
                    TextButton(onClick = { viewModel.changeStation(); onStationChanged() }) {
                        Text(tr("change_station"), color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.labelLarge)
                    }
                }
            }
        }
    }
}

/** Deep navy with two slowly drifting glows (teal and amber), like light in a service bay at night. */
@Composable
private fun Modifier.auroraBackground(): Modifier {
    val t = rememberInfiniteTransition(label = "aurora")
    val drift by t.animateFloat(0f, 1f, infiniteRepeatable(tween(14_000, easing = LinearEasing), RepeatMode.Reverse), label = "drift")
    return this.drawBehind {
        drawRect(Brush.verticalGradient(listOf(Color(0xFF061528), CarColors.Navy, Color(0xFF071A30))))
        drawCircle(Brush.radialGradient(listOf(CarColors.Teal.copy(alpha = 0.45f), Color.Transparent),
            center = Offset(size.width * (0.15f + 0.5f * drift), size.height * 0.22f), radius = size.width * 0.8f),
            radius = size.width * 0.8f, center = Offset(size.width * (0.15f + 0.5f * drift), size.height * 0.22f))
        drawCircle(Brush.radialGradient(listOf(CarColors.Amber.copy(alpha = 0.20f), Color.Transparent),
            center = Offset(size.width * (0.95f - 0.4f * drift), size.height * 0.55f), radius = size.width * 0.6f),
            radius = size.width * 0.6f, center = Offset(size.width * (0.95f - 0.4f * drift), size.height * 0.55f))
        // faint floor grid
        val step = 28.dp.toPx()
        var x = 0f
        while (x < size.width) { drawLine(Color.White.copy(alpha = 0.025f), Offset(x, 0f), Offset(x, size.height)); x += step }
    }
}

/** A side-on car drawn in neon lines; a light beam sweeps across it like the plate / face scanner. */
@Composable
private fun ScanningCar(modifier: Modifier) {
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val t = rememberInfiniteTransition(label = "car")
    val scan by t.animateFloat(-0.1f, 1.1f, infiniteRepeatable(tween(2_600, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "scan")
    val spin by t.animateFloat(0f, 360f, infiniteRepeatable(tween(1_400, easing = LinearEasing)), label = "spin")
    val road by t.animateFloat(0f, 1f, infiniteRepeatable(tween(900, easing = LinearEasing)), label = "road")
    val glow by t.animateFloat(0.55f, 1f, infiniteRepeatable(tween(1_200), RepeatMode.Reverse), label = "glow")
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val carW = w * 0.86f
        val ox = (w - carW) / 2
        val carH = h * 0.78f
        fun p(x: Float, y: Float) = Offset(ox + x * carW, y * carH)
        val r = carW * 0.075f
        val front = p(0.78f, 0.78f)
        val rear = p(0.22f, 0.78f)
        val body = Path().apply {
            moveTo(p(0.04f, 0.78f).x, p(0.04f, 0.78f).y)
            lineTo(p(0.03f, 0.60f).x, p(0.03f, 0.60f).y)
            lineTo(p(0.09f, 0.50f).x, p(0.09f, 0.50f).y)
            lineTo(p(0.28f, 0.46f).x, p(0.28f, 0.46f).y)
            cubicTo(p(0.33f, 0.36f).x, p(0.33f, 0.36f).y, p(0.36f, 0.27f).x, p(0.36f, 0.27f).y, p(0.42f, 0.25f).x, p(0.42f, 0.25f).y)
            lineTo(p(0.60f, 0.24f).x, p(0.60f, 0.24f).y)
            cubicTo(p(0.66f, 0.27f).x, p(0.66f, 0.27f).y, p(0.71f, 0.38f).x, p(0.71f, 0.38f).y, p(0.75f, 0.44f).x, p(0.75f, 0.44f).y)
            lineTo(p(0.92f, 0.50f).x, p(0.92f, 0.50f).y)
            quadraticTo(p(0.98f, 0.54f).x, p(0.98f, 0.54f).y, p(0.97f, 0.66f).x, p(0.97f, 0.66f).y)
            lineTo(p(0.97f, 0.78f).x, p(0.97f, 0.78f).y)
            lineTo(front.x + r * 1.15f, front.y)
            arcTo(Rect(front, r * 1.15f), 0f, -180f, false)
            lineTo(rear.x + r * 1.15f, rear.y)
            arcTo(Rect(rear, r * 1.15f), 0f, -180f, false)
            close()
        }
        val windows = Path().apply {
            moveTo(p(0.31f, 0.46f).x, p(0.31f, 0.46f).y)
            cubicTo(p(0.35f, 0.37f).x, p(0.35f, 0.37f).y, p(0.38f, 0.30f).x, p(0.38f, 0.30f).y, p(0.43f, 0.29f).x, p(0.43f, 0.29f).y)
            lineTo(p(0.59f, 0.28f).x, p(0.59f, 0.28f).y)
            cubicTo(p(0.64f, 0.31f).x, p(0.64f, 0.31f).y, p(0.68f, 0.39f).x, p(0.68f, 0.39f).y, p(0.71f, 0.45f).x, p(0.71f, 0.45f).y)
            close()
            moveTo(p(0.51f, 0.28f).x, p(0.51f, 0.28f).y); lineTo(p(0.51f, 0.46f).x, p(0.51f, 0.46f).y)
            moveTo(p(0.12f, 0.60f).x, p(0.12f, 0.60f).y); lineTo(p(0.90f, 0.60f).x, p(0.90f, 0.60f).y)
        }
        val mirror = if (rtl) -1f else 1f
        withTransform({ scale(mirror, 1f, pivot = center) }) {
            // road + moving dashes
            val roadY = h * 0.96f
            drawLine(Color.White.copy(alpha = 0.12f), Offset(0f, roadY), Offset(w, roadY), 2f)
            val dash = w / 9f
            var dx = -road * dash
            while (dx < w) { drawLine(CarColors.Amber.copy(alpha = 0.35f), Offset(dx, roadY + 8f), Offset(dx + dash * 0.45f, roadY + 8f), 4f, StrokeCap.Round); dx += dash }
            // soft shadow under the car
            drawOval(Brush.radialGradient(listOf(Color.Black.copy(alpha = 0.35f), Color.Transparent)), Offset(ox, h * 0.82f), Size(carW, h * 0.14f))
            // headlight beam + tail light
            val nose = p(0.96f, 0.56f)
            drawCircle(Brush.radialGradient(listOf(CarColors.Amber.copy(alpha = 0.55f * glow), Color.Transparent), nose, r * 2.2f), r * 2.2f, nose)
            drawCircle(CarColors.Amber, r * 0.18f, nose)
            val tail = p(0.04f, 0.56f)
            drawCircle(Brush.radialGradient(listOf(CarColors.Orange.copy(alpha = 0.5f * glow), Color.Transparent), tail, r * 1.2f), r * 1.2f, tail)
            // the car: dim outline everywhere, bright where the scanner passes
            drawPath(body, Color.White.copy(alpha = 0.04f))
            drawPath(body, CarColors.TealGlow.copy(alpha = 0.35f), style = Stroke(3f, join = StrokeJoin.Round))
            drawPath(windows, CarColors.TealGlow.copy(alpha = 0.22f), style = Stroke(2f, join = StrokeJoin.Round))
            val sx = ox + scan * carW
            clipRect(left = sx - carW * 0.22f, right = sx) {
                drawPath(body, Brush.horizontalGradient(listOf(Color.Transparent, CarColors.TealGlow), sx - carW * 0.22f, sx), style = Stroke(5f, join = StrokeJoin.Round))
                drawPath(windows, Brush.horizontalGradient(listOf(Color.Transparent, Color.White), sx - carW * 0.22f, sx), style = Stroke(3f, join = StrokeJoin.Round))
            }
            // the scan beam
            drawRect(Brush.horizontalGradient(listOf(Color.Transparent, CarColors.TealGlow.copy(alpha = 0.22f), Color.Transparent), sx - 40f, sx + 40f),
                Offset(sx - 40f, 0f), Size(80f, h * 0.94f))
            drawLine(CarColors.TealGlow, Offset(sx, h * 0.04f), Offset(sx, h * 0.92f), 2.5f)
            // wheels
            for (c in listOf(front, rear)) {
                drawCircle(Color(0xFF0A1A2E), r, c)
                drawCircle(CarColors.TealGlow.copy(alpha = 0.7f), r, c, style = Stroke(3f))
                drawCircle(CarColors.Amber.copy(alpha = 0.8f), r * 0.28f, c, style = Stroke(2f))
                rotate(spin, c) {
                    for (k in 0 until 5) {
                        val a = Math.toRadians(k * 72.0)
                        drawLine(CarColors.TealGlow.copy(alpha = 0.55f), Offset(c.x + (r * 0.3f * cos(a)).toFloat(), c.y + (r * 0.3f * sin(a)).toFloat()),
                            Offset(c.x + (r * 0.85f * cos(a)).toFloat(), c.y + (r * 0.85f * sin(a)).toFloat()), 2f)
                    }
                }
            }
        }
    }
}

/** A dark glass input: label above, icon, teal glow when focused, eye toggle on passwords. */
@Composable
private fun GlassField(value: String, onChange: (String) -> Unit, label: String, icon: ImageVector, password: Boolean = false, onDone: (() -> Unit)? = null) {
    var focused by remember { mutableStateOf(false) }
    var visible by remember { mutableStateOf(false) }
    val ring by animateColorAsState(if (focused) CarColors.TealGlow else Color.White.copy(alpha = 0.14f), label = "ring")
    Column {
        Text(label, color = CarColors.OnNavyMuted, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(start = 4.dp, bottom = 6.dp))
        Row(
            Modifier.fillMaxWidth().height(54.dp).clip(RoundedCornerShape(16.dp)).background(Color(0xFF061528).copy(alpha = 0.55f))
                .border(if (focused) 1.5.dp else 1.dp, ring, RoundedCornerShape(16.dp)).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(icon, null, tint = if (focused) CarColors.TealGlow else CarColors.OnNavyMuted.copy(alpha = 0.7f), modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            BasicTextField(
                value, onChange, singleLine = true,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = Color.White),
                cursorBrush = SolidColor(CarColors.TealGlow),
                visualTransformation = if (password && !visible) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(keyboardType = if (password) KeyboardType.Password else KeyboardType.Text,
                    imeAction = if (onDone != null) ImeAction.Done else ImeAction.Next),
                keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }),
                modifier = Modifier.weight(1f).onFocusChanged { focused = it.isFocused },
            )
            if (password) {
                Icon(if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility, l("Show password", "إظهار كلمة المرور"),
                    tint = CarColors.OnNavyMuted.copy(alpha = 0.8f), modifier = Modifier.size(20.dp).clip(CircleShape).clickable { visible = !visible })
            }
        }
    }
}

/** The sign-in button: teal-to-amber gradient with a moving shine, like a dashboard ignition. */
@Composable
private fun IgnitionButton(text: String, loading: Boolean, onClick: () -> Unit) {
    val t = rememberInfiniteTransition(label = "shine")
    val shine by t.animateFloat(-0.4f, 1.4f, infiniteRepeatable(tween(2_400, easing = LinearEasing)), label = "s")
    Box(
        Modifier.fillMaxWidth().height(56.dp).clip(RoundedCornerShape(18.dp))
            .background(Brush.horizontalGradient(listOf(CarColors.Teal, CarColors.TealDark.copy(alpha = 0.9f), CarColors.Amber.copy(alpha = 0.85f))))
            .drawWithContent {
                drawContent()
                val x = shine * size.width
                drawRect(Brush.horizontalGradient(listOf(Color.Transparent, Color.White.copy(alpha = 0.25f), Color.Transparent), x - 80f, x + 80f))
            }
            .clickable(enabled = !loading, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (loading) CircularProgressIndicator(color = Color.White, strokeWidth = 2.5.dp, modifier = Modifier.size(24.dp))
        else Row(verticalAlignment = Alignment.CenterVertically) {
            Text(text, color = Color.White, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.width(10.dp))
            Icon(Icons.AutoMirrored.Outlined.ArrowForward, null, tint = Color.White, modifier = Modifier.size(20.dp))
        }
    }
}

/** 01b - 2-step verification: 6-digit code from the authenticator app, or a one-time recovery code. */
@Composable
private fun CodeStep(viewModel: LoginViewModel, state: LoginUiState, stationName: String) {
    val arabic = LocalAppLanguage.current == AppLanguage.Arabic
    BackHandler { viewModel.cancelCode() }
    Column(Modifier.fillMaxSize().paperBackground(dark = true).statusBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                BrandMark()
                Text("${tr("station")} · $stationName", color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(top = 6.dp))
            }
        }
        Column(Modifier.padding(horizontal = 24.dp, vertical = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Glyph(Icons.Outlined.Shield, size = 64.dp, dark = true, active = true)
            Spacer(Modifier.height(8.dp))
            Text(l("2-step verification", "التحقق بخطوتين"), style = MaterialTheme.typography.displaySmall, color = CarColors.Surface)
            Text(l("Open your authenticator app and type the 6-digit code for this station.", "افتح تطبيق المصادقة واكتب الرمز المكوّن من ٦ أرقام لهذه المحطة."),
                style = MaterialTheme.typography.bodyMedium, color = CarColors.OnNavyMuted)
        }
        Spacer(Modifier.weight(1f))
        Column(
            Modifier.fillMaxWidth()
                .background(CarColors.Background, RoundedCornerShape(topStart = 34.dp, topEnd = 34.dp))
                .navigationBarsPadding()
                .padding(horizontal = 24.dp, vertical = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            CarTextField(state.code, viewModel::onCodeChange, l("Code", "الرمز"), Icons.Outlined.Pin, keyboardType = KeyboardType.Ascii)
            Text(l("Lost your phone? Type one of your recovery codes instead (like ABCD-EF23).", "فقدت هاتفك؟ اكتب أحد رموز الاسترداد بدلاً منه (مثل ABCD-EF23)."),
                color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
            errorText(state.errorCode, arabic)?.let { Text(it, color = CarColors.OrangeDark, style = MaterialTheme.typography.bodyMedium) }
            CarPrimaryButton(l("Verify", "تحقق"), onClick = viewModel::verifyCode, loading = state.loading, enabled = state.code.length >= 6)
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TextButton(onClick = viewModel::cancelCode) { Text(l("Back to sign in", "العودة لتسجيل الدخول"), color = CarColors.Navy) }
            }
        }
    }
}
