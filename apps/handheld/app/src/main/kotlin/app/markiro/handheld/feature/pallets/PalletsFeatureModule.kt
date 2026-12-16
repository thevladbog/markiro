package app.markiro.handheld.feature.pallets

import app.markiro.handheld.core.host.WarehousePacking
import app.markiro.handheld.core.box.ClosePalletResult
import app.markiro.handheld.core.box.PalletPrinter
import app.markiro.handheld.core.box.PrintOutcome
import app.markiro.handheld.core.exceptions.ExceptionEngine
import app.markiro.handheld.core.exceptions.ReprintReason
import app.markiro.handheld.core.pallets.AttachResult
import app.markiro.handheld.core.pallets.PalletBootstrapMirror
import app.markiro.handheld.core.pallets.WarehousePallets
import app.markiro.handheld.core.print.PrinterEntity
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.MetaStore
import app.markiro.handheld.core.storage.PalletEntity
import app.markiro.handheld.core.storage.PalletMembershipEntity
import app.markiro.handheld.core.sync.SyncDriver
import app.markiro.handheld.core.writeoff.MirrorOutcome
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import javax.inject.Singleton

/**
 * Everything the «Паллеты» mode needs, behind one seam so its ViewModel is
 * testable without Room, the printer or the network.
 */
interface PalletsGateway {
    val packing: WarehousePacking? get() = null

    /** Null when the bootstrap has never covered this operator: unknown, not refused. */
    suspend fun canBuildPallets(operatorId: String): Boolean?

    /** True once the pallet bootstrap has landed at least once. */
    suspend fun bootstrapReady(): Boolean

    val stampAt: Flow<Long?>

    suspend fun refresh(): MirrorOutcome
    suspend fun prepareIssuer(palletId: String) = Unit

    fun observeOpen(): Flow<PalletEntity?>

    /** Any closed pallet of this device, shift-less: gates the app-bar disassemble action. */
    fun observeClosedPalletCount(): Flow<Int>

    /** «Другой принтер» on a failed pallet label needs the device's own profiles. */
    fun observePrinters(): Flow<List<PrinterEntity>>

    /** The printer the first label of [palletId] went to (null for none yet or no pallet), as the work screen names it. */
    fun observeDestinationName(palletId: String?): Flow<String?>

    fun observeMembers(palletId: String): Flow<List<PalletMembershipEntity>>

    /**
     * Every unacknowledged rejection on this DEVICE, not only on the pallet
     * currently open.
     *
     * A membership can still be pending when its pallet is closed and its
     * label printed, so the rejection that follows would otherwise arrive
     * with nothing on screen to attach it to -- and the printed label would
     * keep overstating the stack with no way to say so.
     */
    fun observeRejections(): Flow<List<PalletMembershipEntity>>

    suspend fun capacity(pallet: PalletEntity): Int?

    /** The pallet a rejection belongs to: its number and whether it is already closed. */
    suspend fun pallet(palletId: String): PalletEntity?

    /** Boxes the pallet still claims, for the count a replacement label must state. */
    suspend fun countOnPallet(palletId: String): Int

    suspend fun productName(productId: String): String?

    suspend fun attach(sscc: String, operatorId: String?): AttachResult

    suspend fun remove(palletId: String, sscc: String, operatorId: String?): Boolean

    suspend fun close(operatorId: String?): ClosePalletResult

    suspend fun acknowledge(palletId: String)

    suspend fun print(
        palletId: String,
        replacementPrinterId: String?,
        allowUnknown: Boolean,
        reprint: Boolean = false,
    ): PrintOutcome

    suspend fun resolveUnknownAsPrinted(palletId: String)

    suspend fun defer(palletId: String)

    suspend fun reprintPallet(palletId: String, reason: ReprintReason, operatorId: String?, deviceId: String?)

    suspend fun deviceId(): String?

    fun nudgeSync()
}

/**
 * The Room/printer-backed gateway.
 *
 * A thin delegation on purpose: the pallet rules live in `WarehousePallets`,
 * the label in `PalletPrinter` and the audit trail in `ExceptionEngine`, and
 * none of them should be re-implemented here just because the UI needs them.
 */
class PalletsRepository(
    private val db: HandheldDatabase,
    private val meta: MetaStore,
    private val pallets: WarehousePallets,
    private val mirror: PalletBootstrapMirror,
    private val printer: PalletPrinter,
    private val exceptions: ExceptionEngine,
    private val sync: SyncDriver,
    override val packing: WarehousePacking? = null,
) : PalletsGateway {
    override suspend fun canBuildPallets(operatorId: String): Boolean? =
        db.palletPermissionDao().get(operatorId)?.canBuildPallets

    override suspend fun bootstrapReady(): Boolean = meta.get(MetaStore.PALLET_BOOTSTRAP_AT) != null

    override val stampAt: Flow<Long?> get() = mirror.stampAt

    override suspend fun refresh(): MirrorOutcome = mirror.refresh()

    override fun observeOpen(): Flow<PalletEntity?> = pallets.observeOpen()

    /** Shift-less: the mode's own route to disassemble reaches any closed pallet, not just this shift's. */
    override fun observeClosedPalletCount(): Flow<Int> = db.palletDao().observeClosedCount(null)

    override fun observePrinters(): Flow<List<PrinterEntity>> = db.printerDao().observeAll()

    override fun observeDestinationName(palletId: String?): Flow<String?> =
        if (palletId == null) flowOf(null)
        else db.printerDao().observeActiveDestinations(null, palletId, null).map { rows -> rows.firstOrNull()?.printer?.name }

    override fun observeMembers(palletId: String): Flow<List<PalletMembershipEntity>> =
        db.palletMembershipDao().observeByPallet(palletId)

    @OptIn(ExperimentalCoroutinesApi::class)
    override fun observeRejections(): Flow<List<PalletMembershipEntity>> =
        db.deviceConfigDao().observe().flatMapLatest { config ->
            config?.deviceId?.let { db.palletMembershipDao().observeUnacknowledgedRejectionsForDevice(it) } ?: flowOf(emptyList())
        }

    override suspend fun capacity(pallet: PalletEntity): Int? = pallets.capacity(pallet)

    override suspend fun pallet(palletId: String): PalletEntity? = db.palletDao().get(palletId)

    override suspend fun countOnPallet(palletId: String): Int = db.palletMembershipDao().countOnPallet(palletId)

    override suspend fun productName(productId: String): String? = db.palletProductDao().byId(productId)?.name

    override suspend fun attach(sscc: String, operatorId: String?): AttachResult = pallets.attach(sscc, operatorId)

    override suspend fun remove(palletId: String, sscc: String, operatorId: String?): Boolean =
        pallets.remove(palletId, sscc, operatorId)

    override suspend fun prepareIssuer(palletId: String) = mirror.prepareIssuer(palletId, onlyIfEmpty = false)

    override suspend fun close(operatorId: String?): ClosePalletResult {
        val open = pallets.deviceId()?.let { db.palletDao().openWarehouse(it) }
        if (open != null) mirror.prepareIssuer(open.palletId, onlyIfEmpty = true)
        return pallets.close(operatorId)
    }

    override suspend fun acknowledge(palletId: String) = pallets.acknowledgeRejections(palletId)

    override suspend fun print(
        palletId: String,
        replacementPrinterId: String?,
        allowUnknown: Boolean,
        reprint: Boolean,
    ): PrintOutcome = printer.print(palletId, replacementPrinterId, allowUnknown, reprint)

    override suspend fun resolveUnknownAsPrinted(palletId: String) = printer.resolveUnknownAsPrinted(palletId)

    override suspend fun defer(palletId: String) = printer.defer(palletId)

    /** A warehouse pallet has no shift, so the exception is queued without one. */
    override suspend fun reprintPallet(palletId: String, reason: ReprintReason, operatorId: String?, deviceId: String?) =
        exceptions.reprintPallet(null, palletId, reason, operatorId, deviceId)

    override suspend fun deviceId(): String? = pallets.deviceId()

    override fun nudgeSync() = sync.nudge()
}

@Module
@InstallIn(SingletonComponent::class)
object PalletsFeatureModule {
    @Provides
    @Singleton
    fun palletsGateway(
        db: HandheldDatabase,
        meta: MetaStore,
        pallets: WarehousePallets,
        mirror: PalletBootstrapMirror,
        printer: PalletPrinter,
        exceptions: ExceptionEngine,
        sync: SyncDriver,
        packing: WarehousePacking,
    ): PalletsGateway = PalletsRepository(db, meta, pallets, mirror, printer, exceptions, sync, packing)
}
