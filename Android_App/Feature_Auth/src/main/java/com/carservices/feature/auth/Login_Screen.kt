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
import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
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
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.ui.text.input.KeyboardType
import com.carservices.core.designsystem.PillTabs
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
import com.carservices.core.designsystem.WarshtekCircuitHero
import com.carservices.core.designsystem.WarshtekNameReveal
import com.carservices.core.designsystem.WarshtekSplash
import com.carservices.core.designsystem.paperBackground
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPrimaryButton
import com.carservices.core.designsystem.CarTextField
import com.carservices.core.designsystem.LanguageToggle
import com.carservices.core.designsystem.LocalAppLanguage
import com.carservices.core.designsystem.tr

/**
 * 01 - Sign in. The Warshtek nut on a living circuit board: signals flow in from the stations, the nut tightens
 * with a spark, a scan beam sweeps (the AI the app runs on), and the form sits on a frosted glass card. The greeting follows the time of day.
 */
@Composable
fun LoginScreen(viewModel: LoginViewModel, stationName: String, onSignedIn: () -> Unit, onStationChanged: () -> Unit, onNeedsSetup: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val language = LocalAppLanguage.current
    LaunchedEffect(state.signedIn) { if (state.signedIn) onSignedIn() }
    LaunchedEffect(state.needsSetup) { if (state.needsSetup) { viewModel.setupHandled(); onNeedsSetup() } }
    if (state.mfaToken != null) { CodeStep(viewModel, state, stationName); return }
    state.forgot?.let { ForgotStep(viewModel, state, it, stationName); return }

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
                StationBadge(stationName, rememberStationLogo(viewModel), Modifier.weight(1f))
                LanguageToggle(language, onChange = { viewModel.setLanguage(it.code) })
            }

            Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp), verticalArrangement = Arrangement.Center) {
                Text(greeting.uppercase(), color = CarColors.Amber, style = MaterialTheme.typography.labelLarge.copy(letterSpacing = 2.sp))
                Text(tr("welcome_back"), style = MaterialTheme.typography.displaySmall, color = Color.White, fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.padding(top = 4.dp))
                Text(tr("signin_subtitle"), style = MaterialTheme.typography.bodyMedium, color = CarColors.OnNavyMuted, modifier = Modifier.padding(top = 4.dp))
                WarshtekNameReveal(Modifier.padding(top = 18.dp))
                WarshtekCircuitHero(Modifier.fillMaxWidth().padding(top = 10.dp).aspectRatio(2.4f))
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
                GlassField(state.username, viewModel::onUsernameChange, tr("username"), Icons.Outlined.Person, placeholder = l("e.g. karim.adel", "مثال: karim.adel"))
                GlassField(state.password, viewModel::onPasswordChange, tr("password"), Icons.Outlined.Lock, password = true, onDone = viewModel::signIn,
                    placeholder = l("Enter your password", "أدخل كلمة المرور"))
                errorText(state.errorCode, language == AppLanguage.Arabic)?.let {
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(CarColors.Orange.copy(alpha = 0.16f)).padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.ErrorOutline, null, tint = CarColors.Amber, modifier = Modifier.size(18.dp))
                        Text("  $it", color = CarColors.OrangeLight, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                IgnitionButton(tr("sign_in"), loading = state.loading, onClick = viewModel::signIn)
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    TextButton(onClick = viewModel::openForgot) { Text(tr("forgot_password"), color = CarColors.TealGlow, style = MaterialTheme.typography.labelLarge) }
                }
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
        WarshtekSplash(tagline = l("Your workshop, wired smart.", "ورشتك… بعقل ذكي"))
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

/** A dark glass input: label above, icon, teal glow when focused, eye toggle on passwords. */
@Composable
private fun GlassField(value: String, onChange: (String) -> Unit, label: String, icon: ImageVector, password: Boolean = false, onDone: (() -> Unit)? = null,
                       placeholder: String = "") {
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
                decorationBox = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(placeholder, color = CarColors.OnNavyMuted.copy(alpha = 0.45f), style = MaterialTheme.typography.bodyLarge, maxLines = 1)
                        inner()
                    }
                },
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

/** 01c - Forgot password: a code by SMS or email (any role, the owner too), then a new password of their own. */
@Composable
private fun ForgotStep(viewModel: LoginViewModel, state: LoginUiState, f: ForgotUi, stationName: String) {
    val arabic = LocalAppLanguage.current == AppLanguage.Arabic
    BackHandler { viewModel.closeForgot() }
    Column(Modifier.fillMaxSize().paperBackground(dark = true).statusBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.CenterVertically) {
            StationBadge(stationName, rememberStationLogo(viewModel), Modifier.weight(1f))
        }
        Column(Modifier.padding(horizontal = 24.dp, vertical = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Glyph(if (f.done) Icons.Outlined.Shield else Icons.Outlined.Lock, size = 64.dp, dark = true, active = true)
            Spacer(Modifier.height(8.dp))
            Text(if (f.done) l("Password changed", "تم تغيير كلمة المرور") else l("Forgot password", "نسيت كلمة المرور"),
                style = MaterialTheme.typography.displaySmall, color = CarColors.Surface)
            Text(when {
                f.done -> l("Sign in with your new password. You were signed out on every other phone.", "سجّل الدخول بكلمة المرور الجديدة. تم تسجيل خروجك من الهواتف الأخرى.")
                f.codeSent -> if (f.channel == "email") l("If this account has an email, a 6-digit code was sent to it. It expires in 10 minutes.", "إذا كان لهذا الحساب بريد إلكتروني فقد أُرسل إليه رمز من ٦ أرقام. ينتهي خلال ١٠ دقائق.")
                    else l("If this account has a mobile number, a 6-digit code was sent by SMS. It expires in 10 minutes.", "إذا كان لهذا الحساب رقم هاتف فقد أُرسل رمز من ٦ أرقام برسالة نصية. ينتهي خلال ١٠ دقائق.")
                else -> l("We send a code to the mobile number or email saved on your account. Only you will know the new password.", "نرسل رمزاً إلى الهاتف أو البريد المحفوظ في حسابك. كلمة المرور الجديدة لك وحدك.")
            }, style = MaterialTheme.typography.bodyMedium, color = CarColors.OnNavyMuted)
        }
        Spacer(Modifier.weight(1f))
        Column(
            Modifier.fillMaxWidth()
                .background(CarColors.Background, RoundedCornerShape(topStart = 34.dp, topEnd = 34.dp))
                .navigationBarsPadding()
                .padding(horizontal = 24.dp, vertical = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            when {
                f.done -> CarPrimaryButton(l("Back to sign in", "العودة لتسجيل الدخول"), onClick = viewModel::closeForgot)
                !f.codeSent -> {
                    CarTextField(state.username, viewModel::onUsernameChange, tr("username"), Icons.Outlined.Person, placeholder = l("e.g. karim.adel", "مثال: karim.adel"))
                    PillTabs(listOf(l("Code by SMS", "رمز برسالة نصية"), l("Code by email", "رمز بالبريد الإلكتروني")), if (f.channel == "email") 1 else 0,
                        { i -> viewModel.editForgot { it.copy(channel = if (i == 1) "email" else "sms") } })
                    errorText(state.errorCode, arabic)?.let { Text(it, color = CarColors.OrangeDark, style = MaterialTheme.typography.bodyMedium) }
                    CarPrimaryButton(l("Send code", "أرسل الرمز"), onClick = viewModel::sendResetCode, loading = state.loading, enabled = state.username.isNotBlank())
                }
                else -> {
                    CarTextField(f.code, { v -> viewModel.editForgot { it.copy(code = v.filter(Char::isDigit).take(6)) } }, l("Code", "الرمز"), Icons.Outlined.Pin,
                        keyboardType = KeyboardType.Number, placeholder = "123456")
                    CarTextField(f.newPassword, { v -> viewModel.editForgot { it.copy(newPassword = v) } }, l("New password", "كلمة المرور الجديدة"), Icons.Outlined.Lock, isPassword = true)
                    CarTextField(f.confirm, { v -> viewModel.editForgot { it.copy(confirm = v) } }, l("Confirm new password", "أكد كلمة المرور الجديدة"), Icons.Outlined.Lock, isPassword = true)
                    Text(l("At least 8 characters (10 for owners and accountants), a mix of letters, numbers and symbols, and not your username.",
                        "٨ أحرف على الأقل (١٠ للمالك والمحاسب)، مزيج من حروف وأرقام ورموز، ولا تحتوي على اسم المستخدم."),
                        color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                    errorText(state.errorCode, arabic)?.let { Text(it, color = CarColors.OrangeDark, style = MaterialTheme.typography.bodyMedium) }
                    CarPrimaryButton(l("Save new password", "احفظ كلمة المرور"), onClick = viewModel::submitNewPassword, loading = state.loading,
                        enabled = f.code.length == 6 && f.newPassword.isNotBlank() && f.confirm.isNotBlank())
                    TextButton(onClick = viewModel::sendResetCode, enabled = !state.loading) {
                        Icon(Icons.Outlined.Refresh, null, modifier = Modifier.size(18.dp)); Text("  " + l("Send a new code", "إرسال رمز جديد"))
                    }
                }
            }
            if (!f.done) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TextButton(onClick = viewModel::closeForgot) { Text(l("Back to sign in", "العودة لتسجيل الدخول"), color = CarColors.Navy) }
            }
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
            StationBadge(stationName, rememberStationLogo(viewModel), Modifier.weight(1f))
        }
        Column(Modifier.padding(horizontal = 24.dp, vertical = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val byEmail = state.mfaMethod == "email"
            Glyph(if (byEmail) Icons.Outlined.MarkEmailRead else Icons.Outlined.Shield, size = 64.dp, dark = true, active = true)
            Spacer(Modifier.height(8.dp))
            Text(if (byEmail) l("Check your email", "تحقق من بريدك") else l("2-step verification", "التحقق بخطوتين"),
                style = MaterialTheme.typography.displaySmall, color = CarColors.Surface)
            Text(if (byEmail) l("We sent a 6-digit code to ${state.codeSentTo ?: "your email"}. It expires in 10 minutes.",
                    "أرسلنا رمزاً من ٦ أرقام إلى ${state.codeSentTo ?: "بريدك"}. ينتهي خلال ١٠ دقائق.")
                else l("Open your authenticator app and type the 6-digit code for this station.", "افتح تطبيق المصادقة واكتب الرمز المكوّن من ٦ أرقام لهذه المحطة."),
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
            CarTextField(state.code, viewModel::onCodeChange, l("Code", "الرمز"), Icons.Outlined.Pin, keyboardType = KeyboardType.Ascii,
                placeholder = l("6-digit code or recovery code", "رمز من ٦ أرقام أو رمز استرداد"))
            if (state.mfaMethod == "email") {
                TextButton(onClick = viewModel::resendCode, enabled = state.resendIn == 0 && !state.loading) {
                    Icon(Icons.Outlined.Refresh, null, modifier = Modifier.size(18.dp))
                    Text("  " + if (state.resendIn > 0) l("Send a new code in ${state.resendIn}s", "إرسال رمز جديد بعد ${state.resendIn} ث") else l("Send a new code", "إرسال رمز جديد"))
                }
                Text(l("No email? Check Spam, or type one of your recovery codes (like ABCD-EF23).", "لم يصلك البريد؟ تحقق من الرسائل غير المرغوبة، أو اكتب أحد رموز الاسترداد (مثل ABCD-EF23)."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
            } else {
                Text(l("Lost your phone? Type one of your recovery codes instead (like ABCD-EF23).", "فقدت هاتفك؟ اكتب أحد رموز الاسترداد بدلاً منه (مثل ABCD-EF23)."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
            }
            errorText(state.errorCode, arabic)?.let { Text(it, color = CarColors.OrangeDark, style = MaterialTheme.typography.bodyMedium) }
            CarPrimaryButton(l("Verify", "تحقق"), onClick = viewModel::verifyCode, loading = state.loading, enabled = state.code.length >= 6)
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TextButton(onClick = viewModel::cancelCode) { Text(l("Back to sign in", "العودة لتسجيل الدخول"), color = CarColors.Navy) }
            }
        }
    }
}

/**
 * The station's own identity at the top of sign-in: a monogram badge (until stations can upload a logo)
 * with a slowly turning teal ring, the station name, and a "your station" label.
 */
@Composable
private fun rememberStationLogo(viewModel: LoginViewModel): ImageBitmap? {
    val version by viewModel.stationLogoVersion.collectAsStateWithLifecycle()
    return remember(version) {
        if (version == 0L) null
        else viewModel.stationLogoBytes()?.let { runCatching { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() }.getOrNull() }
    }
}

@Composable
private fun StationBadge(stationName: String, logo: ImageBitmap?, modifier: Modifier = Modifier) {
    val name = stationName.ifBlank { l("Your station", "محطتك") }
    val initials = remember(name) {
        name.split(' ', '-').map { it.trim() }.filter { it.isNotEmpty() && it.lowercase() !in setOf("al", "the", "ال") }
            .take(2).joinToString("") { it.first().uppercase() }.ifEmpty { name.take(1).uppercase() }
    }
    val spin by rememberInfiniteTransition(label = "badge").animateFloat(0f, 360f, infiniteRepeatable(tween(9_000, easing = LinearEasing)), label = "ring")
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    val enter by animateFloatAsState(if (shown) 1f else 0f, tween(700, easing = FastOutSlowInEasing), label = "badge-in")
    Row(modifier.graphicsLayer { alpha = enter; translationY = (1f - enter) * -20f }, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(52.dp), contentAlignment = Alignment.Center) {
            Canvas(Modifier.fillMaxSize()) {
                rotate(spin) {
                    drawArc(Brush.sweepGradient(listOf(Color.Transparent, CarColors.TealGlow, CarColors.Amber, Color.Transparent)), 0f, 300f, false,
                        style = Stroke(2.5f, cap = StrokeCap.Round))
                }
            }
            Box(Modifier.size(42.dp).clip(RoundedCornerShape(14.dp))
                .background(Brush.linearGradient(listOf(CarColors.Teal, Color(0xFF0B2545)))), contentAlignment = Alignment.Center) {
                // the station's own logo once the owner uploads one; the cross-fade covers the first download
                androidx.compose.animation.Crossfade(logo, label = "station-logo") { img ->
                    if (img != null) Image(img, contentDescription = name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text(initials, color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                    }
                }
            }
        }
        Spacer(Modifier.width(12.dp))
        Column {
            Text(name, color = Color.White, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(CarColors.TealGlow))
                Text("  ${tr("station")}", color = CarColors.TealGlow, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}
