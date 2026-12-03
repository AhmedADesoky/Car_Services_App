package com.carservices.feature.station

import androidx.compose.material.icons.outlined.Person
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material.icons.outlined.GpsFixed
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.QrCode2
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.Verified
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.carservices.core.designsystem.Avatar
import com.carservices.core.designsystem.CheckStatus
import com.carservices.core.designsystem.CueDots
import com.carservices.core.designsystem.FaceCue
import com.carservices.core.designsystem.FaceCueLine
import com.carservices.core.designsystem.FaceScanState
import com.carservices.core.designsystem.FaceScanner
import com.carservices.core.designsystem.ScanChip
import com.carservices.core.designsystem.VerifyRow
import com.carservices.core.designsystem.BigNumber
import com.carservices.core.designsystem.CameraViewfinder
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.Glyph
import com.carservices.core.designsystem.HairDivider
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.LiveDot
import com.carservices.core.designsystem.MeterBar
import com.carservices.core.designsystem.NavyCard
import com.carservices.core.designsystem.RingProgress
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.Stepper
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.l
import kotlinx.coroutines.delay

/* ========================================================================= S2 password + 2FA */

@Composable
fun PasswordScreen(nav: StationNav) {
    var step by remember { mutableIntStateOf(0) }
    var pass by remember { mutableStateOf("") }
    var saved by remember { mutableStateOf(false) }
    val rules = listOf(l("At least 10 characters", "١٠ أحرف على الأقل") to (pass.length >= 10), l("Letters and numbers", "حروف وأرقام") to (pass.any { it.isLetter() } && pass.any { it.isDigit() }), l("A symbol", "رمز") to pass.any { !it.isLetterOrDigit() })
    CarPage(title = Screen.S2.title(), subtitle = l("Step ${step + 1} of 3", "الخطوة ${step + 1} من ٣"), onBack = nav::back,
        bottomBar = { FloatingActionBar { CarButton(if (step < 2) l("Continue", "متابعة") else l("Finish", "إنهاء"), { if (step < 2) step++ else nav.back() }, enabled = step != 2 || saved) } }) {
        item { Stepper(3, step) }
        when (step) {
            0 -> {
                item { Text(l("Choose a new password", "اختر كلمة مرور جديدة"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy) }
                item { SoftField(l("New password", "كلمة المرور الجديدة"), pass, { pass = it }, icon = Icons.Outlined.Lock) }
                item {
                    GlassCard(padding = 14.dp) {
                        rules.forEach { (text, met) ->
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 4.dp)) {
                                Icon(Icons.Outlined.CheckCircle, null, tint = if (met) CarColors.Teal else CarColors.Divider, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(10.dp)); Text(text, color = if (met) CarColors.NavyInk else CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                        Spacer(Modifier.height(8.dp)); MeterBar(rules.count { it.second } / 3f)
                    }
                }
            }
            1 -> {
                item { Text(l("Turn on 2-step verification", "فعّل التحقق بخطوتين"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy) }
                item { Text(l("Scan this code with Google Authenticator or Microsoft Authenticator.", "امسح الرمز بتطبيق Google Authenticator أو Microsoft Authenticator."), color = CarColors.TextSecondary) }
                item {
                    GlassCard {
                        Box(Modifier.fillMaxWidth().height(200.dp), contentAlignment = Alignment.Center) { QrMock() }
                        HairDivider()
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("JBSW Y3DP EHPK 3PXP", fontFamily = FontFamily.Monospace, color = CarColors.Navy, modifier = Modifier.weight(1f))
                            Icon(Icons.Outlined.ContentCopy, l("Copy", "نسخ"), tint = CarColors.Teal)
                        }
                    }
                }
                item { SoftField(l("6-digit code", "الرمز المكوّن من ٦ أرقام"), "", {}, icon = Icons.Outlined.Key, placeholder = "123 456") }
            }
            else -> {
                item { Text(l("Save your recovery codes", "احفظ رموز الاسترداد"), style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy) }
                item { Text(l("Each code works once if you lose your phone. They are shown only now.", "كل رمز يعمل مرة واحدة إذا فقدت هاتفك. تظهر الآن فقط."), color = CarColors.TextSecondary) }
                item {
                    GlassCard {
                        listOf("7KQ2-9XM4", "P3LD-8WZT", "H6RN-2CVA", "Y9BE-5JKU", "M4TF-1QGS", "D8WP-6NHX").chunked(2).forEach { pair ->
                            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) { pair.forEach { Text(it, Modifier.weight(1f), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, color = CarColors.Navy, textAlign = TextAlign.Center) } }
                        }
                    }
                }
                item {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(saved, { saved = it }, colors = CheckboxDefaults.colors(checkedColor = CarColors.Teal))
                        Text(l("I saved them somewhere safe", "حفظتها في مكان آمن"), color = CarColors.NavyInk)
                    }
                }
            }
        }
    }
}

@Composable
private fun QrMock() {
    val pattern = remember { List(21 * 21) { i -> ((i * 7919) xor (i / 21 * 104729)) % 3 == 0 } }
    Column(Modifier.size(168.dp).clip(RoundedCornerShape(16.dp)).background(Color.White).border(1.dp, CarColors.Divider, RoundedCornerShape(16.dp)).padding(10.dp)) {
        for (r in 0 until 21) Row(Modifier.weight(1f)) {
            for (c in 0 until 21) {
                val finder = (r < 7 && c < 7) || (r < 7 && c > 13) || (r > 13 && c < 7)
                val ring = finder && ((r % 14 == 0 || r % 14 == 6 || c % 14 == 0 || c % 14 == 6 || (r in 2..4 || r in 16..18) && (c in 2..4 || c in 16..18)))
                val on = if (finder) ring else pattern[r * 21 + c]
                Box(Modifier.weight(1f).fillMaxWidth().background(if (on) CarColors.Navy else Color.Transparent))
            }
        }
    }
}

/* ============================================================================= W7 my profile */

@Composable
fun MyProfileScreen(nav: StationNav, userName: String, repo: StationRepository) {
    val vm = androidx.lifecycle.viewmodel.compose.viewModel(key = "my-profile") { MyProfileViewModel(repo) }
    val s by vm.state.collectAsStateWithLifecycle()
    val p = s.profile
    var phone by remember(p?.phone) { mutableStateOf(p?.phone ?: "") }
    var editing by remember { mutableStateOf(false) }
    CarPage(title = Screen.W7.title(), onBack = nav::back) {
        item {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                Avatar(p?.fullNameEn ?: userName.ifBlank { "Me" }, size = 92.dp)
                Spacer(Modifier.height(10.dp))
                Text(p?.fullNameEn ?: userName, style = MaterialTheme.typography.headlineSmall, color = CarColors.Navy)
                StatusPill(listOfNotNull(p?.roles?.firstOrNull()?.let { roleLabel(it) }, p?.primaryBranch?.name).joinToString(" · ").ifBlank { "—" }, CarColors.Teal, Modifier.padding(top = 6.dp))
            }
        }
        item { ErrorNote(s.error) }
        item {
            GlassCard(padding = 8.dp) {
                CarRow(l("Username", "اسم المستخدم"), p?.username?.let { "@$it" } ?: "—", icon = Icons.Outlined.Person)
                CarRow(l("Phone", "الهاتف"), p?.phone ?: l("Not set - needed for password reset codes", "غير محدد - مطلوب لرموز استعادة كلمة المرور"), icon = Icons.Outlined.Phone, onClick = { editing = !editing })
                CarRow(l("Language", "اللغة"), if (p?.locale == "en") "English" else "العربية", icon = Icons.Outlined.Language,
                    onClick = { vm.save(null, if (p?.locale == "en") "ar" else "en") })
                CarRow(l("Password & 2-step", "كلمة المرور والتحقق"), l("Change your password", "غيّر كلمة المرور"), icon = Icons.Outlined.Lock, onClick = { nav.open(Screen.S2) })
            }
        }
        if (editing) item {
            GlassCard {
                SoftField(l("Mobile", "الهاتف"), phone, { phone = it }, icon = Icons.Outlined.Phone, placeholder = "+965 5xxx xxxx")
                Spacer(Modifier.height(10.dp))
                CarButton(if (s.busy) l("Saving…", "جارٍ الحفظ…") else l("Save", "حفظ"), { vm.save(phone, null); editing = false }, enabled = !s.busy && phone.length >= 8)
            }
        }
        if (s.saved) item { StatusPill(l("Saved", "تم الحفظ"), CarColors.Teal) }
        if (p?.hasWorkerProfile == true) {
            item { SectionTitle(l("My work", "عملي")) }
            item {
                GlassCard {
                    KeyValue(l("Employee code", "رقم الموظف"), p.employeeCode)
                    KeyValue(l("Branches", "الفروع"), p.branches.joinToString { it.name }.ifBlank { "—" })
                    KeyValue(l("Shifts per week", "الورديات أسبوعياً"), "${p.schedule.size}")
                }
            }
        }
    }
}

