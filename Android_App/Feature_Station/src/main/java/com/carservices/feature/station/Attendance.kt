package com.carservices.feature.station

import android.Manifest
import android.app.Activity
import android.content.ContextWrapper
import android.graphics.BitmapFactory
import android.view.WindowManager
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Face
import androidx.compose.material.icons.outlined.GpsFixed
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Verified
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.carservices.core.designsystem.CarButton
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.CarPage
import com.carservices.core.designsystem.ToggleRow
import com.carservices.core.designsystem.CarRow
import com.carservices.core.designsystem.CheckStatus
import com.carservices.core.designsystem.FaceCue
import com.carservices.core.designsystem.FaceCueLine
import com.carservices.core.designsystem.FloatingActionBar
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.Glyph
import com.carservices.core.designsystem.KeyValue
import com.carservices.core.designsystem.PillTabs
import com.carservices.core.designsystem.RingProgress
import com.carservices.core.designsystem.ScanChip
import com.carservices.core.designsystem.SoftField
import com.carservices.core.designsystem.StatusPill
import com.carservices.core.designsystem.VerifyRow
import com.carservices.core.designsystem.l
import com.carservices.core.network.ApiResult
import com.carservices.core.network.AttendanceBoard
import com.carservices.core.network.AttendanceMe
import com.carservices.core.network.BoardWorker
import com.carservices.core.network.ChallengeRequest
import com.carservices.core.network.CheckIntegrity
import com.carservices.core.network.CheckLocation
import com.carservices.core.network.CheckMeta
import com.carservices.core.network.CheckResult
import com.carservices.core.network.LocationPing
import com.carservices.core.network.ManualAttendanceRequest
import com.carservices.core.network.PingBatch
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.math.max

/*
 * Phase 6 attendance on the phone (screens 03-06 + 17). The phone only collects: 5 upright camera frames (frontal ->
 * head turned the asked way -> frontal), one GPS fix with Android's mock flag, and a root hint. Every decision (face
 * match, liveness, head turn, geofence) is made by the server; frames are sent once over TLS and never saved here.
 */

private val wire = Json { encodeDefaults = true; explicitNulls = false }

/** The last answer, for the result screens (04 / 05). Process memory only. */
object AttendanceSession {
    var last by mutableStateOf<CheckResult?>(null)
    var kind by mutableStateOf("in")
}

/* ------------------------------------------------------------------------------------------- camera */

/** Front camera preview + still capture. [shot] returns an upright JPEG (long side <= 960 px) or null. */
class FaceShutter {
    internal var capture: ImageCapture? = null
    private val executor = Executors.newSingleThreadExecutor()

    suspend fun shot(): ByteArray? = withTimeoutOrNull(5_000) {
        val c = capture ?: return@withTimeoutOrNull null
        suspendCancellableCoroutine { cont ->
            c.takePicture(executor, object : ImageCapture.OnImageCapturedCallback() {
                override fun onCaptureSuccess(image: ImageProxy) {
                    val bytes = runCatching { image.use { upright(it) } }.getOrNull()
                    if (cont.isActive) cont.resume(bytes)
                }
                override fun onError(exception: ImageCaptureException) { if (cont.isActive) cont.resume(null) }
            })
        }
    }

    private fun upright(image: ImageProxy): ByteArray {
        val raw = image.toBitmap()
        val rot = image.imageInfo.rotationDegrees
        val scale = 960f / max(raw.width, raw.height)
        val m = Matrix().apply { if (scale < 1f) postScale(scale, scale); if (rot != 0) postRotate(rot.toFloat()) }
        val frame = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true)
        val out = ByteArrayOutputStream()
        frame.compress(Bitmap.CompressFormat.JPEG, 88, out)
        if (frame !== raw) frame.recycle()
        raw.recycle()
        return out.toByteArray()
    }

    fun close() = executor.shutdown()
}

@Composable
fun FaceCamera(shutter: FaceShutter, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    DisposableEffect(Unit) { onDispose { runCatching { ProcessCameraProvider.getInstance(context).get().unbindAll() }; shutter.close() } }
    AndroidView(factory = { ctx ->
        val view = PreviewView(ctx).apply { scaleType = PreviewView.ScaleType.FILL_CENTER }
        val future = ProcessCameraProvider.getInstance(ctx)
        future.addListener({
            val provider = future.get()
            val preview = Preview.Builder().build().also { it.surfaceProvider = view.surfaceProvider }
            val capture = ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build()
            runCatching {
                provider.unbindAll()
                provider.bindToLifecycle(owner, CameraSelector.DEFAULT_FRONT_CAMERA, preview, capture)
                shutter.capture = capture
            }
        }, ContextCompat.getMainExecutor(ctx))
        view
    }, modifier = modifier)
}

/** A round camera window with a ring that shows how far the check is. */
@Composable
private fun FaceWindow(shutter: FaceShutter, progress: Float, tint: Color, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(horizontal = 40.dp).aspectRatio(1f), contentAlignment = Alignment.Center) {
        RingProgress(progress, Modifier.fillMaxSize(), size = 300.dp, stroke = 6.dp, color = tint) {}
        FaceCamera(shutter, Modifier.fillMaxSize().padding(14.dp).clip(CircleShape).border(2.dp, Color.White, CircleShape))
    }
}

/* ------------------------------------------------------------------------------------------- screen light */

/** Mean brightness (0-255) of the middle of a JPEG frame, where the face is: decides whether the screen must light it. */
internal fun centreLuma(jpeg: ByteArray): Double {
    val bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, BitmapFactory.Options().apply { inSampleSize = 8 }) ?: return 255.0
    val x0 = bmp.width * 3 / 10; val y0 = bmp.height * 3 / 10; val w = maxOf(1, bmp.width * 4 / 10); val h = maxOf(1, bmp.height * 4 / 10)
    val px = IntArray(w * h)
    bmp.getPixels(px, 0, w, x0, y0, w, h)
    bmp.recycle()
    return px.sumOf { c -> 0.299 * ((c shr 16) and 0xFF) + 0.587 * ((c shr 8) and 0xFF) + 0.114 * (c and 0xFF) } / px.size
}

/** Below this the room is too dark for the liveness check: the screen lights the face (white + full brightness). */
internal const val DARK_ROOM_LUMA = 70.0

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/** Full screen brightness while the screen light is on; restored afterwards. */
internal fun setScreenLight(context: Context, on: Boolean) {
    val window = context.activity()?.window ?: return
    window.attributes = window.attributes.apply {
        screenBrightness = if (on) 1f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
    }
}

/** White screen with a round hole over the camera window, so the phone's screen lights the face in a dark room. */
@Composable
private fun ScreenLight(hole: Rect?, prompt: String) {
    var origin by remember { mutableStateOf(Offset.Zero) }
    Box(Modifier.fillMaxSize().onGloballyPositioned { origin = it.boundsInRoot().topLeft }) {
        Canvas(Modifier.fillMaxSize().graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)) {
            drawRect(Color.White)
            hole?.let { drawCircle(Color.Black, radius = it.width / 2f, center = it.center - origin, blendMode = BlendMode.Clear) }
        }
        Column(Modifier.align(Alignment.BottomCenter).padding(bottom = 120.dp, start = 24.dp, end = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            Text(prompt, color = CarColors.NavyInk, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, textAlign = TextAlign.Center)
            Spacer(Modifier.height(6.dp))
            Text(l("Low light: the screen is lighting your face", "إضاءة منخفضة: الشاشة تضيء وجهك"),
                color = CarColors.TextSecondary, fontSize = 13.sp, textAlign = TextAlign.Center)
        }
    }
}

internal fun jpegParts(frames: List<ByteArray>): List<MultipartBody.Part> = frames.mapIndexed { i, b ->
    MultipartBody.Part.createFormData("frames", "frame$i.jpg", b.toRequestBody("image/jpeg".toMediaType()))
}

internal inline fun <reified T> jsonPart(value: T): RequestBody = wire.encodeToString(value).toRequestBody("text/plain".toMediaType())

/* ------------------------------------------------------------------------------------------- location */

private fun hasLocation(context: Context) =
    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

/** One fresh GPS fix (15 s at most). mock = Android says the location comes from a mock-location app. */
@SuppressLint("MissingPermission")
suspend fun currentFix(context: Context): CheckLocation? {
    if (!hasLocation(context)) return null
    val lm = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    val provider = when {
        lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
        lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
        else -> return null
    }
    val loc: Location? = withTimeoutOrNull(15_000) {
        suspendCancellableCoroutine { cont ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lm.getCurrentLocation(provider, null, ContextCompat.getMainExecutor(context)) { if (cont.isActive) cont.resume(it) }
            } else {
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(provider, { if (cont.isActive) cont.resume(it) }, Looper.getMainLooper())
            }
        }
    }
    loc ?: return null
    val mock = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) loc.isMock else @Suppress("DEPRECATION") loc.isFromMockProvider
    return CheckLocation(loc.latitude, loc.longitude, loc.accuracy.toDouble().coerceAtLeast(1.0), mock)
}

/** A cheap root hint (su binary, test-keys build). Only ever counts AGAINST the phone; Play Integrity comes later. */
private fun looksRooted(): Boolean =
    Build.TAGS?.contains("test-keys") == true ||
        listOf("/system/bin/su", "/system/xbin/su", "/sbin/su", "/system/app/Superuser.apk", "/data/local/xbin/su").any { File(it).exists() }

/* ------------------------------------------------------------------------------------------- 03 check-in / out */

private enum class Stage { Ready, Locating, Look, Turn, Back, Sending }

@Composable
fun CheckInScreen(nav: StationNav, repo: StationRepository) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val shutter = remember { FaceShutter() }
    var me by remember { mutableStateOf<AttendanceMe?>(null) }
    var stage by remember { mutableStateOf(Stage.Ready) }
    var direction by remember { mutableStateOf("left") }
    var error by remember { mutableStateOf<UiError?>(null) }
    var light by remember { mutableStateOf(false) }          // screen light on (dark room)
    var hole by remember { mutableStateOf<Rect?>(null) }
    DisposableEffect(Unit) { onDispose { setScreenLight(context, false) } }
    var granted by remember { mutableStateOf(hasLocation(context) && ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r -> granted = r.values.all { it } }
    LaunchedEffect(Unit) {
        if (!granted) ask.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        val r = repo.call { attendanceMe() }
        me = (r as? ApiResult.Success)?.value
        error = r.error()
    }
    val kind = if (me?.checkedIn == true) "out" else "in"

    fun run() = scope.launch {
        error = null
        stage = Stage.Locating
        val fix = currentFix(context)
        if (fix == null) { error = UiError("LOCATION_UNAVAILABLE"); stage = Stage.Ready; return@launch }
        val c = repo.call { attendanceChallenge(ChallengeRequest(kind)) }
        val challenge = (c as? ApiResult.Success)?.value ?: run { error = c.error(); stage = Stage.Ready; return@launch }
        direction = challenge.direction
        val frames = mutableListOf<ByteArray>()
        suspend fun take() { shutter.shot()?.let { frames += it } }
        stage = Stage.Look
        // dark room: light the face with the screen for the whole burst (the camera needs ~0.5 s to adjust)
        val probe = shutter.shot()
        if (probe != null && centreLuma(probe) < DARK_ROOM_LUMA) { light = true; setScreenLight(context, true); delay(500) }
        probe?.fill(0)
        try {
            delay(600); take(); delay(250); take()
            stage = Stage.Turn; delay(1_600); take()
            stage = Stage.Back; delay(1_300); take(); delay(250); take()
        } finally {
            if (light) { light = false; setScreenLight(context, false) }
        }
        if (frames.size < 3) { error = UiError("CAMERA_UNAVAILABLE"); stage = Stage.Ready; return@launch }
        stage = Stage.Sending
        val meta = jsonPart(CheckMeta(challenge.challengeId, challenge.nonce, fix, CheckIntegrity(rooted = looksRooted().takeIf { it })))
        val parts = jpegParts(frames)
        val r = repo.call { if (kind == "in") checkIn(meta, parts) else checkOut(meta, parts) }
        frames.forEach { it.fill(0) }
        frames.clear()
        stage = Stage.Ready
        val result = (r as? ApiResult.Success)?.value ?: run { error = r.error(); return@launch }
        AttendanceSession.last = result
        AttendanceSession.kind = kind
        nav.replace(if (result.result == "accepted") Screen.CheckInOk else Screen.CheckInRefused)
    }

    val busy = stage != Stage.Ready
    val turnLeft = direction == "left"
    val cue = when (stage) { Stage.Turn -> if (turnLeft) FaceCue.TurnLeft else FaceCue.TurnRight; Stage.Sending -> FaceCue.Hold; else -> FaceCue.Look }
    val prompt = when (stage) {
        Stage.Ready -> l("Center your face in the circle", "ضع وجهك داخل الدائرة")
        Stage.Locating -> l("Getting your location…", "جارٍ تحديد موقعك…")
        Stage.Look -> l("Look straight at the camera", "انظر مباشرة إلى الكاميرا")
        Stage.Turn -> if (turnLeft) l("Turn your head to your LEFT", "أدر رأسك إلى يسارك") else l("Turn your head to your RIGHT", "أدر رأسك إلى يمينك")
        Stage.Back -> l("Look back at the camera", "انظر إلى الكاميرا مرة أخرى")
        Stage.Sending -> l("Hold on… checking", "لحظة… جارٍ التحقق")
    }
    val progress = when (stage) { Stage.Ready -> 0f; Stage.Locating -> 0.1f; Stage.Look -> 0.3f; Stage.Turn -> 0.55f; Stage.Back -> 0.8f; Stage.Sending -> 0.95f }
    val branch = me?.branches?.firstOrNull()?.name
    Box(Modifier.fillMaxSize()) {
    CarPage(
        title = if (kind == "out") l("Face check-out", "تسجيل الانصراف بالوجه") else l("Face check-in", "تسجيل الحضور بالوجه"),
        subtitle = branch, onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                when {
                    !granted -> CarButton(l("Allow camera and location", "اسمح بالكاميرا والموقع"), {
                        ask.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                    }, icon = Icons.Outlined.Shield)
                    me?.faceEnrolled == false -> CarButton(l("Face not enrolled - ask your manager", "الوجه غير مسجل - راجع المدير"), {}, enabled = false)
                    busy -> CarButton(l("Checking…", "جارٍ التحقق…"), {}, enabled = false, tone = CarColors.Teal)
                    else -> CarButton(if (kind == "out") l("Check out", "سجّل الانصراف") else l("Start face check", "ابدأ التحقق بالوجه"), { run() }, icon = Icons.Outlined.Face, enabled = me != null)
                }
                GhostButton(l("Having trouble? Ask your manager", "مشكلة؟ اطلب من المدير"), { nav.back() }, Modifier.fillMaxWidth())
            }
        },
    ) {
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
                ScanChip("LIVE", CarColors.Orange, live = busy, light = true)
                ScanChip(l("Liveness on", "التحقق الحي"), CarColors.Teal, light = true)
                ScanChip(l("Real GPS only", "GPS حقيقي فقط"), CarColors.Teal, light = true)
            }
        }
        item { ErrorNote(error) }
        if (granted) item { FaceWindow(shutter, progress, if (stage == Stage.Turn) CarColors.Amber else CarColors.Teal,
            Modifier.onGloballyPositioned { hole = it.boundsInRoot() }) }
        item { Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { FaceCueLine(cue, prompt, light = true) } }
        item {
            GlassCard(padding = 14.dp) {
                Text(l("VERIFICATION", "التحقق"), style = MaterialTheme.typography.labelMedium.copy(letterSpacing = 1.4.sp), color = CarColors.TextSecondary)
                VerifyRow(l("Inside the branch", "داخل الفرع"), l("Real GPS, checked on the server", "GPS حقيقي، يُتحقق منه على الخادم"), Icons.Outlined.GpsFixed,
                    if (stage == Stage.Locating) CheckStatus.Working else if (stage > Stage.Locating) CheckStatus.Passed else CheckStatus.Waiting)
                VerifyRow(l("Live person", "شخص حي"), l("Head turn + passive check", "إدارة الرأس + فحص تلقائي"), Icons.Outlined.Verified,
                    if (stage in listOf(Stage.Look, Stage.Turn, Stage.Back)) CheckStatus.Working else if (stage == Stage.Sending) CheckStatus.Working else CheckStatus.Waiting)
                VerifyRow(l("Face match", "تطابق الوجه"), l("Compared with your template only", "مقارنة بقالبك فقط"), Icons.Outlined.Face,
                    if (stage == Stage.Sending) CheckStatus.Working else CheckStatus.Waiting)
            }
        }
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Shield, null, tint = CarColors.Teal, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text(l("Photos are checked once and never saved. Only an encrypted template is kept.", "تُفحص الصور مرة واحدة ولا تُحفظ. يُحفظ قالب مشفّر فقط."),
                    color = CarColors.TextSecondary, fontSize = 12.sp, textAlign = TextAlign.Center)
            }
        }
    }
    if (light) ScreenLight(hole, prompt)
    }
}

/* ------------------------------------------------------------------------------------------- 04 / 05 result */

@Composable
fun reasonText(reason: String?): Pair<String, String> = when (reason) {
    "MOCK_LOCATION" -> l("Fake location detected", "تم اكتشاف موقع وهمي") to l("Turn off any location-changing app and try again.", "أوقف أي تطبيق يغيّر الموقع وحاول مرة أخرى.")
    "OUTSIDE_GEOFENCE" -> l("You are outside the branch", "أنت خارج الفرع") to l("Move inside the branch area and try again.", "ادخل نطاق الفرع وحاول مرة أخرى.")
    "GPS_INACCURATE" -> l("GPS is not precise enough", "الموقع غير دقيق") to l("Step outside or near a window for a few seconds.", "اخرج أو اقترب من نافذة لبضع ثوانٍ.")
    "INTEGRITY_FAILED" -> l("This phone cannot be used", "لا يمكن استخدام هذا الهاتف") to l("Rooted or modified phones cannot check in. Ask your manager.", "الهواتف المعدّلة لا يمكنها التسجيل. راجع المدير.")
    "NO_FACE" -> l("We couldn't see your face", "لم نتمكن من رؤية وجهك") to l("Hold the phone at eye level, face fully in the circle.", "أمسك الهاتف بمستوى العين ووجهك داخل الدائرة.")
    "ONE_PERSON" -> l("Only one person please", "شخص واحد فقط") to l("Make sure nobody else is in the picture.", "تأكد أن لا أحد غيرك في الصورة.")
    "CHALLENGE_FAILED" -> l("Head turn not seen", "لم نرَ إدارة الرأس") to l("Turn your head the way the arrow shows, then look back.", "أدر رأسك باتجاه السهم ثم انظر للكاميرا.")
    "TOO_DARK" -> l("Too dark", "الإضاءة ضعيفة") to l("Face a light and try again.", "واجه مصدر ضوء وحاول مرة أخرى.")
    "TOO_BLURRY" -> l("The picture was blurry", "الصورة غير واضحة") to l("Hold the phone still.", "ثبّت الهاتف.")
    "LIVENESS_UNSURE" -> l("We couldn't confirm it's you live", "لم نتأكد أنك أمام الكاميرا") to l("Try again in good light, without glasses or mask.", "حاول مرة أخرى في إضاءة جيدة بدون نظارة أو كمامة.")
    "SPOOF_SUSPECTED" -> l("Check-in refused", "تم رفض التسجيل") to l("This looked like a photo or a screen. Your manager was told.", "بدا كصورة أو شاشة. تم إبلاغ المدير.")
    "FACE_MISMATCH" -> l("Face not recognised", "لم يتم التعرف على الوجه") to l("Try again, or ask your manager to check you in.", "حاول مرة أخرى أو اطلب من المدير تسجيلك.")
    else -> l("We couldn't check you in", "تعذّر تسجيل حضورك") to l("Try again, or ask your manager.", "حاول مرة أخرى أو راجع المدير.")
}

private fun hhmm(iso: String?): String = iso?.let { runCatching { Instant.parse(it).atZone(java.time.ZoneId.systemDefault()).toLocalTime().toString().take(5) }.getOrNull() } ?: "—"

@Composable
fun CheckInResultScreen(nav: StationNav, ok: Boolean) {
    val r = AttendanceSession.last
    val out = AttendanceSession.kind == "out"
    val accent = if (ok) CarColors.Teal else CarColors.Orange
    val (headline, help) = if (ok) {
        (if (out) l("You're checked out", "تم تسجيل انصرافك") else l("You're checked in", "تم تسجيل حضورك")) to
            (if ((r?.record?.lateMinutes ?: 0) > 0) l("${r?.record?.lateMinutes} minutes late.", "متأخر ${r?.record?.lateMinutes} دقيقة.") else l("Have a good shift!", "وردية موفقة!"))
    } else reasonText(r?.reason)
    CarPage(title = if (ok) Screen.CheckInOk.title() else Screen.CheckInRefused.title(), onBack = nav::back,
        bottomBar = { FloatingActionBar { CarButton(if (ok) l("Done", "تم") else l("Try again", "حاول مرة أخرى"), { if (ok) nav.home() else nav.replace(Screen.CheckIn) }, tone = if (ok) CarColors.Navy else CarColors.Orange) } }) {
        item {
            Column(Modifier.fillMaxWidth().padding(top = 30.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Glyph(if (ok) Icons.Outlined.CheckCircle else Icons.Outlined.Block, size = 120.dp, active = true, tint = accent)
                Spacer(Modifier.height(20.dp))
                Text(headline, style = MaterialTheme.typography.headlineMedium, color = CarColors.Navy, textAlign = TextAlign.Center)
                Text(help, style = MaterialTheme.typography.bodyLarge, color = CarColors.TextSecondary, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp))
            }
        }
        item {
            GlassCard {
                val place = r?.checks?.location
                KeyValue(l("Branch", "الفرع"), place?.branchName ?: "—")
                if (place?.distanceM != null && place.inside != true) KeyValue(l("Distance", "المسافة"), "${place.distanceM} m", valueColor = CarColors.Orange)
                if (ok) KeyValue(if (out) l("Checked out", "الانصراف") else l("Checked in", "الحضور"), hhmm(if (out) r?.record?.checkOutAt else r?.record?.checkInAt))
                if (ok && out && r?.record?.minutesWorked != null) KeyValue(l("Worked", "مدة العمل"), "${r.record!!.minutesWorked!! / 60}:${(r.record!!.minutesWorked!! % 60).toString().padStart(2, '0')}")
                r?.checks?.liveness?.let { KeyValue(l("Live check", "التحقق الحي"), if (it == "accept") l("Passed", "ناجح") else l("Not passed", "غير ناجح"), valueColor = if (it == "accept") CarColors.Teal else CarColors.Orange) }
                r?.checks?.faceMatched?.let { KeyValue(l("Face match", "تطابق الوجه"), if (it) l("Matched", "مطابق") else l("No match", "غير مطابق"), valueColor = if (it) CarColors.Teal else CarColors.Orange) }
                if (r?.models != null && !r.models!!.livenessReleaseReady && !r.models!!.livenessApproved) Text(l("Pilot face check (model ${r.models!!.liveness})", "فحص تجريبي (نموذج ${r.models!!.liveness})"), color = CarColors.TextSecondary, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
            }
        }
        if (!ok) item {
            GlassCard {
                CarRow(l("Still stuck?", "ما زالت المشكلة؟"), l("Your manager can check you in manually from the attendance board.", "يمكن للمدير تسجيلك يدوياً من لوحة الحضور."), icon = Icons.Outlined.Shield)
            }
        }
    }
}

/* ------------------------------------------------------------------------------------------- 06 check-out summary */

@Composable
fun CheckOutScreen(nav: StationNav, repo: StationRepository) {
    var me by remember { mutableStateOf<AttendanceMe?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    LaunchedEffect(Unit) { val r = repo.call { attendanceMe() }; me = (r as? ApiResult.Success)?.value; error = r.error() }
    val open = me?.open
    val minutes = open?.checkInAt?.let { runCatching { ((System.currentTimeMillis() - Instant.parse(it).toEpochMilli()) / 60_000).toInt() }.getOrNull() } ?: 0
    CarPage(title = Screen.CheckOut.title(), subtitle = l("Today", "اليوم"), onBack = nav::back,
        bottomBar = {
            FloatingActionBar {
                if (me?.checkedIn == true) CarButton(l("Check out with my face", "سجّل الانصراف بوجهك"), { nav.replace(Screen.CheckIn) }, icon = Icons.Outlined.Face)
                else CarButton(l("Check in", "سجّل الحضور"), { nav.replace(Screen.CheckIn) }, icon = Icons.Outlined.Face)
            }
        }) {
        item { ErrorNote(error) }
        item {
            GlassCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RingProgress((minutes / 480f).coerceAtMost(1f), size = 104.dp, stroke = 9.dp, color = CarColors.Amber) {
                        Text("${minutes / 60}:${(minutes % 60).toString().padStart(2, '0')}", fontWeight = FontWeight.ExtraBold, color = CarColors.Navy, fontSize = 22.sp)
                    }
                    Spacer(Modifier.width(18.dp))
                    Column {
                        Text(if (open != null) l("On shift", "في الوردية") else l("Not checked in", "لم تسجل الحضور"), color = CarColors.Navy, style = MaterialTheme.typography.titleMedium)
                        Text(if (open != null) "${l("Since", "منذ")} ${hhmm(open.checkInAt)}" else "—", color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
                        if ((open?.lateMinutes ?: 0) > 0) Text(l("${open!!.lateMinutes} min late", "متأخر ${open!!.lateMinutes} د"), color = CarColors.Orange, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
        item { FaceDataDonationCard(repo) }
        val recent = me?.recent.orEmpty().filter { it.status != "open" }.take(7)
        if (recent.isNotEmpty()) item {
            GlassCard {
                Text(l("Last days", "الأيام الأخيرة"), color = CarColors.Navy, fontWeight = FontWeight.Bold)
                recent.forEach { r ->
                    val w = r.minutesWorked ?: 0
                    KeyValue("${r.workDate ?: ""}  ${hhmm(r.checkInAt)} → ${hhmm(r.checkOutAt)}", "${w / 60}:${(w % 60).toString().padStart(2, '0')}",
                        valueColor = if (r.status == "auto_closed") CarColors.Orange else CarColors.NavyInk)
                }
            }
        }
    }
}

/**
 * The worker's OWN switch (shown only when the station donates): keep up to two small face pictures from each
 * check-in for Warshtek's anonymised liveness training. Nobody else can switch it on for them; OFF deletes them.
 */
@Composable
fun FaceDataDonationCard(repo: StationRepository) {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var consent by remember { mutableStateOf<com.carservices.core.network.FaceDataConsent?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<UiError?>(null) }
    LaunchedEffect(Unit) { (repo.call { faceDataConsent() } as? ApiResult.Success)?.value?.let { consent = it } }
    val c = consent ?: return
    if (!c.stationDonates && !c.granted) return
    GlassCard {
        Text(l("Help make face check-in safer", "ساعد في جعل تسجيل الوجه أكثر أماناً"), color = CarColors.Navy, fontWeight = FontWeight.Bold)
        Text(l("If you agree, up to two small pictures of your face from each check-in are given to Warshtek to train the fake-face detector. They are kept without your name, station or location, and never used to identify you. Saying no changes nothing for you. Switch it off at any time and the pictures not used yet are deleted.",
               "إذا وافقت، تُعطى حتى صورتين صغيرتين لوجهك من كل تسجيل حضور إلى ورشتك لتدريب كاشف الوجوه المزيفة. تُحفظ بدون اسمك أو محطتك أو موقعك، ولا تُستخدم أبداً للتعرف عليك. الرفض لا يغير شيئاً بالنسبة لك. يمكنك الإيقاف في أي وقت وتُحذف الصور غير المستخدمة."),
            color = CarColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
        ToggleRow(l("Share my check-in face pictures", "مشاركة صور وجهي عند الحضور"), null, Icons.Outlined.Face, c.granted) { on: Boolean ->
            if (busy) return@ToggleRow
            busy = true
            scope.launch {
                val r = repo.call { setFaceDataConsent(com.carservices.core.network.FaceDataConsentRequest(on, if (on) c.textVersion else null)) }
                (r as? ApiResult.Success)?.value?.let { consent = it }
                error = r.error(); busy = false
            }
        }
        ErrorNote(error)
    }
}

/* ------------------------------------------------------------------------------------------- pings */

/**
 * While the worker is checked in and the app is open, one location ping every `pingMinutes` (default 10). The server
 * refuses pings outside a shift, so nothing is tracked after check-out. (Background pings need a foreground service:
 * not built yet.)
 */
@Composable
fun AttendancePings(repo: StationRepository) {
    val context = LocalContext.current
    LaunchedEffect(Unit) {
        while (true) {
            val me = (repo.call { attendanceMe() } as? ApiResult.Success)?.value
            if (me?.checkedIn == true) {
                currentFix(context)?.takeIf { !it.mock }?.let { fix ->
                    repo.call { attendancePings(PingBatch(listOf(LocationPing(Instant.now().toString(), fix.lat, fix.lng, fix.accuracyM)))) }
                }
            }
            delay((me?.pingMinutes ?: 10).coerceAtLeast(1) * 60_000L)
        }
    }
}

/* ------------------------------------------------------------------------------------------- 17 board */

private data class StateLook(val en: String, val ar: String, val color: Color)

@Composable
private fun stateLook(state: String) = when (state) {
    "in" -> StateLook("On site", "في المحطة", CarColors.Teal)
    "in_late" -> StateLook("Late", "متأخر", CarColors.Amber)
    "out" -> StateLook("Left", "انصرف", CarColors.Navy)
    "absent" -> StateLook("Absent", "غائب", CarColors.Orange)
    "not_yet" -> StateLook("Not yet", "لم يصل", CarColors.TextSecondary)
    else -> StateLook("Off", "إجازة", CarColors.Outline)
}

@Composable
fun AttendanceBoardScreen(nav: StationNav, repo: StationRepository) {
    val scope = rememberCoroutineScope()
    var board by remember { mutableStateOf<AttendanceBoard?>(null) }
    var error by remember { mutableStateOf<UiError?>(null) }
    var filter by remember { mutableIntStateOf(0) }
    var manual by remember { mutableStateOf<BoardWorker?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) {
        val r = repo.call { attendanceBoard() }
        (r as? ApiResult.Success)?.value?.let { board = it }
        error = r.error()
    }
    val t = board?.totals
    CarPage(title = Screen.Attendance.title(), subtitle = board?.date ?: l("Today", "اليوم"), onBack = nav::back) {
        item { ErrorNote(error) }
        item {
            GlassCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val expected = ((t?.workers ?: 0) - (t?.off ?: 0)).coerceAtLeast(1)
                    RingProgress((t?.`in` ?: 0) / expected.toFloat(), size = 90.dp) { Text("${t?.`in` ?: 0}/${expected}", fontWeight = FontWeight.ExtraBold, color = CarColors.Navy) }
                    Spacer(Modifier.width(16.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        StatusPill("${t?.`in` ?: 0} ${l("on site", "في المحطة")}", CarColors.Teal)
                        StatusPill("${t?.late ?: 0} ${l("late", "متأخر")}", CarColors.Amber)
                        StatusPill("${t?.absent ?: 0} ${l("absent", "غائب")} · ${t?.notYet ?: 0} ${l("not yet", "لم يصل")}", CarColors.Orange)
                    }
                }
            }
        }
        item { PillTabs(listOf(l("Everyone", "الكل"), l("On site", "في المحطة"), l("Late", "متأخر"), l("Missing", "غائب"), l("Off", "إجازة")), filter, { filter = it }) }
        val shown = board?.workers.orEmpty().filter {
            when (filter) {
                1 -> it.state == "in" || it.state == "in_late"
                2 -> it.state == "in_late" || it.records.any { r -> r.lateMinutes > 0 }
                3 -> it.state == "absent" || it.state == "not_yet"
                4 -> it.state == "off"
                else -> true
            }
        }
        items(shown, key = { it.userId }) { w ->
            val look = stateLook(w.state)
            val rec = w.records.firstOrNull()
            val shift = w.shifts.firstOrNull()?.let { "${it.start.take(5)}–${it.end.take(5)}" } ?: l("No shift", "لا وردية")
            val times = rec?.let { " · ${hhmm(it.checkInAt)}${if (it.checkOutAt != null) " → ${hhmm(it.checkOutAt)}" else ""}${if (it.methodIn == "manual") " ✎" else ""}" } ?: ""
            GlassCard(padding = 10.dp) {
                CarRow(w.name, "$shift$times", avatar = w.name, onClick = { manual = w }) { StatusPill(l(look.en, look.ar), look.color) }
            }
        }
    }
    manual?.let { w ->
        val checkingOut = w.state == "in" || w.state == "in_late"
        var reason by remember(w.userId) { mutableStateOf("") }
        var busy by remember(w.userId) { mutableStateOf(false) }
        var dialogError by remember(w.userId) { mutableStateOf<UiError?>(null) }
        AlertDialog(
            onDismissRequest = { manual = null },
            title = { Text(if (checkingOut) l("Manual check-out", "انصراف يدوي") else l("Manual check-in", "حضور يدوي")) },
            text = {
                Column {
                    Text(w.name, fontWeight = FontWeight.Bold, color = CarColors.Navy)
                    Text(l("Use only when the face check cannot work. The reason is kept in the audit log.", "استخدمه فقط عند تعذّر التحقق بالوجه. يُحفظ السبب في سجل التدقيق."),
                        color = CarColors.TextSecondary, fontSize = 12.sp, modifier = Modifier.padding(vertical = 8.dp))
                    SoftField(l("Reason", "السبب"), reason, { reason = it.take(300) })
                    ErrorNote(dialogError)
                }
            },
            confirmButton = {
                TextButton(enabled = reason.trim().length >= 3 && !busy, onClick = {
                    busy = true
                    scope.launch {
                        val r = repo.call { manualAttendance(ManualAttendanceRequest(w.userId, if (checkingOut) "out" else "in", reason.trim())) }
                        busy = false
                        if (r is ApiResult.Success) { manual = null; reload++ } else dialogError = r.error()
                    }
                }) { Text(if (checkingOut) l("Check out", "تسجيل انصراف") else l("Check in", "تسجيل حضور")) }
            },
            dismissButton = { TextButton(onClick = { manual = null }) { Text(l("Cancel", "إلغاء")) } },
        )
    }
}
