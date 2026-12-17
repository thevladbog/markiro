package app.markiro.handheld.core.host

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.markiro.handheld.core.box.BoxRepository
import app.markiro.handheld.core.box.ClosePallet
import app.markiro.handheld.core.box.SsccPool
import app.markiro.handheld.core.pallets.SsccBlockApplier
import app.markiro.handheld.core.pallets.WarehousePallets
import app.markiro.handheld.core.storage.BoxRegistryEntity
import app.markiro.handheld.core.storage.MetaStore
import app.markiro.handheld.core.storage.PalletProductEntity
import app.markiro.handheld.core.box.PalletLock
import app.markiro.handheld.core.box.PalletRepository
import app.markiro.handheld.core.box.Sscc
import app.markiro.handheld.core.host.HostFactsFixtures.OPERATOR
import app.markiro.handheld.core.host.HostFactsFixtures.SHIFT
import app.markiro.handheld.core.network.host.*
import app.markiro.handheld.core.scan.ScanRecorder
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.initializeRecoveryForTest
import app.markiro.handheld.feature.shift.PendingPoolDraft
import app.markiro.handheld.feature.shift.ShiftCloser
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PreprintedTest {
    private lateinit var db: HandheldDatabase
    private lateinit var lock: PalletLock
    private val name = "preprinted-" + java.util.UUID.randomUUID() + ".db"
    private val context get() = ApplicationProvider.getApplicationContext<android.content.Context>()
    private var boxes = 0L
    private var pallets = 0L
    private var marks = 0
    private var knownOffline = false
    private var offline = false
    private var denied: String? = null
    private var assigned = listOf<SsccClaimDto>()
    private val sent = mutableListOf<String>()
    private var stockBoxes = 10
    private var inGet: suspend () -> Unit = {}
    private var inPost: suspend () -> Unit = {}
    private val transport = object : HostTransport {
        override suspend fun get(path: String): HostResult {
            if (offline) return HostResult.Failed(TransportFailure.UNREACHABLE)
            val snapshot = SsccStockDto(stockBoxes, 4, assigned)
            inGet()
            return HostResult.Ok(200, Json.encodeToString(snapshot), null)
        }
        override suspend fun post(path: String, body: String): HostResult {
            assertEquals("/v1/device/sscc/claim", path)
            sent.add(body)
            inPost()
            if (offline) return HostResult.Failed(TransportFailure.UNREACHABLE)
            denied?.let { return HostResult.Ok(409, """{"error":{"code":"$it","details":{"deviceId":"other"}}}""", null) }
            val request = Json.parseToJsonElement(body).jsonObject
            val code = request.getValue("sscc").jsonPrimitive.content
            val grant = label(request.getValue("kind").jsonPrimitive.content, Sscc.serialOf(code, "4601234")!!)
            return HostResult.Ok(200, Json.encodeToString(grant), null)
        }
    }

    private fun label(kind: String, serial: Long): SsccClaimDto {
        val digit = if (kind == "box") 2 else 3
        val block = SsccBlockDto("id-$kind-$serial", "4601234", digit, serial, serial)
        return SsccClaimDto(Sscc.build(digit, block.issuerPrefix, serial), kind, null, block)
    }

    private fun labels() = PreprintedLabels(db, HostApi(transport), HostCalls {}) { knownOffline }
    private fun session() = PoolPacking(db, lock, PalletRepository(db, lock), BoxRepository(db), ScanRecorder(db), labels())

    private suspend fun reopen() {
        db = Room.databaseBuilder(context, HandheldDatabase::class.java, name).allowMainThreadQueries().build()
        if (db.deviceConfigDao().get() == null) db.deviceConfigDao().upsert(HostFactsFixtures.config(db))
        db.initializeRecoveryForTest()
        lock = PalletLock(db)
    }

    @Before fun init() = runBlocking { reopen() }

    @After fun close() {
        db.close()
        context.deleteDatabase(name)
    }

    private suspend fun shift(order: String, id: String = SHIFT, capacity: Int = 2) =
        HostFactsFixtures.shift(id).copy(boxCapacity = capacity, palletsEnabled = 'P' in order,
            palletBoxCapacity = if ('P' in order) 2 else null, ssccPool = SsccPoolDto("general", order))
            .also { db.shiftDao().upsert(it) }

    @Test fun eightOrdersRepeatBoxesAndOnlyConsumeOnePalletLabel() = runBlocking {
        val paths = mapOf("PBM" to "PBMMBMM", "PMB" to "PMMBMMB", "BPM" to "BPMMBMM", "BMP" to "BMMBMMP",
            "MPB" to "MMPBMMB", "MBP" to "MMBMMBP", "BM" to "BMMBMM", "MB" to "MMBMMB")
        for ((order, path) in paths) {
            val shift = shift(order, order)
            for (step in path) {
                val current = session().progress(shift)
                assertEquals("$order at $step", step, current.next)
                val raw = when (step) {
                    'P' -> "(00)" + label("pallet", ++pallets).sscc
                    'B' -> "]C100" + label("box", ++boxes).sscc
                    else -> "010460068200001321mark${++marks}"
                }
                assertNull(session().scan(shift, raw, OPERATOR).error)
            }
            assertEquals(2, db.boxDao().closedCount(order))
            assertEquals(if ('P' in order) 1 else 0, db.palletDao().closedCount(order))
            assertEquals(4, db.codeDao().countForShift(order))
            assertFalse(ShiftCloser(db).preview(order)!!.pendingPoolDraft)
        }
        assertEquals(22, sent.size)
        assertTrue(db.ssccPoolDao().allWithBlockId().isEmpty())
        assertEquals(0, db.boxDao().observeUnprintedCount().first())
        assertEquals(0, db.palletDao().observeUnprintedCount().first())
        assertEquals(54, HostRecordFreezer(db).freezeAll())
        assertEquals(0, HostRecordFreezer(db).freezeAll())
        assertTrue(db.hostOutboxDao().quarantined().isEmpty())
        val facts = db.hostOutboxDao().queuedFor("facts", 100)
        val pack = facts.filter { it.kind != "scan" }.map { Json.parseToJsonElement(it.body).jsonObject.getValue("data").jsonObject }
        assertEquals(22, pack.size)
        assertEquals(22, pack.map { it.getValue("blockId") }.distinct().size)
        assertTrue(pack.all { it.getValue("blockId").jsonPrimitive.content.endsWith("-" + it.getValue("serial")) })
    }

    @Test fun conflictInterruptedRequestAndEarlyClosureKeepMarksAndRetryIdentity() = runBlocking {
        val shift = shift("MBP")
        val box = label("box", 5).sscc
        session().scan(shift, HostFactsFixtures.KM_A, OPERATOR)
        session().early(shift, OPERATOR, pallet = false)
        assertTrue(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        assertTrue(runCatching { ShiftCloser(db).close(SHIFT, OPERATOR, null) }.exceptionOrNull() is PendingPoolDraft)
        assertEquals(PoolError.WRONG_STEP, session().scan(shift, HostFactsFixtures.KM_B, OPERATOR).error)
        assertEquals(1, db.codeDao().countForShift(SHIFT))
        denied = "sscc_pool_taken"
        assertEquals(PoolError.TAKEN, session().scan(shift, box, OPERATOR).error)
        denied = "sscc_pool_spoiled"
        assertEquals(PoolError.SPOILED, session().scan(shift, box, OPERATOR).error)
        denied = null
        offline = true
        assertEquals(PoolError.OFFLINE, session().scan(shift, box, OPERATOR).error)
        db.close()
        reopen()
        offline = false
        assertEquals(shift, db.shiftDao().get(SHIFT))
        assertEquals('B', session().progress(shift).next)
        assertNull(session().scan(shift, box, OPERATOR).error)
        assertEquals(sent.last(), sent[sent.lastIndex - 1])
        assertEquals(1, db.boxDao().closedCount(SHIFT))
        assertEquals(listOf(null, PoolError.OFFLINE, PoolError.SPOILED, PoolError.TAKEN),
            session().observeHistory(SHIFT).first().map { it.error })
        assertEquals('P', session().early(shift, OPERATOR, pallet = true).next)
        assertNull(session().scan(shift, label("pallet", 6).sscc, OPERATOR).error)
        assertEquals(1, db.palletDao().closedCount(SHIFT))
        assertFalse(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
    }

    @Test fun offlineStockIsScopedValidatedAndNeverRevivesAConsumedLabel() = runBlocking {
        val a = shift("BM")
        val b = shift("BM", "other")
        val grant = label("box", 4)
        assigned = listOf(grant)
        labels().refresh(SHIFT)
        db.close()
        reopen()
        offline = true
        assertFalse(labels().refresh(SHIFT))
        assertEquals(10, labels().stock(SHIFT)?.boxes)
        assertEquals(PoolError.OFFLINE, session().scan(b, grant.sscc, OPERATOR).error)
        assertNull(session().scan(a, grant.sscc, OPERATOR).error)
        assertEquals(PoolError.DUPLICATE, session().scan(a, grant.sscc, OPERATOR).error)
        session().scan(a, HostFactsFixtures.KM_A, OPERATOR)
        session().early(a, OPERATOR, pallet = false)
        assertFalse(labels().refresh(SHIFT))
        offline = false
        assertTrue(labels().refresh(SHIFT))
        assertEquals(PoolError.TAKEN, session().scan(a, grant.sscc, OPERATOR).error)
        assertEquals(9, labels().stock(SHIFT)?.boxes)
        assertEquals(1, sent.size)
        assertEquals(1, db.boxDao().closedCount(SHIFT))
        assertEquals(0, db.palletDao().closedCount(SHIFT))
    }

    @Test fun offlineUnknownLabelDoesNotPreventUsingAnAssignedOneInTheSameShift() = runBlocking {
        val shift = shift("BM")
        val reserved = label("box", 5)
        assigned = listOf(reserved)
        assertTrue(labels().refresh(SHIFT))
        knownOffline = true
        offline = true
        val wrong = session().scan(shift, label("box", 6).sscc, OPERATOR)
        assertEquals(PoolError.OFFLINE, wrong.error)
        assertNull(wrong.retrySscc)
        assertFalse(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        assertEquals(10, labels().stock(SHIFT)?.boxes)
        assertEquals(reserved.sscc, session().scan(shift, reserved.sscc, OPERATOR).draft.box)
        assertEquals(9, labels().stock(SHIFT)?.boxes)
        assertTrue(sent.isEmpty())
    }

    @Test fun restoredHostRequiresAFreshAssignmentBeforeScanningOffline() = runBlocking {
        val shift = shift("BM")
        val box = label("box", 5)
        assigned = listOf(box)
        labels().refresh(SHIFT)
        offline = true
        db.deviceConfigDao().get()!!.let { db.deviceConfigDao().upsert(it.copy(hostRestoreEpoch = "new")) }
        assertEquals(PoolError.OFFLINE, session().scan(shift, box.sscc, OPERATOR).error)
        assertFalse(labels().refresh(SHIFT))
        offline = false
        assertTrue(labels().refresh(SHIFT))
        offline = true
        assertNull(session().scan(shift, box.sscc, OPERATOR).error)
    }

    @Test fun singleBoxPalletCannotCloseBeforeItsImplicitOpening() = runBlocking {
        val shift = shift("PBM", capacity = 1).copy(palletBoxCapacity = 1)
        db.shiftDao().upsert(shift)
        val pallet = label("pallet", 3).sscc
        session().scan(shift, pallet, OPERATOR)
        session().scan(shift, label("box", 5).sscc, OPERATOR)
        val future = System.currentTimeMillis() + 60_000
        val packing = PoolPacking(db, lock, PalletRepository(db, lock) { future }, BoxRepository(db), ScanRecorder(db), labels())
        assertTrue(packing.scan(shift, HostFactsFixtures.KM_A, OPERATOR).palletClosed)
        val closed = db.palletDao().bySscc(pallet)!!
        assertTrue(checkNotNull(closed.closedAt) >= closed.openedAt)
    }

    @Test fun delayedStockResponseCannotUndoALocalClaim() = runBlocking {
        val shift = shift("BM")
        assertTrue(labels().refresh(SHIFT))
        inGet = { assertNull(session().scan(shift, label("box", 5).sscc, OPERATOR).error) }
        labels().refresh(SHIFT)
        assertEquals(9, labels().stock(SHIFT)?.boxes)
    }

    @Test fun unresolvedFirstLabelBlocksCloseAndOtherCodesUntilRetryEvenAfterRestart() = runBlocking {
        val shift = shift("BM")
        val box = label("box", 5).sscc
        assertTrue(labels().refresh(SHIFT))
        inPost = {
            assertTrue(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
            assertTrue(runCatching { ShiftCloser(db).close(SHIFT, OPERATOR, null) }.exceptionOrNull() is PendingPoolDraft)
        }
        offline = true
        assertEquals(PoolError.OFFLINE, session().scan(shift, box, OPERATOR).error)
        db.close()
        reopen()
        assertTrue(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        assertTrue(session().progress(shift).pending)
        knownOffline = true
        assertEquals(PoolError.OFFLINE, session().scan(shift, box, OPERATOR).error)
        assertTrue(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        assertEquals(1, sent.size)
        knownOffline = false
        assigned = listOf(label("box", 6))
        offline = false
        stockBoxes = 9 // the host already granted this exact request, the answer was lost
        assertTrue(labels().refresh(SHIFT))
        assertNotNull(session().scan(shift, label("box", 6).sscc, OPERATOR).error)
        assertEquals(1, sent.size)
        assertNull(session().scan(shift, box, OPERATOR).error)
        assertEquals(sent.first(), sent.last())
        assertTrue(labels().stock(SHIFT)?.boxes in listOf(null, 9))
        assertTrue(labels().refresh(SHIFT))
        assertEquals(9, labels().stock(SHIFT)?.boxes)
    }

    @Test fun definiteRefusalOfTheFirstPalletAllowsANewLabelOrClose() = runBlocking {
        val shift = shift("PBM")
        val first = label("pallet", 8).sscc
        offline = true
        assertEquals(PoolError.OFFLINE, session().scan(shift, first, OPERATOR).error)
        assertTrue(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        offline = false
        denied = "sscc_pool_taken"
        assertEquals(PoolError.TAKEN, session().scan(shift, first, OPERATOR).error)
        assertFalse(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        denied = null
        assertNull(session().scan(shift, label("pallet", 9).sscc, OPERATOR).error)
    }

    private suspend fun heartbeat(epoch: String) {
        val transport = HostPalletFixtures.routes("/v1/hello" to listOf(HostPalletFixtures.ok(
            """{"product":"markiro-host","protocol":9,"minProtocol":1,"hostId":"h","initialized":true,"restoreEpoch":"$epoch"}"""
        )))
        val api = HostApi(transport)
        val meta = MetaStore(db)
        val pool = SsccPool(db)
        HostHeartbeat(db, HostLinkMonitor({ 0L }, {}), { api }, db.deviceConfigDao(),
            HostBlockSupplier(db, meta, api, pool, SsccBlockApplier(pool)), meta).beat()
        assertEquals(epoch, db.deviceConfigDao().get()?.hostRestoreEpoch)
    }

    @Test fun firstRestoreRechecksOnlyOpenLabelsWithOriginalIdsAndKeepsMarksAndClosedFacts() = runBlocking {
        assertNull(db.deviceConfigDao().get()?.hostRestoreEpoch)
        checkRestore()
    }

    @Test fun laterRestoreRechecksOnlyOpenLabelsWithOriginalIdsAndKeepsMarksAndClosedFacts() = runBlocking {
        heartbeat("initial")
        checkRestore()
    }

    private suspend fun checkRestore() {
        val shift = shift("PBM")
        val pallet = label("pallet", 1).sscc
        val first = label("box", 1).sscc
        val second = label("box", 2).sscc
        for (code in listOf(pallet, first, HostFactsFixtures.KM_A, HostFactsFixtures.KM_B, second, "010460068200001321third"))
            assertNull(session().scan(shift, code, OPERATOR).error)
        val original = sent.toList()
        assigned = listOf(label("box", 3))
        assertTrue(labels().refresh(SHIFT))
        assertNotNull(labels().stock(SHIFT))
        db.deviceConfigDao().get()?.hostRestoreEpoch?.let { heartbeat(it) }
        assertEquals(second, session().progress(shift).draft.box)
        heartbeat("restored")
        assertNull(labels().stock(SHIFT))
        db.close()
        reopen()
        val progress = session().progress(shift)
        assertEquals(1, progress.items)
        assertEquals(1, progress.boxes)
        assertNull(progress.draft.box)
        assertNull(progress.draft.pallet)
        assertNotNull(PreprintedLabels.used(db, first))
        assertNull(PreprintedLabels.used(db, second))
        assertNull(PreprintedLabels.used(db, pallet))
        assertNotNull(session().scan(shift, "010460068200001321fourth", OPERATOR).error)
        assertNull(session().scan(shift, pallet, OPERATOR).error)
        assertNull(session().scan(shift, second, OPERATOR).error)
        assertEquals(listOf(original.first(), original.last()), sent.takeLast(2))
        assertTrue(session().scan(shift, "010460068200001321fourth", OPERATOR).palletClosed)
        assertEquals(7, HostRecordFreezer(db).freezeAll())
    }

    @Test fun lateClaimFromBeforeRestoreIsNeverAdopted() = runBlocking {
        val shift = shift("BM")
        heartbeat("one")
        val box = label("box", 2).sscc
        inPost = { heartbeat("two") }
        assertNotNull(session().scan(shift, box, OPERATOR).error)
        assertNull(PreprintedLabels.used(db, box))
        assertTrue(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        inPost = {}
        assertNull(session().scan(shift, box, OPERATOR).error)
        assertEquals(sent.first(), sent.last())
    }

    @Test fun restoredAssignedDraftRequiresHostResolutionAndRejectsStaleConfirmation() = runBlocking {
        heartbeat("initial")
        val shift = shift("BM")
        val box = label("box", 5)
        assigned = listOf(box)
        assertTrue(labels().refresh(SHIFT))
        assertNull(session().scan(shift, box.sscc, OPERATOR).error)
        assertNull(session().scan(shift, HostFactsFixtures.KM_A, OPERATOR).error)
        assertTrue(sent.isEmpty())
        val stale = session().early(shift, OPERATOR, false, "another-box", 1)
        assertEquals(PoolError.WRONG_STEP, stale.error)
        assertEquals(0, db.boxDao().closedCount(SHIFT))
        heartbeat("restored")
        assertTrue(labels().refresh(SHIFT))
        assertEquals('B', session().progress(shift).next)
        offline = true
        assertEquals(PoolError.OFFLINE, session().scan(shift, box.sscc, OPERATOR).error)
        assertEquals(1, sent.size)
        assertEquals(1, session().progress(shift).items)
        offline = false
        denied = "sscc_pool_spoiled"
        assertEquals(PoolError.SPOILED, session().scan(shift, box.sscc, OPERATOR).error)
        assertEquals(sent.first(), sent.last())
        denied = null
        assertNull(session().scan(shift, label("box", 6).sscc, OPERATOR).error)
        assertTrue(session().scan(shift, HostFactsFixtures.KM_B, OPERATOR).boxClosed)
        assertFalse(ShiftCloser(db).preview(SHIFT)!!.pendingPoolDraft)
        // The assignment from the previous GET is invalid after a terminal denial.
        offline = true
        assertEquals(PoolError.OFFLINE, session().scan(shift, box.sscc, OPERATOR).error)
    }

    @Test fun warehouseRestoreRequiresRescanAndDoesNotPrematurelyClosePartialPallet() = runBlocking {
        heartbeat("initial")
        db.palletProductDao().replaceAll(listOf(PalletProductEntity("p", "04600682000017", "milk", null, 180, 3, 8)))
        labels().refresh(null)
        warehouse().choose(WarehouseOrder.PALLET_FIRST)
        val pallet = label("pallet", 8).sscc
        assertNull(warehouse().scan(pallet, OPERATOR).error)
        assertNull(warehouse().scan(box(1), OPERATOR).error)
        heartbeat("restored")
        assertTrue(warehouse().state()!!.needsPallet)
        assertFalse(warehouse().finish(OPERATOR).closed)
        assertNull(warehouse().scan(pallet, OPERATOR).error)
        assertEquals(2, sent.size)
        assertEquals(requestId(sent.first()), requestId(sent.last()))
        assertNull(db.palletDao().bySscc(pallet))
        assertTrue(warehouse().finish(OPERATOR).closed)
    }

    private fun requestId(body: String) = Json.parseToJsonElement(body).jsonObject.getValue("requestId")

    @Test fun warehouseReplaysOriginalOwnerAndRechecksItAfterReplacingTheLastBox() = runBlocking {
        reuseWarehouseGrant(restore = false)
    }

    @Test fun warehouseGrantHeldForAnotherOwnerRequiresRevalidationAfterRestore() = runBlocking {
        reuseWarehouseGrant(restore = true)
    }

    private suspend fun reuseWarehouseGrant(restore: Boolean) {
        heartbeat("initial")
        db.palletProductDao().replaceAll(listOf(PalletProductEntity("p", "04600682000017", "milk", null, 180, 1, 8)))
        labels().refresh(null)
        warehouse().choose(WarehouseOrder.BOXES_FIRST)
        val first = box(1)
        val waiting = warehouse().scan(first, OPERATOR)
        val code = label("pallet", 6).sscc
        offline = true
        assertEquals(PoolError.OFFLINE, warehouse().scan(code, OPERATOR).error)
        assertTrue(WarehousePallets(db, lock, ClosePallet(db, SsccPool(db), lock), MetaStore(db))
            .remove(checkNotNull(waiting.draft.waitingFor), first, OPERATOR))
        val other = box(2, "c")
        val otherPallet = warehouse().scan(other, OPERATOR)
        assertTrue(otherPallet.needsPallet)
        offline = false
        assertEquals(PoolError.MISMATCH, warehouse().scan(code, OPERATOR).error)
        assertEquals(2, sent.size)
        assertEquals(sent.first(), sent.last())
        assertNull(warehouse().state()!!.retrySscc)
        assertNull(db.palletDao().bySscc(code))
        assertTrue(labels().refresh(null))
        db.close()
        reopen()
        if (restore) heartbeat("restored")
        knownOffline = true
        offline = true
        assertEquals(PoolError.MISMATCH, warehouse().scan(code, OPERATOR).error)
        assertTrue(WarehousePallets(db, lock, ClosePallet(db, SsccPool(db), lock), MetaStore(db))
            .remove(checkNotNull(otherPallet.draft.waitingFor), other, OPERATOR))
        assertTrue(warehouse().scan(box(3), OPERATOR).needsPallet)
        if (restore) {
            assertEquals(PoolError.OFFLINE, warehouse().scan(code, OPERATOR).error)
            assertEquals(2, sent.size)
            knownOffline = false
            offline = false
        }
        assertTrue(warehouse().scan(code, OPERATOR).closed)
        assertEquals(code, db.palletDao().bySscc(code)?.sscc)
        assertEquals(if (restore) 3 else 2, sent.size)
        assertEquals(sent.first(), sent.last())
        if (!restore) assertEquals(4, labels().stock(null)?.pallets)
        assertEquals("id-pallet-6", PreprintedLabels.used(db, code)?.block?.id)
    }

    @Test fun warehouseRemovalAndServerRejectionInvalidatePendingClose() = runBlocking {
        db.palletProductDao().replaceAll(listOf(PalletProductEntity("p", "04600682000017", "milk", null, 180, 3, 8)))
        labels().refresh(null)
        warehouse().choose(WarehouseOrder.BOXES_FIRST)
        val first = box(1)
        val second = box(2)
        assertNull(warehouse().scan(first, OPERATOR).error)
        assertNull(warehouse().scan(second, OPERATOR).error)
        val waiting = warehouse().scan(box(3), OPERATOR)
        assertTrue(waiting.needsPallet)
        val id = checkNotNull(waiting.draft.waitingFor)
        assertTrue(WarehousePallets(db, lock, ClosePallet(db, SsccPool(db), lock), MetaStore(db)).remove(id, first, OPERATOR))
        db.close()
        reopen()
        assertFalse(warehouse().state()!!.needsPallet)
        assertTrue(warehouse().scan(box(4), OPERATOR).needsPallet)
        db.palletMembershipDao().markRejected(id, second, "taken", null, "t")
        assertFalse(warehouse().state()!!.needsPallet)
        assertTrue(warehouse().scan(box(5), OPERATOR).needsPallet)
        assertTrue(warehouse().scan(label("pallet", 7).sscc, OPERATOR).closed)
    }

    private fun warehouse() = WarehousePacking(db, lock,
        WarehousePallets(db, lock, ClosePallet(db, SsccPool(db), lock), MetaStore(db)), labels())

    private suspend fun box(serial: Long, customer: String? = null): String {
        val code = Sscc.build(1, "4601234", serial)
        db.boxRegistryDao().upsert(BoxRegistryEntity(
            counterpartyId = customer, issuerPrefix = customer?.let { "4601234" }, palletExtension = customer?.let { 3 },
            sscc = code, boxId = "box-$serial", productId = "p", bottleCount = 8, contentKeysJson = "[]",
            updatedAt = "t", palletId = null, palletSscc = null, palletActive = false, closedAt = "t",
            productionDate = "2026-09-10", localPalletId = null,
        ))
        return code
    }

    @Test fun warehouseBothOrdersMatchOwnerPreserveDraftAndQueueOnlyEvents() = runBlocking {
        db.palletProductDao().replaceAll(listOf(PalletProductEntity("p", "04600682000017", "milk", null, 180, 2, 8)))
        labels().refresh(null)
        val customer = box(2, "c")
        val first = label("pallet", 10)
        assertTrue(warehouse().choose(WarehouseOrder.PALLET_FIRST).needsPallet)
        assertEquals(first.sscc, warehouse().scan(first.sscc, OPERATOR).draft.label)
        db.close()
        reopen()
        assertEquals(first.sscc, warehouse().state()?.draft?.label)
        assertEquals(PoolError.MISMATCH, warehouse().scan(customer, OPERATOR).error)
        assertEquals(PoolError.DUPLICATE, warehouse().scan(first.sscc, OPERATOR).error)
        assertNull(warehouse().scan(box(3), OPERATOR).error)
        assertTrue(warehouse().finish(OPERATOR).closed)
        assertEquals("printed", db.palletDao().bySscc(first.sscc)!!.printState)
        assertFalse(warehouse().choose(WarehouseOrder.BOXES_FIRST).needsPallet)
        assertNull(warehouse().scan(customer, OPERATOR).error)
        assertEquals(PoolError.MISMATCH, warehouse().scan(box(4), OPERATOR).error)
        assertTrue(warehouse().scan(box(5, "c"), OPERATOR).needsPallet)
        assertEquals(PoolError.MISMATCH, warehouse().scan(label("pallet", 11).sscc, OPERATOR).error)
        assertTrue(sent.last().contains("expectedCounterpartyId"))
        assertTrue(warehouse().state()!!.needsPallet)
        val second = label("pallet", 12).copy(counterpartyId = "c")
        assigned = listOf(second)
        labels().refresh(null)
        offline = true
        assertTrue(warehouse().scan(second.sscc, OPERATOR).closed)
        assertEquals(2, db.palletMembershipDao().countOnPallet(db.palletDao().bySscc(second.sscc)!!.palletId))
        assertEquals(0, db.palletDao().observeUnprintedCount().first())
        val events = HostPalletEvents(db)
        assertEquals(5, events.freeze())
        val boxes = db.hostOutboxDao().queuedFor("events", 100)
        HostAckMapper(db).apply(boxes, boxes.map { FactReceiptDto(it.recordId, "accepted") })
        assertEquals(2, events.freeze())
        assertEquals(0, events.freeze())
        val closes = db.hostOutboxDao().queuedFor("events", 100)
        assertTrue(closes.all { it.kind == "warehouse_pallet_closed" })
        assertEquals(setOf(first.block.id, second.block.id),
            closes.map { Json.parseToJsonElement(it.body).jsonObject.getValue("data").jsonObject.getValue("blockId").jsonPrimitive.content }.toSet())
    }
}
