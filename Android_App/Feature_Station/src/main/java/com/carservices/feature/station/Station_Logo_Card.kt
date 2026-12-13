package com.carservices.feature.station

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AddPhotoAlternate
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.StationLogoCache
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

private const val LOGO_PX = 512

/** S6 - the station's logo, shown at the top of the sign-in screen on every phone of this station. */
@Composable
fun StationLogoCard(cache: StationLogoCache) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<UiError?>(null) }
    val version by cache.version.collectAsState()
    val logo = remember(version) { if (version == 0L) null else cache.bytes()?.let { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() } }
    LaunchedEffect(Unit) { cache.syncSignedIn() }

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        busy = true; error = null
        scope.launch {
            val png = withContext(Dispatchers.Default) { squareLogo(context, uri) }
            error = if (png == null) UiError("LOGO_TYPE") else cache.upload(png).error()
            busy = false
        }
    }
    val spin by rememberInfiniteTransition(label = "logo").animateFloat(0f, 360f, infiniteRepeatable(tween(8_000, easing = LinearEasing)), label = "ring")

    GlassCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(84.dp), contentAlignment = Alignment.Center) {
                Canvas(Modifier.fillMaxSize()) {
                    rotate(spin) {
                        drawArc(Brush.sweepGradient(listOf(Color.Transparent, CarColors.Teal, CarColors.Amber, Color.Transparent)), 0f, 300f, false,
                            style = Stroke(3f, cap = StrokeCap.Round))
                    }
                }
                Box(Modifier.size(70.dp).clip(RoundedCornerShape(20.dp)).background(Brush.linearGradient(listOf(CarColors.Teal, CarColors.Navy))),
                    contentAlignment = Alignment.Center) {
                    Crossfade(logo, label = "logo") { img ->
                        if (img != null) Image(img, l("Station logo", "شعار المحطة"), Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Storefront, null, tint = Color.White, modifier = Modifier.size(32.dp)) }
                    }
                    if (busy) Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                    }
                }
            }
            Column(Modifier.padding(start = 14.dp).weight(1f)) {
                Text(l("Station logo", "شعار المحطة"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Text(l("Shown on the sign-in screen of every phone. Square images look best.", "يظهر في شاشة الدخول على كل الأجهزة. الصور المربعة أفضل."),
                    style = MaterialTheme.typography.bodySmall, color = CarColors.TextSecondary)
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            GhostButton(if (logo == null) l("Choose logo", "اختر الشعار") else l("Change", "تغيير"),
                { if (!busy) pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                Modifier.weight(1f), icon = Icons.Outlined.AddPhotoAlternate)
            if (logo != null) GhostButton(l("Remove", "إزالة"), {
                if (!busy) { busy = true; scope.launch { error = cache.remove().error(); busy = false } }
            }, Modifier.weight(1f), icon = Icons.Outlined.Delete, color = CarColors.OrangeDark)
        }
        if (error != null) Text(
            when (error?.code) {
                "LOGO_TYPE" -> l("Use a PNG or JPEG image.", "استخدم صورة PNG أو JPEG.")
                "LOGO_TOO_LARGE" -> l("That image is too large.", "الصورة كبيرة جدًا.")
                "NETWORK" -> l("No connection. Try again.", "لا يوجد اتصال. حاول مرة أخرى.")
                else -> error?.detail ?: l("Could not save the logo.", "تعذّر حفظ الشعار.")
            }, color = CarColors.OrangeDark, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp))
    }
}

/** Centre-crops the picked image to a square, scales it to 512 px and encodes PNG (JPEG if the PNG is too big). */
private fun squareLogo(context: Context, uri: Uri): ByteArray? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (minOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= LOGO_PX) sample *= 2
    val src = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
    val side = minOf(src.width, src.height)
    val square = Bitmap.createBitmap(src, (src.width - side) / 2, (src.height - side) / 2, side, side)
    val out = Bitmap.createScaledBitmap(square, minOf(LOGO_PX, side), minOf(LOGO_PX, side), true)
    val png = ByteArrayOutputStream().also { out.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    if (png.size <= 1_000_000) png else ByteArrayOutputStream().also { out.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
}.getOrNull()
