package com.carservices.feature.station

import android.content.Context
import com.carservices.core.network.ApiResult
import com.carservices.core.network.DoneRequest
import com.carservices.core.network.PartOutcome
import com.carservices.core.network.ReasonRequest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Offline & sync (S10). Sync rules:
 *  - Only job steps are queued: start / pause / done / skip on an order item. They are safe to replay because each one
 *    carries its own Idempotency-Key (the server returns the first answer again for a repeated key).
 *  - Check-in / check-out, payments, refunds, drawer close, new orders and anything about people or money are
 *    ONLINE ONLY - they need the server's answer (face check, receipt number, totals) before the worker moves on.
 *  - Sent in the order they were made. No connection -> stop and try again later. The server refuses one
 *    (e.g. someone else already finished the job) -> it is kept as "not sent" with the reason, never retried blindly.
 *  - Kept in a file in the app's private storage; cleared on sign-out together with the session.
 */
data class PendingAction(
    val id: String,              // also the Idempotency-Key
    val kind: String,            // start | pause | done | skip
    val orderId: String,
    val itemId: String,
    val label: String,           // what the worker sees, e.g. "Oil change · done"
    val reason: String? = null,
    val note: String? = null,
    val outcomes: List<PartOutcome> = emptyList(),
    val createdAt: Long = System.currentTimeMillis(),
    val failed: String? = null,  // server's error code when it refused
)

class OfflineQueue private constructor(private val file: File) {
    private val _items = MutableStateFlow(load())
    val items: StateFlow<List<PendingAction>> = _items.asStateFlow()
    private val _lastSync = MutableStateFlow<Long?>(null)
    val lastSync: StateFlow<Long?> = _lastSync.asStateFlow()
    private val lock = Mutex()

    fun add(kind: String, orderId: String, itemId: String, label: String, reason: String? = null, done: DoneRequest? = null) {
        _items.update { it + PendingAction(UUID.randomUUID().toString(), kind, orderId, itemId, label, reason, done?.note, done?.outcomes.orEmpty()) }
        save()
    }

    fun discard(id: String) { _items.update { l -> l.filterNot { it.id == id } }; save() }

    fun clear() { _items.value = emptyList(); save() }

    /** Sends what is waiting, oldest first. Returns how many went through. */
    suspend fun flush(repo: StationRepository): Int = lock.withLock {
        var sent = 0
        for (a in _items.value.filter { it.failed == null }) {
            val r = repo.call {
                when (a.kind) {
                    "start" -> startItem(a.orderId, a.itemId, a.id)
                    "pause" -> pauseItem(a.orderId, a.itemId, a.id)
                    "done" -> doneItem(a.orderId, a.itemId, DoneRequest(a.outcomes, a.note), a.id)
                    else -> skipItem(a.orderId, a.itemId, ReasonRequest(a.reason ?: "-"), a.id)
                }
            }
            when (r) {
                is ApiResult.Success -> { _items.update { l -> l.filterNot { it.id == a.id } }; sent++ }
                is ApiResult.Failure -> _items.update { l -> l.map { if (it.id == a.id) it.copy(failed = r.problem.code) else it } }
                else -> break   // still offline
            }
        }
        if (_items.value.none { it.failed == null }) _lastSync.value = System.currentTimeMillis()
        save()
        sent
    }

    private fun load(): List<PendingAction> = runCatching {
        val arr = JSONArray(file.readText())
        (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            val outs = o.optJSONArray("outcomes") ?: JSONArray()
            PendingAction(
                o.getString("id"), o.getString("kind"), o.getString("orderId"), o.getString("itemId"), o.optString("label"),
                o.optString("reason").ifEmpty { null }, o.optString("note").ifEmpty { null },
                (0 until outs.length()).map { j -> outs.getJSONObject(j).let { p -> PartOutcome(p.getString("part"), p.getString("outcome"), p.optString("note").ifEmpty { null }) } },
                o.optLong("createdAt"), o.optString("failed").ifEmpty { null },
            )
        }
    }.getOrDefault(emptyList())

    private fun save() {
        val arr = JSONArray()
        _items.value.forEach { a ->
            arr.put(JSONObject().apply {
                put("id", a.id); put("kind", a.kind); put("orderId", a.orderId); put("itemId", a.itemId); put("label", a.label)
                a.reason?.let { put("reason", it) }; a.note?.let { put("note", it) }; a.failed?.let { put("failed", it) }
                put("createdAt", a.createdAt)
                put("outcomes", JSONArray().apply { a.outcomes.forEach { p -> put(JSONObject().put("part", p.part).put("outcome", p.outcome).apply { p.note?.let { put("note", it) } }) } })
            })
        }
        runCatching { file.writeText(arr.toString()) }
    }

    companion object {
        @Volatile private var instance: OfflineQueue? = null
        fun get(context: Context): OfflineQueue = instance ?: synchronized(this) {
            instance ?: OfflineQueue(File(context.applicationContext.filesDir, "offline_queue.json")).also { instance = it }
        }
        /** For view models (no Context): set once the signed-in shell starts. */
        fun current(): OfflineQueue? = instance
    }
}
