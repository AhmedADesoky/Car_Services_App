package com.carservices.feature.station

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Shader
import org.json.JSONObject
import java.nio.FloatBuffer
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** What the phone read: key "CODE-NUMBER" ("" = nothing valid), confidence 0..1. */
data class PlateRead(val plateKey: String, val confidence: Double, val layout: String, val rawText: String, val ms: Long)

/**
 * On-phone Kuwaiti plate reader (phase 4): the SAME pipeline as the Inference Service and the Kaggle notebook,
 * ported from AI_Models/Common_Utils/Kuwait_Plate_Layout.py + Plate_Normalizer.parse_reader:
 *   detector ONNX (640 letterbox, best plate, 4 corners) -> layout from the corner shape -> perspective warp ->
 *   one gray text line 32 x 256 -> line reader ONNX -> greedy CTC -> strict "code-number"; both layouts are read.
 * Frames are never saved. Below CONFIDENT the photo goes to the server reader instead.
 */
class PlateModel private constructor(
    private val env: OrtEnvironment,
    private val detector: OrtSession,
    private val reader: OrtSession,
    private val vocab: List<String>,
    private val layouts: Map<String, Map<String, FloatArray>>,
    private val longMinRatio: Float,
    val version: String,
) {
    companion object {
        const val CONFIDENT = 0.85
        private const val DET = 640
        private const val LINE_H = 32
        private const val LINE_W = 256
        private const val SEP_W = 12

        @Volatile private var instance: PlateModel? = null
        @Volatile private var missing = false

        /** null when the app was built without the model package (then the server reads every plate). */
        fun get(context: Context): PlateModel? {
            if (missing) return null
            instance?.let { return it }
            return synchronized(this) {
                instance ?: runCatching { load(context.applicationContext) }.getOrNull().also { if (it == null) missing = true; instance = it }
            }
        }

        private fun load(ctx: Context): PlateModel {
            val assets = ctx.assets
            fun bytes(name: String) = assets.open("plate/$name").use { it.readBytes() }
            fun text(name: String) = String(bytes(name), Charsets.UTF_8)
            val env = OrtEnvironment.getEnvironment()
            val opts = OrtSession.SessionOptions().apply { setIntraOpNumThreads(2) }
            val vocabJson = JSONObject(text("vocab.json")).getJSONArray("vocab")
            val layoutJson = JSONObject(text("layout.json"))
            val lay = layoutJson.getJSONObject("layouts")
            val layouts = lay.keys().asSequence().associateWith { name ->
                val o = lay.getJSONObject(name)
                o.keys().asSequence().associateWith { k -> o.getJSONArray(k).let { a -> FloatArray(a.length()) { a.getDouble(it).toFloat() } } }
            }
            val version = runCatching { JSONObject(text("model_card.json")).optString("version", "unknown") }.getOrDefault("unknown")
            return PlateModel(env, env.createSession(bytes("plate_detector.onnx"), opts), env.createSession(bytes("plate_line_reader.onnx"), opts),
                List(vocabJson.length()) { vocabJson.getString(it) }, layouts, layoutJson.optDouble("long_min_ratio", 3.0).toFloat(), version)
        }
    }

    /** Full pipeline on one frame. Call off the main thread. */
    fun read(frame: Bitmap): PlateRead? {
        val t0 = System.currentTimeMillis()
        val corners = detect(frame) ?: return null
        val first = if (ratio(corners) >= longMinRatio) "long" else "standard"
        val order = listOf(first, if (first == "long") "standard" else "long")
        val lines = order.map { lay -> plateLine(warp(frame, corners, lay), lay) }
        val reads = readLines(lines)
        var best: PlateRead? = null
        var bestScore = -1.0
        reads.forEachIndexed { k, (text, conf) ->
            val parsed = parseReader(text)
            val score = conf * (if (k == 0) 1.0 else 0.92) * (parsed?.third ?: 0.05)
            if (score > bestScore) {
                bestScore = score
                best = PlateRead(parsed?.let { "${it.first}-${it.second}" } ?: "", score, order[k], text, 0)
            }
        }
        return best?.copy(confidence = (bestScore * 10000).roundToInt() / 10000.0, ms = System.currentTimeMillis() - t0)
    }

    /* ---------------------------------------------------------------------------------- detector */

    /** Corners TL, TR, BR, BL (x0,y0,...,x3,y3) in frame pixels, or null when no plate (confidence < 0.25). */
    private fun detect(src: Bitmap): FloatArray? {
        val scale = DET.toFloat() / max(src.width, src.height)
        val nw = (src.width * scale).roundToInt(); val nh = (src.height * scale).roundToInt()
        val left = (DET - nw) / 2; val top = (DET - nh) / 2
        val box = Bitmap.createBitmap(DET, DET, Bitmap.Config.ARGB_8888)
        Canvas(box).apply {
            drawColor(Color.rgb(114, 114, 114))
            drawBitmap(src, null, Rect(left, top, left + nw, top + nh), Paint(Paint.FILTER_BITMAP_FLAG))
        }
        val px = IntArray(DET * DET).also { box.getPixels(it, 0, DET, 0, 0, DET, DET) }
        box.recycle()
        val n = DET * DET
        val buf = FloatBuffer.allocate(3 * n)
        for (i in 0 until n) { val p = px[i]; buf.put(i, ((p shr 16) and 255) / 255f); buf.put(n + i, ((p shr 8) and 255) / 255f); buf.put(2 * n + i, (p and 255) / 255f) }
        OnnxTensor.createTensor(env, buf, longArrayOf(1, 3, DET.toLong(), DET.toLong())).use { input ->
            detector.run(mapOf(detector.inputNames.first() to input)).use { out ->
                @Suppress("UNCHECKED_CAST")
                val o = (out[0].value as Array<Array<FloatArray>>)[0]          // 17 x 8400: box(4) conf(1) 4 x (x, y, visible)
                var bestJ = 0
                for (j in o[4].indices) if (o[4][j] > o[4][bestJ]) bestJ = j
                if (o[4][bestJ] < 0.25f) return null
                return FloatArray(8) { k -> val c = k / 2; val v = o[5 + c * 3 + (k % 2)][bestJ]; if (k % 2 == 0) (v - left) / scale else (v - top) / scale }
            }
        }
    }

    private fun ratio(q: FloatArray): Float {
        fun d(a: Int, b: Int) = hypot(q[a * 2] - q[b * 2], q[a * 2 + 1] - q[b * 2 + 1])
        val w = (d(1, 0) + d(2, 3)) / 2; val h = (d(3, 0) + d(2, 1)) / 2
        return w / max(h, 1e-6f)
    }

    /* ------------------------------------------------------------------------------ plate -> line */

    /** Perspective warp to the layout's canonical size; edges are repeated outside the frame (like BORDER_REPLICATE). */
    private fun warp(src: Bitmap, corners: FloatArray, layout: String): Gray {
        val size = layouts.getValue(layout).getValue("size")
        val w = size[0].toInt(); val h = size[1].toInt()
        val m = Matrix().apply { setPolyToPoly(corners, 0, floatArrayOf(0f, 0f, w - 1f, 0f, w - 1f, h - 1f, 0f, h - 1f), 0, 4) }
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val shader = BitmapShader(src, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply { setLocalMatrix(m) }
        Canvas(out).drawRect(0f, 0f, w.toFloat(), h.toFloat(), Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG).apply { this.shader = shader })
        val px = IntArray(w * h).also { out.getPixels(it, 0, w, 0, 0, w, h) }
        out.recycle()
        // same weights as OpenCV BGR2GRAY
        return Gray(w, h, IntArray(w * h) { val p = px[it]; (0.299 * ((p shr 16) and 255) + 0.587 * ((p shr 8) and 255) + 0.114 * (p and 255)).roundToInt() })
    }

    private fun plateLine(plate: Gray, layout: String): Gray {
        val sorted = plate.v.sortedArray()
        val bg = median(sorted); val ink = percentile(sorted, 3.0)
        val cfg = layouts.getValue(layout)
        val parts = if (layout == "long") listOf(toHeight(plate.crop(cfg.getValue("text"))))
        else {
            val sep = Gray(SEP_W, LINE_H, IntArray(SEP_W * LINE_H) { i -> val x = i % SEP_W; val y = i / SEP_W; if (y in 4 until LINE_H - 4 && x in SEP_W / 2 - 1 until SEP_W / 2 + 1) ink else bg })
            listOf(toHeight(plate.crop(cfg.getValue("top"))), sep, toHeight(plate.crop(cfg.getValue("bottom"))))
        }
        var line = hstack(parts)
        if (line.w > LINE_W) line = resizeArea(line, LINE_W, LINE_H)
        val out = IntArray(LINE_W * LINE_H) { bg }
        for (y in 0 until LINE_H) for (x in 0 until line.w) out[y * LINE_W + x] = line.v[y * line.w + x]
        return Gray(LINE_W, LINE_H, out)
    }

    private fun toHeight(g: Gray): Gray = resizeArea(g, max(1, (g.w * LINE_H.toDouble() / max(g.h, 1)).roundToInt()), LINE_H)

    /* ------------------------------------------------------------------------------------ reader */

    private fun readLines(lines: List<Gray>): List<Pair<String, Double>> {
        val buf = FloatBuffer.allocate(lines.size * LINE_H * LINE_W)
        lines.forEach { l -> l.v.forEach { buf.put((it / 255f - 0.5f) / 0.5f) } }
        buf.rewind()
        OnnxTensor.createTensor(env, buf, longArrayOf(lines.size.toLong(), 1, LINE_H.toLong(), LINE_W.toLong())).use { input ->
            reader.run(mapOf(reader.inputNames.first() to input)).use { out ->
                @Suppress("UNCHECKED_CAST")
                val lp = out[0].value as Array<Array<FloatArray>>                  // N x T x C log-probabilities
                return lp.map { seq ->
                    val sb = StringBuilder(); var prev = 0; var conf = 1.0; var any = false
                    for (t in seq) {
                        var c = 0
                        for (k in t.indices) if (t[k] > t[c]) c = k
                        if (c != prev && c != 0) { sb.append(vocab[c]); conf = min(conf, exp(t[c].toDouble())); any = true }
                        prev = c
                    }
                    sb.toString() to (if (any) conf else 0.0)
                }
            }
        }
    }

    /** Plate_Normalizer.parse_reader: strict "code-number"; a 3-digit code drops its first digit (x0.8). */
    private fun parseReader(text: String): Triple<String, String, Double>? {
        val m = Regex("^(\\d{1,3})-(\\d{1,5})$").matchEntire(text) ?: return null
        var code = m.groupValues[1]; val number = m.groupValues[2]; var factor = 1.0
        if (code.length == 3) { code = code.substring(1); factor = 0.8 }
        code = code.trimStart('0').ifEmpty { "0" }
        val c = code.toInt()
        return if (code.length <= 2 && c in 1..99 && number.toInt() > 0) Triple(code, number, factor) else null
    }
}

/* ---------------------------------------------------------------------------------- gray images */

class Gray(val w: Int, val h: Int, val v: IntArray) {
    /** numpy-style crop by fractions (x0, y0, x1, y1), at least 2 px each way. */
    fun crop(box: FloatArray): Gray {
        val x0 = (box[0] * w).toInt(); val y0 = (box[1] * h).toInt()
        val x1 = min(w, max((box[2] * w).toInt(), x0 + 2)); val y1 = min(h, max((box[3] * h).toInt(), y0 + 2))
        val cw = max(1, x1 - x0); val ch = max(1, y1 - y0)
        return Gray(cw, ch, IntArray(cw * ch) { i -> v[(y0 + i / cw) * w + x0 + i % cw] })
    }
}

private fun hstack(parts: List<Gray>): Gray {
    val h = parts.first().h; val w = parts.sumOf { it.w }
    val out = IntArray(w * h); var off = 0
    for (p in parts) { for (y in 0 until h) for (x in 0 until p.w) out[y * w + off + x] = p.v[y * p.w + x]; off += p.w }
    return Gray(w, h, out)
}

private fun median(sorted: IntArray): Int {
    val n = sorted.size
    return if (n % 2 == 1) sorted[n / 2] else ((sorted[n / 2 - 1] + sorted[n / 2]) / 2.0).toInt()
}

/** numpy.percentile (linear), then int() like the Python code. */
private fun percentile(sorted: IntArray, p: Double): Int {
    val pos = p / 100.0 * (sorted.size - 1)
    val lo = floor(pos).toInt(); val hi = min(sorted.size - 1, lo + 1)
    return (sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)).toInt()
}

/** OpenCV INTER_AREA: exact pixel-area averaging when shrinking, bilinear when enlarging (per axis). */
private fun resizeArea(g: Gray, nw: Int, nh: Int): Gray {
    val tmp = DoubleArray(nw * g.h)
    val wx = axisWeights(g.w, nw)
    for (y in 0 until g.h) for (x in 0 until nw) { var s = 0.0; for ((i, wt) in wx[x]) s += g.v[y * g.w + i] * wt; tmp[y * nw + x] = s }
    val wy = axisWeights(g.h, nh)
    val out = IntArray(nw * nh)
    for (y in 0 until nh) for (x in 0 until nw) { var s = 0.0; for ((i, wt) in wy[y]) s += tmp[i * nw + x] * wt; out[y * nw + x] = s.roundToInt().coerceIn(0, 255) }
    return Gray(nw, nh, out)
}

private fun axisWeights(src: Int, dst: Int): Array<List<Pair<Int, Double>>> {
    val scale = src.toDouble() / dst
    return Array(dst) { d ->
        if (scale >= 1.0) {
            val a = d * scale; val b = a + scale
            val list = ArrayList<Pair<Int, Double>>()
            var i = floor(a).toInt()
            while (i < b && i < src) { val cover = min(b, i + 1.0) - max(a, i.toDouble()); if (cover > 1e-9) list += i to cover / scale; i++ }
            list
        } else {
            val f = (d + 0.5) * scale - 0.5
            val i0 = floor(f).toInt(); val t = f - i0
            val a = i0.coerceIn(0, src - 1); val b = (i0 + 1).coerceIn(0, src - 1)
            if (a == b) listOf(a to 1.0) else listOf(a to 1 - t, b to t)
        }
    }
}
