package app.markiro.handheld.feature.work

import android.util.Log
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.markiro.handheld.core.box.BoxPrinter
import app.markiro.handheld.core.host.ShiftParticipation
import app.markiro.handheld.core.host.ShiftParticipationStore
import app.markiro.handheld.feature.shift.SharedShiftRules
import app.markiro.handheld.feature.shift.SharedStrip
import app.markiro.handheld.core.box.BoxPrint
import app.markiro.handheld.core.box.BoxRepository
import app.markiro.handheld.core.exceptions.ExceptionEngine
import app.markiro.handheld.core.exceptions.ReprintReason
import app.markiro.handheld.core.box.CloseBox
import app.markiro.handheld.core.box.CloseResult
import app.markiro.handheld.core.box.ClosePallet
import app.markiro.handheld.core.box.ClosePalletResult
import app.markiro.handheld.core.box.PalletPrinter
import app.markiro.handheld.core.box.PalletRepository
import app.markiro.handheld.core.box.PrintOutcome
import app.markiro.handheld.core.duplicate.DuplicateJobs
import app.markiro.handheld.core.duplicate.DuplicateMatch
import app.markiro.handheld.core.duplicate.DuplicateOutcome
import app.markiro.handheld.core.duplicate.DuplicateReason
import app.markiro.handheld.core.duplicate.DuplicateSend
import app.markiro.handheld.core.duplicate.JobStatus
import app.markiro.handheld.core.duplicate.Verification
import app.markiro.handheld.core.host.LabelScan
import app.markiro.handheld.core.host.PreprintedLabels
import app.markiro.handheld.core.host.PoolPacking
import app.markiro.handheld.core.host.PoolProgress
import app.markiro.handheld.core.host.PoolError
import app.markiro.handheld.core.km.Verdict
import app.markiro.handheld.core.km.feedTail
import app.markiro.handheld.core.network.ReachabilityTracker
import app.markiro.handheld.core.network.host.HostApi
import app.markiro.handheld.core.scan.ScanEvents
import app.markiro.handheld.core.scan.ScanOutcome
import app.markiro.handheld.core.scan.ScanRecorder
import app.markiro.handheld.core.sets.SetAssemblyStore
import app.markiro.handheld.core.sets.SetScanStatus
import app.markiro.handheld.core.signal.SignalKind
import app.markiro.handheld.core.signal.Signaller
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.ScanEventEntity
import app.markiro.handheld.core.storage.ShiftEntity
import app.markiro.handheld.core.util.Iso
import app.markiro.handheld.core.sync.SyncDriver
import app.markiro.handheld.core.sync.SyncState
import app.markiro.handheld.feature.shift.ShiftRepository
import app.markiro.handheld.feature.shift.BoxSerialTopUp
import app.markiro.handheld.feature.signin.SessionHolder
import app.markiro.handheld.feature.signin.SessionState
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject

/** Seam for the signaller so tests can record kinds. */
fun interface SignalPort {
    fun play(kind: SignalKind)
}

/** Why the work screen refused a scan. */
enum class ScanBlock {
    /** Another unit's duplicate label is unresolved; see `routeDuplicateScan`. */
    DUPLICATE_JOB,

    /** The open box is at capacity and its close was refused; see `handleScan`. */
    BOX_FULL,

    SET_MEMBERSHIP,

    /** A box or pallet close still needs the operator at the printer. */
    PACK_LABEL,
}

data class LastScan(
    val verdict: Verdict,
    val tail: String,
    val firstSeenAt: String?,
    val at: String,
    /**
     * Set when a work rule refused the scan.
     *
     * Reusing `Verdict.INVALID` told the operator «НЕВЕРНЫЙ КОД» for a perfectly
     * good code whose only problem was that another unit's label was still
     * unresolved -- a lie, and one that sends them looking at the wrong thing.
     */
    val blockedBy: ScanBlock? = null,
    val refusal: app.markiro.handheld.core.scan.ValidationRefusal? = null,
) {
    val blocked: Boolean get() = blockedBy != null
}

/** The open box, as the fill grid needs it. Null outside an aggregation shift. */
data class BoxUi(val ordinal: Int, val filled: Int, val capacity: Int, val boxId: String? = null)

/** The closed box a print state is about, carried so no step has to look it up again. */
data class ClosedBoxUi(val boxId: String, val ordinal: Int, val sscc: String, val itemCount: Int)

/** What the full-screen close state is showing. */
sealed interface BoxCloseStep {
    data object Idle : BoxCloseStep
    data class Printing(val box: ClosedBoxUi) : BoxCloseStep
    data class Printed(val box: ClosedBoxUi, val awaitingConfirmation: Boolean = false) : BoxCloseStep
    data class Failed(val box: ClosedBoxUi, val reason: String) : BoxCloseStep

    /** The link broke partway. Nothing resends from here without a person. */
    data class Unknown(val box: ClosedBoxUi, val cause: String) : BoxCloseStep

    /** The box did not close at all, and the reason has nothing to do with printing. */
    data class Refused(val reason: CloseResult) : BoxCloseStep

    /** The box this step is about, or null when none closed. */
    fun closedBox(): ClosedBoxUi? = when (this) {
        is Printing -> box
        is Printed -> box
        is Failed -> box
        is Unknown -> box
        Idle, is Refused -> null
    }
}

/** The open pallet, as the strip needs it. Null outside a shift with pallets enabled (06d). */
data class PalletUi(val boxCount: Int, val capacity: Int)

/** What «Закрыть паллету досрочно» asks the operator to confirm before doing anything. */
data class PalletConfirm(val boxCount: Int, val capacity: Int)

/** The closed pallet a print state is about, carried so no step has to look it up again. */
data class ClosedPalletUi(val palletId: String, val sscc: String, val boxCount: Int)

/** A closed pallet can wait for its preceding box label before its own print starts. */
sealed interface PalletCloseStep {
    data object Idle : PalletCloseStep
    data class ReadyToPrint(val pallet: ClosedPalletUi) : PalletCloseStep
    data class Printing(val pallet: ClosedPalletUi) : PalletCloseStep
    data class Printed(val pallet: ClosedPalletUi) : PalletCloseStep
    data class Failed(val pallet: ClosedPalletUi, val reason: String) : PalletCloseStep

    /** The link broke partway. Nothing resends from here without a person. */
    data class Unknown(val pallet: ClosedPalletUi, val cause: String) : PalletCloseStep

    /** The pallet did not close at all, and the reason has nothing to do with printing. */
    data class Refused(val reason: ClosePalletResult) : PalletCloseStep

    /** The pallet this step is about, or null when none closed. */
    fun closedPallet(): ClosedPalletUi? = when (this) {
        is ReadyToPrint -> pallet
        is Printing -> pallet
        is Printed -> pallet
        is Failed -> pallet
        is Unknown -> pallet
        Idle, is Refused -> null
    }
}

data class WorkUi(
    val shift: ShiftEntity?,
    val last: LastScan?,
    val total: Int,
    val plan: Int?,
    val thisTerminal: Int,
    val errors: Int,
    val duplicates: Int,
    val feed: List<ScanEventEntity>,
    val sync: SyncState,
    val reachable: Boolean,
    val team: TeamState?,
    /** Signed-in operator; the team chip counts participants other than them. */
    val operatorId: String? = null,
    /** Present only in an aggregation shift. */
    val box: BoxUi? = null,
    /** Closed boxes and pallets on this device whose label is not resolved, across every shift. */
    val unprintedLabels: Int = 0,
    /** Present only in a shift whose validation policy prints a duplicate. */
    val duplicate: DuplicateUi? = null,
    /** Present only in a shift with pallets enabled (06d). */
    val pallet: PalletUi? = null,
    /** Set while «Закрыть паллету досрочно» is asking to be confirmed. */
    val palletConfirm: PalletConfirm? = null,
    val validation: ValidationUi? = null,
    /** The scanner chip's text, the same one the hub shows; empty falls back to a generic label. */
    val scannerLabel: String = "",
    /** A device paired with a host: box and pallet exceptions (undo, clear, disassembly, reprint) are not carried to the host yet (plan step 1b). */
    val hostMode: Boolean = false,
    /**
     * Why the open box, sitting at capacity, could not be closed -- held here
     * so the reason stays on the work screen after the full-screen refusal is
     * dismissed, and until a close succeeds. Null while nothing is refused.
     */
    val boxRefusal: CloseResult? = null,
    /**
     * Present only while the line allows several devices (or several have worked this shift): the shift-wide figures of plan 2b. While it is set,
     * [total] is the shift-wide total, [thisTerminal] is this device's own part (less the codes the host gave to another device), and the two
     * counters read «Всего в смене» and «Моя смена».
     */
    val strip: SharedStrip? = null,
    val pool: PoolProgress? = null,
    val labelFeed: List<LabelScan> = emptyList(),
    val boxConfirm: BoxUi? = null,
)

data class ValidationUi(val pending: Int = 0, val conflicts: Int = 0, val fetchedAt: String? = null)

/** Printing status; verification also opens a dedicated screen. */
data class DuplicateUi(val printing: Boolean, val awaitingVerification: Boolean)

/** Shown instead of a code tail when a scan was refused rather than read. */
private const val BLOCKED_TAIL = "—"

private const val REACHABLE_WINDOW_MS = 2 * 60 * 1000L
private const val TEAM_REFRESH_MS = 60_000L

@HiltViewModel
class WorkViewModel(
    handle: SavedStateHandle,
    private val db: HandheldDatabase,
    private val recorder: ScanRecorder,
    scans: ScanEvents,
    private val signals: SignalPort,
    private val sync: SyncDriver,
    private val session: SessionHolder,
    reachability: ReachabilityTracker,
    private val team: TeamRefresher,
    private val repository: ShiftRepository?,
    private val boxes: BoxRepository,
    private val closer: CloseBox,
    private val boxPrinter: BoxPrinter,
    private val duplicates: DuplicateJobs,
    private val pallets: PalletRepository,
    private val closePallet: ClosePallet,
    private val palletPrinter: PalletPrinter,
    private val exceptions: ExceptionEngine,
    /** One tick per team refresh; tests pass a single tick so virtual time never loops. */
    private val teamTicks: Flow<Unit> = flow {
        while (true) {
            emit(Unit)
            delay(TEAM_REFRESH_MS)
        }
    },
    private val scannerLabel: () -> String = { "" },
    hostReachability: Flow<Boolean?> = kotlinx.coroutines.flow.flowOf(null),
    private val hostSetLookup: suspend (String) -> Boolean = { false },
    private val packing: PoolPacking? = null,
) : ViewModel() {
    @Inject
    constructor(
        handle: SavedStateHandle,
        db: HandheldDatabase,
        recorder: ScanRecorder,
        scans: ScanEvents,
        signaller: Signaller,
        sync: SyncDriver,
        session: SessionHolder,
        reachability: ReachabilityTracker,
        team: TeamRefresher,
        repository: ShiftRepository,
        boxes: BoxRepository,
        closer: CloseBox,
        boxPrinter: BoxPrinter,
        duplicates: DuplicateJobs,
        pallets: PalletRepository,
        closePallet: ClosePallet,
        palletPrinter: PalletPrinter,
        exceptions: ExceptionEngine,
        scannerLabel: app.markiro.handheld.core.scan.ScannerLabel,
        hostLink: app.markiro.handheld.core.host.HostLinkMonitor,
        hostApi: HostApi,
        packing: PoolPacking,
    ) : this(
        handle, db, recorder, scans, { signaller.play(it) }, sync, session, reachability, team, repository,
        boxes, closer, boxPrinter, duplicates, pallets, closePallet, palletPrinter, exceptions,
        scannerLabel = { scannerLabel() },
        hostReachability = hostLink.state.map { it.reachable },
        hostSetLookup = hostApi::aggregationCodeInSet,
        packing = packing,
    )

    val shiftId: String = checkNotNull(handle["shiftId"])
    val grantDenial = app.markiro.handheld.core.grants.GrantDenialUi()
    private val assemblyStore = SetAssemblyStore(db)
    private val assemblyFeedback = MutableStateFlow<SetScanStatus?>(null)
    private val assemblyCounts = db.setAssemblyDao().observeCounts(shiftId)
    val assembly = combine(assemblyStore.observeDraft(shiftId), assemblyCounts, assemblyFeedback, ::SetAssemblyUi)
        .stateIn(viewModelScope, SharingStarted.Eagerly, SetAssemblyUi())

    private val generation = db.recovery.token()
    private var boxSerialTopUp: BoxSerialTopUp? = null
    /** Initialized before `init`, whose coroutine may run immediately on the real UI dispatcher. */
    private val scanning = MutableStateFlow(true)
    private var boxTopUpEpoch = 0
    private val last = MutableStateFlow<LastScan?>(null)
    private val teamState = MutableStateFlow<TeamState?>(null)
    private val palletUi = MutableStateFlow<PalletUi?>(null)
    private val poolProgress = MutableStateFlow<PoolProgress?>(null)
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private val labelFeed = poolProgress.map { it != null }.distinctUntilChanged().flatMapLatest { enabled ->
        if (enabled && packing != null) packing.observeHistory(shiftId) else flowOf(emptyList())
    }
    private val boxRefusal = MutableStateFlow<CloseResult?>(null)

    /**
     * The open box, or the one the next scan will open, as the fill grid needs
     * it. Null outside an aggregation shift.
     *
     * Derived from the rows rather than recomputed at chosen moments: the
     * header read «Короб 1 · 21 / 20» after an undo on the exceptions screen
     * until the next scan, because the box was refreshed only on scan and on
     * entry. Whatever screen changes the rows -- undo, clear, disassemble, a
     * close -- this follows.
     *
     * Deliberately does not CREATE a row: opening the screen is not packing,
     * and a box row created per visit would give the shift a trail of empty
     * boxes and make the drawn number jump.
     */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private val boxUi: Flow<BoxUi?> = combine(db.shiftDao().observe(shiftId), db.boxDao().observeOpen(shiftId)) { shift, open ->
        Pair(shift?.takeIf { it.mode == "aggregation" }?.let { it.boxCapacity ?: 0 }, open)
    }.distinctUntilChanged().flatMapLatest { (capacity, open) ->
        when {
            capacity == null -> flowOf(null)
            open == null -> flow { emit(BoxUi(boxes.closedCount(shiftId) + 1, 0, capacity)) }
            else -> flow {
                val ordinal = boxes.ordinal(open)
                emitAll(boxes.observeItemCount(open.boxId).map { BoxUi(ordinal, it, capacity, open.boxId) })
            }
        }
    }
    private val boxConfirmState = MutableStateFlow<BoxUi?>(null)
    private val palletConfirmState = MutableStateFlow<PalletConfirm?>(null)

    private val closing = AtomicBoolean(false)
    private val closingPallet = AtomicBoolean(false)

    private val _closeStep = MutableStateFlow<BoxCloseStep>(BoxCloseStep.Idle)
    val closeStep: StateFlow<BoxCloseStep> = _closeStep

    private val _palletCloseStep = MutableStateFlow<PalletCloseStep>(PalletCloseStep.Idle)
    val palletCloseStep: StateFlow<PalletCloseStep> = _palletCloseStep

    private val scanActionMutex = Mutex()
    private val handlingWork = MutableStateFlow(false)
    private val _duplicateStep = MutableStateFlow<DuplicateStep>(DuplicateStep.Idle)
    val duplicateStep: StateFlow<DuplicateStep> = _duplicateStep
    private val duplicateUi = MutableStateFlow<DuplicateUi?>(null)

    /** Boxes and pallets share one debt: an operator settling labels should not care which one a row is. */
    val printerProfiles = db.printerDao().observeAll().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val printDestinations = combine(closeStep, palletCloseStep, duplicateStep) { box, pallet, duplicate ->
        Triple(box.closedBox()?.boxId, pallet.closedPallet()?.palletId, duplicate.jobId())
    }.distinctUntilChanged().flatMapLatest { (boxId, palletId, duplicateId) ->
        db.printerDao().observeActiveDestinations(boxId, palletId, duplicateId)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val duplicateJob = db.productLabelJobDao().observeOpen(shiftId).stateIn(viewModelScope, SharingStarted.Eagerly, null)

    private val unprintedLabels = combine(boxes.observeUnprintedCount(), pallets.observeUnprintedCount()) { b, p -> b + p }

    // Latch the crossing even if the same scan is still closing a box or pallet.
    private val _planPending = MutableStateFlow(false)
    private var belowPlanSeen = false

    private val printStepsIdle = combine(closeStep, palletCloseStep, duplicateStep) { box, pallet, duplicate ->
        box == BoxCloseStep.Idle && pallet == PalletCloseStep.Idle && duplicate == DuplicateStep.Idle
    }

    private val shiftLabelDebt = combine(
        db.boxDao().observeUnprintedCountForShift(shiftId),
        db.palletDao().observeUnprintedCountForShift(shiftId),
        db.productLabelJobDao().observeOpen(shiftId),
    ) { boxes, pallets, duplicate -> boxes > 0 || pallets > 0 || duplicate != null }

    val planPrompt = combine(_planPending, handlingWork, printStepsIdle, shiftLabelDebt, poolProgress) { reached, working, idle, owed, pool ->
        reached && !working && idle && !owed && pool?.pending != true
    }.stateIn(viewModelScope, SharingStarted.Eagerly, false)

    /** [lost]: this shift's own codes the host answered `conflict` or `rejected` (`CodeDao.lostForShift`), which `SharedShiftRules` must not count twice. */
    private data class Counters(val mine: Int, val errors: Int, val duplicates: Int, val lost: Int)

    /** The host's last figures of this shift (plan 2b): refreshed by the heartbeat while the shift is worked, kept for the strip's offline stamp. */
    private val participation: Flow<ShiftParticipation?> = ShiftParticipationStore(db).observe(shiftId)

    private val counters = combine(
        db.codeDao().observeCountForShift(shiftId),
        db.scanEventDao().observeCount(shiftId, Verdict.INVALID.wire),
        db.scanEventDao().observeCount(shiftId, Verdict.WRONG_GTIN.wire),
        db.scanEventDao().observeCount(shiftId, Verdict.DUPLICATE.wire),
        db.codeDao().observeLostForShift(shiftId),
    ) { mine, invalid, wrong, dup, lost -> Counters(mine, invalid + wrong, dup, lost) }

    private val validationUi = combine(
        db.validationDao().observeCount(shiftId, "pending"),
        db.validationDao().observeCount(shiftId, "conflict"),
        db.validationDao().observePublication(shiftId),
    ) { pending, conflicts, history -> ValidationUi(pending, conflicts, history?.fetchedAt) }

    val state: StateFlow<WorkUi> = combine(
        db.shiftDao().observe(shiftId),
        last,
        counters,
        db.scanEventDao().observeRecent(shiftId, 4),
        sync.state,
        reachability.lastSuccessAt,
        teamState,
        session.state,
        boxUi,
        unprintedLabels,
        duplicateUi,
        palletUi,
        palletConfirmState,
        validationUi,
        boxRefusal,
        db.deviceConfigDao().observe(),
        participation,
        hostReachability,
        assemblyCounts,
        poolProgress,
        labelFeed,
        boxConfirmState,
    ) { values ->
        val shift = values[0] as ShiftEntity?
        val unitCounters = values[2] as Counters
        val sets = values[18] as app.markiro.handheld.core.storage.SetAssemblyCounts
        val c = if (shift?.setItemsJson == null) unitCounters else Counters(sets.finished, 0, 0, 0)
        val teamNow = values[6] as TeamState?
        val lastOk = values[5] as Long?
        val operator = (values[7] as SessionState).operator
        val strip = SharedShiftRules.strip(values[16] as ShiftParticipation?, c.mine, shift?.plannedQty, c.lost)
        @Suppress("UNCHECKED_CAST")
        WorkUi(
            shift = shift,
            last = values[1] as LastScan?,
            total = strip?.total ?: maxOf(teamNow?.acceptedUnits ?: 0, c.mine),
            plan = shift?.plannedQty,
            thisTerminal = strip?.mine ?: c.mine,
            errors = c.errors,
            duplicates = c.duplicates,
            feed = values[3] as List<ScanEventEntity>,
            sync = values[4] as SyncState,
            reachable = if ((values[15] as app.markiro.handheld.core.storage.DeviceConfigEntity?)?.backend == "host")
                values[17] == true else lastOk != null && System.currentTimeMillis() - lastOk <= REACHABLE_WINDOW_MS,
            team = teamNow,
            operatorId = operator?.operatorId,
            box = values[8] as BoxUi?,
            unprintedLabels = values[9] as Int,
            duplicate = values[10] as DuplicateUi?,
            pallet = values[11] as PalletUi?,
            palletConfirm = values[12] as PalletConfirm?,
            validation = if (shift?.validationPrintMode == "duplicate_dm") values[13] as ValidationUi else null,
            scannerLabel = scannerLabel(),
            boxRefusal = values[14] as CloseResult?,
            hostMode = (values[15] as app.markiro.handheld.core.storage.DeviceConfigEntity?)?.backend == "host",
            strip = strip,
            pool = values[19] as PoolProgress?,
            labelFeed = values[20] as List<LabelScan>,
            boxConfirm = values[21] as BoxUi?,
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, WorkUi(null, null, 0, null, 0, 0, 0, emptyList(), SyncState(), false, null))

    init {
        val initialTopUpEpoch = boxTopUpEpoch
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) { startBoxSerialTopUp(initialTopUpEpoch) } }
        // The pallet strip (06d) is shown from entry rather than only after the
        // first box closes into one, for the same reason the box grid is
        // (`boxUi`): an operator should not meet the validation layout first.
        // Same reasoning for the pallet strip beneath it (06d): a shift with
        // pallets enabled shows «0 / N коробов» from entry rather than only
        // after the first box closes into one.
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            val epochs = if (packing == null) flowOf(null) else db.metaDao().observe(PreprintedLabels.RESTORE_EPOCH)
            epochs.distinctUntilChanged().collect {
                scanActionMutex.withLock {
                    val shift = db.shiftDao().get(shiftId)
                    if (shift?.ssccPool != null) {
                        boxConfirmState.value = null
                        palletConfirmState.value = null
                        poolProgress.value = packing?.progress(shift)
                    }
                    showCurrentPallet()
                }
            }
        } }
        // A send the app died inside is unknown, never resumed. Emitting the
        // event is an obligation: the domain accepts only `sent` or
        // `delivery_unknown` out of `sending`, so a job left there across a
        // restart would be frozen -- no reprint, no verification, nothing.
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            duplicates.demoteInterrupted()
            refreshDuplicate()
            restoreDuplicateStep()
        } }
        // Each scan is handled inside its own guard. A failure on one -- a print
        // that throws, a template that will not render -- must not take the
        // collector down with it: the app would keep looking alive while silently
        // recording nothing, which is the worst thing a scanner can do.
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            scans.events.collect { event ->
                // The scanner is one app-wide flow and this view model outlives
                // its screen: a back-stack entry keeps it alive while another
                // route is on top. Without this gate the SSCC scanned to
                // disassemble a box was ALSO recorded here as «НЕВЕРНЫЙ КОД»,
                // with an error beep and a bumped error counter.
                if (!scanning.value) return@collect
                if (boxConfirmState.value != null) {
                    signals.play(SignalKind.ERROR)
                    return@collect
                }
                try {
                    onScan(event.raw)
                } catch (_: app.markiro.handheld.core.grants.GrantDenied) {
                    grantDenial.show()
                    signals.play(SignalKind.ERROR)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.e("markiro.work", "scan handling failed", e)
                }
            }
        } }
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            teamTicks.collect { teamState.value = team.refresh(shiftId) ?: teamState.value }
        } }
        // Under the same generation guard as every other launch here. This one
        // writes nothing and holds no credential, so the guard buys no safety --
        // but an unguarded launch among four guarded ones reads as an oversight,
        // and after a recovery the prompt is meaningless anyway.
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            state.collect { ui ->
                val plan = ui.plan ?: return@collect
                if (plan <= 0) return@collect
                if (ui.total < plan) {
                    belowPlanSeen = true
                } else if (belowPlanSeen) {
                    belowPlanSeen = false
                    _planPending.value = true
                }
            }
        } }
    }

    fun removeSetItem(index: Int, raw: String) {
        viewModelScope.launch(grantDenial.handler) {
            db.recovery.work(generation) {
                scanActionMutex.withLock {
                    if (!session.state.value.locked && session.state.value.operator != null) {
                        assemblyStore.undo(shiftId, index, raw)
                        assemblyFeedback.value = null
                    }
                }
            }
        }
    }

    fun dismissPlanPrompt() {
        _planPending.value = false
    }

    private suspend fun onScan(raw: String) = printAwareWork { handleScan(raw) }

    private suspend fun printAwareWork(action: suspend () -> Unit) = scanActionMutex.withLock {
        handlingWork.value = true
        try {
            action()
        } finally {
            handlingWork.value = false
        }
    }

    private suspend fun handleScan(raw: String) {
        val shift = db.shiftDao().get(shiftId) ?: return
        if (shift.productGtin14 == null || shift.status == "closed") return
        if (refuseScanWhileLabelIsOpen()) return
        if (shift.ssccPool != null) {
            poolAction(shift, raw = raw)
            return
        }
        if (shift.setItemsJson != null) {
            val operator = session.state.value
            val operatorId = operator.operator?.operatorId ?: return
            if (operator.locked) return
            val result = assemblyStore.scan(shiftId, raw, operatorId) ?: return
            assemblyFeedback.value = result.status
            val signal = when (result.status) {
                SetScanStatus.ITEM_ADDED -> SignalKind.OK
                SetScanStatus.CLOSED -> SignalKind.BOX_DONE
                else -> SignalKind.ERROR
            }
            signals.play(signal)
            if (result.status == SetScanStatus.CLOSED) sync.nudge()
            return
        }
        // In a duplicate shift the open job decides what this scan IS, before
        // anything else looks at it. Getting this wrong means an operator scans
        // a sticker and the app counts it as a new unit.
        if (shift.validationPrintMode == "duplicate_dm" && routeDuplicateScan(raw)) return
        val aggregating = shift.mode == "aggregation"
        val operatorId = session.state.value.operator?.operatorId
        if (aggregating) {
            val lookup = hostSetLookup.takeIf { state.value.reachable }
            val refusal = recorder.rejectAggregationSetMember(shift, raw, operatorId, lookup)
            if (refusal != null) {
                last.value = refusal.toLastScan(raw)
                sync.nudge()
                signals.play(SignalKind.ERROR)
                return
            }
        }
        // A scan arriving while the close screen is up belongs to the NEXT box, and
        // `currentBox` gives it exactly that: the closed row is no longer open. It
        // is deliberately not dropped -- an operator whose unit vanished with no
        // sound and no count has no way to know it needs scanning again.
        val capacity = shift.boxCapacity ?: 0
        var box = if (aggregating) boxes.currentBox(shiftId) else null
        // A box already at capacity is one whose close was refused -- no
        // issuer, a dry pool -- with the unit that filled it still inside. Found
        // on the emulator: the next unit was written in regardless, and the box
        // went to 21 / 20, 22 / 20, without limit. The close is tried again
        // first, because the reason may be gone (a block arrived with the
        // network): then this unit is the first of the NEXT box. Still refused,
        // the unit is refused with it: nothing is recorded, the box stays at
        // capacity, and the reason stays on screen (`boxRefusal`) rather than
        // taking the screen over again for every scan the operator already
        // knows will not fit.
        if (box != null && capacity > 0 && boxes.itemCount(box.boxId) >= capacity) {
            if (!closeAndPrint(shift, showRefusal = false)) {
                last.value = LastScan(Verdict.OK, BLOCKED_TAIL, null, Iso.format(System.currentTimeMillis()), blockedBy = ScanBlock.BOX_FULL)
                signals.play(SignalKind.ERROR)
                return
            }
            if (refuseScanWhileLabelIsOpen()) return
            box = boxes.currentBox(shiftId)
        }
        val outcome = recorder.record(shift, raw, operatorId, box?.boxId)
        last.value = outcome.toLastScan(raw)
        sync.nudge()

        if (box != null && outcome.verdict == Verdict.OK && capacity > 0 && boxes.itemCount(box.boxId) >= capacity) {
            // The box's own signal is decided inside `closeAndPrint`, once the close
            // result is known -- see the comment there for why it cannot be played
            // here, before that result exists.
            closeAndPrint(shift, signalBoxDone = true)
            return
        }
        signals.play(if (outcome.blockedBySet) SignalKind.ERROR else Signaller.forVerdict(outcome.verdict))
        // Only an ACCEPTED unit gets a label. A duplicate of a code this device
        // already holds would put a second sticker on one physical item.
        if (shift.validationPrintMode == "duplicate_dm" && outcome.verdict == Verdict.OK) {
            printDuplicate(shift, raw, outcome.scannedAt)
        }
    }

    private suspend fun poolAction(
        shift: ShiftEntity,
        raw: String? = null,
        pallet: Boolean = false,
        confirmed: BoxUi? = null,
    ) {
        val operator = session.state.value
        val id = operator.operator?.operatorId ?: return
        if (operator.locked || packing == null) return
        val progress = try {
            if (raw != null && (palletConfirmState.value != null || boxConfirmState.value != null)) return signals.play(SignalKind.ERROR)
            val current = poolProgress.value
            if (current != null && raw != null && current.next != 'M') {
                poolProgress.value = current.copy(checking = true, error = null)
            }
            if (raw != null) packing.scan(shift, raw, id, hostSetLookup.takeIf { state.value.reachable })
            else packing.early(shift, id, pallet, confirmed?.boxId, confirmed?.filled)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            packing.progress(shift).copy(error = PoolError.UNAVAILABLE)
        }
        poolProgress.value = progress
        if (progress.error == null) {
            last.value = progress.mark?.toLastScan(raw.orEmpty())
            showCurrentPallet()
            if (progress.mark != null || progress.boxClosed || progress.palletClosed) sync.nudge()
        }
        signals.play(when {
            progress.error != null || progress.mark?.blockedBySet == true -> SignalKind.ERROR
            progress.boxClosed || progress.palletClosed -> SignalKind.BOX_DONE
            progress.mark != null -> Signaller.forVerdict(progress.mark.verdict)
            else -> SignalKind.OK
        })
    }

    fun refreshPool() {
        viewModelScope.launch(grantDenial.handler) {
            db.recovery.work(generation) {
                val shift = db.shiftDao().get(shiftId) ?: return@work
                if (shift.ssccPool == null || packing == null) return@work
                val ok = packing.refresh(shiftId)
                scanActionMutex.withLock {
                    poolProgress.value = packing.progress(shift).copy(refreshFailed = !ok)
                }
            }
        }
    }

    private fun refuseScanWhileLabelIsOpen(): Boolean {
        if (!awaitingPrintConfirmation()) return false
        last.value = LastScan(Verdict.OK, BLOCKED_TAIL, null, Iso.format(System.currentTimeMillis()), blockedBy = ScanBlock.PACK_LABEL)
        signals.play(SignalKind.ERROR)
        return true
    }

    private fun awaitingPrintConfirmation(): Boolean =
        _palletCloseStep.value.closedPallet() != null || (_closeStep.value as? BoxCloseStep.Printed)?.awaitingConfirmation == true

    /**
     * The open pallet, or the one the next box will join (06d).
     *
     * Deliberately does not CREATE a row, for the same reason `showCurrentBox`
     * does not: a pallet opened just by viewing the screen would leave a trail
     * of empty ones. Also runs after a pallet closes -- automatically at
     * capacity or through «Закрыть паллету досрочно» -- so the strip resets to
     * an empty pallet against the SAME capacity rather than holding the closed
     * one's count.
     */
    private suspend fun showCurrentPallet() {
        val shift = db.shiftDao().get(shiftId) ?: return
        val capacity = shift.palletBoxCapacity ?: return
        val open = db.palletDao().open(shiftId)
        palletUi.value = PalletUi(open?.let { pallets.boxCount(it.palletId) } ?: 0, capacity)
    }

    fun requestEarlyBoxClose() {
        val box = state.value.box ?: return
        val pool = poolProgress.value ?: return
        if (box.boxId != null && box.filled > 0 && box.filled == pool.items && !pool.checking &&
            pool.retrySscc == null && pool.rescan == null && !pool.draft.finishBox) boxConfirmState.value = box
    }

    fun cancelEarlyBoxClose() {
        boxConfirmState.value = null
    }

    fun confirmEarlyBoxClose() {
        val confirmed = boxConfirmState.value ?: return
        submitEarlyBoxClose(confirmed)
    }

    fun closeEarly() = submitEarlyBoxClose(null)

    /** Confirm exactly the box and quantity shown. A scan already in flight may have changed both. */
    private fun submitEarlyBoxClose(confirmed: BoxUi?) {
        // A second tap while the first close is still running would queue a close
        // of the box that first one just opened. `CloseBox` serialises them
        // anyway; this stops the pointless second attempt from being started.
        if (!closing.compareAndSet(false, true)) return
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            try {
                printAwareWork {
                    if (awaitingPrintConfirmation()) return@printAwareWork
                    val shift = db.shiftDao().get(shiftId) ?: return@printAwareWork
                    if (shift.ssccPool != null) {
                        if (confirmed != null && confirmed == boxConfirmState.value) poolAction(shift, confirmed = confirmed)
                    } else if (confirmed == null) closeAndPrint(shift)
                }
            } finally {
                if (confirmed != null) boxConfirmState.compareAndSet(confirmed, null)
                closing.set(false)
            }
        } }
    }

    /**
     * @param signalBoxDone Whether a box completing here, on its own, is worth its
     * own signal. True from the scan that filled it (`onScan`); false from a
     * manual «Закрыть короб досрочно» (`closeEarly`), which -- pre-existing,
     * unrelated to this fix -- plays no signal of its own either way.
     * @param showRefusal Whether a refusal takes the full screen. False for the
     * retry a scan makes against a box already known to be stuck, whose reason
     * is already on the work screen.
     * @return Whether a box closed.
     */
    private suspend fun closeAndPrint(shift: ShiftEntity, signalBoxDone: Boolean = false, showRefusal: Boolean = true): Boolean {
        val result = closer.close(shiftId, shift.ssccIssuerPrefix, session.state.value.operator?.operatorId)
        // `Empty` is not a stuck box: nothing was refused that a next scan
        // could not change, so it neither sets nor clears the standing reason.
        if (result != CloseResult.Empty) boxRefusal.value = result.takeUnless { it is CloseResult.Closed }
        when (result) {
            is CloseResult.Closed -> {
                // The close is already durable. Checking for the next range must
                // neither wait for the network nor hold up this label's print.
                boxSerialTopUp?.nudge()
                val closed = ClosedBoxUi(
                    boxId = result.box.boxId,
                    ordinal = boxes.ordinal(result.box),
                    sscc = result.sscc,
                    itemCount = result.itemCount,
                )
                // Exactly one completion signal per scan. When this same close also
                // brings the shift's pallet to capacity (`result.pallet` below), the
                // pallet's own completion supersedes the box's rather than following
                // it -- both play the identical `BOX_DONE` pattern, so playing it
                // twice for one scan is not a second signal an operator can read, it
                // is one signal stuttering. That is why this waits for `result`
                // instead of playing from `onScan` before the close even happens: only
                // here is it known whether a pallet closed too.
                val palletAlsoClosed = result.pallet is ClosePalletResult.Closed
                if (signalBoxDone && !palletAlsoClosed) signals.play(SignalKind.BOX_DONE)
                _closeStep.value = BoxCloseStep.Printing(closed)
                // The box's own membership join already happened inside `closer.close`
                // (06d); this only refreshes the strip's numbers to match.
                showCurrentPallet()
                val boxPrint = attempt(closed, confirmDelivery = !palletAlsoClosed && boxLabelNeedsConfirmation())
                if (boxPrint !is BoxCloseStep.Printed || !palletAlsoClosed) _closeStep.value = boxPrint
                // The closure is queued the moment the box closes, whatever the
                // printer did: the label is a separate debt.
                sync.nudge()
                // Closing the last box still closes the pallet durably. The
                // operator starts its label after the box label has come out.
                when (val palletResult = result.pallet) {
                    is ClosePalletResult.Closed -> {
                        handleClosedPallet(palletResult, afterBox = true)
                        if (boxPrint is BoxCloseStep.Printed) _closeStep.value = BoxCloseStep.Idle
                    }
                    null -> Unit
                    else -> _palletCloseStep.value = PalletCloseStep.Refused(palletResult)
                }
                return true
            }
            else -> {
                if (showRefusal) _closeStep.value = BoxCloseStep.Refused(result)
                return false
            }
        }
    }

    private suspend fun boxLabelNeedsConfirmation(): Boolean {
        if (_planPending.value) return true
        val plan = state.value.plan?.takeIf { it > 0 && belowPlanSeen } ?: return false
        // The scan transaction may have reached the plan before the observed count updates.
        val mine = db.codeDao().countForShift(shiftId)
        val figures = ShiftParticipationStore(db).get(shiftId)
        val total = SharedShiftRules.strip(figures, mine, plan, db.codeDao().lostForShift(shiftId))?.total
            ?: maxOf(state.value.team?.acceptedUnits ?: 0, mine)
        return total >= plan
    }

    private suspend fun attempt(
        closed: ClosedBoxUi,
        replacementPrinterId: String? = null,
        explicitRetry: Boolean = false,
        confirmDelivery: Boolean = false,
    ): BoxCloseStep = when (val printed = boxPrinter.print(
        closed.boxId, replacementPrinterId, allowUnknown = explicitRetry, confirmDelivery = confirmDelivery,
    )) {
        PrintOutcome.Printed -> BoxCloseStep.Printed(closed, awaitingConfirmation = confirmDelivery)
        is PrintOutcome.Failed -> BoxCloseStep.Failed(closed, printed.reason)
        is PrintOutcome.Unknown -> BoxCloseStep.Unknown(closed, printed.cause)
    }

    /** «Закрыть паллету досрочно», with the operator having seen the box count inside first. */
    fun requestEarlyPalletClose() {
        val pallet = palletUi.value ?: return
        palletConfirmState.value = PalletConfirm(pallet.boxCount, pallet.capacity)
    }

    /** Backs out of the confirmation without closing anything. */
    fun cancelEarlyPalletClose() {
        palletConfirmState.value = null
    }

    fun confirmEarlyPalletClose() {
        palletConfirmState.value = null
        // Same guard as `closeEarly`: a second tap while the first close is
        // still running would queue a close of the pallet the first one just
        // opened. `ClosePallet` serialises them anyway; this stops the
        // pointless second attempt from being started.
        if (!closingPallet.compareAndSet(false, true)) return
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            try {
                printAwareWork {
                    if (awaitingPrintConfirmation()) return@printAwareWork
                    val shift = db.shiftDao().get(shiftId) ?: return@printAwareWork
                    if (shift.ssccPool != null) {
                        poolAction(shift, pallet = true)
                        return@printAwareWork
                    }
                    when (
                        val result = closePallet.close(
                            shiftId,
                            shift.ssccIssuerPrefix,
                            session.state.value.operator?.operatorId,
                        )
                    ) {
                        is ClosePalletResult.Closed -> handleClosedPallet(result, afterBox = false)
                        else -> _palletCloseStep.value = PalletCloseStep.Refused(result)
                    }
                }
            } finally {
                closingPallet.set(false)
            }
        } }
    }

    private suspend fun handleClosedPallet(result: ClosePalletResult.Closed, afterBox: Boolean) {
        signals.play(SignalKind.BOX_DONE)
        val closed = ClosedPalletUi(palletId = result.pallet.palletId, sscc = result.sscc, boxCount = result.boxCount)
        if (afterBox) {
            _palletCloseStep.value = PalletCloseStep.ReadyToPrint(closed)
        } else {
            _palletCloseStep.value = PalletCloseStep.Printing(closed)
            _palletCloseStep.value = attemptPalletPrint(closed)
        }
        showCurrentPallet()
        sync.nudge()
    }

    private suspend fun attemptPalletPrint(closed: ClosedPalletUi, replacementPrinterId: String? = null, explicitRetry: Boolean = false): PalletCloseStep =
        when (val printed = palletPrinter.print(closed.palletId, replacementPrinterId, allowUnknown = explicitRetry, confirmDelivery = true)) {
            PrintOutcome.Printed -> PalletCloseStep.Printed(closed)
            is PrintOutcome.Failed -> PalletCloseStep.Failed(closed, printed.reason)
            is PrintOutcome.Unknown -> PalletCloseStep.Unknown(closed, printed.cause)
        }

    /** Starts a pending label or retries a label the operator has checked. */
    fun retryPalletPrint(replacementPrinterId: String? = null) {
        val step = _palletCloseStep.value
        if (step is PalletCloseStep.Printing) return
        val closed = step.closedPallet() ?: return
        launchPrintAction {
            if (_palletCloseStep.value !== step) return@launchPrintAction
            if (_closeStep.value != BoxCloseStep.Idle) return@launchPrintAction
            _palletCloseStep.value = PalletCloseStep.Printing(closed)
            val row = db.palletDao().get(closed.palletId)
            if (row?.printState == app.markiro.handheld.core.storage.PalletPrint.UNKNOWN) {
                exceptions.reprintPallet(row.shiftId, row.palletId, ReprintReason.PRINT_OUTCOME_UNKNOWN,
                    session.state.value.operator?.operatorId, db.deviceConfigDao().get()?.deviceId)
            }
            _palletCloseStep.value = attemptPalletPrint(closed, replacementPrinterId, explicitRetry = step !is PalletCloseStep.ReadyToPrint)
        }
    }

    /** The operator has the physical label. Nothing is sent. */
    fun confirmPalletPrinted() {
        val step = _palletCloseStep.value
        if (step !is PalletCloseStep.Printed && step !is PalletCloseStep.Unknown) return
        val closed = step.closedPallet() ?: return
        launchPrintAction {
            if (_palletCloseStep.value !== step) return@launchPrintAction
            palletPrinter.resolveUnknownAsPrinted(closed.palletId)
            _palletCloseStep.value = PalletCloseStep.Idle
        }
    }

    /** The outstanding label stays in the device's queue. */
    fun deferPalletLabel() {
        val step = _palletCloseStep.value
        if (step is PalletCloseStep.Printing) return
        val closed = step.closedPallet() ?: return
        launchPrintAction {
            if (_palletCloseStep.value !== step) return@launchPrintAction
            palletPrinter.defer(closed.palletId)
            _palletCloseStep.value = PalletCloseStep.Idle
        }
    }

    private fun launchPrintAction(action: suspend () -> Unit) {
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) { printAwareWork(action) } }
    }

    fun dismissPalletClose() {
        val step = _palletCloseStep.value
        if (step is PalletCloseStep.Refused) _palletCloseStep.compareAndSet(step, PalletCloseStep.Idle)
    }

    /**
     * Whether the work screen currently owns scans.
     *
     * Defaults to true so a view model built outside navigation -- every test --
     * behaves as it always did; `AppNavigation` clears it while another route
     * is on top.
     */
    fun setScanning(active: Boolean) {
        scanning.value = active
        val epoch = ++boxTopUpEpoch
        if (active) {
            viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) { startBoxSerialTopUp(epoch) } }
        } else {
            boxSerialTopUp?.stop()
            boxSerialTopUp = null
        }
    }

    private suspend fun startBoxSerialTopUp(epoch: Int) {
        if (!scanning.value || boxTopUpEpoch != epoch || boxSerialTopUp != null) return
        val shift = db.shiftDao().get(shiftId) ?: return
        // A pause or new entry may have happened while Room was reading.
        if (!scanning.value || boxTopUpEpoch != epoch || boxSerialTopUp != null) return
        val prefix = shift.ssccIssuerPrefix ?: return
        if (shift.mode != "aggregation" || shift.status != "active" || shift.ssccPool != null) return
        val controller = repository?.boxSerialTopUp(shiftId, prefix, generation, viewModelScope) ?: return
        boxSerialTopUp = controller
        controller.nudge()
    }

    override fun onCleared() {
        boxSerialTopUp?.stop()
        super.onCleared()
    }

    /** An explicit second send, chosen by a person who has looked at the printer. */
    fun retryPrint(replacementPrinterId: String? = null) {
        val step = _closeStep.value
        if (step is BoxCloseStep.Printing) return
        val closed = step.closedBox() ?: return
        launchPrintAction {
            if (_closeStep.value !== step) return@launchPrintAction
            _closeStep.value = BoxCloseStep.Printing(closed)
            auditIfOutcomeUnknown(closed.boxId)
            _closeStep.value = attempt(
                closed, replacementPrinterId, explicitRetry = true,
                confirmDelivery = _palletCloseStep.value !is PalletCloseStep.ReadyToPrint && boxLabelNeedsConfirmation(),
            )
        }
    }

    /**
     * Printing again a box whose last attempt ended `unknown` is an explicit
     * same-SSCC reprint (design brief 10 §8) and is recorded as one, with a
     * fixed reason rather than a prompt: the operator is at the printer working
     * out whether paper moved, not filling in a ledger.
     *
     * A `failed` attempt never put paper through, so retrying it is an ordinary
     * retry and writes nothing.
     */
    private suspend fun auditIfOutcomeUnknown(boxId: String) {
        val box = boxes.get(boxId) ?: return
        if (box.printState != BoxPrint.UNKNOWN) return
        exceptions.reprint(
            shiftId = box.shiftId,
            boxId = boxId,
            reason = ReprintReason.PRINT_OUTCOME_UNKNOWN,
            operatorId = session.state.value.operator?.operatorId,
            terminalId = db.deviceConfigDao().get()?.deviceId,
        )
    }

    /** The operator has the physical label. Nothing is sent. */
    fun confirmPrinted() {
        val step = _closeStep.value
        if (step !is BoxCloseStep.Printed && step !is BoxCloseStep.Unknown) return
        val closed = step.closedBox() ?: return
        launchPrintAction {
            if (_closeStep.value !== step) return@launchPrintAction
            boxPrinter.resolveUnknownAsPrinted(closed.boxId)
            _closeStep.value = BoxCloseStep.Idle
        }
    }

    /** Set aside for later, so a dead printer does not stop the line. */
    fun deferLabel() {
        val step = _closeStep.value
        if (step is BoxCloseStep.Printing) return
        val closed = step.closedBox() ?: return
        launchPrintAction {
            if (_closeStep.value !== step) return@launchPrintAction
            boxPrinter.defer(closed.boxId)
            _closeStep.value = BoxCloseStep.Idle
        }
    }

    fun dismissClose(step: BoxCloseStep = _closeStep.value) {
        if (step is BoxCloseStep.Refused || (step is BoxCloseStep.Printed && !step.awaitingConfirmation)) {
            if (_closeStep.value === step) _closeStep.value = BoxCloseStep.Idle
        }
    }

    private fun ScanOutcome.toLastScan(raw: String) = LastScan(
        verdict = verdict,
        tail = feedTail(raw),
        firstSeenAt = firstSeenAt,
        at = scannedAt,
        blockedBy = ScanBlock.SET_MEMBERSHIP.takeIf { blockedBySet },
        refusal = refusal,
    )

    /**
     * Reads a scan against the open job, and reports whether it was consumed.
     *
     * | Open job                        | The scan is             |
     * | ------------------------------- | ----------------------- |
     * | none, or the last one completed | a new unit (false)      |
     * | prepared or sending             | refused -- «идёт печать» |
     * | awaiting_verification           | the verification        |
     * | delivery_unknown                | the verification        |
     * | failed_before_send              | refused -- reprint or fix |
     *
     * A refusal is a verdict with its own words and the error signal, never a
     * silently dropped scan: an operator whose unit vanished with no sound and
     * no count has no way to know it needs scanning again.
     */
    private suspend fun routeDuplicateScan(raw: String): Boolean {
        val job = duplicates.openJob(shiftId) ?: return false
        return when (job.status) {
            JobStatus.PREPARED, JobStatus.SENDING -> {
                refuse()
                if (job.status == JobStatus.PREPARED) restoreDuplicateStep()
                true
            }
            JobStatus.AWAITING_VERIFICATION -> {
                verifyScan(job.jobId, raw)
                true
            }
            JobStatus.ATTENTION -> {
                // Only an unknown delivery is answerable by looking at the
                // printer. Nothing was printed in the other case, so there is
                // nothing to scan.
                if (job.attemptState == app.markiro.handheld.core.duplicate.AttemptState.DELIVERY_UNKNOWN) {
                    verifyScan(job.jobId, raw)
                } else {
                    // Nothing was printed, so there is nothing to scan. Put the
                    // job's own screen back rather than refusing into a void.
                    refuse()
                    restoreDuplicateStep()
                }
                true
            }
            else -> false
        }
    }

    /** A scan that was not judged at all: its own words, and the error signal. */
    private fun refuse() {
        last.value = LastScan(Verdict.OK, BLOCKED_TAIL, null, Iso.format(System.currentTimeMillis()), blockedBy = ScanBlock.DUPLICATE_JOB)
        signals.play(SignalKind.ERROR)
    }

    /**
     * Puts an outstanding job's screen back after a restart.
     *
     * `_duplicateStep` lives in memory, so a job whose attempt failed or went
     * unknown is invisible once the process dies -- and the next unit is then
     * refused with nothing on screen explaining why. The row survives; the
     * screen has to be rebuilt from it.
     */
    private suspend fun restoreDuplicateStep() {
        val job = duplicates.openJob(shiftId) ?: return
        val reason = duplicates.attentionReason(job.jobId) ?: DuplicateReason.TRANSPORT_FAILED
        _duplicateStep.value = when {
            job.attemptState == app.markiro.handheld.core.duplicate.AttemptState.DELIVERY_UNKNOWN ->
                DuplicateStep.Unknown(job.jobId, reason)
            job.attemptState == app.markiro.handheld.core.duplicate.AttemptState.FAILED_BEFORE_SEND ->
                DuplicateStep.Failed(job.jobId, reason)
            // A printer that refused BEFORE the send leaves the attempt
            // `prepared` -- «нет бумаги» is no event at all. The job row is the
            // only record that it needs a person.
            job.lastFailure != null -> DuplicateStep.Failed(job.jobId, job.lastFailure)
            job.attemptState == app.markiro.handheld.core.duplicate.AttemptState.PREPARED -> DuplicateStep.ReadyToResume(job.jobId)
            else -> _duplicateStep.value
        }
    }

    private suspend fun verifyScan(jobId: String, raw: String) {
        when (duplicates.verify(jobId, raw)) {
            DuplicateMatch.MATCH -> {
                val confirmed = DuplicateStep.Verified(jobId)
                _duplicateStep.value = confirmed
                signals.play(SignalKind.OK)
                viewModelScope.launch(grantDenial.handler) {
                    delay(650)
                    if (_duplicateStep.value == confirmed) _duplicateStep.value = DuplicateStep.Idle
                }
            }
            // A rejected verification means to the operator what an error means:
            // that scan did not count, do it again. No new signal for it.
            DuplicateMatch.MISMATCH -> {
                _duplicateStep.value = DuplicateStep.Rejected(jobId, mismatch = true)
                signals.play(SignalKind.ERROR)
            }
            DuplicateMatch.INVALID -> {
                _duplicateStep.value = DuplicateStep.Rejected(jobId, mismatch = false)
                signals.play(SignalKind.ERROR)
            }
        }
        refreshDuplicate()
        sync.nudge()
    }

    /** Prepares and sends this unit's duplicate; the screen only opens if it goes wrong. */
    private suspend fun printDuplicate(shift: ShiftEntity, raw: String, scannedAt: String) {
        duplicateUi.value = DuplicateUi(printing = true, awaitingVerification = false)
        val operator = session.state.value.operator
        val hash = app.markiro.handheld.core.km.KmCodec.hash(app.markiro.handheld.core.km.KmCodec.canonicalize(raw))
        when (val prepared = duplicates.accept(shift, raw, hash, operator?.operatorId.orEmpty(), operator?.name, scannedAt)) {
            is DuplicateOutcome.Refused -> {
                // No job exists, so there is nothing to retry or reprint. The
                // unit itself is already accepted and queued -- only its label
                // is missing.
                _duplicateStep.value = DuplicateStep.Failed(null, prepared.reason)
                refreshDuplicate()
                return
            }
            is DuplicateOutcome.Prepared -> {
                _duplicateStep.value = DuplicateStep.Sending(prepared.jobId)
                when (val sent = duplicates.send(prepared.jobId)) {
                    DuplicateSend.Sent -> _duplicateStep.value = DuplicateStep.Idle
                    is DuplicateSend.Failed -> _duplicateStep.value = DuplicateStep.Failed(prepared.jobId, sent.reason)
                    is DuplicateSend.Unknown -> _duplicateStep.value = DuplicateStep.Unknown(prepared.jobId, sent.cause)
                }
            }
        }
        refreshDuplicate()
        sync.nudge()
    }

    private suspend fun refreshDuplicate() {
        val job = duplicates.openJob(shiftId)
        if (job?.status == JobStatus.AWAITING_VERIFICATION &&
            (_duplicateStep.value == DuplicateStep.Idle || _duplicateStep.value is DuplicateStep.Awaiting || _duplicateStep.value.jobId() != job.jobId)) {
            _duplicateStep.value = DuplicateStep.Awaiting(job.jobId, feedTail(job.canonicalRaw))
        }
        duplicateUi.value = DuplicateUi(
            printing = job?.status == JobStatus.PREPARED || job?.status == JobStatus.SENDING,
            awaitingVerification = job?.status == JobStatus.AWAITING_VERIFICATION ||
                job?.attemptState == app.markiro.handheld.core.duplicate.AttemptState.DELIVERY_UNKNOWN,
        )
    }

    /** An explicit second send, chosen by a person who has looked at the printer. */
    fun retryDuplicate() {
        val jobId = _duplicateStep.value.jobId() ?: return
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            _duplicateStep.value = DuplicateStep.Sending(jobId)
            when (val sent = duplicates.send(jobId, resumeLegacy = true)) {
                DuplicateSend.Sent -> _duplicateStep.value = DuplicateStep.Idle
                is DuplicateSend.Failed -> _duplicateStep.value = DuplicateStep.Failed(jobId, sent.reason)
                is DuplicateSend.Unknown -> _duplicateStep.value = DuplicateStep.Unknown(jobId, sent.cause)
            }
            refreshDuplicate()
            sync.nudge()
        } }
    }

    fun reprintDuplicate(reason: String, replacementPrinterId: String? = null) {
        val jobId = _duplicateStep.value.jobId() ?: return
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            when (val outcome = duplicates.reprint(jobId, reason, replacementPrinterId)) {
                is DuplicateOutcome.Refused -> _duplicateStep.value = DuplicateStep.Failed(jobId, outcome.reason)
                is DuplicateOutcome.Prepared -> {
                    _duplicateStep.value = DuplicateStep.Sending(jobId)
                    when (val sent = duplicates.send(jobId)) {
                        DuplicateSend.Sent -> _duplicateStep.value = DuplicateStep.Idle
                        is DuplicateSend.Failed -> _duplicateStep.value = DuplicateStep.Failed(jobId, sent.reason)
                        is DuplicateSend.Unknown -> _duplicateStep.value = DuplicateStep.Unknown(jobId, sent.cause)
                    }
                }
            }
            refreshDuplicate()
            sync.nudge()
        } }
    }

    /** Closes the screen without settling anything; the job stays outstanding. */
    fun dismissDuplicate() {
        _duplicateStep.value = DuplicateStep.Idle
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) { refreshDuplicate() } }
    }

    fun skipDuplicateVerification() {
        val step = _duplicateStep.value as? DuplicateStep.Awaiting ?: return
        val actor = session.state.value.operator?.operatorId ?: return
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) {
            scanActionMutex.withLock {
                if (db.shiftDao().get(shiftId)?.status == "closed") return@withLock
                if (duplicates.skipVerification(step.jobId, actor)) {
                    if (_duplicateStep.value.jobId() == step.jobId) _duplicateStep.value = DuplicateStep.Idle
                    refreshDuplicate()
                    sync.nudge()
                }
            }
        } }
    }

    fun leave() {
        viewModelScope.launch(grantDenial.handler) { db.recovery.work(generation) { repository?.leave(shiftId) } }
    }
}
