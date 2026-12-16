package app.markiro.handheld.core.network.host

import kotlinx.serialization.Serializable

@Serializable
data class SsccPoolDto(val source: String, val order: String) {
    init {
        require(source == "general" || source == "shift")
        require(order in orders('P' in order))
    }

    companion object {
        fun orders(pallets: Boolean) = if (pallets) listOf("PBM", "PMB", "BPM", "BMP", "MPB", "MBP") else listOf("BM", "MB")
    }
}

@Serializable
data class SsccClaimDto(val sscc: String, val kind: String, val counterpartyId: String?, val block: SsccBlockDto)

@Serializable
data class SsccStockDto(val boxes: Int, val pallets: Int, val assigned: List<SsccClaimDto>)

/** Known organisation is WarehouseOwner(null). An absent owner means no boxes scanned yet. */
data class WarehouseOwner(val counterpartyId: String?)
