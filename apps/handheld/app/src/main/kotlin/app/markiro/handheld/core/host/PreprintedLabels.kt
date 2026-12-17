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
enum class PoolError { TAKEN, SPOILED, MISMATCH, OFFLINE, WRONG_STEP, DUPLICATE, UNAVAILABLE, RETRY_LABEL }
class PoolRefusal(val error: PoolError, val deviceName: String? = null) : Exception()

@Serializable
data class Rescan(val sscc: String, val requestId: String?)

/** A warehouse reservation resolved after the operator changed issuers. It is
 * not part of stock anymore, but is still usable by its original owner. */
@Serializable
private data class HeldGrant(val grant: SsccClaimDto, val requestId: String, val cache: String)

private data class PreparedClaim(
    val cache: String,
    val grant: SsccClaimDto?,
    val requestId: String?,
    val heldValue: String? = null,
)

data class AcquiredLabel(
    val grant: SsccClaimDto,
    val cache: String,
    val requestId: String?,
    val intentKey: String,
    val heldValue: String? = null,
) {
    val assigned get() = requestId == null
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
    private val knownOffline: () -> Boolean = { false },
) {
    private val meta get() = db.metaDao()
    private val refreshLock = Mutex()

    private suspend fun cache(shiftId: String?) =
        "preprinted:cache:${meta.get(RESTORE_EPOCH) ?: db.deviceConfigDao().get()?.hostRestoreEpoch.orEmpty()}:${scope(db, shiftId)}"
    private fun heldKey(sscc: String) = "preprinted:held:" + scope(db, null) + sscc
    private fun revision(shiftId: String?) = "preprinted:revision:" + scope(db, shiftId)

    private suspend fun changed(shiftId: String?) {
        meta.put(MetaEntity(revision(shiftId), UUID.randomUUID().toString()))
    }

    private fun intent(shiftId: String?, kind: String, sscc: String, owner: WarehouseOwner?) =
        claimPrefix(db, shiftId) + "$kind:$sscc:${owner?.let { it.counterpartyId ?: "org" } ?: "any"}"

    suspend fun stock(shiftId: String?): PoolStock? {
        val raw = meta.get(cache(shiftId) + "stock") ?: return null
        // Process death can leave a claim in flight before its exception handler ran.
        return if (pending(db, shiftId) == null) Json.decodeFromString<PoolStock>(raw) else null
    }

    /** A failed refresh never drops the last offline allocation. */
    suspend fun refresh(shiftId: String?): Boolean = db.recovery.work {
        if (db.deviceConfigDao().get()?.backend != "host") return@work false
        refreshLock.withLock {
            // A claim on another screen can start or complete during GET. Never overwrite
            // the newer allocation or counts with a snapshot from before that change.
            val (cache, version) = db.recovery.exclusive { cache(shiftId) to meta.get(revision(shiftId)) }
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
                if (cache != cache(shiftId) || version != meta.get(revision(shiftId))) return@commit false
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
                // A missing POST reply may mean the server already excluded the grant.
                // Keep offline assignments, but wait for an unambiguous GET before counting.
                if (pending(db, shiftId) == null) meta.put(MetaEntity(cache + "stock", Json.encodeToString(counts)))
                true
            }
        }
    }

    /** Network is always outside the lease. A lost answer retries the same UUID after process death. */
    suspend fun obtain(
        shiftId: String?,
        kind: String,
        sscc: String,
        owner: WarehouseOwner? = null,
        rescan: Rescan? = null,
        stillExpected: suspend () -> Boolean = { true },
    ): AcquiredLabel {
        if (ScanClassifier.parseSscc(sscc) != sscc) throw PoolRefusal(PoolError.MISMATCH)
        val requested = intent(shiftId, kind, sscc, owner)
        // The last warehouse box can be removed and replaced while a claim is
        // unresolved. Replay the original owner, then validate against today's boxes.
        val key = if (shiftId != null) requested else {
            val prefix = requested.substringBeforeLast(':') + ":"
            meta.withPrefix(prefix).firstOrNull { it.key.startsWith(prefix) }?.key ?: requested
        }
        val claimOwner = if (key == requested) owner else when (val saved = key.substringAfterLast(':')) {
            "any" -> null
            "org" -> WarehouseOwner(null)
            else -> WarehouseOwner(saved)
        }
        val (cache, local, requestId, heldValue) = db.recovery.exclusive {
            if (db.deviceConfigDao().get()?.backend != "host" || !stillExpected()) throw PoolRefusal(PoolError.WRONG_STEP)
            if (used(db, sscc) != null) {
                throw PoolRefusal(PoolError.TAKEN)
            }
            val cache = cache(shiftId)
            val previous = meta.get(key)
            if (previous == null && pending(db, shiftId, kind) != null) throw PoolRefusal(PoolError.RETRY_LABEL)
            val retry = rescan?.takeIf { it.sscc == sscc }
            val saved = if (shiftId == null) meta.get(heldKey(sscc)) else null
            val held = saved?.let { Json.decodeFromString<HeldGrant>(it) }
            if (held != null && previous == null) {
                if (owner != null && owner.counterpartyId != held.grant.counterpartyId) throw PoolRefusal(PoolError.MISMATCH)
                if (held.cache == cache) return@exclusive PreparedClaim(cache, held.grant, held.requestId, saved)
            }
            if (retry == null && held == null) {
                meta.get(cache + sscc)?.let {
                    return@exclusive PreparedClaim(cache, Json.decodeFromString<SsccClaimDto>(it), null)
                }
            }
            // No request can leave this device yet. An unassigned scan must
            // not create a durable lock that also blocks our offline allocation.
            if (knownOffline()) throw PoolRefusal(PoolError.OFFLINE)
            val id = previous ?: retry?.requestId ?: held?.requestId ?: UUID.randomUUID().toString()
            db.recovery.commit {
                meta.put(MetaEntity(key, id))
                if (previous != null || retry != null || held != null) meta.remove(cache + "stock")
                changed(shiftId)
            }
            PreparedClaim(cache, null, id)
        }
        val claim = local ?: run {
            checkNotNull(requestId)
            var refusal: String? = null
            var takenBy: String? = null
            var refused = false
            try {
                calls.run {
                    api.claimSscc(shiftId, kind, sscc, requestId, claimOwner).onFailure {
                        val error = it as? HostApiError
                        // Pool conflicts use a direct error code, not details.constraint.
                        // HostCalls maps these to IOException as well as a lost reply.
                        refused = error?.status in setOf(400, 403, 404, 409, 422) && error?.code != null
                        takenBy = error?.deviceId
                        refusal = (error?.failure as? HostFailure.Constraint)?.name ?: error?.code
                    }
                }
            } catch (e: Exception) {
                if (e !is IOException && e !is HttpException) throw e
                db.recovery.commit {
                    if (cache == cache(shiftId) && meta.get(key) == requestId) {
                        if (refused || e is HttpException) {
                            meta.remove(key)
                            if (refusal in setOf("sscc_pool_taken", "sscc_pool_spoiled", "sscc_pool_mismatch")) {
                                meta.remove(cache + sscc)
                                if (shiftId == null) meta.remove(heldKey(sscc))
                            }
                        } else meta.remove(cache + "stock")
                        changed(shiftId)
                    }
                }
                val name = if (shiftId != null && takenBy != null)
                    ShiftParticipationStore(db).get(shiftId)?.deviceNames?.get(takenBy) else null
                throw PoolRefusal(when (refusal) {
                    "sscc_pool_taken" -> PoolError.TAKEN
                    "sscc_pool_mismatch" -> PoolError.MISMATCH
                    "sscc_pool_spoiled" -> PoolError.SPOILED
                    else -> if (!refused && e is IOException) PoolError.OFFLINE else PoolError.UNAVAILABLE
                }, name)
            }
        }
        if (!claim.valid() || claim.sscc != sscc || claim.kind != kind) throw PoolRefusal(PoolError.MISMATCH)
        if (owner != null && owner.counterpartyId != claim.counterpartyId) {
            // The original request succeeded. Settle the attempt but retain the
            // full grant for a compatible pallet, independently of stock refresh.
            if (shiftId == null && requestId != null && heldValue == null) db.recovery.commit {
                if (cache == cache(shiftId) && meta.get(key) == requestId) {
                    meta.put(MetaEntity(heldKey(sscc), Json.encodeToString(HeldGrant(claim, requestId, cache))))
                    meta.remove(key)
                    meta.remove(cache + "stock")
                    changed(shiftId)
                }
            }
            throw PoolRefusal(PoolError.MISMATCH)
        }
        return AcquiredLabel(claim, cache, requestId, key, heldValue)
    }

    /** Runs in the same commit as the operation that adopts the SSCC. */
    suspend fun consume(shiftId: String?, acquired: AcquiredLabel) {
        val claim = acquired.grant
        val cache = cache(shiftId)
        val stillHeld = when {
            acquired.heldValue != null -> meta.get(heldKey(claim.sscc)) == acquired.heldValue
            acquired.assigned -> meta.get(cache + claim.sscc) == Json.encodeToString(claim)
            else -> meta.get(acquired.intentKey) == acquired.requestId
        }
        if (cache != acquired.cache || !stillHeld) throw PoolRefusal(PoolError.UNAVAILABLE)
        if (used(db, claim.sscc) != null) throw PoolRefusal(PoolError.TAKEN)
        if (shiftId == null) meta.remove(heldKey(claim.sscc))
        meta.put(MetaEntity(usedKey(claim.sscc), Json.encodeToString(claim)))
        meta.remove(cache + claim.sscc)
        // Older versions could leave denied alternatives for the same step. A
        // successful adoption settles this kind, never an outstanding other kind.
        meta.removePrefix(claimPrefix(db, shiftId) + claim.kind + ":")
        changed(shiftId)
        if (acquired.heldValue == null) stock(shiftId)?.let {
            val remaining = if (claim.kind == "box") it.copy(boxes = (it.boxes - 1).coerceAtLeast(0))
            else it.copy(pallets = (it.pallets - 1).coerceAtLeast(0))
            meta.put(MetaEntity(cache + "stock", Json.encodeToString(remaining)))
        }
    }

    companion object {
        internal const val RESTORE_EPOCH = "preprinted:restore"
        private fun scope(db: HandheldDatabase, shiftId: String?) =
            "${db.recovery.token().owner.deviceId}:${shiftId ?: "warehouse"}:"

        private fun claimPrefix(db: HandheldDatabase, shiftId: String?) = "preprinted:" + scope(db, shiftId) + "claim:"

        suspend fun pending(db: HandheldDatabase, shiftId: String?, kind: String? = null): String? {
            val prefix = claimPrefix(db, shiftId)
            val filter = prefix + (kind?.let { "$it:" } ?: "")
            return db.metaDao().withPrefix(filter).firstOrNull { it.key.startsWith(filter) }
                ?.key?.removePrefix(prefix)?.substringAfter(':')?.substringBefore(':')
        }

        /** Invalidate before registerKnown (which may fail or be interrupted). Only the grants
         * still attached to open drafts are reversible. Frozen/closed labels remain spent. */
        suspend fun observeEpoch(db: HandheldDatabase, epoch: String) = db.recovery.exclusive {
            val meta = db.metaDao()
            val known = meta.get(RESTORE_EPOCH) ?: db.deviceConfigDao().get()?.hostRestoreEpoch
            // The very first restore also supersedes grants from a host without an epoch.
            if (known == epoch) return@exclusive
            db.recovery.commit {
                meta.put(MetaEntity(RESTORE_EPOCH, epoch))
                meta.removePrefix("preprinted:cache:")
                for (row in meta.withPrefix("preprinted:draft:")) {
                    val draft = Json.decodeFromString<PoolDraft>(row.value)
                    listOfNotNull(draft.box, draft.pallet).forEach { meta.remove(usedKey(it)) }
                    meta.put(row.copy(value = Json.encodeToString(draft.afterRestore())))
                }
                val warehouse = "preprinted:warehouse:${db.recovery.token().owner.deviceId}"
                meta.get(warehouse)?.let {
                    val draft = Json.decodeFromString<WarehouseDraft>(it)
                    draft.label?.let { sscc -> meta.remove(usedKey(sscc)) }
                    meta.put(MetaEntity(warehouse, Json.encodeToString(draft.afterRestore())))
                }
            }
        }

        private fun usedKey(sscc: String) = "preprinted:used:$sscc"
        suspend fun used(db: HandheldDatabase, sscc: String): SsccClaimDto? =
            db.metaDao().get(usedKey(sscc))?.let { Json.decodeFromString<SsccClaimDto>(it) }
    }
}
