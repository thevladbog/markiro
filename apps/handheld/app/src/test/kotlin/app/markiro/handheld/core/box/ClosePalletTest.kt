package app.markiro.handheld.core.box

import app.markiro.handheld.core.storage.initializeRecoveryForTest
import androidx.room.Room
import androidx.room.withTransaction
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.markiro.handheld.core.storage.BoxEntity
import app.markiro.handheld.core.storage.CodeEntity
import app.markiro.handheld.core.storage.DeviceConfigEntity
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.MetaStore
import app.markiro.handheld.core.storage.ShiftEntity
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * `ClosePallet` is `CloseBox` one level up, and `CloseBox`'s own join/auto-close
 * of the pallet a box fills is exercised here too: the two features share one
 * invariant (a serial that leaves a pool without landing on its label is
 * gone), so they share one test file rather than splitting a single race into
 * two.
 */
@RunWith(AndroidJUnit4::class)
class ClosePalletTest {
    private lateinit var db: HandheldDatabase
    private lateinit var pool: SsccPool
    private lateinit var boxes: BoxRepository
    private lateinit var palletLock: PalletLock
    private lateinit var pallets: PalletRepository
    private lateinit var closePallet: ClosePallet
    private lateinit var closeBox: CloseBox
    private var now = 1_757_000_000_000L

    private companion object {
        const val PREFIX = "468008990"
    }

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), HandheldDatabase::class.java)
            .allowMainThreadQueries().build()
        pool = SsccPool(db)
        boxes = BoxRepository(db) { now }
        // One lock instance, as `BoxModule` provides it: the ordering rule it
        // enforces only holds when every pallet caller shares it.
        palletLock = PalletLock(db)
        pallets = PalletRepository(db, palletLock) { now }
        closePallet = ClosePallet(db, pool, palletLock) { now }
        closeBox = CloseBox(db, boxes, pool, pallets, closePallet, palletLock) { now }
        db.initializeRecoveryForTest()
    }

    @After
    fun tearDown() = db.close()

    private suspend fun givenShift(boxCapacity: Int? = 100, palletBoxCapacity: Int? = null) {
        db.shiftDao().upsert(
            ShiftEntity(
                id = "s1", number = "SEP26-003", status = "open", mode = "aggregation", productId = "p1",
                productName = "Вода питьевая 0,5 л", productPrintName = null, productGtin14 = "04680089900000",
                lineId = null, lineName = null, counterpartyName = null, plannedQty = null, plannedDate = null,
                productionDate = "2026-09-11", boxCapacity = boxCapacity, palletsEnabled = palletBoxCapacity != null,
                validationPrintMode = "none", closePolicyKind = null, closeOwnerDeviceId = null, openedAt = null,
                listFetchedAt = 1L, shelfLifeDays = 365, ssccIssuerPrefix = PREFIX,
                palletBoxCapacity = palletBoxCapacity,
            ),
        )
    }

    private suspend fun seedBoxPool(from: Long = 1, to: Long = 200) =
        pool.addRange(ServerRange(PREFIX, SsccPool.BOX_EXTENSION_DIGIT, from, to, null))

    private suspend fun seedPalletPool(from: Long = 1, to: Long = 200) =
        pool.addRange(ServerRange(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT, from, to, null))

    private suspend fun scanInto(boxId: String, hash: String) = db.codeDao().insert(
        CodeEntity(hash, "s1", "04680089900000", hash, "2026-09-11T08:00:00.000Z", boxId),
    )

    /** Opens a box, scans one item into it, and closes it -- the shift must already exist. */
    private suspend fun fillAndCloseBox(label: String): CloseResult.Closed {
        val box = boxes.currentBox("s1")
        scanInto(box.boxId, label)
        return closeBox.close("s1", PREFIX, "op1") as CloseResult.Closed
    }

    @Test fun staleIssuerCannotCloseBoxOrConsumeItsSerial() = runTest {
        givenShift(); seedBoxPool()
        val box=boxes.currentBox("s1"); scanInto(box.boxId,"stale-box")
        db.shiftDao().upsert(checkNotNull(db.shiftDao().get("s1")).copy(ssccIssuerPrefix="123456789"))
        app.markiro.handheld.core.grants.installStrictShiftAuthority(db,"s1")
        val denied=runCatching { closeBox.close("s1",PREFIX,"op") }.exceptionOrNull()
        assertTrue(denied is app.markiro.handheld.core.grants.GrantDenied)
        assertEquals("WRONG_TASK",db.grantDao().evidence().single().reason)
        assertNull(db.boxDao().get(box.boxId)!!.closedAt)
        assertEquals(200L,pool.remaining(PREFIX,SsccPool.BOX_EXTENSION_DIGIT))
    }

    @Test fun staleIssuerCannotClosePalletOrConsumeItsSerial() = runTest {
        givenShift(palletBoxCapacity=100); seedBoxPool(); seedPalletPool()
        val closed=fillAndCloseBox("stale-pallet")
        val palletId=checkNotNull(closed.box.palletId)
        db.shiftDao().upsert(checkNotNull(db.shiftDao().get("s1")).copy(ssccIssuerPrefix="123456789"))
        app.markiro.handheld.core.grants.installStrictShiftAuthority(db,"s1")
        val denied=runCatching { closePallet.close("s1",PREFIX,"op") }.exceptionOrNull()
        assertTrue(denied is app.markiro.handheld.core.grants.GrantDenied)
        assertEquals("WRONG_TASK",db.grantDao().evidence().last().reason)
        assertNull(db.palletDao().get(palletId)!!.closedAt)
        assertEquals(200L,pool.remaining(PREFIX,SsccPool.PALLET_EXTENSION_DIGIT))
    }

    @Test fun currentIssuerClosesBoxAndPalletUnderStrictAuthority() = runTest {
        givenShift(palletBoxCapacity=100); seedBoxPool(); seedPalletPool()
        app.markiro.handheld.core.grants.installStrictShiftAuthority(db,"s1")
        fillAndCloseBox("current")
        assertTrue(closePallet.close("s1",PREFIX,"op") is ClosePalletResult.Closed)
        assertEquals(199L,pool.remaining(PREFIX,SsccPool.BOX_EXTENSION_DIGIT))
        assertEquals(199L,pool.remaining(PREFIX,SsccPool.PALLET_EXTENSION_DIGIT))
    }

    // -- closeWarehouse: the same transaction, without the shift -------------

    /** Opens a warehouse pallet of this device and puts [boxes] memberships on it. */
    private suspend fun givenWarehousePallet(boxes: Int): app.markiro.handheld.core.storage.PalletEntity {
        val deviceId = checkNotNull(db.deviceConfigDao().get()).deviceId
        val pallet = app.markiro.handheld.core.storage.PalletEntity(
            palletId = "w1", shiftId = null, terminalId = deviceId, sscc = null, openedAt = "2026-09-11T07:00:00.000Z",
            closedAt = null, operatorId = null, printState = app.markiro.handheld.core.storage.PalletPrint.PENDING, printReason = null, ackedAt = null,
            kind = app.markiro.handheld.core.storage.PalletKind.WAREHOUSE, productId = "p-1", deviceId = deviceId,
        )
        db.recovery.commit {
            db.palletDao().insert(pallet)
            repeat(boxes) { index ->
                db.boxRegistryDao().upsert(
                    app.markiro.handheld.core.storage.BoxRegistryEntity(
                        sscc = "03460068200000000$index", boxId = "b-$index", productId = "p-1",
                        bottleCount = 6, contentKeysJson = "[]", updatedAt = "t", palletId = null, palletSscc = null,
                    ),
                )
                db.palletMembershipDao().insert(
                    app.markiro.handheld.core.storage.PalletMembershipEntity(
                        palletId = pallet.palletId, sscc = "03460068200000000$index", addedAt = "t", operatorId = "op1",
                        status = app.markiro.handheld.core.storage.MembershipStatus.PENDING, reason = null,
                        winningPalletSscc = null, ackedAt = null, acknowledgedAt = null, bottleCount = 6,
                        productionDate = "2026-09-10",
                    ),
                )
            }
        }
        return pallet
    }

    @Test
    fun aWarehousePalletCountsItsMembershipsAndCompletesNoGrant() = runTest {
        // Strict shift authority is installed deliberately: a warehouse closure
        // happens OUTSIDE any shift task, so it must neither complete a grant
        // nor be denied by one.
        givenShift(); seedPalletPool()
        app.markiro.handheld.core.grants.installStrictShiftAuthority(db, "s1")
        val pallet = givenWarehousePallet(boxes = 3)
        val closed = palletLock.withLock { held -> closePallet.closeWarehouse(held, pallet, PREFIX, "op1") }
        assertTrue(closed is ClosePalletResult.Closed)
        closed as ClosePalletResult.Closed
        // From pallet_memberships: this device holds no `boxes` row for a box
        // another device closed.
        assertEquals(3, closed.boxCount)
        assertEquals('1', closed.sscc.first())
        assertEquals(closed.sscc, db.palletDao().get("w1")!!.sscc)
        assertTrue(db.grantDao().evidence().isEmpty())
        assertEquals(199L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    @Test
    fun anEmptyOrUnnumberedWarehousePalletBurnsNothingAndStaysOpen() = runTest {
        val empty = givenWarehousePallet(boxes = 0)
        seedPalletPool()
        assertEquals(ClosePalletResult.Empty, palletLock.withLock { closePallet.closeWarehouse(it, empty, PREFIX, "op1") })
        assertEquals(200L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
        assertNull(db.palletDao().get("w1")!!.closedAt)
        assertEquals(ClosePalletResult.NoIssuer, palletLock.withLock { closePallet.closeWarehouse(it, empty, null, "op1") })
        assertEquals(200L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    // -- ClosePallet's own behaviour, mirroring CloseBoxTest -----------------

    @Test
    fun anEmptyPalletCostsNoSerial() = runTest {
        seedPalletPool()
        pallets.currentPallet("s1")
        assertEquals(ClosePalletResult.Empty, closePallet.close("s1", PREFIX, "op1"))
        // Closing a pallet nothing has joined yet must not consume a number
        // that nothing will ever print.
        assertEquals(200L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    @Test
    fun aShiftWithNoOpenPalletIsEmptyNotAnError() = runTest {
        seedPalletPool()
        assertEquals(ClosePalletResult.Empty, closePallet.close("s1", PREFIX, "op1"))
    }

    @Test
    fun aFilledPalletClosesWithAnSsccAndItsOwnTimestamp() = runTest {
        seedPalletPool()
        val pallet = pallets.currentPallet("s1")
        db.boxDao().insert(
            BoxEntity(
                boxId = "b1", shiftId = "s1", sscc = "046800899000000018",
                openedAt = "2026-09-11T07:00:00.000Z", closedAt = "2026-09-11T08:00:00.000Z",
                operatorId = "op1", printState = BoxPrint.PENDING, printReason = null, ackedAt = null,
                palletId = pallet.palletId,
            ),
        )
        val result = closePallet.close("s1", PREFIX, "op1") as ClosePalletResult.Closed
        assertEquals(1, result.boxCount)
        // Extension digit 1: the leading character of a pallet SSCC.
        assertEquals('1', result.sscc.first())
        assertEquals(Sscc.build(SsccPool.PALLET_EXTENSION_DIGIT, PREFIX, 1), result.sscc)
        val stored = db.palletDao().get(pallet.palletId)!!
        assertEquals(result.sscc, stored.sscc)
        assertEquals(result.closedAt, stored.closedAt)
        assertEquals("op1", stored.operatorId)
    }

    @Test
    fun aDryPoolLeavesThePalletOpen() = runTest {
        val pallet = pallets.currentPallet("s1")
        db.boxDao().insert(
            BoxEntity(
                boxId = "b1", shiftId = "s1", sscc = null, openedAt = "2026-09-11T07:00:00.000Z",
                closedAt = null, operatorId = null, printState = BoxPrint.PENDING, printReason = null,
                ackedAt = null, palletId = pallet.palletId,
            ),
        )
        assertEquals(ClosePalletResult.NoSerials, closePallet.close("s1", PREFIX, "op1"))
        assertNull(db.palletDao().get(pallet.palletId)!!.closedAt)
        // Still closable once the pool is topped up.
        seedPalletPool()
        val closed = closePallet.close("s1", PREFIX, "op1")
        assertTrue(closed is ClosePalletResult.Closed)
    }

    @Test
    fun aShiftWithNoIssuerCannotClosePalletAndBurnsNothing() = runTest {
        seedPalletPool()
        val pallet = pallets.currentPallet("s1")
        db.boxDao().insert(
            BoxEntity(
                boxId = "b1", shiftId = "s1", sscc = null, openedAt = "2026-09-11T07:00:00.000Z",
                closedAt = null, operatorId = null, printState = BoxPrint.PENDING, printReason = null,
                ackedAt = null, palletId = pallet.palletId,
            ),
        )
        assertEquals(ClosePalletResult.NoIssuer, closePallet.close("s1", null, "op1"))
        assertEquals(200L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    @Test
    fun aSecondCloseOfAnAlreadyClosedPalletBurnsNothing() = runTest {
        // Same invariant CloseBox holds: a serial that leaves the pool without
        // landing on a label is gone, so a replayed close of the SAME shift
        // must not mint a second one for the pallet it already closed.
        seedPalletPool()
        val pallet = pallets.currentPallet("s1")
        db.boxDao().insert(
            BoxEntity(
                boxId = "b1", shiftId = "s1", sscc = null, openedAt = "2026-09-11T07:00:00.000Z",
                closedAt = null, operatorId = null, printState = BoxPrint.PENDING, printReason = null,
                ackedAt = null, palletId = pallet.palletId,
            ),
        )
        closePallet.close("s1", PREFIX, "op1")
        val before = pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT)
        assertEquals(ClosePalletResult.Empty, closePallet.close("s1", PREFIX, "op1"))
        assertEquals(before, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    @Test
    fun twoScansArrivingTogetherStillOpenOnePallet() = runTest {
        // The gap this device carries that the station does not: `pallets`
        // has only a non-unique `(shiftId, closedAt)` index, so nothing at the
        // database stops two callers each finding no open pallet and
        // inserting one. The shared `PalletLock` is what closes it.
        val ids = List(8) { async { pallets.currentPallet("s1").palletId } }.awaitAll().toSet()
        assertEquals(1, ids.size)
    }

    @Test
    fun twoDirectClosesArrivingTogetherBurnExactlyOneSerial() = runTest {
        seedPalletPool()
        val pallet = pallets.currentPallet("s1")
        db.boxDao().insert(
            BoxEntity(
                boxId = "b1", shiftId = "s1", sscc = null, openedAt = "2026-09-11T07:00:00.000Z",
                closedAt = null, operatorId = null, printState = BoxPrint.PENDING, printReason = null,
                ackedAt = null, palletId = pallet.palletId,
            ),
        )
        val results = List(4) { async { closePallet.close("s1", PREFIX, "op1") } }.awaitAll()
        assertEquals(1, results.count { it is ClosePalletResult.Closed })
        assertEquals(199L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    // -- CloseBox joining a box to the shift's open pallet, and auto-closing
    // -- it at capacity ------------------------------------------------------

    @Test
    fun aShiftWithNoPalletCapacityNeverJoinsAPallet() = runTest {
        givenShift(palletBoxCapacity = null)
        seedBoxPool()
        val result = fillAndCloseBox("b1")
        assertNull(result.pallet)
        assertNull(result.box.palletId)
    }

    @Test
    fun aBoxThatOpensAPalletStampsItWithThisDevicesOwnId() = runTest {
        // `PalletRepository.currentPallet`'s `terminalId` used to be hardcoded
        // null from this call site; the station's equivalent guard is keyed on
        // `(shiftId, terminalId)`, so a pallet row that never carries which
        // device opened it cannot answer that question later.
        db.deviceConfigDao().upsert(
            DeviceConfigEntity(
                deviceId = "dev-42", deviceName = "ТСД", tenantId = "t", organizationName = "ООО",
                lineId = "l1", lineName = "Линия 2", kind = "handheld", serverUrl = "http://x", pairedAt = 1L,
            ),
        )
        givenShift(boxCapacity = 2, palletBoxCapacity = 2)
        seedBoxPool()
        val result = fillAndCloseBox("b1")
        assertEquals("dev-42", pallets.get(result.box.palletId!!)!!.terminalId)
    }

    @Test
    fun joiningABoxBelowCapacityLeavesThePalletOpen() = runTest {
        givenShift(boxCapacity = 2, palletBoxCapacity = 2)
        seedBoxPool()
        seedPalletPool()
        val result = fillAndCloseBox("b1")
        assertNull(result.pallet)
        assertEquals(1, db.palletDao().boxCount(result.box.palletId!!))
        assertNull(pallets.get(result.box.palletId!!)!!.closedAt)
    }

    @Test
    fun offlineCloseUsesTheShiftDigitsWithDefaultRangesStillHeld() = runTest {
        givenShift(palletBoxCapacity = 1)
        seedBoxPool()
        seedPalletPool()
        pool.addRange(ServerRange(PREFIX, 2, 45, 54, null))
        pool.addRange(ServerRange(PREFIX, 3, 80, 89, null))
        val meta = MetaStore(db)
        meta.put(MetaStore.boxExtension("s1"), "2")
        meta.put(MetaStore.palletExtension("s1"), "3")
        val box = fillAndCloseBox("custom")
        assertEquals(Sscc.build(2, PREFIX, 45), box.sscc)
        assertEquals(Sscc.build(3, PREFIX, 80), (box.pallet as ClosePalletResult.Closed).sscc)
        assertEquals(200L, pool.remaining(PREFIX, 0))
        assertEquals(200L, pool.remaining(PREFIX, 1))
    }

    @Test
    fun closesThePalletWhenTheLastBoxJoinsIt() = runTest {
        givenShift(boxCapacity = 2, palletBoxCapacity = 2)
        seedBoxPool()
        seedPalletPool()
        fillAndCloseBox("b1")
        val result = fillAndCloseBox("b2")
        assertTrue(result.pallet is ClosePalletResult.Closed)
        val closed = result.pallet as ClosePalletResult.Closed
        assertEquals(2, closed.boxCount)
        assertEquals('1', closed.sscc.first())
    }

    /**
     * The defect box disassembly and pallets shipped together produced: a box
     * taken back off the stack kept counting toward the pallet, so the pallet
     * filled -- and closed -- one box short of a full physical stack.
     *
     * Driven through the REAL `ExceptionEngine.disassemble`, not by stamping
     * `disassembledAt` here: the point is that the shipped correction path is
     * what the pallet count has to survive.
     *
     * Matches the station, where `currentPallet` in
     * `apps/station/src/lib/pallets.ts` already excludes a disassembled box
     * from its derived count, with the same reason in its comment: the box is
     * physically off the stack, and counting it closes the pallet one box short.
     */
    @Test
    fun aDisassembledBoxNeitherFillsThePalletNorClosesItEarly() = runTest {
        givenShift(boxCapacity = 1, palletBoxCapacity = 2)
        seedBoxPool()
        seedPalletPool()
        val exceptions = app.markiro.handheld.core.exceptions.ExceptionEngine(db) { now }

        val first = fillAndCloseBox("h1")
        val palletId = first.box.palletId!!
        assertEquals(1, db.palletDao().boxCount(palletId))

        // The operator lifts that box back off the stack.
        assertEquals(
            app.markiro.handheld.core.exceptions.DisassembleResult.Retired,
            exceptions.disassemble(
                "s1", first.box.boxId,
                app.markiro.handheld.core.exceptions.DisassembleReason.DAMAGED_PACKAGE, "op1", null,
            ),
        )
        assertEquals(0, db.palletDao().boxCount(palletId))
        // Membership survives as the historical fact (06d §1.3).
        assertEquals(palletId, db.boxDao().get(first.box.boxId)!!.palletId)

        // The next box is this pallet's FIRST, so a pallet of capacity two must
        // stay open -- the strip says 1/2 and one box is physically on it.
        val second = fillAndCloseBox("h2")
        assertEquals(palletId, second.box.palletId)
        assertNull("a pallet holding one box of two must not close", second.pallet)
        assertEquals(1, db.palletDao().boxCount(palletId))
        assertNull(db.palletDao().get(palletId)!!.closedAt)

        // A third box brings the physical stack to two, and only then does it close.
        val third = fillAndCloseBox("h3")
        val closed = third.pallet as ClosePalletResult.Closed
        assertEquals(2, closed.boxCount)
    }

    @Test
    fun aPalletWhoseEveryBoxWasTakenOffIsEmptyAndCostsNoSerial() = runTest {
        // `ClosePallet` refuses an empty pallet before burning, so a stack the
        // operator emptied must not mint a number no label will ever carry.
        givenShift(boxCapacity = 1, palletBoxCapacity = 5)
        seedBoxPool()
        seedPalletPool()
        val exceptions = app.markiro.handheld.core.exceptions.ExceptionEngine(db) { now }
        val first = fillAndCloseBox("h1")
        exceptions.disassemble(
            "s1", first.box.boxId,
            app.markiro.handheld.core.exceptions.DisassembleReason.WRONG_PRODUCT, "op1", null,
        )
        assertEquals(ClosePalletResult.Empty, closePallet.close("s1", PREFIX, "op1"))
        assertEquals(200L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
        assertNull(db.palletDao().get(first.box.palletId!!)!!.closedAt)
    }

    @Test
    fun keepsOneOverCapacityPalletWhenThePoolIsDry() = runTest {
        givenShift(boxCapacity = 2, palletBoxCapacity = 1)
        seedBoxPool()
        // No pallet-range seeded: the PALLET_EXTENSION_DIGIT pool is dry from
        // the start, even though the box pool has plenty.
        val first = fillAndCloseBox("b1")
        val second = fillAndCloseBox("b2")
        assertEquals(ClosePalletResult.NoSerials, first.pallet)
        assertEquals(ClosePalletResult.NoSerials, second.pallet)
        // One pallet, over capacity -- never a second one nobody can number.
        val palletId = first.box.palletId!!
        assertEquals(palletId, second.box.palletId)
        assertEquals(2, db.palletDao().boxCount(palletId))
        assertNull(db.palletDao().get(palletId)!!.closedAt)
        // Serials arrive: the SAME over-capacity pallet closes, not a second one.
        seedPalletPool()
        val closed = closePallet.close("s1", PREFIX, "op1") as ClosePalletResult.Closed
        assertEquals(2, closed.boxCount)
    }

    @Test
    fun theAutomaticCloseAtCapacityAndAnEarlyManualCloseNeverDoubleBurn() = runTest {
        // The automatic close CloseBox triggers at capacity and a directly
        // issued «Закрыть паллету досрочно» are separate coroutines; without
        // the shared `PalletLock` both could pass the open-pallet read
        // together and each burn a serial for the same pallet.
        givenShift(boxCapacity = 1, palletBoxCapacity = 1)
        seedBoxPool()
        seedPalletPool()
        val box = boxes.currentBox("s1")
        scanInto(box.boxId, "h1")
        val boxClose = async { closeBox.close("s1", PREFIX, "op1") }
        val manualClose = async { closePallet.close("s1", PREFIX, "op1") }
        val boxResult = boxClose.await() as CloseResult.Closed
        val manualResult = manualClose.await()
        val closedCount = listOfNotNull(
            boxResult.pallet.takeIf { it is ClosePalletResult.Closed },
            manualResult.takeIf { it is ClosePalletResult.Closed },
        ).size
        assertEquals(1, closedCount)
        assertEquals(199L, pool.remaining(PREFIX, SsccPool.PALLET_EXTENSION_DIGIT))
    }

    // -- The lock order, pinned ---------------------------------------------
    //
    // Every pallet path runs lock-then-transaction. The reverse -- holding
    // Room's write transaction and then asking for the lock, which is what
    // calling `ClosePallet` from inside `CloseBox`'s transaction did -- is an
    // ABBA deadlock against any standalone caller, and on a handheld a
    // deadlock is «Закрыть» that never returns rather than an error anyone can
    // report. `PalletLock` refuses that order by name instead, so the three
    // tests below fail loudly if a future change reintroduces it.

    @Test
    fun closingAPalletFromInsideATransactionIsRefusedRatherThanDeadlocking() = runTest {
        seedPalletPool()
        val thrown = try {
            db.withTransaction { closePallet.close("s1", PREFIX, "op1") }
            null
        } catch (e: IllegalStateException) {
            e
        }
        assertNotNull("closing a pallet inside an open transaction must be refused", thrown)
        assertTrue(thrown!!.message!!, thrown.message!!.contains("before a database transaction"))
    }

    @Test
    fun closingAPalletFromInsideATransactionIsRefusedEvenWhenTheLockIsAlreadyHeld() = runTest {
        // The exact shape a future `CloseBox` change would produce by moving
        // the pallet close back inside its own transaction: the lock IS held,
        // so the transaction check is the only thing between that edit and a
        // deadlock against «Закрыть паллету досрочно». It also keeps the
        // `AlreadyClosed` rollback local -- a nested `withTransaction` that
        // throws marks the OUTER transaction for rollback even when the
        // exception is caught inside.
        seedPalletPool()
        val thrown = try {
            palletLock.withLock { held -> db.withTransaction { closePallet.close(held, "s1", PREFIX, "op1") } }
            null
        } catch (e: IllegalStateException) {
            e
        }
        assertNotNull("a nested pallet close must be refused, not deadlocked into", thrown)
        assertTrue(thrown!!.message!!, thrown.message!!.contains("before a database transaction"))
    }

    @Test
    fun openingAPalletFromInsideATransactionIsRefusedTheSameWay() = runTest {
        // `CloseBox` does resolve the pallet inside its transaction -- but only
        // because it took the lock BEFORE opening that transaction and passes
        // the proof down. Anyone reaching for the unlocked entry point from
        // inside a transaction gets the same refusal.
        val thrown = try {
            db.withTransaction { pallets.currentPallet("s1") }
            null
        } catch (e: IllegalStateException) {
            e
        }
        assertNotNull("opening a pallet inside an open transaction must be refused", thrown)
        assertTrue(thrown!!.message!!, thrown.message!!.contains("before a database transaction"))
    }

    @Test
    fun theAutomaticCloseAtCapacityRunsAfterTheBoxTransactionCommits() = runTest {
        // `ClosePallet` refuses to open its own transaction while another is
        // held, so putting this call back inside `CloseBox`'s transaction makes
        // THIS test throw by name. It also proves the split costs nothing the
        // box cares about: closure and pallet membership are one guarded
        // UPDATE, so the committed row carries both.
        givenShift(boxCapacity = 1, palletBoxCapacity = 1)
        seedBoxPool()
        seedPalletPool()
        val result = fillAndCloseBox("b1")
        val pallet = result.pallet as ClosePalletResult.Closed
        val stored = db.boxDao().get(result.box.boxId)!!
        assertEquals(result.sscc, stored.sscc)
        assertEquals(result.closedAt, stored.closedAt)
        assertEquals(pallet.pallet.palletId, stored.palletId)
        assertEquals(pallet.sscc, db.palletDao().get(stored.palletId!!)!!.sscc)
    }

    @Test
    fun aRefusedCloseJoinsNoPalletAndOpensNone() = runTest {
        // Closure and membership are ONE guarded UPDATE, written only after the
        // burn succeeds: a close that cannot land leaves no half-state behind
        // -- neither a box on a pallet it never joined, nor an empty pallet
        // opened for a box that never closed. Station task 14 lost a membership
        // exactly by letting those two come apart.
        givenShift(boxCapacity = 2, palletBoxCapacity = 2)
        // Box pool dry, pallet pool full: the close refuses at the burn, after
        // the shift's pallet capacity is already known.
        seedPalletPool()
        val box = boxes.currentBox("s1")
        scanInto(box.boxId, "h1")
        assertEquals(CloseResult.NoSerials, closeBox.close("s1", PREFIX, "op1"))
        val stored = db.boxDao().get(box.boxId)!!
        assertNull(stored.closedAt)
        assertNull(stored.palletId)
        assertNull(db.palletDao().open("s1"))
    }
}
