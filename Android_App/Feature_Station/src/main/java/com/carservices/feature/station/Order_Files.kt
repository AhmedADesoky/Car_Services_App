package com.carservices.feature.station

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CameraAlt
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.carservices.core.designsystem.CarColors
import com.carservices.core.designsystem.GhostButton
import com.carservices.core.designsystem.GlassCard
import com.carservices.core.designsystem.SectionTitle
import com.carservices.core.designsystem.l
import com.carservices.core.network.Attachment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File

/** Photos + voice notes of an order (uploaded with signed URLs; nothing passes through our API). */
@Composable
fun OrderFiles(orderId: String, repo: StationRepository, editable: Boolean) {
    val context = LocalContext.current
    val vm = viewModel(key = "files-$orderId") { AttachmentsViewModel(repo, orderId) }
    val s by vm.state.collectAsStateWithLifecycle()
    var cameraFile by remember { mutableStateOf<File?>(null) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let { loadBitmap(context, it) }?.let(vm::addPhoto) }
    val shoot = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = cameraFile
        if (ok && f != null) loadBitmap(context, Uri.fromFile(f))?.let(vm::addPhoto)
        f?.delete()
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> if (granted) cameraFile = startCamera(context) { shoot.launch(it) } }
    val recorder = remember { VoiceRecorder(context) }
    var recording by remember { mutableStateOf(false) }
    var seconds by remember { mutableLongStateOf(0) }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> if (granted) { recorder.start(); recording = true } }
    LaunchedEffect(recording) { seconds = 0; while (recording) { delay(1000); seconds++; if (seconds >= 120) { recording = false; recorder.stop()?.let { (b, ms) -> vm.addVoice(b, ms) } } } }
    DisposableEffect(Unit) { onDispose { recorder.cancel() } }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SectionTitle(l("Photos & voice notes · ${s.items.size}", "صور وملاحظات صوتية · ${s.items.size}"))
        if (s.items.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(s.items, key = { it.id }) { a -> FileTile(a, editable) { vm.remove(a.id) } }
        }
        if (s.uploading > 0) Text(l("Uploading ${s.uploading}…", "جارٍ الرفع ${s.uploading}…"), color = CarColors.Teal, style = MaterialTheme.typography.labelMedium)
        ErrorNote(s.error)
        if (editable) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            GhostButton(l("Camera", "كاميرا"), {
                if (has(context, Manifest.permission.CAMERA)) cameraFile = startCamera(context) { shoot.launch(it) } else camera.launch(Manifest.permission.CAMERA)
            }, Modifier.weight(1f), icon = Icons.Outlined.CameraAlt)
            GhostButton(l("Photo", "صورة"), { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, Modifier.weight(1f), icon = Icons.Outlined.PhotoLibrary)
            GhostButton(if (recording) "■ ${clock(seconds)}" else l("Voice", "صوت"), {
                when {
                    recording -> { recording = false; recorder.stop()?.let { (b, ms) -> vm.addVoice(b, ms) } }
                    has(context, Manifest.permission.RECORD_AUDIO) -> { recorder.start(); recording = true }
                    else -> mic.launch(Manifest.permission.RECORD_AUDIO)
                }
            }, Modifier.weight(1f), icon = if (recording) Icons.Outlined.Stop else Icons.Outlined.Mic, color = if (recording) CarColors.Orange else CarColors.Navy)
        }
    }
}

@Composable
private fun FileTile(a: Attachment, editable: Boolean, onRemove: () -> Unit) {
    Box(Modifier.size(96.dp).clip(RoundedCornerShape(16.dp)).background(CarColors.Navy.copy(alpha = 0.06f))) {
        if (a.kind == "photo") {
            val thumbs = remember { thumbCache }
            var bmp by remember(a.id) { mutableStateOf(thumbs[a.id]) }
            LaunchedEffect(a.id) {
                if (bmp == null && a.url != null) {
                    bmp = withContext(Dispatchers.IO) { SignedUploader.get(a.url!!)?.let { b -> BitmapFactory.decodeByteArray(b, 0, b.size, BitmapFactory.Options().apply { inSampleSize = 4 }) } }
                    bmp?.let { thumbs[a.id] = it }
                }
            }
            bmp?.let { Image(it.asImageBitmap(), null, Modifier.size(96.dp), contentScale = ContentScale.Crop) }
        } else {
            var playing by remember(a.id) { mutableStateOf(false) }
            val player = remember(a.id) { MediaPlayer() }
            DisposableEffect(a.id) { onDispose { player.release() } }
            Column(Modifier.size(96.dp).clickable(enabled = a.url != null) {
                if (playing) { player.reset(); playing = false } else runCatching {
                    player.reset(); player.setDataSource(a.url); player.setOnPreparedListener { it.start() }; player.setOnCompletionListener { playing = false }
                    player.prepareAsync(); playing = true
                }
            }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                Icon(if (playing) Icons.Outlined.Stop else Icons.Outlined.PlayArrow, null, tint = CarColors.Teal, modifier = Modifier.size(32.dp))
                Text(clock((a.durationMs ?: 0) / 1000), style = MaterialTheme.typography.labelMedium, color = CarColors.TextSecondary)
            }
        }
        if (editable) Icon(Icons.Outlined.Close, l("Delete", "حذف"), tint = CarColors.Orange,
            modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(22.dp).clip(RoundedCornerShape(11.dp)).background(androidx.compose.ui.graphics.Color.White).clickable(onClick = onRemove))
    }
}

private val thumbCache = mutableStateMapOf<String, Bitmap>()

private fun has(context: Context, permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

/** Full-size camera photo into the app's cache (shared with the camera app through the FileProvider). */
private fun startCamera(context: Context, launch: (Uri) -> Unit): File {
    val file = File(File(context.cacheDir, "camera").apply { mkdirs() }, "order_${System.currentTimeMillis()}.jpg")
    launch(FileProvider.getUriForFile(context, "${context.packageName}.files", file))
    return file
}

private fun loadBitmap(context: Context, uri: Uri): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 3200) sample *= 2
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
}.getOrNull()

/** AAC in MP4 (audio/mp4), mono 64 kbps: 2 minutes ≈ 1 MB. */
private class VoiceRecorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var file: File? = null
    private var startedAt = 0L

    fun start() {
        cancel()
        val f = File(File(context.cacheDir, "voice").apply { mkdirs() }, "note_${System.currentTimeMillis()}.m4a")
        val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
        runCatching {
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioChannels(1); r.setAudioEncodingBitRate(64_000); r.setAudioSamplingRate(44_100)
            r.setOutputFile(f.absolutePath)
            r.prepare(); r.start()
            recorder = r; file = f; startedAt = System.currentTimeMillis()
        }.onFailure { r.release() }
    }

    /** Bytes + duration, or null when nothing usable was recorded. */
    fun stop(): Pair<ByteArray, Long>? {
        val r = recorder ?: return null
        val ms = System.currentTimeMillis() - startedAt
        val ok = runCatching { r.stop() }.isSuccess
        r.release(); recorder = null
        val f = file; file = null
        val bytes = if (ok && ms >= 800) f?.readBytes() else null
        f?.delete()
        return bytes?.let { it to ms }
    }

    fun cancel() { runCatching { recorder?.stop() }; recorder?.release(); recorder = null; file?.delete(); file = null }
}
