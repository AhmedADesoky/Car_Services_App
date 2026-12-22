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

