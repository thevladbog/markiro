package app.markiro.handheld.core.host

import app.markiro.handheld.core.box.BoxPrint
import app.markiro.handheld.core.box.BoxRepository
import app.markiro.handheld.core.box.PalletLock
import app.markiro.handheld.core.box.PalletRepository
import app.markiro.handheld.core.inventory.ScanClassifier
import app.markiro.handheld.core.scan.ScanOutcome
import app.markiro.handheld.core.scan.ScanRecorder
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.MetaEntity
import app.markiro.handheld.core.storage.PalletPrint
import app.markiro.handheld.core.storage.ShiftEntity
import app.markiro.handheld.core.util.Iso
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import javax.inject.Inject
import javax.inject.Singleton

@Serializable
data class PoolDraft(
    val box: String? = null,
    val pallet: String? = null,
    val finishBox: Boolean = false,
    val finishPallet: Boolean = false,
    val boxRequestId: String? = null,
    val palletRequestId: String? = null,
    val rescanBox: Rescan? = null,
    val rescanPallet: Rescan? = null,
) {
    fun afterRestore() = copy(
        rescanBox = box?.let { Rescan(it, boxRequestId) } ?: rescanBox,
        rescanPallet = pallet?.let { Rescan(it, palletRequestId) } ?: rescanPallet,
        box = null, pallet = null, boxRequestId = null, palletRequestId = null,
    )
}

@Serializable
data class LabelScan(val at: Long, val kind: Char, val tail: String, val error: PoolError? = null)

data class PoolProgress(
    val next: Char,
    val draft: PoolDraft,
    val items: Int,
    val boxes: Int,
    val stock: PoolStock?,
    val error: PoolError? = null,
    val mark: ScanOutcome? = null,
    val boxClosed: Boolean = false,
    val palletClosed: Boolean = false,
    val refreshFailed: Boolean = false,
    val takenBy: String? = null,
    val checking: Boolean = false,
    val retrySscc: String? = null,
) {
    val rescan get() = if (next == 'B') draft.rescanBox else draft.rescanPallet
    val pending get() = retrySscc != null || draft != PoolDraft() || items > 0 || boxes > 0
    val canFinishPallet get() = retrySscc == null && rescan == null && boxes > 0 && items == 0 && draft.box == null && !draft.finishPallet
}

/**
 * The open box and pallet remain the only source of membership counts. A draft holds
 * labels scanned before closure and early-close requests waiting for a label.
 * Each accepted scan and all closures it causes share one recovery transaction.
 */
@Singleton
class PoolPacking @Inject constructor(
    private val db: HandheldDatabase,
    private val lock: PalletLock,
    private val pallets: PalletRepository,
    private val boxes: BoxRepository,
    private val recorder: ScanRecorder,
    private val labels: PreprintedLabels,
) {
    /** Recent label results supplement the existing mark feed. Never submit labels as product scans. */
    private fun historyKey(id: String) = "preprinted:history:$id"

    private fun history(value: String?): List<LabelScan> =
        value?.let { runCatching { Json.decodeFromString<List<LabelScan>>(it) }.getOrNull() }.orEmpty()

    fun observeHistory(id: String) = db.metaDao().observe(historyKey(id)).distinctUntilChanged().map(::history)

    private suspend fun remember(id: String, step: Char, sscc: String, error: PoolError? = null) {
        val key = historyKey(id)
        val rows = listOf(LabelScan(System.currentTimeMillis(), step, sscc.takeLast(6), error)) + history(db.metaDao().get(key)).take(19)
        db.metaDao().put(MetaEntity(key, Json.encodeToString(rows)))
    }

    private suspend fun draft(id: String): PoolDraft =
        db.metaDao().get(draftKey(id))?.let { Json.decodeFromString<PoolDraft>(it) } ?: PoolDraft()

    /** The last-position P is deferred to capacity or manual finish. Every other P is read only once. */
    private fun next(shift: ShiftEntity, draft: PoolDraft, items: Int, count: Int): Char? {
        val order = checkNotNull(shift.ssccPool).order
        // Restore rechecks every previously held label before the next mark, even
        // in a marks-first order where a new box would normally come before P.
        order.firstOrNull { (it == 'B' && draft.rescanBox != null) || (it == 'P' && draft.rescanPallet != null) }
            ?.let { return it }
        if (draft.finishPallet || (shift.palletBoxCapacity != null && count >= shift.palletBoxCapacity)) {
            return if (draft.pallet == null) 'P' else null
        }
        return order.firstOrNull {
            when (it) {
                'B' -> draft.box == null
                'M' -> !draft.finishBox && items < checkNotNull(shift.boxCapacity)
                else -> draft.pallet == null && !order.endsWith('P')
            }
        }
    }

    private suspend fun items(id: String) = db.boxDao().open(id)?.let { boxes.itemCount(it.boxId) } ?: 0
    private suspend fun count(id: String) = db.palletDao().open(id)?.let { pallets.boxCount(it.palletId) } ?: 0

    suspend fun progress(shift: ShiftEntity): PoolProgress = db.recovery.exclusive {
        val current = draft(shift.id)
        val items = items(shift.id)
        val count = count(shift.id)
        val step = checkNotNull(next(shift, current, items, count))
        val retry = if (step == 'M') null else PreprintedLabels.pending(db, shift.id, if (step == 'B') "box" else "pallet")
        PoolProgress(step, current, items, count, labels.stock(shift.id), retrySscc = retry)
    }

    suspend fun refresh(shiftId: String) = labels.refresh(shiftId)

    suspend fun scan(
        shift: ShiftEntity,
        raw: String,
        operatorId: String?,
        lookup: (suspend (String) -> Boolean)? = null,
    ): PoolProgress = db.recovery.work {
        val before = progress(shift)
        val sscc = ScanClassifier.parseSscc(raw.trim())
        try {
            if (sscc != null && (sscc == before.draft.box || sscc == before.draft.pallet))
                throw PoolRefusal(PoolError.DUPLICATE)
            if ((before.next == 'M') != (sscc == null)) throw PoolRefusal(PoolError.WRONG_STEP)
            val label = if (sscc == null) {
                recorder.rejectAggregationSetMember(shift, raw, operatorId, lookup)?.let { return@work before.copy(mark = it) }
                null
            } else {
                labels.obtain(shift.id, if (before.next == 'B') "box" else "pallet", sscc, rescan = before.rescan) {
                    unchanged(shift, before)
                }
            }
            change(shift, before, operatorId) {
                if (label != null) {
                    labels.consume(shift.id, label)
                    remember(shift.id, before.next, label.sscc)
                    val updated = if (before.next == 'B') {
                        before.draft.copy(box = label.sscc, boxRequestId = label.requestId, rescanBox = null)
                    } else {
                        before.draft.copy(pallet = label.sscc, palletRequestId = label.requestId, rescanPallet = null)
                    }
                    updated to null
                } else {
                    val box = boxes.currentBox(shift.id)
                    before.draft to recorder.record(shift, raw, operatorId, box.boxId)
                }
            }
        } catch (e: PoolRefusal) {
            if (sscc != null) {
                val kind = when (sscc) {
                    before.draft.box -> 'B'
                    before.draft.pallet -> 'P'
                    else -> before.next.takeIf { it != 'M' } ?: '?'
                }
                db.recovery.commit { remember(shift.id, kind, sscc, e.error) }
            }
            progress(shift).copy(error = e.error, takenBy = e.deviceName)
        }
    }

    suspend fun early(
        shift: ShiftEntity,
        operatorId: String?,
        pallet: Boolean,
        expectedBoxId: String? = null,
        expectedItems: Int? = null,
    ): PoolProgress {
        val before = progress(shift)
        val allowed = if (pallet) before.canFinishPallet
            else before.items > 0 && before.rescan == null && before.retrySscc == null
        if (!allowed) return before.copy(error = PoolError.WRONG_STEP)
        return change(shift, before, operatorId, expectedBoxId, expectedItems) {
            if (pallet) before.draft.copy(finishPallet = true) to null
            else before.draft.copy(finishBox = true) to null
        }
    }

    private suspend fun unchanged(shift: ShiftEntity, before: PoolProgress): Boolean {
        val fresh = db.shiftDao().get(shift.id) ?: return false
        return fresh.status != "closed" && fresh.ssccPool == shift.ssccPool &&
            fresh.boxCapacity == shift.boxCapacity && fresh.palletBoxCapacity == shift.palletBoxCapacity &&
            db.deviceConfigDao().get()?.backend == "host" && before.draft == draft(shift.id) &&
            before.items == items(shift.id) && before.boxes == count(shift.id)
    }

    private suspend fun change(
        shift: ShiftEntity,
        before: PoolProgress,
        operatorId: String?,
        expectedBoxId: String? = null,
        expectedItems: Int? = null,
        update: suspend () -> Pair<PoolDraft, ScanOutcome?>,
    ): PoolProgress = db.recovery.exclusive {
        lock.withLock { held ->
            db.recovery.commit {
                val id = shift.id
                if (!unchanged(shift, before) || (expectedBoxId != null &&
                    (db.boxDao().open(id)?.boxId != expectedBoxId || before.items != expectedItems))) {
                    return@commit progress(shift).copy(error = PoolError.WRONG_STEP)
                }
                val (changed, mark) = update()
                var draft = changed
                val items = items(id)
                val boxClosed = items > 0 && next(shift, draft, items, before.boxes) == null
                if (boxClosed) {
                    val box = checkNotNull(db.boxDao().open(id))
                    val pallet = if (shift.palletsEnabled) pallets.currentPallet(held, id, db.deviceConfigDao().get()?.deviceId) else null
                    val now = Iso.format(maxOf(System.currentTimeMillis(), pallet?.openedAt?.let(Iso::parse) ?: 0L))
                    check(db.boxDao().close(box.boxId, checkNotNull(draft.box), now, operatorId, pallet?.palletId) == 1)
                    db.boxDao().setPrintState(box.boxId, BoxPrint.PRINTED, "preprinted")
                    draft = draft.copy(box = null, finishBox = false, boxRequestId = null)
                }
                val palletClosed = shift.palletBoxCapacity != null && draft.pallet != null &&
                    (draft.finishPallet || count(id) >= shift.palletBoxCapacity)
                if (palletClosed) {
                    val pallet = checkNotNull(db.palletDao().open(id))
                    val now = Iso.format(maxOf(System.currentTimeMillis(), Iso.parse(pallet.openedAt) ?: 0L))
                    check(db.palletDao().close(pallet.palletId, checkNotNull(draft.pallet), now, operatorId) == 1)
                    db.palletDao().setPrintState(pallet.palletId, PalletPrint.PRINTED, "preprinted")
                    draft = PoolDraft()
                }
                if (draft == PoolDraft()) db.metaDao().remove(draftKey(id))
                else db.metaDao().put(MetaEntity(draftKey(id), Json.encodeToString(draft)))
                progress(shift).copy(mark = mark, boxClosed = boxClosed, palletClosed = palletClosed)
            }
        }
    }

    companion object {
        private fun draftKey(id: String) = "preprinted:draft:$id"

        suspend fun pending(db: HandheldDatabase, shift: ShiftEntity): Boolean =
            shift.ssccPool != null && (db.metaDao().get(draftKey(shift.id)) != null ||
                PreprintedLabels.pending(db, shift.id) != null ||
                db.palletDao().open(shift.id) != null ||
                db.boxDao().open(shift.id)?.let { db.boxDao().itemCount(it.boxId) > 0 } == true)
    }
}
