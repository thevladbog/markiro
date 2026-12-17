package app.markiro.handheld

import app.markiro.handheld.core.grants.GrantStatusViewModel

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.navigation
import androidx.navigation.compose.rememberNavController
import app.markiro.handheld.core.design.MarkiroTheme
import app.markiro.handheld.feature.hub.HubScreen
import app.markiro.handheld.feature.hub.HubTile
import app.markiro.handheld.feature.hub.HubViewModel
import app.markiro.handheld.feature.hub.RosterRefresher
import app.markiro.handheld.feature.inventory.InventoryLeaveScreen
import app.markiro.handheld.feature.inventory.InventoryLeaveViewModel
import app.markiro.handheld.feature.inventory.InventoryListCallbacks
import app.markiro.handheld.feature.inventory.InventoryListEvent
import app.markiro.handheld.feature.inventory.InventoryListScreen
import app.markiro.handheld.feature.inventory.InventoryListViewModel
import app.markiro.handheld.feature.inventory.InventoryWorkCallbacks
import app.markiro.handheld.feature.inventory.InventoryWorkScreen
import app.markiro.handheld.feature.inventory.InventoryWorkViewModel
import app.markiro.handheld.feature.pairing.HostPairingCallbacks
import app.markiro.handheld.feature.pairing.HostPairingScreen
import app.markiro.handheld.feature.pairing.HostPairingViewModel
import app.markiro.handheld.feature.pairing.PairingCallbacks
import app.markiro.handheld.feature.pairing.PairingSource
import app.markiro.handheld.feature.pairing.PairingSourceScreen
import app.markiro.handheld.feature.pairing.PairingSourceViewModel
import app.markiro.handheld.feature.pairing.PairingScreen
import app.markiro.handheld.feature.pairing.PairingViewModel
import app.markiro.handheld.core.label.PrinterLanguage
import app.markiro.handheld.core.print.NotReadyReason
import app.markiro.handheld.feature.printer.AddPrinterCallbacks
import app.markiro.handheld.feature.printer.AddPrinterScreen
import app.markiro.handheld.feature.printer.BluetoothPairCallbacks
import app.markiro.handheld.feature.printer.BluetoothPairScreen
import app.markiro.handheld.feature.printer.PrinterErrorCallbacks
import app.markiro.handheld.feature.printer.PrinterErrorScreen
import app.markiro.handheld.feature.printer.PrinterListCallbacks
import app.markiro.handheld.feature.printer.PrinterListScreen
import app.markiro.handheld.feature.printer.PrinterAssignmentsScreen
import app.markiro.handheld.feature.printer.PrinterChoiceScreen
import app.markiro.handheld.core.print.PrintPurpose
import app.markiro.handheld.feature.printer.PrinterViewModel
import app.markiro.handheld.feature.printer.TestPrintCallbacks
import app.markiro.handheld.feature.printer.TestPrintScreen
import app.markiro.handheld.feature.printer.TransportKind
import app.markiro.handheld.feature.settings.AppPreferences
import app.markiro.handheld.feature.settings.ScannerSettingsScreen
import app.markiro.handheld.feature.settings.SettingsScreen
import app.markiro.handheld.feature.settings.SettingsViewModel
import app.markiro.handheld.feature.settings.ThemeMode
import app.markiro.handheld.feature.shift.CloseCallbacks
import app.markiro.handheld.feature.shift.CloseScreen
import app.markiro.handheld.feature.shift.CloseViewModel
import app.markiro.handheld.feature.shift.CreateShiftCallbacks
import app.markiro.handheld.feature.shift.CreateShiftScreen
import app.markiro.handheld.feature.shift.CreateShiftViewModel
import app.markiro.handheld.feature.shift.ShiftListCallbacks
import app.markiro.handheld.feature.shift.ShiftListEvent
import app.markiro.handheld.feature.shift.ShiftListScreen
import app.markiro.handheld.feature.shift.ShiftListViewModel
import app.markiro.handheld.feature.signin.SessionHolder
import app.markiro.handheld.feature.signin.SignInCallbacks
import app.markiro.handheld.feature.signin.SignInScreen
import app.markiro.handheld.feature.signin.SignInViewModel
import app.markiro.handheld.feature.work.ConflictsScreen
import app.markiro.handheld.feature.work.ConflictsViewModel
import app.markiro.handheld.feature.work.BoxCloseCallbacks
import app.markiro.handheld.feature.work.BoxCloseScreen
import app.markiro.handheld.feature.work.BoxCloseStep
import app.markiro.handheld.feature.work.DuplicateCallbacks
import app.markiro.handheld.feature.work.DuplicateScreen
import app.markiro.handheld.feature.work.DuplicateStep
import app.markiro.handheld.feature.work.LabelQueueCallbacks
import app.markiro.handheld.feature.work.LabelQueueScreen
import app.markiro.handheld.feature.work.PlanReachedScreen
import app.markiro.handheld.feature.exceptions.DisassembleCallbacks
import app.markiro.handheld.feature.exceptions.DisassembleScreen
import app.markiro.handheld.feature.exceptions.DisassembleViewModel
import app.markiro.handheld.feature.exceptions.ExceptionsCallbacks
import app.markiro.handheld.feature.exceptions.ExceptionsScreen
import app.markiro.handheld.feature.exceptions.ExceptionsViewModel
import app.markiro.handheld.feature.exceptions.PalletDisassembleCallbacks
import app.markiro.handheld.feature.exceptions.PalletDisassembleScreen
import app.markiro.handheld.feature.exceptions.PalletDisassembleStep
import app.markiro.handheld.feature.exceptions.PalletDisassembleViewModel
import app.markiro.handheld.feature.exceptions.ReprintCallbacks
import app.markiro.handheld.feature.exceptions.ReprintScreen
import app.markiro.handheld.feature.exceptions.ReprintViewModel
import app.markiro.handheld.feature.work.LabelQueueViewModel
import app.markiro.handheld.feature.work.PalletCloseCallbacks
import app.markiro.handheld.feature.work.PalletCloseScreen
import app.markiro.handheld.feature.work.PalletCloseStep
import app.markiro.handheld.feature.work.WorkCallbacks
import app.markiro.handheld.feature.work.SetAssemblyScreen
import app.markiro.handheld.feature.work.WorkScreen
import app.markiro.handheld.feature.work.WorkViewModel

object Routes {
    const val PAIRING = "pairing"
    const val SIGN_IN = "signin"
    const val HUB = "hub"
    const val SETTINGS = "settings"
    const val SCANNER = "settings/scanner"
    const val PRINTER_GRAPH = "settings/printer-graph"
    const val PRINTER = "settings/printer"
    const val PRINTER_ASSIGNMENTS = "settings/printer/assignments"
    const val PRINTER_PROFILE = "settings/printer/profile"
    const val PRINTER_TEMPLATE = "settings/printer/template/{purpose}"
    const val PRINTER_ADD = "settings/printer/add"
    const val PRINTER_BLUETOOTH = "settings/printer/bluetooth"
    const val PRINTER_TEST = "settings/printer/test"
    const val SHIFTS = "shifts"
    const val CREATE_SHIFT = "create-shift"
    const val WORK = "work/{shiftId}"
    const val CLOSE = "close/{shiftId}"
    const val CONFLICTS = "conflicts/{shiftId}"
    const val LABEL_QUEUE = "label-queue"
    const val HOST_QUEUE = "host-queue"
    const val EXCEPTIONS = "exceptions/{shiftId}"
    const val DISASSEMBLE = "exceptions/{shiftId}/disassemble"
    const val PALLET_DISASSEMBLE = "exceptions/{shiftId}/pallet-disassemble"
    const val REPRINT = "exceptions/{shiftId}/reprint"
    const val WRITEOFF = "writeoff"
    const val PALLETS = "pallets"
    const val PACK_DISASSEMBLY = "pack-disassembly"
    const val SITE_REPRINT = "site-reprint"

    /**
     * The shift-less entry from the «Паллеты» mode. A route of its own rather
     * than a state of that screen, so the mode's own scan collector can be told
     * to let go of the scanner while the pallet label is being scanned here.
     */
    const val PALLETS_DISASSEMBLE = "pallets/disassemble"
    const val WRITEOFF_HISTORY = "writeoff/history"
    const val INVENTORY = "inventory"
    const val INVENTORY_WORK = "inventory/{inventoryId}"
    const val INVENTORY_LEAVE = "inventory/{inventoryId}/leave"
    fun inventoryWork(id: String) = "inventory/$id"
    fun inventoryLeave(id: String) = "inventory/$id/leave"
    fun work(id: String) = "work/$id"
    fun close(id: String) = "close/$id"
    fun conflicts(id: String) = "conflicts/$id"
    fun exceptions(id: String) = "exceptions/$id"
    fun disassemble(id: String) = "exceptions/$id/disassemble"
    fun palletDisassemble(id: String) = "exceptions/$id/pallet-disassemble"
    fun reprintLabel(id: String) = "exceptions/$id/reprint"
}

@Composable
fun MarkiroApp(shell: AppShellViewModel, session: SessionHolder, refresher: RosterRefresher, preferences: AppPreferences) {
    val start by shell.start.collectAsStateWithLifecycle()
    val recovery by shell.recoveryState.collectAsStateWithLifecycle()
    val restartReady by shell.datasetRestartReady.collectAsStateWithLifecycle()
    val datasetFailed by shell.datasetResetFailed.collectAsStateWithLifecycle()
    val dark = when (preferences.theme) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
    }
    MarkiroTheme(dark = dark) {
        if (recovery.phase == app.markiro.handheld.core.storage.RecoveryPhase.DATASET_RESET_PENDING) {
            DatasetResetScreen(restartReady, datasetFailed, shell::retryDatasetReset)
            return@MarkiroTheme
        }
        val first = start ?: return@MarkiroTheme
        val nav = rememberNavController()
        val sessionState by session.state.collectAsStateWithLifecycle()

        LaunchedEffect(Unit) {
            shell.events.collect { event ->
                when (event) {
                    ShellEvent.Revoked -> nav.navigate(Routes.PAIRING) { popUpTo(0) }
                    ShellEvent.Locked -> nav.navigate(Routes.SIGN_IN) { popUpTo(0) }
                }
            }
        }
        LaunchedEffect(sessionState.operator, sessionState.locked) {
            val route = nav.currentDestination?.route
            if (sessionState.operator != null && !sessionState.locked && route == Routes.SIGN_IN) {
                nav.navigate(Routes.HUB) { popUpTo(0) }
            }
            if (sessionState.operator == null && route != null && route !in setOf(Routes.SIGN_IN, Routes.PAIRING)) {
                nav.navigate(Routes.SIGN_IN) { popUpTo(0) }
            }
        }

        val startRoute = when (first) {
            StartDestination.PAIRING -> Routes.PAIRING
            StartDestination.SIGN_IN -> Routes.SIGN_IN
            StartDestination.HUB -> Routes.HUB
        }
        NavHost(
            nav,
            startDestination = startRoute,
            // API 35 draws edge-to-edge; keep every screen below the status bar and above the gesture area.
            modifier = Modifier.fillMaxSize().background(MarkiroTheme.colors.surfacePage).safeDrawingPadding(),
        ) {
            composable(Routes.PAIRING) {
                val sourceVm: PairingSourceViewModel = hiltViewModel()
                val resolved by sourceVm.source.collectAsStateWithLifecycle()
                var chosen by rememberSaveable { mutableStateOf<PairingSource?>(null) }
                when (chosen ?: resolved) {
                    PairingSource.LOADING -> Unit
                    PairingSource.CHOOSE -> PairingSourceScreen(
                        onCloud = { chosen = PairingSource.CLOUD },
                        onHost = { chosen = PairingSource.HOST },
                    )
                    PairingSource.CLOUD -> {
                        val vm: PairingViewModel = hiltViewModel()
                        val state by vm.state.collectAsStateWithLifecycle()
                        PairingScreen(
                            state,
                            PairingCallbacks(
                                onDigit = vm::onDigit,
                                onBackspace = vm::onBackspace,
                                onConfirm = vm::onConfirm,
                                onServerUrl = vm::onServerUrl,
                                onRetry = vm::retry,
                                onDone = { nav.navigate(Routes.SIGN_IN) { popUpTo(0) } },
                            ),
                        )
                    }
                    PairingSource.HOST -> {
                        val vm: HostPairingViewModel = hiltViewModel()
                        val state by vm.state.collectAsStateWithLifecycle()
                        HostPairingScreen(
                            state,
                            HostPairingCallbacks(
                                onAddress = vm::onAddress,
                                onCode = vm::onCode,
                                onContinue = vm::onContinue,
                                onMatch = vm::onFingerprintConfirmed,
                                onNoMatch = vm::onFingerprintRejected,
                                onRetry = vm::onRetry,
                                onRetrySync = vm::onRetrySync,
                                onDone = { nav.navigate(Routes.SIGN_IN) { popUpTo(0) } },
                            ),
                        )
                    }
                }
            }
            composable(Routes.SIGN_IN) {
                val vm: SignInViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                val roster by vm.roster.collectAsStateWithLifecycle()
                SignInScreen(
                    state,
                    SignInCallbacks(
                        onDigit = vm::onDigit,
                        onBackspace = vm::onBackspace,
                        onConfirm = vm::onConfirm,
                        onOpenSearch = vm::openSearch,
                        onSearchQuery = vm::onSearchQuery,
                        onPickOperator = vm::onPickOperator,
                        onBack = vm::back,
                        onSwitchOperator = vm::switchOperator,
                        onRefreshRoster = vm::refreshRosterNow,
                    ),
                    roster,
                )
            }
            composable(Routes.HUB) {
                val vm: HubViewModel = hiltViewModel()
                vm.grantDenial.Dialog()
                val state by vm.state.collectAsStateWithLifecycle()
                LaunchedEffect(Unit) {
                    refresher.refresh()
                    vm.refresh()
                }
                LaunchedEffect(Unit) {
                    vm.events.collect { event ->
                        when (event) {
                            is app.markiro.handheld.feature.hub.HubEvent.Entered -> nav.navigate(Routes.work(event.shiftId))
                        }
                    }
                }
                HubScreen(
                    state,
                    onTile = { tile ->
                        when (tile) {
                            HubTile.SHIFT -> nav.navigate(Routes.SHIFTS)
                            HubTile.INVENTORY -> state.activeInventoryId?.let { nav.navigate(Routes.inventoryWork(it)) } ?: nav.navigate(Routes.INVENTORY)
                            HubTile.WRITEOFF -> nav.navigate(Routes.WRITEOFF)
                            HubTile.PALLETS -> nav.navigate(Routes.PALLETS)
                            HubTile.DISASSEMBLY -> nav.navigate(Routes.PACK_DISASSEMBLY)
                            HubTile.REPRINT -> nav.navigate(Routes.SITE_REPRINT)
                            HubTile.SETTINGS -> nav.navigate(Routes.SETTINGS)
                        }
                    },
                    // The list's own path (`enter`, then the bundle), not a jump to
                    // the work screen: a cabinet change after entry reaches the
                    // device on «Продолжить» too.
                    onContinueShift = { vm.continueShift() },
                    onSignOut = vm::signOut,
                    onLabelQueue = { nav.navigate(Routes.LABEL_QUEUE) },
                    onHostQueue = { nav.navigate(Routes.HOST_QUEUE) },
                    onRepairHost = vm::repairHostLink,
                    onDismissDialog = vm::dismissDialog,
                )
            }
            composable(Routes.SITE_REPRINT) { entry ->
                val vm: app.markiro.handheld.feature.reprint.SiteReprintViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                DisposableEffect(entry, vm) {
                    val observer = androidx.lifecycle.LifecycleEventObserver { _, _ ->
                        vm.setActive(entry.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                    }
                    entry.lifecycle.addObserver(observer)
                    vm.setActive(entry.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED))
                    onDispose { entry.lifecycle.removeObserver(observer); vm.setActive(false) }
                }
                val back = {
                    when {
                        state.busy -> Unit
                        state.step == app.markiro.handheld.feature.reprint.SiteReprintStep.MANUAL -> vm.closeManual()
                        state.step == app.markiro.handheld.feature.reprint.SiteReprintStep.VERIFY -> vm.stopVerification()
                        else -> { nav.popBackStack(); Unit }
                    }
                }
                BackHandler { back() }
                app.markiro.handheld.feature.reprint.SiteReprintScreen(state,
                    app.markiro.handheld.feature.reprint.SiteReprintCallbacks(
                        onBack = back,
                        onSettings = { vm.setActive(false); nav.navigate(Routes.PRINTER_GRAPH) },
                        onReason = vm::selectReason,
                        onBegin = vm::beginScanning,
                        onManual = vm::openManual,
                        onSubmit = vm::submit,
                        onRetry = vm::retry,
                        onVerify = vm::startVerification,
                        onCancel = vm::cancelJob,
                    ))
            }
            // One ViewModel across all four steps: the step is state, so hardware
            // Back moves inside the mode instead of dropping a half-built list.
            composable(Routes.PACK_DISASSEMBLY) {
                val vm:app.markiro.handheld.feature.disassembly.PackDisassemblyViewModel=hiltViewModel()
                val step by vm.step.collectAsStateWithLifecycle()
                val back={
                    when(step){
                        app.markiro.handheld.feature.disassembly.PackDisassemblyStep.Loading -> Unit
                        is app.markiro.handheld.feature.disassembly.PackDisassemblyStep.Reason,is app.markiro.handheld.feature.disassembly.PackDisassemblyStep.Confirm -> vm.reset()
                        else -> {nav.popBackStack();Unit}
                    }
                }
                BackHandler { back() }
                app.markiro.handheld.feature.disassembly.PackDisassemblyScreen(step,back,vm::chooseReason,vm::confirm,vm::retry,vm::reset,vm::archive)
            }
            composable(Routes.PALLETS) {
                val vm: app.markiro.handheld.feature.pallets.PalletsViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                val profiles by vm.printerProfiles.collectAsStateWithLifecycle()
                val closeDestination by vm.closeDestination.collectAsStateWithLifecycle()
                var choosingPalletPrinter by remember { mutableStateOf(false) }
                val leave = { nav.popBackStack(Routes.HUB, inclusive = false); Unit }
                // The view model outlives this composable: its back-stack entry
                // keeps it alive while the pallet-disassemble route is on top,
                // and the scanner is one app-wide flow, so it has to be told
                // when this mode stops owning scans.
                DisposableEffect(Unit) {
                    vm.setScanning(true)
                    onDispose { vm.setScanning(false) }
                }
                // Back dismisses what is on top of the mode first -- the printer
                // chooser, then a closed pallet's label, then the early-close
                // question -- and only then leaves. Otherwise one press would drop
                // an unresolved label, or leave the mode from behind the chooser.
                // A print in flight is the one thing Back cannot dismiss: the close
                // is still running and would put its own outcome straight back on
                // the screen, so the press would look like a stuck button.
                BackHandler(enabled = true) {
                    when {
                        choosingPalletPrinter -> choosingPalletPrinter = false
                        state.closeStep is PalletCloseStep.Printing -> Unit
                        state.closeStep != PalletCloseStep.Idle -> vm.dismissClose()
                        state.confirmEarlyClose -> vm.cancelEarlyClose()
                        else -> leave()
                    }
                }
                app.markiro.handheld.feature.pallets.PalletsRoute(
                    state,
                    app.markiro.handheld.feature.pallets.PalletsCallbacks(
                        onBack = leave,
                        onRemove = vm::remove,
                        onEarlyClose = vm::requestEarlyClose,
                        onCancelEarlyClose = vm::cancelEarlyClose,
                        onConfirmEarlyClose = vm::confirmEarlyClose,
                        onAcknowledge = vm::acknowledge,
                        onReprint = vm::reprint,
                        onRefresh = vm::refresh,
                        onDisassemble = { nav.navigate(Routes.PALLETS_DISASSEMBLE) },
                        onOrder = vm::selectOrder,
                        close = PalletCloseCallbacks(
                            onRetry = { vm.retryPrint() },
                            onOtherPrinter = { choosingPalletPrinter = true },
                            onDefer = vm::deferLabel,
                            onConfirmPrinted = vm::confirmPrinted,
                            onDismiss = vm::dismissClose,
                        ),
                    ),
                    destinationLabel = closeDestination,
                )
                // A dead printer must not strand a closed pallet: the label is
                // reprintable on any profile this device knows.
                if (choosingPalletPrinter) {
                    PrinterChoiceScreen(
                        PrintPurpose.PALLET, profiles, null, { choosingPalletPrinter = false },
                        allowUnassigned = false, onManage = { nav.navigate(Routes.PRINTER_GRAPH) },
                    ) { id ->
                        if (id != null) vm.retryPrint(id)
                        choosingPalletPrinter = false
                    }
                }
            }
            composable(Routes.WRITEOFF) {
                val vm: app.markiro.handheld.feature.writeoff.WriteoffViewModel = hiltViewModel()
                vm.grantDenial.Dialog()
                val state by vm.state.collectAsStateWithLifecycle()
                val leave = { nav.popBackStack(Routes.HUB, inclusive = false); Unit }
                BackHandler(enabled = true) { if (!vm.back()) leave() }
                app.markiro.handheld.feature.writeoff.WriteoffRoute(
                    state,
                    onBack = leave,
                    onHistory = { nav.navigate(Routes.WRITEOFF_HISTORY) },
                    onRemove = vm::remove,
                    onNext = vm::next,
                    onSelectReason = vm::selectReason,
                    onToConfirm = vm::toConfirm,
                    onConfirm = vm::confirm,
                    onStepBack = { vm.back() },
                    onAnother = vm::startAnother,
                    onDismissDiscard = vm::dismissDiscard,
                )
            }
            composable(Routes.WRITEOFF_HISTORY) {
                val vm: app.markiro.handheld.feature.writeoff.WriteoffHistoryViewModel = hiltViewModel()
                val rows by vm.rows.collectAsStateWithLifecycle()
                app.markiro.handheld.feature.writeoff.WriteoffHistoryScreen(rows) { nav.popBackStack() }
            }
            composable(Routes.SHIFTS) {
                val vm: ShiftListViewModel = hiltViewModel()
                DisposableEffect(Unit) {
                    vm.setScanning(true)
                    onDispose { vm.setScanning(false) }
                }
                vm.grantDenial.Dialog()
                val state by vm.state.collectAsStateWithLifecycle()
                LaunchedEffect(Unit) {
                    vm.events.collect { event ->
                        when (event) {
                            is ShiftListEvent.Entered -> nav.navigate(Routes.work(event.shiftId)) { popUpTo(Routes.HUB) }
                        }
                    }
                }
                ShiftListScreen(
                    state,
                    ShiftListCallbacks(
                        onBack = { nav.popBackStack() },
                        onContinue = vm::continueCurrent,
                        onSelect = vm::select,
                        onExpandOthers = vm::expandOthers,
                        onSelectOther = vm::selectOther,
                        onConfirmOther = vm::confirmOther,
                        onDismiss = vm::dismissDialog,
                        onRefresh = vm::refresh,
                        onCreate = { nav.navigate(Routes.CREATE_SHIFT) { launchSingleTop = true } },
                    ),
                )
            }
            composable(Routes.CREATE_SHIFT) {
                val vm: CreateShiftViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                LaunchedEffect(vm) {
                    vm.entries.collect { id -> nav.navigate(Routes.work(id)) { popUpTo(Routes.HUB) } }
                }
                CreateShiftScreen(state, CreateShiftCallbacks(
                    onBack = { vm.leave { nav.popBackStack() } },
                    onReload = vm::reload,
                    onSubmit = vm::submit,
                    onSelect = vm::select,
                    onEdit = vm::edit,
                    onProductScanning = vm::setProductScanning,
                ))
            }
            composable(Routes.WORK) { entry ->
                val vm: WorkViewModel = hiltViewModel()
                vm.grantDenial.Dialog()
                // The view model outlives this composable: its back-stack entry
                // keeps it alive while the exception routes are on top. The
                // scanner is one app-wide flow, so it has to be told when the
                // work screen stops owning scans -- otherwise a box label
                // scanned to disassemble is recorded here as a bad code too.
                DisposableEffect(Unit) {
                    vm.setScanning(true)
                    onDispose { vm.setScanning(false) }
                }
                val state by vm.state.collectAsStateWithLifecycle()
                val closeStep by vm.closeStep.collectAsStateWithLifecycle()
                val palletCloseStep by vm.palletCloseStep.collectAsStateWithLifecycle()
                val duplicateStep by vm.duplicateStep.collectAsStateWithLifecycle()
                val profiles by vm.printerProfiles.collectAsStateWithLifecycle()
                val destinations by vm.printDestinations.collectAsStateWithLifecycle()
                val duplicateJob by vm.duplicateJob.collectAsStateWithLifecycle()
                var choosingPrinter by remember { mutableStateOf<PrintPurpose?>(null) }
                var duplicateReplacement by remember(duplicateStep.jobId()) { mutableStateOf<String?>(null) }
                val planPrompt by vm.planPrompt.collectAsStateWithLifecycle()
                val shiftId = entry.arguments?.getString("shiftId").orEmpty()
                val assembly by vm.assembly.collectAsStateWithLifecycle()
                val leave = {
                    vm.leave()
                    nav.popBackStack(Routes.HUB, inclusive = false)
                    Unit
                }
                val printScreenOpen = closeStep != BoxCloseStep.Idle ||
                    palletCloseStep != PalletCloseStep.Idle || duplicateStep != DuplicateStep.Idle
                val awaitingConfirmation = (closeStep as? BoxCloseStep.Printed)?.awaitingConfirmation == true
                val closeShift = {
                    if (!printScreenOpen && choosingPrinter == null) nav.navigate(Routes.close(shiftId))
                }
                if (palletCloseStep.closedPallet() == null && !awaitingConfirmation) {
                    if (state.shift?.setItemsJson != null) SetAssemblyScreen(
                        state, assembly, onLeave = leave, onClose = closeShift,
                        onRemove = vm::removeSetItem,
                    ) else WorkScreen(
                        state,
                        WorkCallbacks(
                            onLeave = leave,
                            onClose = closeShift,
                            onConflicts = { nav.navigate(Routes.conflicts(shiftId)) },
                            onCloseBoxEarly = vm::closeEarly,
                            onRequestEarlyBoxClose = vm::requestEarlyBoxClose,
                            onConfirmEarlyBoxClose = vm::confirmEarlyBoxClose,
                            onCancelEarlyBoxClose = vm::cancelEarlyBoxClose,
                            onRefreshPool = vm::refreshPool,
                            onLabelQueue = { nav.navigate(Routes.LABEL_QUEUE) },
                            onExceptions = { nav.navigate(Routes.exceptions(shiftId)) },
                            onRequestEarlyPalletClose = vm::requestEarlyPalletClose,
                            onConfirmEarlyPalletClose = vm::confirmEarlyPalletClose,
                            onCancelEarlyPalletClose = vm::cancelEarlyPalletClose,
                        ),
                    )
                }
                // Drawn over the work screen rather than as a route of its own, so
                // the fill grid underneath is not rebuilt between boxes.
                val visibleBoxStep = closeStep
                if (visibleBoxStep != BoxCloseStep.Idle) {
                    BoxCloseScreen(
                        visibleBoxStep,
                        BoxCloseCallbacks(
                            onRetry = { vm.retryPrint() },
                            onOtherPrinter = { choosingPrinter = PrintPurpose.BOX },
                            onDefer = vm::deferLabel,
                            onConfirmPrinted = vm::confirmPrinted,
                            onDismiss = { vm.dismissClose(visibleBoxStep) },
                        ),
                        destinationLabel = destinations.firstOrNull { it.purpose == "box" && it.attemptId == "initial" && it.jobId == closeStep.closedBox()?.boxId }?.printer?.name,
                    )
                }
                if (closeStep == BoxCloseStep.Idle && palletCloseStep != PalletCloseStep.Idle) {
                    PalletCloseScreen(
                        palletCloseStep,
                        PalletCloseCallbacks(
                            onRetry = { vm.retryPalletPrint() },
                            onOtherPrinter = { choosingPrinter = PrintPurpose.PALLET },
                            onDefer = vm::deferPalletLabel,
                            onConfirmPrinted = vm::confirmPalletPrinted,
                            onDismiss = vm::dismissPalletClose,
                        ),
                        destinationLabel = destinations.firstOrNull { it.purpose == "pallet" && it.attemptId == "initial" && it.jobId == palletCloseStep.closedPallet()?.palletId }?.printer?.name,
                        confirmDelivery = true,
                    )
                }
                BackHandler(enabled = choosingPrinter != null || palletCloseStep.closedPallet() != null || awaitingConfirmation) {
                    choosingPrinter = null
                }
                // Verification owns the full screen while the work route keeps receiving scans.
                if (duplicateStep != DuplicateStep.Idle) {
                    DuplicateScreen(
                        duplicateStep,
                        DuplicateCallbacks(
                            onRetry = vm::retryDuplicate,
                            onReprint = { reason -> vm.reprintDuplicate(reason, duplicateReplacement); duplicateReplacement = null },
                            onOtherPrinter = { choosingPrinter = PrintPurpose.DUPLICATE },
                            onScanAgain = vm::dismissDuplicate,
                            onDismiss = vm::dismissDuplicate,
                            onSkip = vm::skipDuplicateVerification,
                        ),
                        destinationLabel = destinations.firstOrNull { it.purpose == "duplicate" && it.jobId == duplicateStep.jobId() && it.attemptId == duplicateJob?.attemptId }?.printer?.name,
                        replacementLabel = profiles.firstOrNull { it.id == duplicateReplacement }?.name,
                    )
                }
                choosingPrinter?.let { purpose ->
                    val candidates = if (purpose == PrintPurpose.DUPLICATE) profiles.filter {
                        it.language == duplicateJob?.language && it.dpi == duplicateJob?.dpi
                    } else profiles
                    PrinterChoiceScreen(purpose, candidates, null, { choosingPrinter = null }, allowUnassigned = false,
                        onManage = { nav.navigate(Routes.PRINTER_GRAPH) }) { id ->
                        if (id != null) when (purpose) {
                            PrintPurpose.BOX -> vm.retryPrint(id)
                            PrintPurpose.PALLET -> vm.retryPalletPrint(id)
                            PrintPurpose.DUPLICATE -> duplicateReplacement = id
                        }
                        choosingPrinter = null
                    }
                }
                if (planPrompt && !printScreenOpen && assembly.draft.isEmpty() && choosingPrinter == null) {
                    PlanReachedScreen(
                        total = state.total,
                        plan = state.plan ?: 0,
                        onClose = {
                            vm.dismissPlanPrompt()
                            closeShift()
                        },
                        onContinue = vm::dismissPlanPrompt,
                    )
                }
            }
            composable(Routes.EXCEPTIONS) { entry ->
                val shiftId = entry.arguments?.getString("shiftId").orEmpty()
                val vm: ExceptionsViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                ExceptionsScreen(
                    state,
                    ExceptionsCallbacks(
                        onBack = { nav.popBackStack() },
                        onDisassemble = { nav.navigate(Routes.disassemble(shiftId)) },
                        onDisassemblePallet = { nav.navigate(Routes.palletDisassemble(shiftId)) },
                        onReprint = { nav.navigate(Routes.reprintLabel(shiftId)) },
                        onClear = vm::startClear,
                        onUndo = vm::startUndo,
                        onConfirm = vm::confirm,
                        onDismiss = vm::dismiss,
                    ),
                )
            }
            composable(Routes.DISASSEMBLE) {
                val vm: DisassembleViewModel = hiltViewModel()
                val step by vm.step.collectAsStateWithLifecycle()
                DisassembleScreen(
                    step,
                    DisassembleCallbacks(
                        onBack = { nav.popBackStack() },
                        onReason = vm::chooseReason,
                        onConfirm = vm::confirm,
                        onCancel = vm::cancel,
                        onDone = { nav.popBackStack() },
                    ),
                )
            }
            // One screen, two routes: the shift-scoped one accepts only that
            // shift's pallets, the shift-less one any closed pallet of this
            // device. The view model reads `shiftId` from the route arguments,
            // so the shift-less entry simply has none.
            composable(Routes.PALLET_DISASSEMBLE) { PalletDisassembleRoute(nav) }
            composable(Routes.PALLETS_DISASSEMBLE) { PalletDisassembleRoute(nav) }
            composable(Routes.REPRINT) {
                val vm: ReprintViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                ReprintScreen(
                    state,
                    ReprintCallbacks(
                        onBack = { nav.popBackStack() },
                        onChooseLast = vm::chooseLast,
                        onReason = vm::chooseReason,
                        onCancel = vm::cancel,
                        onDone = { nav.popBackStack() },
                    ),
                )
            }
            composable(Routes.LABEL_QUEUE) {
                val vm: LabelQueueViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                LabelQueueScreen(
                    state,
                    LabelQueueCallbacks(
                        onBack = { nav.popBackStack() },
                        onPrintOne = vm::printOne,
                        onPrintAll = vm::printAll,
                        onResolveUnknown = vm::resolveUnknown,
                        onReroute = vm::reroute,
                        onManagePrinters = { nav.navigate(Routes.PRINTER_GRAPH) },
                    ),
                )
            }
            composable(Routes.HOST_QUEUE) {
                val vm: app.markiro.handheld.feature.settings.HostQueueViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                val context = androidx.compose.ui.platform.LocalContext.current
                LaunchedEffect(Unit) {
                    // The record goes out as text through the system's share sheet: the app keeps no file provider path for it.
                    vm.exports.collect { export ->
                        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(android.content.Intent.EXTRA_SUBJECT, export.fileName)
                            putExtra(android.content.Intent.EXTRA_TEXT, export.text)
                        }
                        context.startActivity(android.content.Intent.createChooser(send, context.getString(R.string.host_queue_support_title)).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                }
                app.markiro.handheld.feature.settings.HostQueueScreen(
                    state,
                    app.markiro.handheld.feature.settings.HostQueueCallbacks(
                        onBack = { nav.popBackStack() },
                        onSendNow = vm::sendNow,
                        onSupport = vm::exportForSupport,
                    ),
                )
            }
            composable(Routes.CLOSE) {
                val vm: CloseViewModel = hiltViewModel()
                vm.grantDenial.Dialog()
                val step by vm.step.collectAsStateWithLifecycle()
                CloseScreen(
                    step,
                    CloseCallbacks(
                        onConfirm = vm::confirm,
                        onCancel = { nav.popBackStack() },
                        onSelectReason = vm::selectReason,
                        onSubmitReason = vm::submitReason,
                        onDone = { nav.navigate(Routes.HUB) { popUpTo(Routes.HUB) { inclusive = true } } },
                    ),
                )
            }
            composable(Routes.CONFLICTS) {
                val vm: ConflictsViewModel = hiltViewModel()
                val rows by vm.rows.collectAsStateWithLifecycle()
                ConflictsScreen(rows, onBack = { nav.popBackStack() })
            }
            composable(Routes.INVENTORY) {
                val vm: InventoryListViewModel = hiltViewModel()
                vm.grantDenial.Dialog()
                val state by vm.state.collectAsStateWithLifecycle()
                LaunchedEffect(Unit) {
                    vm.events.collect { event ->
                        when (event) {
                            is InventoryListEvent.Entered -> nav.navigate(Routes.inventoryWork(event.inventoryId)) { popUpTo(Routes.HUB) }
                        }
                    }
                }
                InventoryListScreen(
                    state,
                    InventoryListCallbacks(
                        onBack = { nav.popBackStack() },
                        onContinue = vm::continueActive,
                        onSelect = vm::select,
                        onExpandOthers = vm::expandOthers,
                        onConfirmOther = vm::confirmOther,
                        onDismiss = vm::dismissDialog,
                        onRetry = vm::retry,
                        onRefresh = vm::refresh,
                    ),
                )
            }
            composable(Routes.INVENTORY_WORK) { entry ->
                val vm: InventoryWorkViewModel = hiltViewModel()
                vm.grantDenial.Dialog()
                val state by vm.state.collectAsStateWithLifecycle()
                val id = entry.arguments?.getString("inventoryId").orEmpty()
                InventoryWorkScreen(
                    state,
                    InventoryWorkCallbacks(
                        onLeave = { nav.navigate(Routes.inventoryLeave(id)) },
                        onToHub = { nav.navigate(Routes.HUB) { popUpTo(Routes.HUB) { inclusive = true } } },
                        onApplyDate = vm::applyDateAndAccept,
                        onAcceptAsIs = vm::acceptAsIs,
                        onSkip = vm::skipHeld,
                        onSetDate = vm::setDate,
                    ),
                )
            }
            composable(Routes.INVENTORY_LEAVE) {
                val vm: InventoryLeaveViewModel = hiltViewModel()
                val step by vm.step.collectAsStateWithLifecycle()
                InventoryLeaveScreen(
                    step,
                    onDone = { nav.navigate(Routes.HUB) { popUpTo(Routes.HUB) { inclusive = true } } },
                    onBack = { nav.popBackStack() },
                )
            }
            composable(Routes.SETTINGS) {
                val vm: SettingsViewModel = hiltViewModel()
                val grants: GrantStatusViewModel = hiltViewModel()
                val grantStatus by grants.status.collectAsStateWithLifecycle()
                val evidenceStatus by grants.evidenceStatus.collectAsStateWithLifecycle()
                // The system installer is an activity and the operator confirms it.
                val activity = LocalContext.current
                LaunchedEffect(vm) { vm.launchInstall.collect { activity.startActivity(it) } }
                val state by vm.state.collectAsStateWithLifecycle()
                val config by vm.config.collectAsStateWithLifecycle()
                SettingsScreen(
                    state,
                    config,
                    onBack = { nav.popBackStack() },
                    onScanner = { nav.navigate(Routes.SCANNER) },
                    onPrinter = { nav.navigate(Routes.PRINTER_GRAPH) },
                    onTheme = vm::setTheme,
                    onLanguage = vm::setLanguage,
                    onToggleSound = vm::toggleSound,
                    onVolume = vm::setVolume,
                    onToggleVibration = vm::toggleVibration,
                    onTest = vm::testSignal,
                    onCheckUpdate = vm::checkForUpdate,
                    onInstallUpdate = vm::installUpdate,
                    grantStatus = grantStatus,
                    evidenceStatus = evidenceStatus,
                    onRefreshGrants = grants::refresh,
                )
            }
            navigation(startDestination = Routes.PRINTER, route = Routes.PRINTER_GRAPH) {
                composable(Routes.PRINTER) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val state by vm.state.collectAsStateWithLifecycle()
                    val parent = remember(entry) { nav.getBackStackEntry(Routes.PRINTER_GRAPH) }
                    val templatesVm: app.markiro.handheld.feature.printer.PrinterTemplatesViewModel = hiltViewModel(parent)
                    PrinterListScreen(
                        state,
                        PrinterListCallbacks(
                            onBack = { nav.popBackStack() },
                            onAssignments = { nav.navigate(Routes.PRINTER_ASSIGNMENTS) },
                            onSelect = { id ->
                                templatesVm.beginChoice()
                                vm.select(id)
                                nav.navigate(Routes.PRINTER_PROFILE)
                            },
                            onEdit = { id -> vm.startEdit(id); nav.navigate(Routes.PRINTER_ADD) },
                            onTest = { id ->
                                vm.select(id)
                                vm.printTest(id)
                                nav.navigate(Routes.PRINTER_TEST)
                            },
                            onAdd = {
                                vm.startAdd(TransportKind.WIFI)
                                nav.navigate(Routes.PRINTER_ADD)
                            },
                        ),
                    )
                }
                composable(Routes.PRINTER_PROFILE) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val state by vm.state.collectAsStateWithLifecycle()
                    val parent = remember(entry) { nav.getBackStackEntry(Routes.PRINTER_GRAPH) }
                    val templatesVm: app.markiro.handheld.feature.printer.PrinterTemplatesViewModel = hiltViewModel(parent)
                    val templates by templatesVm.state.collectAsStateWithLifecycle()
                    val printer = state.selected
                    if (printer == null) {
                        app.markiro.handheld.core.design.AppBar(stringResource(R.string.printer_none), { nav.popBackStack() })
                    } else app.markiro.handheld.feature.printer.PrinterProfileScreen(
                        printer, app.markiro.handheld.core.print.PrinterRouting(state.printers, state.assignments), templates,
                        onBack = { nav.popBackStack() },
                        onEdit = { vm.startEdit(printer.id); nav.navigate(Routes.PRINTER_ADD) },
                        onTest = { vm.printTest(printer.id); nav.navigate(Routes.PRINTER_TEST) },
                        onTemplates = { purpose ->
                            templatesVm.beginChoice()
                            nav.navigate("settings/printer/template/${purpose.wire}")
                        },
                    )
                }
                composable(Routes.PRINTER_TEMPLATE) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val state by vm.state.collectAsStateWithLifecycle()
                    val parent = remember(entry) { nav.getBackStackEntry(Routes.PRINTER_GRAPH) }
                    val templatesVm: app.markiro.handheld.feature.printer.PrinterTemplatesViewModel = hiltViewModel(parent)
                    val templates by templatesVm.state.collectAsStateWithLifecycle()
                    LaunchedEffect(templatesVm) { templatesVm.savedEvents.collect { nav.popBackStack() } }
                    val purpose = PrintPurpose.entries.firstOrNull { it.wire == entry.arguments?.getString("purpose") }
                    val printer = state.selected
                    if (printer == null || purpose == null) {
                        app.markiro.handheld.core.design.AppBar(stringResource(R.string.printer_none), { nav.popBackStack() })
                    } else app.markiro.handheld.feature.printer.PrinterTemplateChooserScreen(
                        printer, purpose, templates, onBack = { nav.popBackStack() },
                        onSave = { id, spec -> templatesVm.save(printer.id, purpose, id, spec) }, onRefresh = templatesVm::refresh,
                    )
                }
                composable(Routes.PRINTER_ASSIGNMENTS) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val state by vm.state.collectAsStateWithLifecycle()
                    PrinterAssignmentsScreen(state, { nav.popBackStack() }, vm::assign)
                }
                composable(Routes.PRINTER_ADD) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val form by vm.addForm.collectAsStateWithLifecycle()
                    // A saved printer leaves the form, which has nothing left to show, and lands on
                    // the list where the new row is already selected.
                    LaunchedEffect(vm) {
                        vm.saved.collect { nav.popBackStack(Routes.PRINTER, inclusive = false) }
                    }
                    // The separate error screen explains how to troubleshoot a network address.
                    if (form.transport == TransportKind.WIFI && form.error == NotReadyReason.UNREACHABLE) {
                        PrinterErrorScreen(
                            form.host,
                            PrinterErrorCallbacks(
                                onBack = { nav.popBackStack() },
                                onRetry = vm::checkAndSave,
                                onEdit = { vm.editHost(form.host) },
                            ),
                        )
                    } else {
                        AddPrinterScreen(
                            form,
                            AddPrinterCallbacks(
                                onBack = { nav.popBackStack() },
                                onTransport = vm::setTransport,
                                onName = vm::editName,
                                onRemove = { form.id?.let(vm::remove); nav.popBackStack() },
                                onHost = vm::editHost,
                                onPort = vm::editPort,
                                onLanguage = vm::setLanguage,
                                onDpi = vm::setDpi,
                                onOutputMode = vm::setOutputMode,
                                onCheck = vm::checkAndSave,
                                // The form has to know it went to Bluetooth, or backing out of
                                // pairing returns to a screen still asking for a network address.
                                onBluetooth = {
                                    vm.setTransport(TransportKind.BLUETOOTH)
                                    nav.navigate(Routes.PRINTER_BLUETOOTH)
                                },
                            ),
                        )
                    }
                }
                composable(Routes.PRINTER_BLUETOOTH) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val state by vm.state.collectAsStateWithLifecycle()
                    LaunchedEffect(vm) { vm.saved.collect { nav.popBackStack(Routes.PRINTER, inclusive = false) } }
                    BluetoothPairScreen(
                        state,
                        BluetoothPairCallbacks(
                            onBack = { nav.popBackStack() },
                            onSearchAgain = vm::loadPairedDevices,
                            onPick = vm::pickPairedDevice,
                        ),
                    )
                }
                composable(Routes.PRINTER_TEST) { entry ->
                    val vm = printerViewModel(nav, entry)
                    val step by vm.testStep.collectAsStateWithLifecycle()
                    val state by vm.state.collectAsStateWithLifecycle()
                    val printer = state.selected
                    TestPrintScreen(
                        step,
                        printer?.let { PrinterLanguage.fromWire(it.language) } ?: PrinterLanguage.ZPL,
                        printer?.dpi ?: 203,
                        TestPrintCallbacks(
                            onBack = {
                                vm.dismissTest()
                                nav.popBackStack()
                            },
                            onConfirm = {
                                vm.confirmTestPrinted()
                                nav.popBackStack()
                            },
                            onRetry = vm::retryTest,
                        ),
                    )
                }
            }
            composable(Routes.SCANNER) {
                val vm: SettingsViewModel = hiltViewModel()
                val state by vm.state.collectAsStateWithLifecycle()
                ScannerSettingsScreen(
                    state,
                    onBack = { nav.popBackStack() },
                    onSource = vm::setSource,
                    onProfile = vm::setProfile,
                    onDebugScan = vm::submitDebugScan,
                    onCustomProfile = vm::setCustomProfile,
                )
            }
        }
    }
}

/**
 * One view model for every printer destination. Each destination would otherwise get its own, so the
 * screen that prints and the screen that shows the outcome would watch different state and the test
 * print would appear to hang forever.
 */
@Composable
private fun printerViewModel(nav: NavHostController, entry: NavBackStackEntry): PrinterViewModel {
    val parent = remember(entry) { nav.getBackStackEntry(Routes.PRINTER_GRAPH) }
    return hiltViewModel(parent)
}

/**
 * The pallet-disassemble screen, mounted on both of its routes.
 *
 * Identical wiring either way: the only difference between them is whether the
 * route carries a `shiftId`, which the view model reads for itself.
 */
@Composable
private fun PalletDisassembleRoute(nav: NavHostController) {
    val vm: PalletDisassembleViewModel = hiltViewModel()
    val step by vm.step.collectAsStateWithLifecycle()
    // Reason and Confirm apply nothing yet, so hardware Back steps back to the
    // scan rather than leaving the flow -- the same shape `cancel()` already
    // gives the on-screen «Отмена». Any other step pops the route as usual.
    BackHandler(enabled = true) {
        when (step) {
            is PalletDisassembleStep.Reason, is PalletDisassembleStep.Confirm -> vm.cancel()
            else -> nav.popBackStack()
        }
    }
    PalletDisassembleScreen(
        step,
        PalletDisassembleCallbacks(
            onBack = { nav.popBackStack() },
            onReason = vm::chooseReason,
            onConfirm = vm::confirm,
            onCancel = vm::cancel,
            onDone = { nav.popBackStack() },
        ),
    )
}
