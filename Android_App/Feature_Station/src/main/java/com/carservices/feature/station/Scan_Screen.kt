package com.carservices.feature.station

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.FlashOn
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.GlassIconButton
import com.carservices.core.designsystem.KuwaitPlate
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.l
import java.util.concurrent.Executors
import kotlin.math.max

/* ============================================================================== 07 scan plate */

@Composable
fun ScanPlateScreen(nav: StationNav, repo: StationRepository) {
    // AI plate reading is a subscription feature; without it the worker types the plate (always included)
    if (!LocalAccess.current.can("feature.plate_scan")) { TypedPlateScreen(nav, repo); return }
    val context = LocalContext.current
    val model = remember { PlateModel.get(context) }
    val vm = viewModel(key = "scan") { ScanViewModel(repo, model) }
    val s by vm.state.collectAsStateWithLifecycle()
    var granted by remember { mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let { decodePhoto(context, it) }?.let(vm::readPhoto) }
    var typing by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var number by remember { mutableStateOf("") }
    var torch by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { if (!granted) ask.launch(Manifest.permission.CAMERA) }
    LaunchedEffect(s.candidate) { s.candidate?.let { code = it.code; number = it.number } }
    LaunchedEffect(s.result) {
        val r = s.result ?: return@LaunchedEffect
        vm.consumed()
        when {
            r.openOrder != null -> nav.openOrder(r.openOrder!!.id, Screen.InProgress, replace = true)
            r.vehicle != null -> nav.openVehicle(r.vehicle!!.id, Screen.Returning, replace = true, scanId = r.scanId)
            else -> nav.newCar(r.plateKey, scanId = r.scanId)
        }
    }
    CarPage(title = Screen.Scan.title(), subtitle = l("Point at the plate", "وجّه الكاميرا للّوحة"), onBack = nav::back, dark = true,
        actions = { if (granted) GlassIconButton(Icons.Outlined.FlashOn, l("Torch", "الإضاءة"), { torch = !torch }, dark = true) },
        bottomBar = {
            FloatingActionBar(dark = true) {
                val c = s.candidate
                AnimatedVisibility(c != null, enter = slideInVertically { it } + fadeIn()) {
                    if (c != null) GlassCard(padding = 16.dp) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(l("Is this the plate?", "هل هذه هي اللوحة؟"), style = MaterialTheme.typography.titleMedium, color = CarColors.NavyInk, modifier = Modifier.weight(1f))
                            StatusPill(if (c.source == "device") l("Phone", "الهاتف") else l("Server", "الخادم"), if ((c.confidence ?: 0.0) >= PlateModel.CONFIDENT) CarColors.Teal else CarColors.Amber)
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            SoftField(l("Code", "الرمز"), code, { code = it.filter(Char::isDigit).take(2) }, Modifier.weight(0.7f), keyboardType = KeyboardType.Number)
                            SoftField(l("Number", "الرقم"), number, { number = it.filter(Char::isDigit).take(5) }, Modifier.weight(1.3f), keyboardType = KeyboardType.Number)
                        }
                        ErrorNote(s.error)
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            GhostButton(l("Scan again", "امسح مجدداً"), vm::rescan, icon = Icons.Outlined.Refresh)
                            CarButton(if (s.confirming) l("Checking…", "جارٍ التحقق…") else l("Confirm", "تأكيد"), { vm.confirm(code, number) }, Modifier.weight(1f),
                                icon = Icons.Outlined.Check, enabled = !s.confirming && plateKeyOf(code, number) != null)
                        }
                    }
                }
                if (s.candidate == null) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    GhostButton(l("Type it", "اكتبها"), { typing = !typing }, Modifier.weight(1f), icon = Icons.Outlined.Keyboard, color = Color.White)
                    GhostButton(l("Photo", "صورة"), { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, Modifier.weight(1f), icon = Icons.Outlined.PhotoLibrary, color = Color.White)
                    if (granted) GhostButton(l("Read now", "اقرأ الآن"), vm::shutter, Modifier.weight(1f), icon = Icons.Outlined.PhotoCamera, color = Color.White)
                }
            }
        },
    ) {
        item {
            Box(Modifier.fillMaxWidth().aspectRatio(0.85f).clip(RoundedCornerShape(30.dp)).background(Color(0xFF060F1C))) {
                if (granted) PlateCamera(torch, vm::onFrame)
                else if (s.candidate == null && !s.reading) Text(l("Allow the camera to scan plates, or type the plate.", "اسمح باستخدام الكاميرا لمسح اللوحات، أو اكتب اللوحة."),
                    color = Color.White, modifier = Modifier.align(Alignment.Center).padding(24.dp))
                PlateGuide()
                s.candidate?.let { Box(Modifier.align(Alignment.Center)) { KuwaitPlate(it.code, it.number, scale = 1.1f) } }
                val status = when {
                    s.reading -> l("Reading on the server…", "جارٍ القراءة على الخادم…")
                    s.candidate != null -> l("Plate read", "تمت قراءة اللوحة")
                    s.hint == "TYPE_IT" -> l("Can't read it. Type the plate or try a closer photo.", "تعذرت القراءة. اكتب اللوحة أو التقط صورة أقرب.")
                    s.hint == "NO_PLATE" -> l("No plate found. Move closer.", "لم يتم العثور على لوحة. اقترب أكثر.")
                    !s.hasModel -> l("Hold steady — the server reads the plate", "ثبّت الهاتف — الخادم يقرأ اللوحة")
                    else -> l("Hold steady…", "ثبّت الهاتف…")
                }
                Column(Modifier.align(Alignment.BottomCenter).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(status, color = Color.White, style = MaterialTheme.typography.titleMedium)
                    s.lastMs?.let { Text(l("on the phone: $it ms", "على الهاتف: $it مللي ثانية"), color = Color.White.copy(alpha = 0.5f), style = MaterialTheme.typography.labelMedium) }
                }
            }
        }
        if (s.candidate == null && s.error != null) item { ErrorNote(s.error) }
        if (typing && s.candidate == null) item { PlateEntryPanel(nav, repo, code, number, { code = it }, { number = it }) }
    }
}

/** The station's subscription has no AI plate scanning: the same screen, typed entry only, no camera. */
@Composable
private fun TypedPlateScreen(nav: StationNav, repo: StationRepository) {
    var code by remember { mutableStateOf("") }
    var number by remember { mutableStateOf("") }
    CarPage(title = Screen.Scan.title(), subtitle = l("Type the plate", "اكتب اللوحة"), onBack = nav::back) {
        item { PlateEntryPanel(nav, repo, code, number, { code = it }, { number = it }, dark = false) }
    }
}

/** Plate-shaped guide drawn over the camera. */
@Composable
private fun PlateGuide() {
    Canvas(Modifier.fillMaxSize()) {
        val bw = size.width * 0.78f; val bh = bw * 0.36f; val l = (size.width - bw) / 2; val t = (size.height - bh) / 2; val c = 26.dp.toPx(); val st = 3.dp.toPx()
        listOf(Offset(l, t) to Pair(1f, 1f), Offset(l + bw, t) to Pair(-1f, 1f), Offset(l, t + bh) to Pair(1f, -1f), Offset(l + bw, t + bh) to Pair(-1f, -1f)).forEach { (o, d) ->
            drawLine(CarColors.TealGlow, o, Offset(o.x + c * d.first, o.y), st, StrokeCap.Round)
            drawLine(CarColors.TealGlow, o, Offset(o.x, o.y + c * d.second), st, StrokeCap.Round)
        }
    }
}

/** CameraX preview + analysis: about 3 frames a second go to the plate reader (latest frame only, never queued). */
@Composable
private fun PlateCamera(torch: Boolean, onFrame: (Bitmap) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val executor = remember { Executors.newSingleThreadExecutor() }
    var camera by remember { mutableStateOf<Camera?>(null) }
    LaunchedEffect(torch, camera) { camera?.cameraControl?.enableTorch(torch) }
    DisposableEffect(Unit) { onDispose { runCatching { ProcessCameraProvider.getInstance(context).get().unbindAll() }; executor.shutdown() } }
    AndroidView(factory = { ctx ->
        val view = PreviewView(ctx).apply { scaleType = PreviewView.ScaleType.FILL_CENTER }
        val future = ProcessCameraProvider.getInstance(ctx)
        future.addListener({
            val provider = future.get()
            val preview = Preview.Builder().build().also { it.surfaceProvider = view.surfaceProvider }
            var last = 0L
            val analysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                .build()
            analysis.setAnalyzer(executor) { image ->
                image.use {
                    val now = System.currentTimeMillis()
                    if (now - last < 300) return@use
                    last = now
                    val raw = it.toBitmap()
                    val rot = it.imageInfo.rotationDegrees
                    val frame = if (rot == 0) raw else Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, Matrix().apply { postRotate(rot.toFloat()) }, true)
                    onFrame(frame)
                }
            }
            runCatching {
                provider.unbindAll()
                camera = provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            }
        }, ContextCompat.getMainExecutor(ctx))
        view
    }, modifier = Modifier.fillMaxSize())
}

/** Gallery photo -> bitmap, at most ~2000 px on the long side. */
private fun decodePhoto(context: Context, uri: Uri): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / sample > 2000) sample *= 2
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
}.getOrNull()
