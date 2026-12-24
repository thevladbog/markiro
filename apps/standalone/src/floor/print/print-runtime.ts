import type {
  HardwareApi,
  PrintResult,
  PrintTarget,
  WindowsJobObservation,
  WindowsPrinting,
  WindowsPrintReceipt,
} from "../../hardware/hardware.js";
import { printerTargetKey, type PrinterMode } from "../setup/workstation-settings.js";

/**
 * How long the webview waits for one send's answer, from the moment it asks
 * (queue included). The shell bounds each connection and write by 5 s, but a
 * COM port's flush or a spooler call can block past its own limit, and the
 * call then never answers (plan 2a4's notes): the work screen must not wait
 * for it forever. A driver print (plan ДРВ) has the shell's own 30 s limit;
 * this one is shorter, so the work screen reads `timeout` first.
 *
 * The limit counts from the moment of asking, queue wait included: a label
 * queued behind a slow but healthy send gets only what is left of it and can
 * end as `timeout` or `busy`. Rare while an open job stops the next box; it
 * grows once pallet labels share the box printer (plan ПЛ-Ц).
 */
export const PRINT_SEND_LIMIT_MS = 20_000;

// Diagnostics only, never the source of a job's outcome. Keep a separate
// window for uncertain deliveries so ordinary traffic cannot displace them.
const RECEIPTS_PER_OUTCOME = 128;
type PendingSend = () => Promise<void>;

/**
 * How one send went, as far as this computer knows: `answered` — the shell's
 * answer; `timeout` — the bytes went to the shell and no answer came within
 * the limit, so a label may exist; `busy` — the limit ran out while an
 * earlier send to the same address still had the printer, and these bytes
 * were never given to the shell (they never will be).
 */
export type SendOutcome =
  { kind: "answered"; result: PrintResult } | { kind: "timeout" } | { kind: "busy" };

/** A timer the runtime can stop; tests give one they fire by hand. */
export type StartTimer = (ms: number, fire: () => void) => () => void;

const realTimer: StartTimer = (ms, fire) => {
  const id = setTimeout(fire, ms);
  return () => clearTimeout(id);
};

/**
 * What «Проверить очередь Windows» learns of a job (plan ДРВ): the spooler's
 * word on its newest driver send, or `no_receipt` when the runtime has no
 * recent receipt for it. Never a printed label.
 */
export type WindowsQueueCheck = WindowsJobObservation | { state: "no_receipt" };

/**
 * The printers of this app: one send at a time per address (the cloud
 * station's `serializePrinterOutput`), each answered within
 * `PRINT_SEND_LIMIT_MS`, and the jobs whose bytes the shell holds right now.
 * A send in driver mode (plan ДРВ) goes to the queue's Windows driver as the
 * document `Markiro:<uuid>`, through the same queue of its address.
 *
 * A shell call that never returns holds its address until the app restarts:
 * every later send to that printer ends `busy` (`failed` `printer_busy`, the
 * bytes never given over — safe) and the stuck call's job stays in flight, so
 * the recovery never frees it. The way out is another printer or a restart;
 * the screens' `printer_busy` text must say so.
 */
export interface PrintRuntime {
  /**
   * Sends `bytes` to `target` after the sends already queued for its address:
   * in the printer's language (`raw`, the default) or as a page for the
   * Windows driver (`windows_driver`, a Windows queue only). `paper: "a4"`
   * (plan А4) is an A4 sheet for the driver and nothing else: with RAW it is
   * refused as `invalid_target`, nothing sent. Never rejects: a
   * failed IPC call is `outcome_unknown` (`printBytes`) or `driver_unknown`.
   * `jobId` (a print job's, `null` for a test label) is in flight from now
   * until a queued send expires or the shell's call really settles — past
   * the limit too.
   */
  send: (
    jobId: string | null,
    target: PrintTarget,
    bytes: Uint8Array,
    mode?: PrinterMode,
    paper?: "a4",
  ) => Promise<SendOutcome>;
  /** The job's bytes are with the shell, or wait for their turn. */
  isInFlight: (jobId: string) => boolean;
  /** Every job in flight (the recovery of interrupted jobs skips them). */
  inFlight: () => string[];
  /**
   * The spooler's word on the job's newest driver send. The receipt is kept
   * in memory only, among the most recent receipts of its outcome. A new
   * send, eviction or a restart forgets it. Never rejects.
   */
  checkWindowsJob: (jobId: string) => Promise<WindowsQueueCheck>;
  /** The shell prints through Windows drivers (Windows only); `false` when it cannot say. */
  supportsWindowsDriver: () => Promise<boolean>;
}

export interface PrintRuntimeOptions {
  limitMs?: number;
  startTimer?: StartTimer;
  /** The shell's driver printing; without it a driver send is `unsupported`, nothing sent. */
  windows?: WindowsPrinting;
  /** The UUID of a driver send's document name; a fresh one for every send. */
  newDocumentId?: () => string;
}

export function createPrintRuntime(
  printBytes: HardwareApi["printBytes"],
  options: PrintRuntimeOptions = {},
): PrintRuntime {
  const {
    limitMs = PRINT_SEND_LIMIT_MS,
    startTimer = realTimer,
    windows,
    newDocumentId = () => crypto.randomUUID(),
  } = options;
  const queues = new Map<string, Set<PendingSend>>();
  const flying = new Map<string, { count: number; newest: symbol }>();
  const receipts = new Map<string, WindowsPrintReceipt>();
  const uncertain = new Map<string, WindowsPrintReceipt>();

  function hold(jobId: string | null, send: symbol): () => void {
    if (jobId === null) return () => undefined;
    receipts.delete(jobId);
    uncertain.delete(jobId);
    const job = flying.get(jobId) ?? { count: 0, newest: send };
    job.count += 1;
    job.newest = send;
    flying.set(jobId, job);
    return () => {
      job.count -= 1;
      if (job.count === 0) flying.delete(jobId);
    };
  }

  function remember(jobId: string, receipt: WindowsPrintReceipt, inDoubt: boolean): void {
    const history = inDoubt ? uncertain : receipts;
    history.set(jobId, receipt);
    if (history.size > RECEIPTS_PER_OUTCOME) {
      const oldest = history.keys().next();
      if (!oldest.done) history.delete(oldest.value);
    }
  }

  function latestReceipt(jobId: string): WindowsPrintReceipt | undefined {
    return uncertain.get(jobId) ?? receipts.get(jobId);
  }

  // One consumer per address. The set preserves insertion order and lets a
  // timer unlink a queued page even if the current call never comes back.
  function queueFor(key: string): Set<PendingSend> {
    const existing = queues.get(key);
    if (existing !== undefined) return existing;
    const queue = new Set<PendingSend>();
    queues.set(key, queue);
    void Promise.resolve().then(async () => {
      for (let next = queue.values().next(); !next.done; next = queue.values().next()) {
        queue.delete(next.value);
        await next.value();
      }
      queues.delete(key);
    });
    return queue;
  }

  async function deliver(
    target: PrintTarget,
    bytes: Uint8Array,
    mode: PrinterMode,
    paper: "a4" | undefined,
  ): Promise<PrintResult> {
    // A sheet of A4 is a driver page: RAW has no such paper, and its bytes are no printer language.
    if (mode !== "windows_driver" && paper === "a4") return { sent: false, code: "invalid_target" };
    if (mode !== "windows_driver") return printBytes(target, bytes);
    // A driver profile is a Windows queue (`parsePrinterProfile`): anything else never goes.
    if (target.kind !== "usb") return { sent: false, code: "invalid_target" };
    if (windows === undefined) return { sent: false, code: "unsupported" };
    const documentName = `Markiro:${newDocumentId()}`;
    // The paper reaches the shell only when it is asked for: a label's call is as it was before plan А4.
    return paper === "a4"
      ? windows.printWindowsRaster(target.printer, bytes, documentName, "a4")
      : windows.printWindowsRaster(target.printer, bytes, documentName);
  }

  return {
    send: (jobId, target, bytes, mode = "raw", paper) => {
      const queue = queueFor(printerTargetKey(target));
      const send = Symbol();
      const release = hold(jobId, send);
      return new Promise<SendOutcome>((resolve) => {
        let timedOut = false;
        const start = async (): Promise<void> => {
          let result: PrintResult;
          try {
            result = await deliver(target, bytes, mode, paper);
          } catch {
            result = {
              sent: false,
              code: mode === "windows_driver" ? "driver_unknown" : "outcome_unknown",
            };
          }
          if (
            jobId !== null &&
            mode === "windows_driver" &&
            result.receipt !== undefined &&
            flying.get(jobId)?.newest === send
          ) {
            remember(jobId, result.receipt, timedOut || !result.sent);
          }
          release();
          if (!timedOut) {
            stop();
            resolve({ kind: "answered", result });
          }
        };
        queue.add(start);
        const stop = startTimer(limitMs, () => {
          if (queue.delete(start)) {
            release();
            resolve({ kind: "busy" });
          } else {
            // The shell already holds the bytes. Keep the address occupied
            // until the call settles, regardless of this caller's deadline.
            timedOut = true;
            resolve({ kind: "timeout" });
          }
        });
      });
    },
    isInFlight: (jobId) => flying.has(jobId),
    inFlight: () => [...flying.keys()],
    checkWindowsJob: async (jobId) => {
      const receipt = latestReceipt(jobId);
      if (receipt === undefined || windows === undefined) return { state: "no_receipt" };
      let observation: WindowsJobObservation;
      try {
        observation = await windows.getWindowsPrintJob(receipt);
      } catch {
        observation = { state: "unavailable" };
      }
      return latestReceipt(jobId) === receipt ? observation : { state: "no_receipt" };
    },
    supportsWindowsDriver: async () => {
      if (windows === undefined) return false;
      try {
        return await windows.supportsWindowsPrinting();
      } catch {
        return false;
      }
    },
  };
}
