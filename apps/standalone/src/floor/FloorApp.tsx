import { z } from "zod";
import type { PoolClient } from "./work/pool.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";

import type { SignalTone } from "@markiro/ui";

import {
  shellActionFor,
  type FloorNotice,
  type FloorSession,
  type ShellAction,
  type SyncState,
} from "../app/shell.js";
import type { HostApi } from "../host/api.js";
import { HostError } from "../host/client.js";
import type { PalletIssuer } from "../host/pallet-assembly.js";
import type {
  DeviceLicense,
  WarehouseLookup,
  WarehouseLookupResult,
  PalletSheets,
  CodeCheck,
  DeviceShift,
  DeviceShiftCreate,
  DeviceStatus,
  EnteredShift,
  HostStatus,
  ShiftEnter,
  SsccBlock,
  SsccBlockRequest,
} from "../host/protocol.js";
import type { SystemAwake } from "../hardware/awake.js";
import type { HardwareApi } from "../hardware/hardware.js";
import type { LocalExecutor } from "../local/executor.js";
import { createOperatorIdleLock, OPERATOR_IDLE_TIMEOUT_MS } from "./idle-lock.js";
import type { RenderLabel } from "./print/print-jobs.js";
import type { PrintRuntime } from "./print/print-runtime.js";
import type { ScanSource } from "./scan-source.js";
import { shortId } from "./setup/setup-parts.js";
import { InShiftUpdateEntry } from "../update/floor-update-entry-context.js";
import { WorkstationSetup } from "./setup/WorkstationSetup.js";
import {
  DEFAULT_SOUND,
  readWorkstationSettings,
  soundLevel,
} from "./setup/workstation-settings.js";
import { NewShift } from "./shifts/NewShift.js";
import { readShiftCopy, readStoredWork, type WorkShift } from "./shifts/shift-copies.js";
import { QueueScreen } from "./queue/QueueScreen.js";
import { ShiftList } from "./shifts/ShiftList.js";
import { markLeave } from "./shifts/shift-participation.js";
import { rejoinLeftPart } from "./shifts/shift-rejoin.js";
import { readOperatorCopy } from "./sign-in.js";
import { createWorkGate } from "./work-gate.js";
import { playSignalTone } from "./work/signal-sound.js";
import { useScannerIndicator } from "./scanner-indicator.js";
import { WarehouseScreen } from "./warehouse/WarehouseScreen.js";
import { WarehouseOperations } from "./warehouse/WarehouseOperations.js";
import { PalletAssemblyScreen } from "./pallet-assembly/PalletAssemblyScreen.js";
import { assemblyIssuer } from "./pallet-assembly/assembly-print.js";
import { createPalletAssemblyStore } from "./pallet-assembly/store.js";
import { applyPalletRegistryPage, readPalletRegistryState } from "./pallet-assembly/registry.js";
import { syncPalletBoxRegistry } from "./pallet-assembly/registry-sync.js";

import { createBlockSupply } from "./work/block-supply.js";
import { SetWorkScreen } from "./work/SetWorkScreen.js";
import { WorkScreen, type WorkScreenProps } from "./work/WorkScreen.js";

/**
 * Why the operator leaves the shift: back to the list, a sign-out, another
 * line, or the workstation setup from a label's recovery (plan 2a7), which
 * comes back to the shift. A shift the office closed is no reason: it is
 * finished on the work screen (plan 2a8).
 */
type Leave =
  | { kind: "list" }
  | { kind: "sign_out"; notice: FloorNotice | null }
  | { kind: "line_changed" }
  | { kind: "setup"; shift: WorkShift }
  // From the warehouse reprint to the workstation setup, and back to its session (plan СКЛ).
  | { kind: "warehouse_setup" }
  | { kind: "pallet_assembly_setup" }
  | { kind: "warehouse_menu" };

/**
 * The floor's screens; in the work of a shift, `officeClosed` says the
 * office closed the shift after this station entered it (plan 2a8).
 */
type FloorView =
  | { kind: "list" }
  | { kind: "new_shift" }
  | { kind: "work"; shift: WorkShift; leaving: boolean; officeClosed: boolean }
  // The warehouse reprint (plan СКЛ): no shift, its work gated like a shift's.
  | { kind: "warehouse"; leaving: boolean }
  | { kind: "warehouse_menu" }
  | { kind: "pallet_assembly"; leaving: boolean }
  | { kind: "setup"; back: WorkShift | "warehouse" | "pallet_assembly" | null }
  // The queue of what was not sent (plan ОЧ).
  | { kind: "queue" };

export interface FloorAppProps {
  operator: FloorSession;
  local: LocalExecutor;
  /** The pairing and the station's line. */
  device: DeviceStatus;
  link: HostStatus | null;
  sync: SyncState;
  /** `ShellState.shiftReads`. */
  shiftReads: { done: number; failed: boolean };
  /** `ShellState.outboxVersion`: the list reads its copies again after every write and receipt. */
  outboxVersion?: number;
  /** The office moved the station to another line, and the move waits for the work (`pendingDevice`). */
  lineChangePending: boolean;
  /**
   * The host refused this device, or another host answers at its address, while
   * the operator works (`pendingRejection`, `pendingOtherHost`; question В8):
   * the link is stopped, and the work screen asks the host nothing.
   */
  rejectionPending: boolean;
  /** The site's license as the station last heard it (`useStationLicense`, plan ЛЦ-3). */
  license?: DeviceLicense | null;
  /** `HostApi.enterShift`. */
  enter: (shiftId: string, enter: ShiftEnter) => Promise<EnteredShift>;
  /** `HostApi.createDeviceShift`. */
  create: (create: DeviceShiftCreate) => Promise<DeviceShift>;
  /** `HostApi.checkCode`: the work screen's check of a code on the host. */
  checkCode: (codeHash: string, aggregation?: boolean) => Promise<CodeCheck>;
  /** `HostApi.requestSsccBlock`: the work screen's serials for its boxes. */
  poolApi?: PoolClient | undefined;
  requestBlock: (request: SsccBlockRequest) => Promise<SsccBlock>;
  /** `HostApi.warehouseLookup` (plan СКЛ); none — the list offers no warehouse reprint. */
  warehouseLookup?: (lookup: WarehouseLookup) => Promise<WarehouseLookupResult>;
  getBoxRegistry?: HostApi["getBoxRegistry"];
  /** `HostApi.getDevicePalletSheets`: the A4 sheets of a pallet's warehouse reprint (beta 3.2); none — no sheet is offered. */
  palletSheets?: (productId?: string) => Promise<PalletSheets>;
  /** The link's delivery of the outbox, asked after every local write (`useHostLink`). */
  requestFacts: () => void;
  /** The link's read of the shifts, asked by the work screen of a shared shift (plan 2b); none — not asked. */
  requestShifts?: () => void;
  /** The link's sending of the pauses (plan 2b), asked after «Выйти из смены»; none — they wait. */
  requestLeaves?: () => void;
  /** The floor's scanner: a new shift's product is chosen by a scan. */
  source: ScanSource;
  /** The app's printers (plan 2a7). */
  printing: PrintRuntime;
  /** The shell's printers and scanners, for the workstation setup. */
  hardware: HardwareApi;
  /** Keeps the computer awake while a work screen is open. */
  awake: SystemAwake;
  /** How a label is rendered; tests give their own. */
  render?: RenderLabel;
  /** Nobody touched the station this long: the operator is signed out. */
  idleTimeoutMs?: number;
  /** The work screen of a shift; tests give their own. */
  workScreen?: ComponentType<WorkScreenProps>;
  dispatch: (action: ShellAction) => void;
  /** `null` is the operator's own «Сменить оператора». */
  onSignOut: (notice: FloorNotice | null) => void;
  /**
   * Hands the shell the operator's own sign-out while this floor is on screen
   * (`null` once it is gone): «Сменить оператора» stands in the status bar, as
   * on the cloud station, and the leave waits for the work as every leave does.
   */
  onSignOutReady?: (signOut: (() => void) | null) => void;
}

/**
 * The floor after an operator signed in (stage 2a spec §5.1): the shifts of
 * the line, the queue of what was not sent (plan ОЧ) and the work screen of the
 * one entered, as a small machine of its
 * own like the cloud station's. It belongs to one session (`App` keys it by
 * the session), so nothing of one operator's screen outlives their sign-out.
 *
 * Leaving the shift — back to the list, a sign-out (the operator's own, idle,
 * removed by the host), another line — waits
 * for the work the screen tracks (`createWorkGate`), then tells the shell
 * (`work_left`), which is when a refusal of this device or a line change that
 * waited for the work takes the floor. The idle wait and the check of the
 * operator after a sync run for the whole session; the check also brings a
 * new name or role (`operator_refreshed`), without a new session.
 */
export function FloorApp({
  operator,
  local,
  device,
  link,
  sync,
  shiftReads,
  requestShifts,
  outboxVersion = 0,
  lineChangePending,
  rejectionPending,
  license = null,
  enter,
  create,
  checkCode,
  poolApi,
  requestBlock,
  warehouseLookup,
  getBoxRegistry,
  palletSheets,
  requestFacts,
  requestLeaves,
  source,
  printing,
  hardware,
  awake,
  render,
  idleTimeoutMs = OPERATOR_IDLE_TIMEOUT_MS,
  workScreen: Work = WorkScreen,
  dispatch,
  onSignOut,
  onSignOutReady,
}: FloorAppProps) {
  const { hostId, deviceId, lineId } = device;
  const { sessionId } = operator;
  // A refusal that waits for the operator stops the link: nothing more goes to that host.
  const online = link?.state === "online" && !rejectionPending;
  // The scanner as the header says it: the warehouse reprint makes the typed code its main way in when it is away.
  const scannerState = useScannerIndicator(hardware.watchScanners);
  const [view, setView] = useState<FloorView>({ kind: "list" });
  const [palletHostUnsupported, setPalletHostUnsupported] = useState(false);
  // How many times an entry was turned back on the list: it reads its copies
  // again, for those it showed are the ones the entry found out of date.
  const [turnedBack, setTurnedBack] = useState(0);
  // One gate for the life of the floor: `useMemo` may be recomputed, a state is kept.
  const [gate] = useState(createWorkGate);
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The view and the callbacks as the last commit has them, for timers and
  // answers that land later.
  const current = useRef({ view, onSignOut, dispatch, requestLeaves, requestShifts, online });
  useLayoutEffect(() => {
    current.current = { view, onSignOut, dispatch, requestLeaves, requestShifts, online };
  });
  // What the leave that waits for the work ends in; `null` when none waits.
  const standing = useRef<Leave | null>(null);
  // True from the moment a leave from a shift's work is asked for until the
  // next shift is entered. The render's `leaving` lags behind a leave that a
  // timer or an answer started, and a scan taken in between would be written
  // after the gate had drained; the work screen asks this at once.
  const ending = useRef(false);
  const isLeaving = useCallback(() => ending.current, []);

  const finish = useCallback((leave: Leave) => {
    if (leave.kind === "sign_out") {
      current.current.onSignOut(leave.notice);
      return;
    }
    // Back to the list, also after another line: `work_left` already moved the
    // station and ended the session, which takes this floor away, unless the
    // office moved the station back meanwhile. The shell then no longer holds
    // the operator in a shift, and the screen must not show one.
    if (leave.kind === "setup") {
      setView({ kind: "setup", back: leave.shift });
      return;
    }
    if (leave.kind === "warehouse_setup") {
      setView({ kind: "setup", back: "warehouse" });
      return;
    }
    if (leave.kind === "pallet_assembly_setup") {
      setView({ kind: "setup", back: "pallet_assembly" });
      return;
    }
    if (leave.kind === "warehouse_menu") {
      setView({ kind: "warehouse_menu" });
      return;
    }
    setView({ kind: "list" });
  }, []);

  /** Leaves the work (or, outside it, the floor) once its tracked work has settled. */
  const leave = useCallback(
    (reason: Leave) => {
      const from = current.current.view.kind;
      // The shift whose part «Выйти из смены» or a move to another line pauses (plan 2b).
      const leaving = current.current.view;
      const pausedShift = leaving.kind === "work" ? leaving.shift.copy.id : null;
      // The warehouse reprint's work is tracked by the same gate as a shift's (N9),
      // but it is no shift: the shell is told of no work entered or left.
      if (from !== "work" && from !== "warehouse" && from !== "pallet_assembly") {
        finish(reason);
        return;
      }
      ending.current = true;
      const waiting = standing.current;
      if (waiting !== null) {
        // A sign-out outranks the leave that waits (the idle lock fires once
        // and then waits for nothing more): it is where that leave ends.
        if (reason.kind === "sign_out" && waiting.kind !== "sign_out") {
          standing.current = reason;
        }
        return;
      }
      standing.current = reason;
      setView((now) =>
        now.kind === "work" || now.kind === "warehouse" || now.kind === "pallet_assembly"
          ? { ...now, leaving: true }
          : now,
      );
      void gate.drain().then(() => {
        const ending = standing.current ?? reason;
        standing.current = null;
        // Plan 2b (spec §5 «Выход из смены»): the operator's own exit and a move to another line
        // free this station's slot; a sign-out does not — the next operator goes on here. The
        // pause is written after the work drained and goes when the link can.
        if (pausedShift !== null && (ending.kind === "list" || ending.kind === "line_changed")) {
          void markLeave(local, { hostId, deviceId }, pausedShift, new Date().toISOString()).then(
            (marked) => {
              if (marked) current.current.requestLeaves?.();
            },
            // The slot stays held until the next exit or the office's close; nothing else waits on it.
            () => undefined,
          );
        }
        if (!alive.current) return;
        if (from === "work") current.current.dispatch({ type: "work_left", sessionId });
        finish(ending);
      });
    },
    [finish, gate, sessionId, local, hostId, deviceId],
  );

  useLayoutEffect(() => {
    if (onSignOutReady === undefined) return undefined;
    onSignOutReady(() => leave({ kind: "sign_out", notice: null }));
    return () => onSignOutReady(null);
  }, [onSignOutReady, leave]);

  const idle = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    idle.current = () => leave({ kind: "sign_out", notice: "idle" });
  });
  const lock = useMemo(
    () =>
      createOperatorIdleLock({
        target: window,
        timeoutMs: idleTimeoutMs,
        onIdle: () => idle.current(),
      }),
    [idleTimeoutMs],
  );
  useEffect(() => {
    lock.start();
    return () => lock.stop();
  }, [lock]);

  // After every sync: the operator the host turned off is signed out; a new
  // name or role is shown. A copy that cannot be read signs nobody out.
  useEffect(() => {
    if (sync.synced === 0) return;
    let cancelled = false;
    readOperatorCopy({ local, pairing: { hostId, deviceId }, now: Date.now }, operator.id).then(
      (copy) => {
        if (cancelled) return;
        if (copy.kind === "absent") leave({ kind: "sign_out", notice: "removed" });
        if (copy.kind === "present") {
          current.current.dispatch({
            type: "operator_refreshed",
            sessionId,
            name: copy.name,
            role: copy.role,
          });
        }
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [local, hostId, deviceId, operator.id, sessionId, sync.synced, leave]);

  // After every read of the host's list: a shift the office closed while the
  // operator works in it stays on screen to be finished (plan 2a8) — the box
  // on the line closes with its label, and the station closes the shift —
  // but it takes no new code. Leaving at once would strand the box and its
  // label; the host takes what follows and marks the shift late.
  const workShiftId = view.kind === "work" ? view.shift.copy.id : null;
  useEffect(() => {
    if (workShiftId === null || shiftReads.done === 0) return;
    let cancelled = false;
    readShiftCopy(local, { hostId, deviceId }, workShiftId).then(
      (copy) => {
        if (cancelled || copy === null) return;
        if (copy.status === "closed" && copy.localState === null) {
          setView((now) =>
            now.kind === "work" && now.shift.copy.id === copy.id
              ? { ...now, officeClosed: true }
              : now,
          );
        }
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [local, hostId, deviceId, workShiftId, shiftReads.done]);

  // Another line waits for the work (question В9): leave the shift for it.
  useEffect(() => {
    if (lineChangePending && workShiftId !== null) leave({ kind: "line_changed" });
  }, [lineChangePending, workShiftId, leave]);

  const entered = useCallback(
    (shift: WorkShift) => {
      const { copy } = shift;
      // An entry's late answer can land on a shift this station is closing, or
      // one that is neither active nor closed by the office: no work screen,
      // and so no scan, for it. The shell is not told of work. A shift the
      // office closed since is entered to be finished, without new codes
      // (plan 2a8).
      if ((copy.status !== "active" && copy.status !== "closed") || copy.localState !== null) {
        setView({ kind: "list" });
        setTurnedBack((times) => times + 1);
        return;
      }
      current.current.dispatch({ type: "work_entered", sessionId, shiftId: copy.id });
      ending.current = false;
      setView({
        kind: "work",
        shift,
        leaving: false,
        officeClosed: copy.status === "closed",
      });
    },
    [sessionId],
  );
  // The level of the verdict tones: the workstation's sound setting, read
  // when the floor opens and again after the setup stores it. The work screen
  // asks it when a tone plays, so a change is heard at once.
  const toneLevel = useRef(soundLevel(DEFAULT_SOUND));
  useEffect(() => {
    let cancelled = false;
    readWorkstationSettings(local).then(
      (settings) => {
        if (!cancelled) toneLevel.current = soundLevel(settings.sound);
      },
      // Unreadable settings keep the default level: the tones stay audible.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [local]);
  const signal = useCallback((tone: SignalTone) => {
    playSignalTone(tone, undefined, toneLevel.current);
  }, []);

  // Back from the setup to the shift it was opened from. The shift is read
  // again: the office may have closed it meanwhile, and the setup has no
  // eyes on the host's list. A shift that cannot be read again is left for the list.
  const returning = useRef(false);
  const backFromSetup = useCallback(
    (back: WorkShift | "warehouse" | "pallet_assembly" | null) => {
      if (back === null) {
        setView({ kind: "list" });
        return;
      }
      if (back === "warehouse" || back === "pallet_assembly") {
        ending.current = false;
        setView({ kind: back, leaving: false });
        return;
      }
      if (returning.current) return;
      returning.current = true;
      void readStoredWork(local, { hostId, deviceId }, back.copy.id)
        .then(
          (stored) => (stored.kind === "ready" ? stored.shift : null),
          () => null,
        )
        .then((shift) => {
          returning.current = false;
          if (!alive.current) return;
          if (shift === null) setView({ kind: "list" });
          else entered(shift);
        });
    },
    [local, hostId, deviceId, entered],
  );
  const hostError = useCallback((error: unknown) => {
    const action = shellActionFor(error, null);
    if (action !== null) current.current.dispatch(action);
  }, []);
  // Plan 2b (final review I1): the shift this station works may be `left` on the host — the
  // operator left it with the link up and continued it offline, or a pause in flight freed the
  // slot after the entry. With the link up, after every read of the host's list and when the link
  // comes back, the station takes its slot again (`rejoinLeftPart`); the work is tracked by the
  // gate, so a leave drains it before its pause is written. A full line changes nothing and the
  // work screen says so; the next read tries again. A return in flight is not started twice.
  const rejoinShiftId =
    view.kind === "work" && !view.leaving && !view.officeClosed ? view.shift.copy.id : null;
  const rejoining = useRef(false);
  useEffect(() => {
    if (rejoinShiftId === null || !online || rejoining.current || ending.current) return;
    rejoining.current = true;
    void gate
      .track(
        rejoinLeftPart(
          { local, pairing: { hostId, deviceId }, online, enter, now: () => new Date() },
          rejoinShiftId,
        ),
      )
      .then(
        (result) => {
          if (result.kind === "rejected") hostError(result.error);
          // The work screen reads the cache again after the next list.
          if (result.kind === "rejoined") current.current.requestShifts?.();
        },
        // This computer's database: the next read tries again.
        () => undefined,
      )
      .finally(() => {
        rejoining.current = false;
      });
  }, [rejoinShiftId, online, shiftReads.done, local, hostId, deviceId, enter, gate, hostError]);
  // A record written: the status bar reads its counts again, and the outbox goes.
  const recorded = useCallback(() => {
    current.current.dispatch({ type: "outbox_changed" });
    requestFacts();
  }, [requestFacts]);

  const palletAssemblyActive = view.kind === "pallet_assembly";
  useEffect(() => (palletAssemblyActive ? awake.hold() : undefined), [palletAssemblyActive, awake]);

  const palletPairing = useMemo(() => ({ hostId, deviceId }), [hostId, deviceId]);
  const palletStore = useMemo(
    () => createPalletAssemblyStore({ local, pairing: palletPairing, operatorId: operator.id }),
    [local, palletPairing, operator.id],
  );
  const palletLink = useMemo(() => {
    const active = () =>
      alive.current &&
      current.current.view.kind === "pallet_assembly" &&
      current.current.online &&
      !ending.current;
    let refreshing: Promise<void> | null = null;
    const toppingUp = new Map<string, Promise<void>>();

    async function refresh() {
      if (getBoxRegistry === undefined || !active()) return;
      const startedAt = new Date();
      try {
        await syncPalletBoxRegistry({
          state: await readPalletRegistryState(local, palletPairing),
          getPage: getBoxRegistry,
          applyPage: (page, mode) =>
            applyPalletRegistryPage(local, palletPairing, page, { ...mode, startedAt }),
          active,
        });
        if (active()) setPalletHostUnsupported(false);
      } catch (error) {
        if (active()) {
          if (error instanceof HostError && (error.status === 403 || error.status === 404)) {
            setPalletHostUnsupported(true);
          } else {
            hostError(error);
          }
        }
        throw error;
      }
    }

    async function topUp(custom?: PalletIssuer) {
      if (!active()) return;
      const issuer = custom
        ? { prefix: custom.issuerPrefix, digit: custom.extension }
        : await assemblyIssuer(local);
      if (issuer === null || !active()) return;
      const registry = await readPalletRegistryState(local, palletPairing);
      if (registry?.canOpenPallets !== true || !active()) return;
      await createBlockSupply({
        local,
        pairing: palletPairing,
        issuerPrefix: issuer.prefix,
        mode: "aggregation",
        extension: issuer.digit,
        online: active,
        requestBlock,
        onHostError: hostError,
        now: () => new Date(),
        newId: () => crypto.randomUUID(),
      }).topUp();
    }

    return {
      refresh: () =>
        (refreshing ??= refresh().finally(() => {
          refreshing = null;
        })),
      topUp: (custom?: PalletIssuer) => {
        const key = custom ? custom.issuerPrefix + ":" + custom.extension : "org";
        const pending = toppingUp.get(key);
        if (pending) return pending;
        const task = topUp(custom).finally(() => toppingUp.delete(key));
        toppingUp.set(key, task);
        return task;
      },
    };
  }, [local, palletPairing, getBoxRegistry, requestBlock, hostError]);

  useEffect(() => {
    if (palletAssemblyActive && online) {
      void palletLink
        .refresh()
        .then(async () => {
          const [saved] = poolApi
            ? await local.query(
                "SELECT mode FROM floor_warehouse_roll WHERE host_id=? AND device_id=?",
                [hostId, deviceId],
                z.object({ mode: z.enum(["auto", "first", "last"]) }),
              )
            : [];
          if (!saved || saved.mode === "auto")
            await palletLink.topUp((await palletStore.read()).open?.palletIssuer);
        })
        .then(() => {
          if (alive.current && current.current.view.kind === "pallet_assembly" && !ending.current) {
            current.current.dispatch({ type: "outbox_changed" });
          }
        })
        .catch(() => undefined);
    }
  }, [
    local,
    hostId,
    deviceId,
    poolApi,
    palletAssemblyActive,
    online,
    shiftReads.done,
    palletLink,
    palletStore,
  ]);

  if (view.kind === "setup") {
    const { back } = view;
    const setupScreen = (
      <WorkstationSetup
        local={local}
        hardware={hardware}
        printing={printing}
        source={source}
        {...(render === undefined ? {} : { render })}
        facts={{
          name: device.deviceName,
          device: shortId(device.deviceId),
          host: device.hostAddress,
        }}
        onSaved={(settings) => {
          toneLevel.current = soundLevel(settings.sound);
        }}
        // Back to the shift the setup was opened from, or to the list.
        onBack={() => backFromSetup(back)}
      />
    );
    // Opened from a shift's work screen: an update restarts the app, so the install is held back.
    return back !== null && back !== "warehouse" && back !== "pallet_assembly" ? (
      <InShiftUpdateEntry>{setupScreen}</InShiftUpdateEntry>
    ) : (
      setupScreen
    );
  }
  if (view.kind === "work") {
    const Screen = view.shift.snapshot.product.setItems === undefined ? Work : SetWorkScreen;
    return (
      <Screen
        key={view.shift.copy.id}
        shift={view.shift}
        operator={operator}
        pairing={{ hostId, deviceId }}
        local={local}
        online={online}
        track={gate.track}
        touch={lock.touch}
        leaving={view.leaving}
        officeClosed={view.officeClosed}
        shiftReads={shiftReads.done}
        outboxVersion={outboxVersion}
        {...(requestShifts === undefined ? {} : { onRefreshShifts: requestShifts })}
        isLeaving={isLeaving}
        linkHeld={rejectionPending}
        onLeave={() => leave({ kind: "list" })}
        source={source}
        checkCode={checkCode}
        poolApi={poolApi}
        requestBlock={requestBlock}
        onHostError={hostError}
        onRecorded={recorded}
        printing={printing}
        awake={awake}
        signal={signal}
        onSetup={() => leave({ kind: "setup", shift: view.shift })}
        {...(render === undefined ? {} : { render })}
      />
    );
  }
  if (view.kind === "warehouse_menu") {
    return (
      <WarehouseOperations
        onAssembly={() => {
          ending.current = false;
          setView({ kind: "pallet_assembly", leaving: false });
        }}
        {...(warehouseLookup === undefined
          ? {}
          : {
              onReprint: () => {
                ending.current = false;
                setView({ kind: "warehouse", leaving: false });
              },
            })}
        onBack={() => setView({ kind: "list" })}
      />
    );
  }
  if (view.kind === "pallet_assembly" && getBoxRegistry !== undefined) {
    return (
      <PalletAssemblyScreen
        poolApi={poolApi}
        local={local}
        pairing={palletPairing}
        store={palletStore}
        operator={operator}
        source={source}
        printing={printing}
        online={online}
        refresh={palletLink.refresh}
        onTopUp={palletLink.topUp}
        onRecorded={recorded}
        onLeave={() => leave({ kind: "warehouse_menu" })}
        onSetup={() => leave({ kind: "pallet_assembly_setup" })}
        track={gate.track}
        touch={lock.touch}
        isLeaving={isLeaving}
        version={outboxVersion}
        signal={signal}
        blockReason={palletHostUnsupported ? "host_update" : null}
      />
    );
  }
  if (view.kind === "warehouse" && warehouseLookup !== undefined) {
    return (
      <WarehouseScreen
        operator={operator}
        local={local}
        pairing={{ hostId, deviceId }}
        online={online}
        scannerState={scannerState}
        track={gate.track}
        touch={lock.touch}
        isLeaving={isLeaving}
        source={source}
        lookup={warehouseLookup}
        {...(palletSheets === undefined ? {} : { palletSheets })}
        onHostError={hostError}
        onRecorded={recorded}
        printing={printing}
        onLeave={() => leave({ kind: getBoxRegistry === undefined ? "list" : "warehouse_menu" })}
        onSetup={() => leave({ kind: "warehouse_setup" })}
      />
    );
  }
  if (view.kind === "queue") {
    return (
      <QueueScreen
        local={local}
        pairing={{ hostId, deviceId }}
        operator={operator}
        link={link}
        outboxVersion={outboxVersion}
        onChanged={recorded}
        onBack={() => setView({ kind: "list" })}
      />
    );
  }
  if (view.kind === "new_shift") {
    return (
      <NewShift
        local={local}
        pairing={{ hostId, deviceId }}
        online={online}
        source={source}
        create={create}
        enter={enter}
        onEntered={entered}
        onHostError={hostError}
        onBack={() => setView({ kind: "list" })}
        license={license}
        {...(palletSheets === undefined ? {} : { palletSheets })}
      />
    );
  }
  return (
    <ShiftList
      source={source}
      key={turnedBack}
      local={local}
      pairing={{ hostId, deviceId }}
      // Only a station reaches the floor with a line chosen; a device of
      // another kind (none pairs so in stage 2a) sees no shifts, and the host
      // refuses a shift it would create (`shift_line`): never a blank screen.
      lineId={lineId ?? ""}
      online={online}
      shiftReads={shiftReads}
      outboxVersion={outboxVersion}
      enter={enter}
      onEntered={entered}
      onHostError={hostError}
      onNew={() => setView({ kind: "new_shift" })}
      license={license}
      onSetup={() => setView({ kind: "setup", back: null })}
      onQueue={() => setView({ kind: "queue" })}
      warehouseMenu={getBoxRegistry !== undefined}
      {...(warehouseLookup === undefined && getBoxRegistry === undefined
        ? {}
        : {
            onWarehouse: () => {
              ending.current = false;
              setView(
                getBoxRegistry === undefined
                  ? { kind: "warehouse", leaving: false }
                  : { kind: "warehouse_menu" },
              );
            },
          })}
    />
  );
}
