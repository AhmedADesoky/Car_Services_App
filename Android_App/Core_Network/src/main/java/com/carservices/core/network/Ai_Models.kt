package com.carservices.core.network

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/* Phase 9 - the station's own plate model (S8). Server reader only: phones keep the platform model. */

@Serializable
data class StationAi(
    val consent: Boolean = false,
    val plan: String? = null,
    val fineTune: String? = null,                 // "quarterly" | "monthly" | null (not in the plan)
    val samples: AiSamples = AiSamples(),
    val nextAllowedAt: String? = null,
    val canRequest: Boolean = false,
    val blockers: List<String> = emptyList(),     // CONSENT_OFF, PLAN_NO_FINE_TUNE, NOT_ENOUGH_SAMPLES, JOB_OPEN, TOO_SOON
    val platformVersion: String = "",
    val activeVersion: String? = null,
    val openJob: AiJob? = null,
    val jobs: List<AiJob> = emptyList(),
    val models: List<AiModel> = emptyList(),
    val accuracy: AiAccuracy = AiAccuracy(),
)

@Serializable
data class AiSamples(val total: Int = 0, val new: Int = 0, val needed: Int = 300)

@Serializable
data class AiSplit(val train: Int = 0, val `val`: Int = 0, val test: Int = 0)

@Serializable
data class AiJob(
    val id: String,
    val status: String,                           // queued | exported | succeeded | failed | cancelled
    val baseVersion: String,
    val samples: Int,
    val split: AiSplit = AiSplit(),
    val createdAt: String,
    val exportedAt: String? = null,
    val finishedAt: String? = null,
    val error: String? = null,
    val modelId: String? = null,
)

@Serializable
data class AiScore(val n: Int = 0, @SerialName("base_exact") val baseExact: Double = 0.0, @SerialName("new_exact") val newExact: Double = 0.0)

@Serializable
data class AiMetrics(
    @SerialName("station_test") val stationTest: AiScore? = null,
    @SerialName("platform_test") val platformTest: AiScore? = null,
    val eligibility: List<String> = emptyList(),
)

@Serializable
data class AiModel(
    val id: String,
    val version: String,
    val baseVersion: String,
    val jobId: String,
    val status: String,                           // candidate | active | previous | retired | rejected
    val eligible: Boolean,
    val metrics: AiMetrics = AiMetrics(),
    val createdAt: String,
    val promotedAt: String? = null,
    val retiredAt: String? = null,
)

@Serializable
data class AiAccuracy(val byVersion: List<AiVersionAccuracy> = emptyList(), val weekly: List<AiWeek> = emptyList())

@Serializable
data class AiVersionAccuracy(val version: String, val scans: Int, val accuracy: Double? = null, val firstAt: String? = null, val lastAt: String? = null)

@Serializable
data class AiWeek(val week: String, val scans: Int, val serverScans: Int = 0, val accuracy: Double? = null)
