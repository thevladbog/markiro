package app.markiro.handheld.core.host

import app.markiro.handheld.core.box.Sscc
import app.markiro.handheld.core.inventory.ScanClassifier
import app.markiro.handheld.core.network.host.HostApi
import app.markiro.handheld.core.network.host.HostApiError
import app.markiro.handheld.core.network.host.HostFailure
import app.markiro.handheld.core.network.host.SsccClaimDto
import app.markiro.handheld.core.network.host.WarehouseOwner
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.MetaEntity
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import retrofit2.HttpException
import java.io.IOException
import java.util.UUID

@Serializable
enum class PoolError { TAKEN, SPOILED, MISMATCH, OFFLINE, WRONG_STEP, DUPLICATE, UNAVAILABLE }
class PoolRefusal(val error: PoolError, val deviceName: String? = null) : Exception()

data class AcquiredLabel(val grant: SsccClaimDto, val cache: String, val assigned: Boolean) {
    val sscc get() = grant.sscc
}

@Serializable
data class PoolStock(val boxes: Int, val pallets: Int)

private fun SsccClaimDto.valid(): Boolean =
    kind in setOf("box", "pallet") && block.id.isNotBlank() && block.fromSerial == block.toSerial &&
        ScanClassifier.parseSscc(sscc) == sscc &&
        runCatching { Sscc.build(block.extension, block.issuerPrefix, block.fromSerial) == sscc }.getOrDefault(false)

/**
 * Each printed label is a single assignment. It never enters the automatic SSCC ranges.
 * Keep assigned labels in separate rows to avoid SQLite cursor limits on large rolls.
 * The consumed grant is both a tombstone against stock refresh and the block for the outbox.
 */
class PreprintedLabels(
    private val db: HandheldDatabase,
    private val api: HostApi,
    private val calls: HostCalls,
) {
    private val meta get() = db.metaDao()
    private val refreshLock = Mutex()

    private fun scope(shiftId: String?) = "${db.recovery.token().owner.deviceId}:${shiftId ?: "warehouse"}:"
    private suspend fun cache(shiftId: String?) =
        "preprinted:cache:${db.deviceConfigDao().get()?.hostRestoreEpoch.orEmpty()}:${scope(shiftId)}"
    private fun intent(shiftId: String?, kind: String, sscc: String, owner: WarehouseOwner?) =
        "preprinted:" + scope(shiftId) + "claim:$kind:$sscc:${owner?.let { it.counterpartyId ?: "org" } ?: "any"}"

    suspend fun stock(shiftId: String?): PoolStock? =
        meta.get(cache(shiftId) + "stock")?.let { Json.decodeFromString<PoolStock>(it) }

    /** A failed refresh never drops the last offline allocation. */
    suspend fun refresh(shiftId: String?): Boolean = db.recovery.work {
        if (db.deviceConfigDao().get()?.backend != "host") return@work false
        refreshLock.withLock {
            val cache = cache(shiftId)
            val response = try {
                calls.run { api.ssccStock(shiftId) }
            } catch (_: IOException) {
                return@withLock false
            } catch (_: HttpException) {
                return@withLock false
            }
            if (response.boxes < 0 || response.pallets < 0 || response.assigned.any { !it.valid() }) return@withLock false
            val assigned = response.assigned.map { MetaEntity(cache + it.sscc, Json.encodeToString(it)) }
            db.recovery.commit {
                if (cache != cache(shiftId)) return@commit false
                // Until a close reaches the host its assignment still appears in stock.
                val used = response.assigned.chunked(500).flatMap { batch ->
                    meta.present(batch.map { usedKey(it.sscc) })
                }.toSet()
                val spent = response.assigned.filter { usedKey(it.sscc) in used }
                val counts = PoolStock(
                    (response.boxes - spent.count { it.kind == "box" }).coerceAtLeast(0),
                    (response.pallets - spent.count { it.kind == "pallet" }).coerceAtLeast(0),
                )
                meta.removePrefix(cache)
                meta.putAll(assigned)
                meta.put(MetaEntity(cache + "stock", Json.encodeToString(counts)))
                true
            }
        }
    }

    /** Network is always outside the lease. A lost answer retries the same UUID after process death. */
    suspend fun obtain(shiftId: String?, kind: String, sscc: String, owner: WarehouseOwner? = null): AcquiredLabel {
        if (db.deviceConfigDao().get()?.backend != "host" || ScanClassifier.parseSscc(sscc) != sscc)
            throw PoolRefusal(PoolError.MISMATCH)
        if (used(db, sscc) != null) throw PoolRefusal(PoolError.TAKEN)
        val cache = cache(shiftId)
        val local = meta.get(cache + sscc)?.let { Json.decodeFromString<SsccClaimDto>(it) }
        val claim = local ?: run {
            val key = intent(shiftId, kind, sscc, owner)
            val requestId = db.recovery.commit {
                meta.get(key) ?: UUID.randomUUID().toString().also { meta.put(MetaEntity(key, it)) }
            }
            var refusal: String? = null
            var takenBy: String? = null
            try {
                calls.run {
                    api.claimSscc(shiftId, kind, sscc, requestId, owner).onFailure {
                        val error = it as? HostApiError
                        takenBy = error?.deviceId
                        refusal = (error?.failure as? HostFailure.Constraint)?.name ?: error?.code
                    }
                }
            } catch (e: Exception) {
                if (e !is IOException && e !is HttpException) throw e
                val name = if (shiftId != null && takenBy != null)
                    ShiftParticipationStore(db).get(shiftId)?.deviceNames?.get(takenBy) else null
                throw PoolRefusal(when (refusal) {
                    "sscc_pool_taken" -> PoolError.TAKEN
                    "sscc_pool_mismatch" -> PoolError.MISMATCH
                    "sscc_pool_spoiled" -> PoolError.SPOILED
                    else -> if (e is IOException) PoolError.OFFLINE else PoolError.UNAVAILABLE
                }, name)
            }
        }
        if (!claim.valid() || claim.sscc != sscc || claim.kind != kind ||
            (owner != null && owner.counterpartyId != claim.counterpartyId)) throw PoolRefusal(PoolError.MISMATCH)
        return AcquiredLabel(claim, cache, local != null)
    }

    /** Runs in the same commit as the operation that adopts the SSCC. */
    suspend fun consume(shiftId: String?, acquired: AcquiredLabel, owner: WarehouseOwner? = null) {
        val claim = acquired.grant
        val cache = cache(shiftId)
        if (cache != acquired.cache || (acquired.assigned && meta.get(cache + claim.sscc) != Json.encodeToString(claim)))
            throw PoolRefusal(PoolError.UNAVAILABLE)
        if (used(db, claim.sscc) != null) throw PoolRefusal(PoolError.TAKEN)
        meta.put(MetaEntity(usedKey(claim.sscc), Json.encodeToString(claim)))
        meta.remove(cache + claim.sscc)
        meta.remove(intent(shiftId, claim.kind, claim.sscc, owner))
        stock(shiftId)?.let {
            val remaining = if (claim.kind == "box") it.copy(boxes = (it.boxes - 1).coerceAtLeast(0))
            else it.copy(pallets = (it.pallets - 1).coerceAtLeast(0))
            meta.put(MetaEntity(cache + "stock", Json.encodeToString(remaining)))
        }
    }

    companion object {
        private fun usedKey(sscc: String) = "preprinted:used:$sscc"
        suspend fun used(db: HandheldDatabase, sscc: String): SsccClaimDto? =
            db.metaDao().get(usedKey(sscc))?.let { Json.decodeFromString<SsccClaimDto>(it) }
    }
}
