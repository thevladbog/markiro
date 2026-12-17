package app.markiro.handheld.core.backend

import app.markiro.handheld.core.host.HostBlockSupplier
import app.markiro.handheld.core.host.HostBoxRegistry
import app.markiro.handheld.core.host.HostCalls
import app.markiro.handheld.core.host.HostOrgPrint
import app.markiro.handheld.core.host.HostReferenceSync
import app.markiro.handheld.core.host.ShiftParticipationStore
import app.markiro.handheld.core.host.toBundle
import app.markiro.handheld.core.host.toBundleProduct
import app.markiro.handheld.core.host.toBundleTemplate
import app.markiro.handheld.core.host.assemblyItems
import app.markiro.handheld.core.host.toShiftDto
import app.markiro.handheld.core.network.BoxRegistryPageDto
import app.markiro.handheld.core.network.BoxSsccTopUpDto
import app.markiro.handheld.core.network.PalletBootstrapDto
import app.markiro.handheld.core.network.PalletBootstrapOperatorDto
import app.markiro.handheld.core.network.PalletBootstrapProductDto
import app.markiro.handheld.core.network.PalletCategoryTemplateDto
import app.markiro.handheld.core.network.PalletLabelTemplatesDto
import app.markiro.handheld.core.network.BundleSsccDto
import app.markiro.handheld.core.network.OperatorDto
import app.markiro.handheld.core.network.RosterResponse
import app.markiro.handheld.core.network.FrozenSscc
import app.markiro.handheld.core.network.ShiftBundleDto
import app.markiro.handheld.core.network.ShiftDto
import app.markiro.handheld.core.network.ShiftEntryRequest
import app.markiro.handheld.core.network.ShiftListResponse
import app.markiro.handheld.core.network.StationApi
import app.markiro.handheld.core.network.host.DeviceShiftDto
import app.markiro.handheld.core.network.host.HostApi
import app.markiro.handheld.core.storage.DeviceConfigDao
import app.markiro.handheld.core.storage.HandheldDatabase
import app.markiro.handheld.core.storage.OperatorDao
import app.markiro.handheld.core.storage.MetaStore
import app.markiro.handheld.core.storage.PalletLabelTemplateEntity
import app.markiro.handheld.core.util.Iso
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import java.util.concurrent.ConcurrentHashMap

/** The host behind the seam. What is not answered (inventory, write-offs, replacement) is `NoBackend`'s refusal. */
class HostBackend(
    private val api: () -> HostApi,
    private val config: DeviceConfigDao,
    private val db: HandheldDatabase,
    private val supplier: HostBlockSupplier,
    private val calls: HostCalls,
    private val reference: HostReferenceSync?,
    private val operators: OperatorDao,
    private val orgPrint: HostOrgPrint? = null,
    private val registry: HostBoxRegistry? = null,
    /** Where the host's figures of shared shifts are kept (plan 2b); `null` in the tests of the older flows. */
    private val participation: ShiftParticipationStore? = null,
    private val labels: app.markiro.handheld.core.host.PreprintedLabels? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) : StationBackend by NoBackend {
    private val entries = ConcurrentHashMap<String, DeviceShiftDto>()

    /**
     * The participation store is a cache derived from the host's answers: a Room error while writing it (a full disk) must not fail the call
     * that already succeeded at the host, since the next answer rewrites it. A cancellation is never swallowed.
     */
    private suspend inline fun keep(write: ShiftParticipationStore.() -> Unit) {
        val store = participation ?: return
        try {
            store.write()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Derived data: dropped; the next list or beat of the host rebuilds it.
        }
    }

    override suspend fun kindNow() = BackendKind.HOST
    override suspend fun cloudApi(): StationApi? = null

    /** The roster is what the feed wrote to Room: reading the feed is how it is refreshed. */
    override suspend fun operators(): RosterResponse {
        reference?.let { calls.run { it.sync() } }
        return RosterResponse(operators.all().map { OperatorDto(it.operatorId, it.name, it.login, it.role, it.pinHash, it.badgeHash, it.active) })
    }

    override suspend fun shifts(): ShiftListResponse {
        // The office may have assigned (or changed) this device's line since it was paired: the list is of the line the host knows now.
        reference?.refreshDevice()
        val line = config.get()?.lineName
        val listed = calls.run { api().shifts() }.shifts
        keep { save(listed) }
        return ShiftListResponse(listed.map { it.toShiftDto(line) })
    }

    override suspend fun enter(shiftId: String, body: ShiftEntryRequest): ShiftDto {
        orgPrint?.let { calls.run { it.fetch() } }
        val entered = calls.run { api().enter(shiftId) }
        keep { save(entered) }
        // A closed part is read back without a bundle to work: nothing to keep for `bundle`, and an earlier entry must not feed it.
        if (entered.myState == "closed") entries.remove(shiftId) else entries[shiftId] = entered
        return entered.toShiftDto(config.get()?.lineName)
    }

    override suspend fun leave(shiftId: String): String? {
        // This device's own token from the last answer that named it; a stale one is ignored by the host (the answer stays `active`).
        val token = participation?.get(shiftId)?.joinedRev
        // The host is asked whether or not a store is wired: a refusal reaches the caller either way.
        val answered = calls.run { api().leave(shiftId, token) }
        keep { save(answered) }
        return answered.myState
    }

    /** The snapshot of the entry just made (or, for a bundle asked alone, the owner's re-entry, which gives the same snapshot) becomes the bundle the loaders read. */
    override suspend fun bundle(shiftId: String): ShiftBundleDto {
        val entered = entries.remove(shiftId) ?: calls.run { api().enter(shiftId) }
        val snapshot = checkNotNull(entered.snapshot) { "an entered shift carries its snapshot" }
        if (entered.assemblyItems().isNotEmpty()) return ShiftBundleDto(
            shift = entered.toShiftDto(config.get()?.lineName),
            product = snapshot.product.toBundleProduct(),
        )
        val prefix = snapshot.issuerPrefix
        val box = snapshot.ssccExtensions?.box ?: 0
        val pallet = snapshot.ssccExtensions?.pallet ?: 1
        val pool = snapshot.ssccPool ?: entered.ssccPool
        if (pool == null) {
            calls.run { supplier.ensure(prefix, box, pallet = false) }
            if (entered.palletsEnabled) calls.run { supplier.ensure(prefix, pallet, pallet = true) }
        } else {
            check(entered.mode == "aggregation" && ('P' in pool.order) == entered.palletsEnabled)
            labels?.refresh(shiftId)
        }
        return ShiftBundleDto(
            shift = entered.toShiftDto(config.get()?.lineName),
            product = snapshot.product.toBundleProduct(),
            boxLabelTemplate = snapshot.boxTemplate.toBundleTemplate(),
            palletLabelTemplate = snapshot.palletTemplate?.toBundleTemplate(),
            hostSscc = FrozenSscc(prefix, box, pallet),
            sscc = if (pool == null) heldBlock(prefix, box) else null,
            palletSscc = if (pool == null && entered.palletsEnabled) heldBlock(prefix, pallet) else null,
        )
    }

    override suspend fun topUpBoxSscc(shiftId: String): BoxSsccTopUpDto {
        val prefix = checkNotNull(db.shiftDao().get(shiftId)?.ssccIssuerPrefix) { "the shift has no issuer prefix" }
        val digit = db.metaDao().get(MetaStore.boxExtension(shiftId))?.toInt() ?: 0
        calls.run { supplier.ensure(prefix, digit, pallet = false) }
        return BoxSsccTopUpDto(blocks = db.ssccPoolDao().ranges(prefix, digit).map { it.toBundle() }, revokedFrom = emptyList(), issuerProblem = null)
    }

    /**
     * The pallet mode's dictionaries are what the changes feed already wrote to Room (products with their pallet capacity, the pallet label
     * templates, the right to build pallets), read back in the cloud's shape; the host's own part is the organization's print identity
     * (read here, kept for the labels), the extension-1 SSCC block, and the registry's epoch (a restored host makes the next walk a full one).
     */
    override suspend fun palletBootstrap(): PalletBootstrapDto {
        reference?.let { calls.run { it.sync() } }
        val org = orgPrint?.let { calls.run { it.fetch() } }
        val prefix = org?.issuerPrefix
        val digit = org?.ssccExtensions?.pallet ?: 1
        if (prefix != null) calls.run { supplier.ensure(prefix, digit, pallet = true) }
        registry?.let { calls.run { runCatching { it.guardEpoch() } } }
        val templates = db.palletLabelTemplateDao().all()
        return PalletBootstrapDto(
            generatedAt = Iso.format(clock()),
            products = db.palletProductDao().all().map {
                PalletBootstrapProductDto(it.id, it.gtin14, it.name, it.printName, it.shelfLifeDays, it.palletBoxCapacity, it.chzProductGroupCode)
            },
            operators = db.palletPermissionDao().all().map { PalletBootstrapOperatorDto(it.employeeId, it.canBuildPallets) },
            palletSscc = prefix?.let { heldBlock(it, digit) },
            palletSsccRevokedFrom = emptyList(),
            palletLabelTemplates = PalletLabelTemplatesDto(
                organisation = templates.firstOrNull { it.key == PalletLabelTemplateEntity.ORG }?.let { Json.parseToJsonElement(it.specJson) },
                byCategory = templates.filter { it.key.startsWith("category:") }.mapNotNull { row ->
                    row.key.removePrefix("category:").toIntOrNull()?.let { PalletCategoryTemplateDto(it, Json.parseToJsonElement(row.specJson)) }
                },
            ),
        )
    }

    override suspend fun ensureWarehouseRange(prefix: String, extension: Int) {
        calls.run { supplier.ensure(prefix, extension, pallet = true) }
    }

    override suspend fun boxRegistry(since: String?, until: String?, cursor: String?, limit: Int): BoxRegistryPageDto =
        calls.run { runCatching { checkNotNull(registry) { "the box registry is not wired" }.page(since, until, cursor, limit) } }

    override suspend fun hubCounts(): HubCounts {
        val open = shifts().items.count { it.status in setOf("planned", "active") }
        return HubCounts(shifts = open, inventories = 0)
    }

    /** The earliest block of the pool with room, as the bundle carries it: the loader puts the same range into the pool again, which changes nothing. */
    private suspend fun heldBlock(prefix: String, extension: Int): BundleSsccDto? =
        db.ssccPoolDao().lowestWithRoom(prefix, extension)?.toBundle()
}
