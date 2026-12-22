package com.carservices.feature.station

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Security
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.MeterBar
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.MeResponse
import com.carservices.core.network.MfaEnableRequest
import com.carservices.core.network.MfaSetupResponse
import com.carservices.core.network.PasswordChangeRequest
import com.carservices.core.network.SessionResponse
import kotlinx.coroutines.launch

/**
 * S2 Password & 2-step (real, for every role): change the password (current + new; other phones are signed out and
 * this phone gets a new session) and, when 2-step is off, turn it on with an authenticator app or by email.
 * Recovery codes are shown once. Nothing here is stored on the phone except the new session tokens.
 */
@Composable
fun PasswordScreen(nav: StationNav, repo: StationRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val refreshSession = LocalRefreshSession.current
    var me by remember { mutableStateOf<MeResponse?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var busy by remember { mutableStateOf(false) }
    var current by remember { mutableStateOf("") }
    var pass by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var passwordDone by remember { mutableStateOf(false) }
    var method by remember { mutableStateOf<String?>(null) }         // "totp" | "email" while setting up
    var setup by remember { mutableStateOf<MfaSetupResponse?>(null) }
    var emailSentTo by remember { mutableStateOf<String?>(null) }
    var code by remember { mutableStateOf("") }
    var recovery by remember { mutableStateOf<List<String>>(emptyList()) }
    var saved by remember { mutableStateOf(false) }
    var noApp by remember { mutableStateOf(false) }

    suspend fun loadMe() { (repo.call { me() } as? ApiResult.Success)?.value?.let { me = it } }
    LaunchedEffect(Unit) { loadMe() }

    /** Calls that need the explicit bearer (they return a new session that replaces the stored one). */
    suspend fun bearer(): String? = repo.tokens?.accessToken()?.let { "Bearer $it" }
    suspend fun keep(s: SessionResponse) { s.refreshToken?.let { repo.tokens?.save(s.accessToken, it) } }

    val rules = listOf(
        l("At least 10 characters", "١٠ أحرف على الأقل") to (pass.length >= 10),
        l("Letters and numbers", "حروف وأرقام") to (pass.any { it.isLetter() } && pass.any { it.isDigit() }),
        l("A symbol", "رمز") to pass.any { !it.isLetterOrDigit() },
        l("Both passwords match", "كلمتا المرور متطابقتان") to (pass.isNotEmpty() && pass == again),
    )

    fun changePassword() {
        busy = true; error = null
        scope.launch {
            val b = bearer()
            val r = if (b == null) ApiResult.Failure(com.carservices.core.network.Problem("SESSION_EXPIRED")) else repo.call { changePassword(b, PasswordChangeRequest(current, pass)) }
            when (r) {
                is ApiResult.Success -> { keep(r.value); passwordDone = true; current = ""; pass = ""; again = "" }
                else -> error = r.error()
            }
            busy = false
        }
    }

    fun startTwoStep(kind: String) {
        busy = true; error = null; method = kind; code = ""
        scope.launch {
            val b = bearer()
            if (b == null) { error = UiError("SESSION_EXPIRED"); busy = false; return@launch }
            if (kind == "totp") {
                when (val r = repo.call { startMfaSetup(b) }) { is ApiResult.Success -> setup = r.value; else -> { error = r.error(); method = null } }
            } else {
                when (val r = repo.call { startEmailMfa(b) }) { is ApiResult.Success -> emailSentTo = r.value.sentTo; else -> { error = r.error(); method = null } }
            }
            busy = false
        }
    }

    fun confirmTwoStep() {
        busy = true; error = null
        scope.launch {
            val b = bearer()
            if (b == null) { error = UiError("SESSION_EXPIRED"); busy = false; return@launch }
            val r = if (method == "totp") repo.call { enableMfa(b, MfaEnableRequest(code.trim())) } else repo.call { enableEmailMfa(b, MfaEnableRequest(code.trim())) }
            when (r) {
                is ApiResult.Success -> { keep(r.value); recovery = r.value.recoveryCodes; method = null; setup = null; loadMe(); refreshSession() }
                else -> error = r.error()
            }
            busy = false
        }
    }

    CarPage(title = Screen.S2.title(), onBack = { if (recovery.isEmpty() || saved) nav.back() }) {
        item { ErrorNote(error) }

        // ---------------------------------------------------------------- recovery codes (shown once)
        if (recovery.isNotEmpty()) {
            item { SectionTitle(l("Save your recovery codes", "احفظ رموز الاسترداد")) }
            item {
                GlassCard {
                    Text(l("Each code works once if you lose your phone. They are shown only now.", "كل رمز يعمل مرة واحدة إذا فقدت هاتفك. تظهر الآن فقط."), color = CarColors.TextSecondary)
                    Spacer(Modifier.height(10.dp))
                    recovery.chunked(2).forEach { pair ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                            pair.forEach { Text(it, Modifier.weight(1f), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, color = CarColors.Navy, textAlign = TextAlign.Center) }
                        }
                    }
                    GhostButton(l("Copy all", "نسخ الكل"), { copy(context, recovery.joinToString("\n")) }, icon = Icons.Outlined.ContentCopy)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(saved, { saved = it }, colors = CheckboxDefaults.colors(checkedColor = CarColors.Teal))
                        Text(l("I saved them somewhere safe", "حفظتها في مكان آمن"), color = CarColors.NavyInk)
                    }
                    CarButton(l("Done", "تم"), { recovery = emptyList() }, enabled = saved, tone = CarColors.Teal)
                }
            }
            return@CarPage
        }

        // ---------------------------------------------------------------- password
        item { SectionTitle(l("Change your password", "تغيير كلمة المرور")) }
        if (passwordDone) item {
            GlassCard(padding = 12.dp) { CarRow(l("Password changed", "تم تغيير كلمة المرور"), l("Other phones were signed out.", "تم تسجيل الخروج من الهواتف الأخرى."), icon = Icons.Outlined.CheckCircle) }
        }
        item {
            GlassCard {
                SoftField(l("Current password", "كلمة المرور الحالية"), current, { current = it }, icon = Icons.Outlined.Lock, isPassword = true)
                Spacer(Modifier.height(8.dp))
                SoftField(l("New password", "كلمة المرور الجديدة"), pass, { pass = it }, icon = Icons.Outlined.Key, isPassword = true)
                Spacer(Modifier.height(8.dp))
                SoftField(l("New password again", "كلمة المرور الجديدة مرة أخرى"), again, { again = it }, icon = Icons.Outlined.Key, isPassword = true)
                Spacer(Modifier.height(10.dp))
                rules.forEach { (text, met) ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 3.dp)) {
                        Icon(Icons.Outlined.CheckCircle, null, tint = if (met) CarColors.Teal else CarColors.Divider, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(10.dp)); Text(text, color = if (met) CarColors.NavyInk else CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                Spacer(Modifier.height(8.dp)); MeterBar(rules.count { it.second } / 4f)
                Spacer(Modifier.height(10.dp))
                CarButton(if (busy && method == null) l("Saving…", "جارٍ الحفظ…") else l("Change password", "تغيير كلمة المرور"), ::changePassword,
                    enabled = !busy && current.isNotEmpty() && rules.all { it.second })
            }
        }
        item {
            Text(l("Forgot it? Sign out and use \"Forgot password?\" - a link comes by SMS or email.", "نسيتها؟ سجّل الخروج واستخدم \"نسيت كلمة المرور؟\" - يصلك رابط عبر الرسائل أو البريد."),
                color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
        }

        // ---------------------------------------------------------------- 2-step
        item { SectionTitle(l("2-step verification", "التحقق بخطوتين")) }
        val m = me
        if (m?.mfaEnabled == true) item {
            GlassCard(padding = 10.dp) {
                CarRow(l("2-step verification is on", "التحقق بخطوتين مفعّل"),
                    if (m.mfaMethod == "email") l("Codes by email", "رموز عبر البريد") else l("Authenticator app", "تطبيق المصادقة"), icon = Icons.Outlined.Security) {
                    StatusPill(l("On", "مفعّل"), CarColors.Teal)
                }
                Text(l("To change the method, ask the owner to reset your 2-step from Team > Account & security.", "لتغيير الطريقة، اطلب من المالك إعادة ضبط التحقق من الفريق ← الحساب والأمان."),
                    color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
            }
        } else if (m != null) {
            if (method == null) item {
                GlassCard(padding = 8.dp) {
                    CarRow(l("Use an authenticator app", "استخدم تطبيق مصادقة"), "Google / Microsoft Authenticator", icon = Icons.Outlined.PhoneAndroid, onClick = { if (!busy) startTwoStep("totp") })
                    CarRow(l("Use codes by email", "استخدم رموزاً عبر البريد"), l("A code to your email at each sign-in", "رمز إلى بريدك عند كل دخول"), icon = Icons.Outlined.Email, onClick = { if (!busy) startTwoStep("email") })
                }
            }
            if (method == "totp") setup?.let { st ->
                item {
                    GlassCard {
                        Text(l("1. Open your authenticator app and add this account.", "١. افتح تطبيق المصادقة وأضف هذا الحساب."), color = CarColors.NavyInk)
                        Spacer(Modifier.height(8.dp))
                        CarButton(l("Open authenticator app", "افتح تطبيق المصادقة"), {
                            try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(st.otpauthUri)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: ActivityNotFoundException) { noApp = true }
                        }, icon = Icons.Outlined.PhoneAndroid)
                        if (noApp) Text(l("No authenticator app found. Install one, or type the key below.", "لم يتم العثور على تطبيق مصادقة. ثبّت واحداً أو اكتب المفتاح أدناه."), color = CarColors.Orange, style = MaterialTheme.typography.bodySmall)
                        Spacer(Modifier.height(8.dp))
                        Text(l("Or type this key:", "أو اكتب هذا المفتاح:"), color = CarColors.TextSecondary, style = MaterialTheme.typography.bodySmall)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(st.secret.chunked(4).joinToString(" "), fontFamily = FontFamily.Monospace, color = CarColors.Navy, modifier = Modifier.weight(1f))
                            GhostButton(l("Copy", "نسخ"), { copy(context, st.secret) }, icon = Icons.Outlined.ContentCopy)
                        }
                    }
                }
            }
            if (method == "email" && emailSentTo != null) item {
                GlassCard(padding = 12.dp) { CarRow(l("Code sent", "تم إرسال الرمز"), emailSentTo, icon = Icons.Outlined.Email) }
            }
            if (method != null && (setup != null || emailSentTo != null)) item {
                GlassCard {
                    SoftField(l("6-digit code", "الرمز المكوّن من ٦ أرقام"), code, { code = it.filter(Char::isDigit).take(6) }, icon = Icons.Outlined.Key, placeholder = "123456", keyboardType = KeyboardType.Number)
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(10.dp)) {
                        GhostButton(l("Cancel", "إلغاء"), { method = null; setup = null; emailSentTo = null }, Modifier.weight(1f))
                        CarButton(l("Turn on", "تفعيل"), ::confirmTwoStep, Modifier.weight(1f), enabled = !busy && code.length == 6, tone = CarColors.Teal)
                    }
                }
            }
        }
    }
}

private fun copy(context: Context, text: String) {
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager)?.setPrimaryClip(ClipData.newPlainText("Warshtek", text))
}
