package app.markiro.handheld.feature.shift

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Factory
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.markiro.handheld.R
import app.markiro.handheld.core.design.AppBar
import app.markiro.handheld.core.design.Banner
import app.markiro.handheld.core.design.FullScreenState
import app.markiro.handheld.core.design.IconAction
import app.markiro.handheld.core.design.MarkiroChip
import app.markiro.handheld.core.design.MarkiroSizes
import app.markiro.handheld.core.design.MarkiroTextButton
import app.markiro.handheld.core.design.MarkiroTheme
import app.markiro.handheld.core.design.PrimaryButton
import app.markiro.handheld.core.design.Tone
import app.markiro.handheld.core.network.ShiftDto
import app.markiro.handheld.core.storage.ShiftEntity
import app.markiro.handheld.core.util.TimeText

data class ShiftListCallbacks(
    val onBack: () -> Unit = {},
    val onContinue: () -> Unit = {},
    val onSelect: (ShiftEntity) -> Unit = {},
    val onExpandOthers: () -> Unit = {},
    val onSelectOther: (ShiftDto, String) -> Unit = { _, _ -> },
    val onConfirmOther: () -> Unit = {},
    val onDismiss: () -> Unit = {},
    val onRefresh: () -> Unit = {},
    val onCreate: () -> Unit = {},
)

/** Card content shared by cached rows and other-line rows. */
data class ShiftCard(
    val id: String,
    val number: String,
    val product: String,
    val plan: Int?,
    val aggregation: Boolean,
    /**
     * Whether this shift builds pallets, shown as its own chip.
     *
     * The operator picks a shift before seeing a single screen of it, and
     * pallets change what the work looks like: a pallet strip under the box
     * grid, a second label to print, a printer that has to be set up. Without
     * this the first sign of any of that was arriving inside the shift.
     */
    val pallets: Boolean,
    val lineName: String?,
    val tolling: String?,
    val active: Boolean,
    val enabled: Boolean,
    val disabledReason: Int?,
    val assembly: Boolean = false,
    val pool: app.markiro.handheld.core.network.host.SsccPoolDto? = null,
)

private fun ShiftEntity.card(reachable: Boolean) = ShiftCard(
    id = id,
    number = number,
    product = productPrintName ?: productName ?: productId,
    plan = plannedQty,
    aggregation = mode == "aggregation",
    pallets = palletsEnabled,
    lineName = lineName,
    tolling = counterpartyName,
    pool = ssccPool,
    active = status == "active",
    enabled = bundleFetchedAt != null || reachable,
    assembly = setItemsJson != null,
    disabledReason = if (bundleFetchedAt == null && !reachable) R.string.shifts_needs_network else null,
)

private fun ShiftDto.card(reachable: Boolean, lineName: String) = ShiftCard(
    id = id,
    number = number,
    product = productPrintName ?: productName ?: productId,
    plan = plannedQty,
    aggregation = mode == "aggregation",
    pallets = palletsEnabled,
    lineName = lineName,
    tolling = counterpartyName,
    pool = ssccPool,
    active = status == "active",
    enabled = reachable,
    assembly = setItems.isNotEmpty(),
    disabledReason = if (!reachable) R.string.shifts_needs_network else null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShiftListScreen(state: ShiftListUi, cb: ShiftListCallbacks) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    Column(Modifier.fillMaxSize().background(c.surfacePage)) {
        state.dialog?.let { dialog ->
            ShiftDialogScreen(dialog, state.ownLineName, onDismiss = cb.onDismiss, onRetry = cb.onRefresh, onConfirmOther = cb.onConfirmOther)
            return
        }
        // Two ways to ask again, because the list is the one screen where a
        // stale answer stops the work: the gesture for whoever knows it, and a
        // button for whoever is wearing gloves and does not.
        AppBar(stringResource(R.string.shifts_title), cb.onBack) {
            IconAction(Icons.Outlined.Refresh, stringResource(R.string.common_refresh), onClick = cb.onRefresh)
        }
        if (!state.reachable && state.listFetchedAt != null) {
            Text(
                stringResource(R.string.common_data_as_of, TimeText.hhmm(state.listFetchedAt)),
                style = t.caption,
                color = c.warnFg,
                modifier = Modifier.padding(horizontal = MarkiroSizes.sp4),
            )
        }
        // The device can be reachable and the refresh still refused; without this
        // the pull gesture turns a spinner and changes nothing, silently.
        if (state.refreshFailed) {
            Banner(stringResource(R.string.common_refresh_failed), Tone.Warn, Icons.Outlined.CloudOff)
        }
        val empty = !state.loading && state.continueShift == null && state.mine.isEmpty() && !state.othersExpanded
        if (empty) {
            Column(Modifier.weight(1f).fillMaxWidth()) {
                if (state.canCreate) state.ownLineName?.let { line ->
                    Text(line, style = t.title, color = c.fg1, modifier = Modifier.padding(MarkiroSizes.sp4))
                }
                FullScreenState(
                    Icons.Outlined.Factory,
                    stringResource(if (state.canCreate) R.string.shift_create_empty_title else R.string.shifts_empty_title),
                    stringResource(if (state.canCreate) R.string.shift_create_empty_text else R.string.shifts_empty_text),
                )
            }
        } else {
            PullToRefreshBox(isRefreshing = state.loading, onRefresh = cb.onRefresh, modifier = Modifier.weight(1f).fillMaxWidth()) {
                LazyColumn(
                    Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(MarkiroSizes.sp4),
                    verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp3),
                ) {
                    state.continueShift?.let { current ->
                        item {
                            Column(verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                                ShiftCardView(current.card(true), onClick = cb.onContinue)
                                PrimaryButton(stringResource(R.string.common_continue), cb.onContinue)
                            }
                        }
                    }
                    if (state.mine.isNotEmpty()) {
                        item { Text(stringResource(R.string.shifts_my_line), style = t.label, color = c.fg3) }
                        items(state.mine, key = { it.id }) { shift -> ShiftCardView(shift.card(state.reachable), onClick = { cb.onSelect(shift) }) }
                    }
                    if (state.loading) item { Text(stringResource(R.string.shifts_loading), style = t.caption, color = c.fg3) }
                    if (!state.othersExpanded) {
                        item { MarkiroTextButton(stringResource(R.string.shifts_show_other), cb.onExpandOthers) }
                    } else {
                        item { Text(stringResource(R.string.shifts_other_lines), style = t.label, color = c.fg3) }
                        if (state.othersLoading) item { Text(stringResource(R.string.shifts_loading), style = t.caption, color = c.fg3) }
                        // A failed lookup used to be indistinguishable from «нет смен».
                        if (state.othersFailed) {
                            item { Text(stringResource(R.string.common_other_lines_failed), style = t.caption, color = c.warnFg) }
                        }
                        state.others.forEach { line ->
                            items(line.shifts, key = { "${line.id}:${it.id}" }) { dto ->
                                ShiftCardView(dto.card(state.reachable, line.name), onClick = { cb.onSelectOther(dto, line.name) })
                            }
                        }
                    }
                }
            }
        }
        if (state.canCreate) {
            Column(Modifier.padding(horizontal = MarkiroSizes.sp4, vertical = MarkiroSizes.sp2)) {
                PrimaryButton(stringResource(R.string.shift_create_title), cb.onCreate)
            }
        }
    }
}

@Composable
fun ShiftCardView(card: ShiftCard, onClick: () -> Unit) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    val shape = RoundedCornerShape(MarkiroSizes.radiusCard)
    Column(
        Modifier.fillMaxWidth().heightIn(min = 96.dp).clip(shape).background(c.surfaceCard)
            .border(1.dp, if (card.active) c.accent else c.line, shape)
            .clickable(enabled = card.enabled, onClick = onClick)
            .alpha(if (card.enabled) 1f else 0.55f)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp1),
    ) {
        // The number and the status share the first line; the mode chips get a
        // line of their own and wrap. All of them in one row overflowed a 411 dp
        // phone: «+ паллеты» broke in two and the status chip of the running
        // shift was pushed past the card's edge.
        Row(horizontalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2), verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text(card.number, style = t.code.copy(fontSize = 16.sp), color = c.fg1, modifier = Modifier.weight(1f))
            if (card.active) MarkiroChip(stringResource(R.string.shifts_status_active), Tone.Ok)
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(MarkiroSizes.sp1),
            verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp1),
        ) {
            MarkiroChip(stringResource(if (card.assembly) R.string.set_title else R.string.shifts_mode_validation), Tone.Neutral)
            if (card.aggregation) MarkiroChip(stringResource(R.string.shifts_mode_aggregation), Tone.Info)
            // Only alongside aggregation: pallets are built out of closed
            // boxes, so the flag is meaningless on a validation shift and a
            // chip there would promise work the shift cannot do.
            if (card.aggregation && card.pallets) MarkiroChip(stringResource(R.string.shifts_mode_pallets), Tone.Info)
        }
        Text(card.product, style = t.strong.copy(fontSize = 16.sp), color = c.fg1)
        Text(
            listOfNotNull(
                card.plan?.let { stringResource(R.string.shifts_plan, it) } ?: stringResource(R.string.shifts_no_plan),
                card.lineName,
                card.tolling?.let { stringResource(R.string.shifts_tolling, it) },
            ).joinToString(" · "),
            style = t.caption,
            color = c.fg3,
        )
        card.pool?.let {
            MarkiroChip(stringResource(if (it.source == "general") R.string.pool_general else R.string.pool_shift), Tone.Info)
            Text(poolOrderText(it.order), style = t.strong, color = c.fg1)
        }
        card.disabledReason?.let { Text(stringResource(it), style = t.caption, color = c.warnFg) }
    }
}

@Composable
internal fun poolOrderText(order: String): String {
    val names = mapOf(
        'M' to stringResource(R.string.pool_marks),
        'B' to stringResource(R.string.pool_box),
        'P' to stringResource(R.string.pool_pallet),
    )
    return order.map { names.getValue(it) }.joinToString(" → ")
}
