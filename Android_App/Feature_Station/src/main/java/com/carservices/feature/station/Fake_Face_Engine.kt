package com.carservices.feature.station

import com.carservices.core.network.FaceFrame
import kotlin.math.sqrt
import kotlin.random.Random

/**
 * FAKE face engine for phase 2 (spec: "W4 face enrolment, fake engine first"). It gives each person a stable
 * pseudo-embedding (seeded by the worker id) plus small per-frame noise, so consent, quality gates, the server's
 * duplicate check, encryption and deletion all run for real. Abdelrahman's Core_Ai MobileFaceNet engine replaces
 * frames() with real 512-d embeddings from the camera; the screen and the API stay the same.
 */
object FakeFaceEngine {
    const val ENGINE = "fake-1"
    const val DIMS = 128
    const val CONSENT_TEXT_VERSION = "face-consent-2026-11"

    fun frames(personKey: String, count: Int = 5): List<FaceFrame> {
        val seed = Random(personKey.hashCode())
        val base = FloatArray(DIMS) { (seed.nextFloat() - 0.5f) }
        val noise = Random(System.nanoTime())
        return List(count) {
            val v = FloatArray(DIMS) { i -> base[i] + (noise.nextFloat() - 0.5f) * 0.04f }
            val n = sqrt(v.fold(0f) { s, x -> s + x * x }).coerceAtLeast(1e-6f)
            FaceFrame(embedding = v.map { it / n }, quality = 0.82 + noise.nextDouble() * 0.12, liveness = 0.93)
        }
    }
}
