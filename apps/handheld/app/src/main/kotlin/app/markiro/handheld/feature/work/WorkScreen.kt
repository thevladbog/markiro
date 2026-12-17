package app.markiro.handheld.feature.work

import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Print
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.Wifi
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.markiro.handheld.R
import app.markiro.handheld.core.design.Banner
import app.markiro.handheld.core.design.FullScreenState
import app.markiro.handheld.core.design.IconAction
import app.markiro.handheld.core.design.StateAction
import app.markiro.handheld.core.km.feedTail
import app.markiro.handheld.core.design.MarkiroChip
import app.markiro.handheld.core.design.MarkiroSizes
import app.markiro.handheld.core.design.MarkiroTextButton
import app.markiro.handheld.core.design.MarkiroTheme
import app.markiro.handheld.core.design.PrimaryButton
import app.markiro.handheld.core.design.StatusItem
import app.markiro.handheld.core.design.HeaderStatus
import app.markiro.handheld.core.design.Tone
import app.markiro.handheld.core.design.tone
import app.markiro.handheld.core.km.Verdict
import app.markiro.handheld.core.util.Iso
import app.markiro.handheld.core.util.TimeText
import app.markiro.handheld.core.box.CloseResult
import app.markiro.handheld.core.host.PoolError
import app.markiro.handheld.core.host.PoolProgress
import app.markiro.handheld.feature.shift.poolOrderText
import app.markiro.handheld.feature.shift.label
import app.markiro.handheld.feature.shift.ssccWarning
import java.text.NumberFormat

data class WorkCallbacks(
    val onExceptions: () -> Unit = {},
    val onLeave: () -> Unit = {},
    val onClose: () -> Unit = {},
    val onConflicts: () -> Unit = {},
    val onCloseBoxEarly: () -> Unit = {},
    val onRequestEarlyBoxClose: () -> Unit = {},
    val onConfirmEarlyBoxClose: () -> Unit = {},
    val onCancelEarlyBoxClose: () -> Unit = {},
    val onRefreshPool: () -> Unit = {},
    val onLabelQueue: () -> Unit = {},
    val onRequestEarlyPalletClose: () -> Unit = {},
    val onConfirmEarlyPalletClose: () -> Unit = {},
    val onCancelEarlyPalletClose: () -> Unit = {},
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkScreen(state: WorkUi, cb: WorkCallbacks) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    var menu by remember { mutableStateOf(false) }
    var historySheet by remember { mutableStateOf(false) }
    var labelsSheet by remember { mutableStateOf(false) }
    var teamSheet by remember { mutableStateOf(false) }
    val numbers = NumberFormat.getIntegerInstance()
    Column(Modifier.fillMaxSize().background(c.surfacePage)) {
        val connectionText = if (state.reachable) stringResource(R.string.hub_network) else
            if (state.sync.pending > 0) stringResource(R.string.hub_offline_banner_queue,
                pluralStringResource(R.plurals.scans_queued, state.sync.pending, state.sync.pending))
            else stringResource(R.string.hub_offline_banner)
        val statusItems = listOfNotNull(
            StatusItem(if (state.reachable) Icons.Outlined.Wifi else Icons.Outlined.WifiOff, connectionText, if (state.reachable) Tone.Ok else Tone.Warn),
            StatusItem(Icons.Outlined.Sync, stringResource(R.string.hub_queue, state.sync.pending), if (state.sync.stuck) Tone.Err else Tone.Neutral),
            StatusItem(Icons.Outlined.Print, stringResource(R.string.hub_printer)),
            StatusItem(Icons.Outlined.QrCodeScanner, state.scannerLabel.ifEmpty { stringResource(R.string.hub_scanner) }),
            StatusItem(Icons.Outlined.Sync, stringResource(R.string.hub_sync_stuck), Tone.Err).takeIf { state.sync.stuck },
        )
        val statusTone = if (state.sync.stuck) Tone.Err else if (!state.reachable) Tone.Warn else if (state.sync.pending > 0) Tone.Info else Tone.Ok
        Row(Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4), verticalAlignment = Alignment.CenterVertically) {
            FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                Text(state.shift?.number ?: "", style = t.caption, color = c.fg3)
                state.shift?.counterpartyName?.let { MarkiroChip(stringResource(R.string.shifts_tolling, it), Tone.Info) }
            }
            HeaderStatus(statusItems, statusTone, state.sync.pending)
            // Participants are operators with server-side activity; this operator may be absent while their scans are still queued.
            val others = state.team?.participants?.count { it.employeeId != state.operatorId } ?: 0
            if (others > 0) {
                Box(Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(MarkiroSizes.radius)).clickable { teamSheet = true }.padding(MarkiroSizes.sp2), contentAlignment = Alignment.Center) {
                    MarkiroChip(stringResource(R.string.work_team_chip, others), Tone.Accent)
                }
            }
            Box {
                IconAction(Icons.Outlined.MoreVert, stringResource(R.string.work_more)) { menu = true }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.work_conflicts, state.sync.conflicts)) },
                        onClick = {
                            menu = false
                            cb.onConflicts()
                        },
                    )
                    if (state.pool != null) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.pool_history)) },
                            onClick = { menu = false; historySheet = true },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.pool_labels)) },
                            onClick = { menu = false; labelsSheet = true; cb.onRefreshPool() },
                        )
                    }
                    if (state.box != null) {
                        // «Досрочно» only while the box is not full: on a full one it
                        // misleads, and on an over-full one it means nothing.
                        val early = state.box.capacity <= 0 || state.box.filled < state.box.capacity
                        DropdownMenuItem(
                            enabled = state.pool == null || (state.pool.items > 0 && early && !state.pool.draft.finishBox &&
                                state.pool.retrySscc == null && state.pool.rescan == null && !state.pool.checking),
                            text = { Text(stringResource(if (early) R.string.work_close_box_early else R.string.work_close_box_full, state.box.filled)) },
                            onClick = {
                                menu = false
                                if (state.pool == null) cb.onCloseBoxEarly() else cb.onRequestEarlyBoxClose()
                            },
                        )
                    }
                    if (state.pallet != null) {
                        DropdownMenuItem(
                            enabled = state.pool?.canFinishPallet != false,
                            text = { Text(stringResource(R.string.work_close_pallet_early)) },
                            onClick = {
                                menu = false
                                cb.onRequestEarlyPalletClose()
                            },
                        )
                    }
                    // The host does not hear of undo, clear or disassembly yet; offering them would leave this device and the host holding different
                    // boxes. The item stays visible and says why it does nothing.
                    DropdownMenuItem(
                        text = { Text(stringResource(if (state.hostMode) R.string.work_exceptions_host else R.string.work_exceptions)) },
                        enabled = !state.hostMode,
                        onClick = {
                            menu = false
                            cb.onExceptions()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.work_leave)) },
                        onClick = {
                            menu = false
                            cb.onLeave()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(if (state.strip != null) R.string.work_close_part else R.string.work_close)) },
                        onClick = {
                            menu = false
                            cb.onClose()
                        },
                    )
                }
            }
        }
        BoxWithConstraints(Modifier.weight(1f)) {
            val viewportHeight = maxHeight
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = viewportHeight)) {
                Text(
                    state.shift?.let { it.productPrintName ?: it.productName } ?: "",
                    style = t.strong.copy(fontSize = 16.sp, lineHeight = 22.sp),
                    color = c.fg1,
                    modifier = Modifier.fillMaxWidth().padding(start = MarkiroSizes.sp4, end = MarkiroSizes.sp4, bottom = MarkiroSizes.sp2),
                )
                // A full box whose close was refused: the reason stays here, in words,
                // until a close succeeds. The full-screen refusal is dismissed once; a
                // banner is what the operator reads on the next scan that will not fit.
                val refusal = state.boxRefusal
                val warning = state.shift?.ssccWarning()
                if (refusal != null && refusal != CloseResult.NoIssuer) {
                    Banner(boxRefusalText(refusal), Tone.Err, Icons.Outlined.ErrorOutline)
                }
                // The missing-issuer case is one banner, not two: the warning names the
                // reason and where to fix it from entry, and turns red once a box is
                // actually stuck on it.
                if (warning != null) {
                    Banner(stringResource(warning.label()), if (refusal == CloseResult.NoIssuer) Tone.Err else Tone.Warn, Icons.Outlined.ErrorOutline)
                } else if (refusal == CloseResult.NoIssuer) {
                    Banner(boxRefusalText(refusal), Tone.Err, Icons.Outlined.ErrorOutline)
                }
                state.validation?.let { ValidationStatus(it) }
                val box = state.box
                if (box != null) {
                    // Aggregation: the fill grid is what the operator reads, so the last
                    // scan collapses to one line above it.
                    if (state.pool != null) PoolHint(state.pool, box, state.pallet != null) { labelsSheet = true }
                    if (state.pool == null || state.pool.mark?.verdict?.let { it != Verdict.OK } == true) LastScanStrip(state.last)
                    BoxHeader(
                        stringResource(R.string.work_box_header, box.ordinal, box.filled, box.capacity) +
                            state.pool?.draft?.box?.let { " · …${it.takeLast(6)}" }.orEmpty(),
                        Modifier.padding(top = MarkiroSizes.sp2),
                    )
                    // The grid is the main zone in aggregation, so it takes the larger share
                    // and the recent-scan feed gives way; the strip above already carries the
                    // last verdict.
                    BoxFill(box.filled, box.capacity, Modifier.height(maxOf(200.dp, viewportHeight * (if (state.pool == null) 0.62f else 0.45f))).padding(MarkiroSizes.sp4))
                    state.pallet?.let { PalletStrip(it.boxCount, it.capacity, sscc = state.pool?.draft?.pallet) }
                } else {
                    LastScanZone(state.last, state.duplicate,
                        Modifier.heightIn(min = maxOf(if (state.validation != null) 180.dp else 104.dp, viewportHeight * 0.4f)))
                }
                if (state.unprintedLabels > 0) {
                    Box(
                        Modifier.fillMaxWidth().clickable { cb.onLabelQueue() },
                    ) {
                        Banner(
                            pluralStringResource(R.plurals.work_labels_unprinted, state.unprintedLabels, state.unprintedLabels),
                            Tone.Warn,
                            Icons.Outlined.Print,
                        )
                    }
                }
                if (state.validation != null) {
                    Column(Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4, vertical = MarkiroSizes.sp2)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(MarkiroSizes.sp4)) {
                            val total = state.plan?.let {
                                stringResource(if (state.strip != null) R.string.work_shift_total_of else R.string.work_plan_of, numbers.format(state.total), numbers.format(it))
                            } ?: numbers.format(state.total)
                            Box(Modifier.weight(1f)) { Counter(stringResource(if (state.strip != null) R.string.work_shift_total else R.string.work_total), total) }
                            Box(Modifier.weight(1f)) {
                                Counter(stringResource(if (state.strip != null) R.string.work_my_part else R.string.work_this_terminal), numbers.format(state.thisTerminal))
                            }
                        }
                        Row(Modifier.fillMaxWidth().padding(top = MarkiroSizes.sp2), horizontalArrangement = Arrangement.spacedBy(MarkiroSizes.sp4)) {
                            Counter(stringResource(R.string.work_errors), numbers.format(state.errors), tone = if (state.errors > 0) Tone.Warn else Tone.Neutral, modifier = Modifier.weight(1f))
                            Counter(stringResource(R.string.work_duplicates), numbers.format(state.duplicates), tone = if (state.duplicates > 0) Tone.Warn else Tone.Neutral, modifier = Modifier.weight(1f))
                        }
                    }
                } else {
                    FlowRow(
                        Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4, vertical = MarkiroSizes.sp2),
                        horizontalArrangement = Arrangement.spacedBy(MarkiroSizes.sp4),
                        verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2),
                    ) {
                        val total = state.plan?.let {
                            stringResource(if (state.strip != null) R.string.work_shift_total_of else R.string.work_plan_of, numbers.format(state.total), numbers.format(it))
                        } ?: numbers.format(state.total)
                        // Move whole counters onto another row before squeezing their labels or values.
                        Counter(stringResource(if (state.strip != null) R.string.work_shift_total else R.string.work_total), total)
                        Counter(
                            stringResource(if (state.strip != null) R.string.work_my_part else R.string.work_this_terminal),
                            numbers.format(state.thisTerminal),
                        )
                        Counter(stringResource(R.string.work_errors), numbers.format(state.errors), tone = if (state.errors > 0) Tone.Warn else Tone.Neutral)
                        Counter(stringResource(R.string.work_duplicates), numbers.format(state.duplicates), tone = if (state.duplicates > 0) Tone.Warn else Tone.Neutral)
                    }
                }
                state.strip?.let { SharedShiftCaption(it) }
                Column(Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4)) {
                    if (state.feed.isEmpty()) Text(stringResource(R.string.work_feed_empty), style = t.caption, color = c.fg3)
                    state.feed.forEach { event ->
                        // An unknown verdict is shown as a plain row rather than taking
                        // the screen down; see `Verdict.fromWireOrNull`.
                        val verdict = Verdict.fromWireOrNull(event.verdict)
                        // Time, code and verdict are columns, not a row spread end to end:
                        // with SpaceBetween the code sat between the two and a shorter
                        // word («ДУБЛЬ») moved it. Tabular digits keep the time one width.
                        Row(Modifier.fillMaxWidth().height(32.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                Iso.parse(event.scannedAt)?.let { TimeText.hhmm(it) } ?: "",
                                style = t.caption.copy(fontFeatureSettings = "tnum"),
                                color = c.fg3,
                            )
                            Text(
                                feedTail(event.raw),
                                style = t.code.copy(fontSize = 14.sp),
                                color = c.fg1,
                                maxLines = 1,
                                modifier = Modifier.weight(1f).padding(horizontal = MarkiroSizes.sp3),
                            )
                            Text(
                                verdict?.let { stringResource(it.label()) } ?: event.verdict,
                                style = t.caption,
                                color = c.tone(verdict?.verdictTone() ?: Tone.Neutral).fg,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
    val progress = state.pool
    val policy = state.shift?.ssccPool
    if (historySheet) {
        ModalBottomSheet(onDismissRequest = { historySheet = false }, containerColor = c.surfaceCard) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(MarkiroSizes.sp4),
                verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                Text(stringResource(R.string.pool_history), style = t.strong, color = c.fg1)
                val entries = mutableListOf<Pair<Long, String>>()
                state.labelFeed.forEach {
                    val kind = stringResource(when (it.kind) {
                        'P' -> R.string.pool_pallet
                        'B' -> R.string.pool_box
                        else -> R.string.pool_labels
                    })
                    val result = stringResource(it.error?.messageId() ?: Verdict.OK.label())
                    entries.add(it.at to "$kind …${it.tail} · $result")
                }
                state.feed.forEach {
                    val result = Verdict.fromWireOrNull(it.verdict)?.let { v -> stringResource(v.label()) }.orEmpty()
                    entries.add((Iso.parse(it.scannedAt) ?: 0L) to "${feedTail(it.raw)} · $result")
                }
                if (entries.isEmpty()) Text(stringResource(R.string.work_feed_empty), style = t.body, color = c.fg2)
                entries.sortedByDescending { it.first }.forEach { (at, text) ->
                    Text(TimeText.hhmmss(at) + " · " + text, style = t.body, color = c.fg1)
                }
            }
        }
    }
    if (labelsSheet && progress != null && policy != null) {
        ModalBottomSheet(onDismissRequest = { labelsSheet = false }, containerColor = c.surfaceCard) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(MarkiroSizes.sp4), verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                Text(stringResource(if (policy.source == "general") R.string.pool_general else R.string.pool_shift), style = t.strong, color = c.fg1)
                Text(poolOrderText(policy.order), style = t.body, color = c.fg2)
                if (progress.refreshFailed) Text(stringResource(R.string.pool_no_refresh), style = t.caption, color = c.warnFg)
                val stock = progress.stock
                if (stock == null) Text(stringResource(R.string.pool_count_unknown), style = t.body, color = c.warnFg)
                else {
                    Text(stringResource(R.string.pool_stock_boxes, stock.boxes), style = t.body, color = c.fg1)
                    if ('P' in policy.order) Text(stringResource(R.string.pool_stock_pallets, stock.pallets), style = t.body, color = c.fg1)
                }
                progress.draft.box?.let { Text(stringResource(R.string.pool_box) + " · " + it, style = t.code, color = c.fg2) }
                progress.draft.pallet?.let { Text(stringResource(R.string.pool_pallet) + " · " + it, style = t.code, color = c.fg2) }
                PrimaryButton(stringResource(R.string.pool_refresh), cb.onRefreshPool)
            }
        }
    }
    val boxConfirm = state.boxConfirm
    if (boxConfirm != null && progress != null) {
        ModalBottomSheet(onDismissRequest = cb.onCancelEarlyBoxClose, containerColor = c.surfaceCard) {
            Column(Modifier.padding(MarkiroSizes.sp4), verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                Text(stringResource(R.string.pool_early), style = t.strong, color = c.fg1)
                progress.draft.box?.let { Text(it, style = t.code, color = c.fg2) }
                Text(stringResource(R.string.pool_early_count, boxConfirm.filled, boxConfirm.capacity), style = t.body, color = c.fg2)
                PrimaryButton(stringResource(R.string.pool_finish_box), cb.onConfirmEarlyBoxClose)
                MarkiroTextButton(stringResource(R.string.common_cancel), cb.onCancelEarlyBoxClose)
            }
        }
    }
    if (teamSheet) {
        ModalBottomSheet(onDismissRequest = { teamSheet = false }, containerColor = c.surfaceCard) {
            Column(Modifier.padding(MarkiroSizes.sp4), verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                Text(stringResource(R.string.work_team_title), style = t.strong, color = c.fg1)
                val participants = state.team?.participants.orEmpty()
                if (participants.isEmpty()) Text(stringResource(R.string.work_team_empty), style = t.caption, color = c.fg3)
                participants.forEach { p ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(p.fullName, style = t.body, color = c.fg1)
                        Text(
                            pluralStringResource(R.plurals.work_team_scans, p.acceptedScans, p.acceptedScans) + " · " +
                                stringResource(R.string.work_team_last, Iso.parse(p.lastActivityAt)?.let { TimeText.hhmm(it) } ?: "—"),
                            style = t.caption,
                            color = c.fg3,
                        )
                    }
                }
                state.team?.let { Text(stringResource(R.string.common_data_as_of, TimeText.hhmm(it.at)), style = t.caption, color = c.fg3) }
            }
        }
    }
    // «Закрыть паллету досрочно» names the box count before doing anything
    // (design brief 10 §6), rather than closing on the first tap the way the
    // box's own overflow entry does.
    val palletConfirm = state.palletConfirm
    if (palletConfirm != null) {
        ModalBottomSheet(onDismissRequest = cb.onCancelEarlyPalletClose, containerColor = c.surfaceCard) {
            Column(Modifier.padding(MarkiroSizes.sp4), verticalArrangement = Arrangement.spacedBy(MarkiroSizes.sp2)) {
                Text(stringResource(R.string.pallet_close_confirm_title), style = t.strong, color = c.fg1)
                Text(
                    stringResource(R.string.pallet_close_confirm_body, palletConfirm.boxCount, palletConfirm.capacity),
                    style = t.body,
                    color = c.fg2,
                )
                PrimaryButton(stringResource(when {
                    progress == null -> R.string.pallet_close_confirm_confirm
                    progress.draft.pallet == null -> R.string.pool_finish_pallet
                    else -> R.string.pool_no_print
                }), cb.onConfirmEarlyPalletClose)
                MarkiroTextButton(stringResource(R.string.common_cancel), cb.onCancelEarlyPalletClose)
            }
        }
    }
}

fun Verdict.label(): Int = when (this) {
    Verdict.OK -> R.string.signal_ok
    Verdict.DUPLICATE -> R.string.signal_duplicate
    Verdict.WRONG_GTIN -> R.string.signal_wrong_gtin
    Verdict.INVALID -> R.string.signal_wrong_code
    Verdict.UNDONE -> R.string.signal_undone
}

fun Verdict.verdictTone(): Tone = when (this) {
    Verdict.OK -> Tone.Ok
    Verdict.DUPLICATE -> Tone.Warn
    Verdict.WRONG_GTIN, Verdict.INVALID -> Tone.Err
    // A correction the operator made on purpose is not an error.
    Verdict.UNDONE -> Tone.Neutral
}

@Composable
private fun LastScanZone(last: LastScan?, duplicate: DuplicateUi?, modifier: Modifier) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    // A refusal is its own tone. Taking it from the verdict painted the zone
    // GREEN, because a refused scan carries `Verdict.OK` -- it was never judged.
    val colors = last?.let { c.tone(if (it.blocked) Tone.Warn else it.verdict.verdictTone()) }
    Column(
        modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4).clip(RoundedCornerShape(MarkiroSizes.radiusCard))
            .background(colors?.bg ?: c.surfaceCard).padding(MarkiroSizes.sp4),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        if (last == null || colors == null) {
            Icon(Icons.Outlined.QrCodeScanner, contentDescription = null, tint = c.fg3)
            Text(stringResource(R.string.work_waiting), style = t.strong, color = c.fg3,
                modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
        } else if (last.blocked) {
            Icon(Icons.Outlined.Print, contentDescription = null, tint = colors.fg)
            Text(stringResource(R.string.duplicate_blocked), style = t.title, color = colors.fg,
                modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
        } else {
            val icon = when (last.verdict) {
                Verdict.OK -> Icons.Outlined.CheckCircle
                Verdict.DUPLICATE -> Icons.Outlined.ContentCopy
                else -> Icons.Outlined.ErrorOutline
            }
            Icon(icon, contentDescription = null, tint = colors.fg)
            Text(stringResource(last.refusal?.label() ?: last.verdict.label()), style = if (last.refusal != null) t.strong else t.title, color = colors.fg,
                modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
            Text(last.tail, style = t.code, color = c.fg1, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
            last.firstSeenAt?.let { seen ->
                Text(stringResource(R.string.work_first_seen, Iso.parse(seen)?.let { TimeText.hhmm(it) } ?: seen), style = t.caption, color = c.fg2)
            }
        }
        // Printing progress stays here; verification also has a dedicated overlay.
        if (duplicate != null) {
            val line = when {
                duplicate.awaitingVerification -> R.string.duplicate_awaiting_verification
                duplicate.printing -> R.string.duplicate_printing
                else -> null
            }
            if (line != null) {
                Text(
                    stringResource(line),
                    style = t.strong,
                    color = if (duplicate.awaitingVerification) c.tone(Tone.Warn).fg else c.fg2,
                    modifier = Modifier.padding(top = MarkiroSizes.sp2),
                )
            }
        }
    }
}

/**
 * The last scan, one line high.
 *
 * In aggregation the grid is what the operator reads, so the verdict keeps its
 * colour and its word but gives up the main zone. The word is always there:
 * colour alone must never be the only carrier of a verdict.
 */
@Composable
private fun LastScanStrip(last: LastScan?) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    // Give refusals their own tone. A blocked scan can carry `Verdict.OK`
    // before classification, but the operator must still see the warning.
    val colors = last?.let { c.tone(if (it.blocked) Tone.Warn else it.verdict.verdictTone()) }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4).clip(RoundedCornerShape(MarkiroSizes.radiusCard))
            .background(colors?.bg ?: c.surfaceCard).padding(horizontal = MarkiroSizes.sp3, vertical = MarkiroSizes.sp2),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (last == null || colors == null) {
            Text(stringResource(R.string.work_waiting), style = t.caption, color = c.fg3)
        } else {
            val label = when (last.blockedBy) {
                ScanBlock.BOX_FULL -> R.string.work_box_full
                ScanBlock.PACK_LABEL -> R.string.work_pack_label_pending
                ScanBlock.DUPLICATE_JOB -> R.string.duplicate_blocked
                ScanBlock.SET_MEMBERSHIP -> R.string.work_mark_in_set
                null -> last.verdict.label()
            }
            Text(stringResource(label), style = t.strong.copy(fontSize = 16.sp), color = colors.fg)
            Text(last.tail, style = t.code.copy(fontSize = 16.sp), color = c.fg1)
        }
    }
}

/**
 * Why the open box cannot close, in words, with the next step where there is
 * one. Shares its strings with the full-screen refusal so the two never say
 * different things about the same box.
 */
@Composable
internal fun boxRefusalText(reason: CloseResult): String {
    val (title, hint) = when (reason) {
        CloseResult.NoSerials -> R.string.box_refused_no_serials to R.string.box_refused_no_serials_hint
        CloseResult.InvalidSerial -> R.string.box_refused_invalid_serial to R.string.box_refused_invalid_serial_hint
        CloseResult.NoIssuer -> R.string.box_refused_no_issuer to R.string.box_refused_no_issuer_hint
        else -> R.string.box_refused_empty to null
    }
    return stringResource(title) + (hint?.let { " · " + stringResource(it) } ?: "")
}

/**
 * Offered when the shift's accepted count crosses its plan.
 *
 * Drawn over the work screen rather than as a route of its own, like the box
 * close and duplicate prompts: the scan router keeps recording underneath, so
 * an operator who carries on packing loses nothing while this is up.
 */
@Composable
fun PlanReachedScreen(total: Int, plan: Int, onClose: () -> Unit, onContinue: () -> Unit) {
    Box(Modifier.fillMaxSize().background(MarkiroTheme.colors.surfacePage)) {
        FullScreenState(
            icon = Icons.Outlined.CheckCircle,
            title = stringResource(R.string.work_plan_reached_title),
            text = stringResource(R.string.work_plan_reached_text, total, plan),
            primary = StateAction(stringResource(R.string.work_plan_reached_close), onClose),
            secondary = StateAction(stringResource(R.string.work_plan_reached_continue), onContinue),
            tone = Tone.Ok,
        )
    }
}

@Composable
private fun Counter(label: String, value: String, tone: Tone = Tone.Neutral, modifier: Modifier = Modifier) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    Column(modifier.padding(end = MarkiroSizes.sp1), horizontalAlignment = Alignment.Start) {
        if (label.isNotEmpty()) Text(label, style = t.caption, color = c.fg3)
        Text(value, style = t.code.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold), color = if (tone == Tone.Neutral) c.fg1 else c.tone(tone).fg)
    }
}

private fun app.markiro.handheld.core.scan.ValidationRefusal.label(): Int = when (this) {
    app.markiro.handheld.core.scan.ValidationRefusal.SAME_SHIFT -> R.string.validation_same_shift
    app.markiro.handheld.core.scan.ValidationRefusal.PREVIOUS_DISALLOWED -> R.string.validation_previous_disallowed
    app.markiro.handheld.core.scan.ValidationRefusal.OTHER_ACTIVE -> R.string.validation_other_active
    app.markiro.handheld.core.scan.ValidationRefusal.CLOSURE_UNKNOWN -> R.string.validation_closure_unknown
}

@Composable
internal fun ValidationStatus(state: ValidationUi) {
    val c = MarkiroTheme.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4)) {
        if (state.pending > 0) Text(stringResource(R.string.validation_pending, state.pending), style = MarkiroTheme.type.caption, color = c.tone(Tone.Warn).fg)
        if (state.conflicts > 0) Text(stringResource(R.string.validation_conflict, state.conflicts), style = MarkiroTheme.type.caption, color = c.tone(Tone.Err).fg)
        Text(state.fetchedAt?.let { stringResource(R.string.validation_history_as_of, Iso.parse(it)?.let { at -> TimeText.ddmmHhmm(at) } ?: it) }
            ?: stringResource(R.string.validation_history_unknown), style = MarkiroTheme.type.caption, color = c.fg3)
    }
}

internal fun PoolError.messageId() = when (this) {
    PoolError.TAKEN -> R.string.pool_taken
    PoolError.SPOILED -> R.string.pool_spoiled
    PoolError.MISMATCH -> R.string.pool_mismatch
    PoolError.OFFLINE -> R.string.pool_offline
    PoolError.WRONG_STEP -> R.string.pool_wrong
    PoolError.DUPLICATE -> R.string.pool_duplicate
    PoolError.RETRY_LABEL -> R.string.pool_retry_label
    PoolError.UNAVAILABLE -> R.string.pool_unavailable
}

@Composable
private fun PoolHint(pool: PoolProgress, box: BoxUi, pallets: Boolean, onDetails: () -> Unit) {
    val c = MarkiroTheme.colors
    val t = MarkiroTheme.type
    val empty = pool.stock?.let { (it.boxes == 0 && pool.draft.box == null) || (pallets && it.pallets == 0 && pool.draft.pallet == null) } == true
    val tone = when {
        pool.error != null -> Tone.Err
        empty -> Tone.Warn
        pool.boxClosed || pool.palletClosed -> Tone.Ok
        else -> Tone.Info
    }
    val colors = c.tone(tone)
    Column(Modifier.fillMaxWidth().padding(horizontal = MarkiroSizes.sp4).clip(RoundedCornerShape(MarkiroSizes.radius))
        .background(colors.bg).clickable(onClick = onDetails).heightIn(min = 60.dp).padding(MarkiroSizes.sp2)) {
        val note = when {
            pool.checking -> stringResource(R.string.pool_checking)
            pool.retrySscc != null -> stringResource(R.string.pool_retry_code, pool.retrySscc.takeLast(6))
            pool.error == PoolError.TAKEN && pool.takenBy != null -> stringResource(R.string.pool_taken_by, pool.takenBy)
            pool.error != null -> stringResource(pool.error.messageId())
            pool.rescan != null -> stringResource(R.string.pool_restored, checkNotNull(pool.rescan).sscc.takeLast(6))
            pool.palletClosed -> stringResource(R.string.pool_closed_pallet)
            pool.boxClosed -> stringResource(R.string.pool_closed_box)
            else -> null
        }
        note?.let { Text(it, Modifier.fillMaxWidth(), style = t.strong, color = colors.fg) }
        Text(stringResource(when (pool.next) {
            'P' -> R.string.pool_next_pallet
            'B' -> R.string.pool_next_box
            else -> R.string.pool_next_mark
        }), Modifier.fillMaxWidth(), style = t.strong, color = colors.fg)
        val hint = when {
            pool.items > 0 && (pool.next != 'M' || pool.error != null) -> stringResource(R.string.pool_saved, pool.items)
            pool.next == 'P' && pool.boxes > 0 -> stringResource(R.string.pool_saved_boxes, pool.boxes)
            pool.next == 'M' -> stringResource(R.string.pool_remaining, box.capacity - pool.items)
            pool.stock == null -> stringResource(R.string.pool_count_unknown)
            pool.next == 'P' -> stringResource(R.string.pool_stock_pallets, pool.stock.pallets)
            else -> stringResource(R.string.pool_stock_boxes, pool.stock.boxes)
        }
        Text(hint, Modifier.fillMaxWidth(), style = t.caption, color = c.fg2)
        if (empty) Text(stringResource(R.string.pool_empty), style = t.caption, color = c.warnFg)
    }
}
