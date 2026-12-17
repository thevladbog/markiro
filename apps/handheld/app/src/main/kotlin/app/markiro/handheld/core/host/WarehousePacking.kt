package app.markiro.handheld.core.host

import app.markiro.handheld.core.box.PalletLock
import app.markiro.handheld.core.network.host.WarehouseOwner
import app.markiro.handheld.core.pallets.AttachResult
import app.markiro.handheld.core.pallets.WarehousePallets
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.MetaEntity
import app.markiro.handheld.core.storage.PalletEntity
import app.markiro.handheld.core.storage.PalletPrint
import app.markiro.handheld.core.util.Iso
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import javax.inject.Inject
import javax.inject.Singleton

enum class WarehouseOrder { PRINT, PALLET_FIRST, BOXES_FIRST }

@Serializable
data class WarehouseDraft(
    val order: WarehouseOrder = WarehouseOrder.PRINT,
    val label: String? = null,
    val waitingFor: String? = null,
    val waitingCount: Int? = null,
    val requestId: String? = null,
    val rescan: Rescan? = null,
) {
    fun afterRestore() = copy(
        rescan = label?.let { Rescan(it, requestId) } ?: rescan,
        label = null, requestId = null,
    )
}

data class WarehouseProgress(
    val draft: WarehouseDraft,
    val palletsLeft: Int?,
    val error: PoolError? = null,
    val closed: Boolean = false,
    val result: AttachResult? = null,
    val retrySscc: String? = null,
) {
    val readyLabels get() = draft.order != WarehouseOrder.PRINT
    val needsPallet get() = when (draft.order) {
        WarehouseOrder.PRINT -> false
        WarehouseOrder.PALLET_FIRST -> draft.label == null
        WarehouseOrder.BOXES_FIRST -> draft.waitingFor != null
    }
}

/** A pallet-first claim survives a restart even before there is a product to open a pallet for. */
@Singleton
class WarehousePacking @Inject constructor(
    private val db: HandheldDatabase,
    private val lock: PalletLock,
    private val pallets: WarehousePallets,
    private val labels: PreprintedLabels,
) {
    private suspend fun open() = pallets.deviceId()?.let { db.palletDao().openWarehouse(it) }
    private fun key() = "preprinted:warehouse:${db.recovery.token().owner.deviceId}"

    fun observeRestore() = db.metaDao().observe(PreprintedLabels.RESTORE_EPOCH)

    suspend fun state(): WarehouseProgress? = db.recovery.exclusive { readState() }

    private suspend fun readState(): WarehouseProgress? {
        if (db.deviceConfigDao().get()?.backend != "host") return null
        val saved = db.metaDao().get(key())
        val stock = labels.stock(null)
        if (saved == null && stock == null) return null
        val draft = saved?.let { Json.decodeFromString<WarehouseDraft>(it) } ?: WarehouseDraft()
        // A removal or a rejected membership invalidates both automatic and manual
        // closure. A replacement must reach capacity or be confirmed again.
        val waiting = draft.waitingFor?.takeIf { id ->
            open()?.palletId == id && draft.waitingCount != null && draft.waitingCount > 0 &&
                db.palletMembershipDao().countOnPallet(id) == draft.waitingCount
        }
        val current = if (waiting == null) draft.copy(waitingFor = null, waitingCount = null) else draft
        return WarehouseProgress(current, stock?.pallets, retrySscc = PreprintedLabels.pending(db, null))
    }

    suspend fun refresh(): WarehouseProgress? {
        labels.refresh(null)
        return state()
    }

    private suspend fun save(draft: WarehouseDraft): WarehouseProgress {
        db.metaDao().put(MetaEntity(key(), Json.encodeToString(draft)))
        return WarehouseProgress(draft, labels.stock(null)?.pallets)
    }

    private suspend fun change(action: suspend (PalletLock.Held, WarehouseProgress) -> WarehouseProgress): WarehouseProgress =
        db.recovery.exclusive {
            lock.withLock { held ->
                db.recovery.commit { action(held, checkNotNull(state())) }
            }
        }

    suspend fun choose(order: WarehouseOrder) = change { _, current ->
        if (open() != null || current.draft.label != null || current.draft.rescan != null || current.retrySscc != null) current.copy(error = PoolError.WRONG_STEP)
        else save(WarehouseDraft(order))
    }

    /** Match the issuer used by the host. A counterparty with no separate settings uses site stock. */
    private suspend fun owner(pallet: PalletEntity): WarehouseOwner {
        val origins = db.palletMembershipDao().warehouseOrigins(pallet.palletId)
        if (origins.isEmpty() || origins.any { it.missing || (it.issuerPrefix == null) != (it.palletExtension == null) })
            throw PoolRefusal(PoolError.UNAVAILABLE)
        return origins.map { row -> WarehouseOwner(if (row.issuerPrefix == null) null else row.counterpartyId) }
            .distinct().singleOrNull() ?: throw PoolRefusal(PoolError.MISMATCH)
    }

    private suspend fun close(pallet: PalletEntity, draft: WarehouseDraft, operator: String?): WarehouseProgress {
        val sscc = checkNotNull(draft.label)
        val grant = checkNotNull(PreprintedLabels.used(db, sscc))
        if (owner(pallet).counterpartyId != grant.counterpartyId) throw PoolRefusal(PoolError.MISMATCH)
        val at = Iso.format(System.currentTimeMillis())
        check(db.palletDao().close(pallet.palletId, sscc, at, operator) == 1)
        db.palletDao().setPrintState(pallet.palletId, PalletPrint.PRINTED, "preprinted")
        return save(WarehouseDraft(draft.order)).copy(closed = true)
    }

    private suspend fun finish(pallet: PalletEntity, draft: WarehouseDraft, operator: String?): WarehouseProgress {
        if (draft.label != null) return close(pallet, draft, operator)
        return save(draft.copy(
            waitingFor = pallet.palletId, waitingCount = db.palletMembershipDao().countOnPallet(pallet.palletId),
        ))
    }

    suspend fun finish(operator: String?): WarehouseProgress = try {
        change { _, current ->
            val pallet = open()
            if (!current.readyLabels || current.needsPallet || pallet == null ||
                db.palletMembershipDao().countOnPallet(pallet.palletId) == 0) current.copy(error = PoolError.WRONG_STEP)
            else finish(pallet, current.draft, operator)
        }
    } catch (e: PoolRefusal) {
        checkNotNull(state()).copy(error = e.error)
    }

    suspend fun scan(sscc: String, operator: String?): WarehouseProgress = db.recovery.work {
        val before = checkNotNull(state())
        val draft = before.draft
        if (!before.readyLabels) return@work before.copy(error = PoolError.WRONG_STEP)
        if (sscc == draft.label) return@work before.copy(error = PoolError.DUPLICATE)
        try {
            if (before.needsPallet) {
                val expected = open()?.let { owner(it) }
                val claim = labels.obtain(null, "pallet", sscc, expected, draft.rescan) {
                    state()?.draft == draft
                }
                change { _, current ->
                    val pallet = open()
                    if (current.draft != draft || expected != pallet?.let { owner(it) }) throw PoolRefusal(PoolError.WRONG_STEP)
                    labels.consume(null, claim)
                    val claimed = draft.copy(label = sscc, requestId = claim.requestId, rescan = null)
                    if (pallet != null && draft.order == WarehouseOrder.BOXES_FIRST) close(pallet, claimed, operator)
                    else save(claimed)
                }
            } else {
                change { held, current ->
                    if (current.draft != draft) throw PoolRefusal(PoolError.WRONG_STEP)
                    val attached = pallets.attachOwned(held, sscc, operator)
                    if (attached !is AttachResult.Attached) return@change current.copy(result = attached)
                    // Any incompatible addition rolls back its membership and local claim together.
                    val owner = owner(attached.pallet)
                    if (draft.label != null && checkNotNull(PreprintedLabels.used(db, draft.label)).counterpartyId != owner.counterpartyId)
                        throw PoolRefusal(PoolError.MISMATCH)
                    val after = if (attached.atCapacity) finish(attached.pallet, draft, operator) else save(draft)
                    after.copy(result = attached)
                }
            }
        } catch (e: PoolRefusal) {
            checkNotNull(state()).copy(error = e.error)
        }
    }
}
