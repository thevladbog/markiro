import { MONO_RASTER_MAX_BYTES, PRINTER_OUTPUT_MODES } from "@markiro/domain";
import { invoke, type InvokeOptions } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { z } from "zod";

/** A COM scan, the raw text (`src-tauri/src/scanner.rs`). */
export const SCAN_EVENT = "standalone://scan";
/** The configured COM ports and their connection. */
export const SCANNER_STATUS_EVENT = "standalone://scanner-status";

/** Where a label goes (`PrintTarget` in `src-tauri/src/printer.rs`). */
export type PrintTarget =
  | { kind: "serial"; port: string; baud: number }
  | { kind: "tcp"; host: string; port: number }
  | { kind: "usb"; printer: string };

/** Codes `print_bytes` refuses with (`PrintError::code` in src-tauri). */
export const PRINT_FAILURE_CODES = [
  "not_sent",
  "outcome_unknown",
  "invalid_target",
  "invalid_payload",
  "unsupported",
] as const;
export type PrintFailureCode = (typeof PRINT_FAILURE_CODES)[number];

/**
 * One send. `sent`: every byte left this computer (the spooler took the
 * job, or the printer's connection took the bytes), which is not yet a
 * printed label. Otherwise the code: `not_sent` — nothing left, so printing
 * again cannot double a label; `outcome_unknown` — a label may exist, so
 * only the operator may print again (plan 2a7). An answer the shell never
 * gives — an unknown code, a failed IPC call — reads as `outcome_unknown`,
 * the reading that cannot double a label. `invalid_payload` is also this
 * wrapper's own answer for bytes it could not encode, before the shell is
 * asked, so nothing was sent then either.
 *
 * A driver print (plan ДРВ, `createTauriWindowsPrinting`) answers the same
 * shape: `sent` — the spooler took the whole document (a receipt names it),
 * never that a label printed; `queue_unavailable`, `geometry_mismatch` and
 * `driver_not_started` — nothing reached the spooler; `driver_unknown` — a
 * label may come out (the receipt, when known, names the spooler job).
 */
export type PrintResult =
  | { sent: true; receipt?: WindowsPrintReceipt; adjusted?: SheetAdjusted }
  | { sent: false; code: PrintResultCode; receipt?: WindowsPrintReceipt; diagnostic?: string };

/**
 * A sheet the driver path moved or drew smaller to fit the printer's printable area
 * (beta 3.2): the part of its own size it was drawn at, and how far it moved, millimetres
 * right and down.
 */
export interface SheetAdjusted {
  percent: number;
  shiftXMm: number;
  shiftYMm: number;
}

export const scannerConfigSchema = z
  .object({ port: z.string().min(1), baud: z.number().int().positive() })
  .strict();
/** One COM scanner as the shell configures it: `COM3` and `com3` are one port. */
export type ScannerConfig = z.infer<typeof scannerConfigSchema>;

export const scannerSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    scanners: z.array(
      z
        .object({
          port: z.string(),
          baud: z.number().int().positive(),
          status: z.enum(["connected", "disconnected"]),
        })
        .strict(),
    ),
  })
  .strict();
/** The configured ports and their connection; `revision` grows with every change. */
export type ScannerSnapshot = z.infer<typeof scannerSnapshotSchema>;

export const usbPrinterSchema = z.object({ name: z.string(), port: z.string() }).strict();
/** An installed Windows queue: the spooler's queue name and its port. */
export type UsbPrinter = z.infer<typeof usbPrinterSchema>;

/** Codes the other hardware commands refuse with, and two of the webview's own. */
export const HARDWARE_ERROR_CODES = [
  "invalid_scanners",
  "serial_unavailable",
  "spooler_unavailable",
  "power_request_failed",
  "invalid_response",
  "unknown",
] as const;
export type HardwareErrorCode = (typeof HARDWARE_ERROR_CODES)[number];

/** A refused hardware command; screens choose text by `code`, never by message. */
export class HardwareError extends Error {
  readonly code: HardwareErrorCode;

  constructor(code: HardwareErrorCode, message: string) {
    super(message);
    this.name = "HardwareError";
    this.code = code;
  }
}

/**
 * The shell's printers, COM scanners and power request. Function-typed
 * properties, so they may be passed around unbound
 * (`@typescript-eslint/unbound-method`).
 */
export interface HardwareApi {
  /** Sends a label's bytes; never throws. One send at a time per address (plan 2a7). */
  printBytes: (target: PrintTarget, bytes: Uint8Array) => Promise<PrintResult>;
  /** The installed Windows queues, `USB…` ports first; empty off Windows. */
  listUsbPrinters: () => Promise<UsbPrinter[]>;
  listSerialPorts: () => Promise<string[]>;
  /** Replaces the whole set of COM scanners; an empty set closes them all. */
  configureScanners: (scanners: readonly ScannerConfig[]) => Promise<void>;
  closeScanners: () => Promise<void>;
  /**
   * The current snapshot, then every newer one, until the returned function
   * is called. Subscribes first and asks second, so no change is lost.
   */
  watchScanners: (onSnapshot: (snapshot: ScannerSnapshot) => void) => Promise<() => void>;
  /**
   * Every COM scan as the scanner sent it, until the returned function is
   * called. A scan the shell emits while no listener is registered (a
   * webview that is reloading) is lost.
   */
  onScan: (listener: (raw: string) => void) => Promise<() => void>;
  /** Keeps the computer and its display awake (`true`) or lets them sleep. */
  setSystemAwake: (awake: boolean) => Promise<void>;
}

/** The RAW command and the saved jobs use standard base64. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;
type Listen = (
  event: string,
  handler: (event: { payload: unknown }) => void,
) => Promise<() => void>;

/** The hardware commands of `src-tauri/src/{printer,scanner,power}.rs`. */
export function createTauriHardware(
  call: Invoke = invoke,
  subscribe: Listen = (event, handler) => listen(event, handler),
): HardwareApi {
  async function run(command: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return await call(command, args);
    } catch (error) {
      const code = HARDWARE_ERROR_CODES.find((candidate) => candidate === error) ?? "unknown";
      throw new HardwareError(code, `${command}: ${String(error)}`);
    }
  }

  function parse<T>(command: string, schema: z.ZodType<T>, raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new HardwareError("invalid_response", `${command}: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  async function listenTo(
    event: string,
    handler: (event: { payload: unknown }) => void,
  ): Promise<() => void> {
    try {
      return await subscribe(event, handler);
    } catch (error) {
      throw new HardwareError("unknown", `listen ${event}: ${String(error)}`);
    }
  }

  return {
    printBytes: async (target, bytes) => {
      let payloadBase64: string;
      try {
        payloadBase64 = bytesToBase64(bytes);
      } catch {
        // Nothing was asked of the shell, so nothing was sent.
        return { sent: false, code: "invalid_payload" };
      }
      try {
        await call("print_bytes", { target, payloadBase64 });
        return { sent: true };
      } catch (error) {
        const code =
          PRINT_FAILURE_CODES.find((candidate) => candidate === error) ?? "outcome_unknown";
        return { sent: false, code };
      }
    },
    listUsbPrinters: async () =>
      parse("list_usb_printers", z.array(usbPrinterSchema), await run("list_usb_printers", {})),
    listSerialPorts: async () =>
      parse("list_serial_ports", z.array(z.string()), await run("list_serial_ports", {})),
    configureScanners: async (scanners) => {
      await run("configure_scanners", { scanners });
    },
    closeScanners: async () => {
      await run("close_scanners", {});
    },
    watchScanners: async (onSnapshot) => {
      let newest = -1;
      const accept = (snapshot: ScannerSnapshot) => {
        if (snapshot.revision <= newest) return;
        newest = snapshot.revision;
        onSnapshot(snapshot);
      };
      const stop = await listenTo(SCANNER_STATUS_EVENT, (event) => {
        const parsed = scannerSnapshotSchema.safeParse(event.payload);
        if (parsed.success) accept(parsed.data);
      });
      try {
        const raw = await run("get_scanner_connections", {});
        accept(parse("get_scanner_connections", scannerSnapshotSchema, raw));
      } catch (error) {
        stop();
        throw error;
      }
      return stop;
    },
    onScan: (listener) =>
      listenTo(SCAN_EVENT, (event) => {
        if (typeof event.payload === "string") listener(event.payload);
      }),
    setSystemAwake: async (awake) => {
      await run("set_system_awake", { awake });
    },
  };
}

/** A spooler job of a driver print (`Receipt` of `src-tauri/src/printer/driver.rs`). */
export const windowsPrintReceiptSchema = z
  .object({
    queue: z.string().min(1),
    jobId: z.number().int().positive().max(0xffffffff),
    documentName: z.string().min(1),
  })
  .strict();
export type WindowsPrintReceipt = z.infer<typeof windowsPrintReceiptSchema>;

/** The codes of `Failure` in `src-tauri/src/printer/driver.rs`. */
export const WINDOWS_DRIVER_CODES = [
  "unsupported_platform",
  "invalid_artifact",
  "queue_unavailable",
  "geometry_mismatch",
  "driver_failure",
] as const;

const windowsFailureSchema = z
  .object({
    code: z.enum(WINDOWS_DRIVER_CODES),
    phase: z.enum(["before_start", "delivery_unknown"]),
    receipt: windowsPrintReceiptSchema.optional(),
    /** What the driver reported against what the print needed: numbers only (beta 3.2). */
    diagnostic: z.string().max(2000).optional(),
  })
  .strict();

const sheetAdjustedSchema = z
  .object({
    percent: z.number().int().min(1).max(100),
    shiftXMm: z.number(),
    shiftYMm: z.number(),
  })
  .strict();

/** `print_windows_raster`'s answer (`Outcome`); pinned by `tests/fixtures/hardware-shapes.json`. */
export const windowsPrintOutcomeSchema = z.union([
  z
    .object({
      ok: z.literal(true),
      receipt: windowsPrintReceiptSchema,
      adjusted: sheetAdjustedSchema.optional(),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: windowsFailureSchema }).strict(),
]);

/** `get_windows_print_job`'s answer (`Observation`): diagnostic, never a printed label. */
export const windowsJobObservationSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("present"), statusFlags: z.number().int().nonnegative() }).strict(),
  z.object({ state: z.literal("absent") }).strict(),
  z.object({ state: z.literal("identity_mismatch") }).strict(),
  z.object({ state: z.literal("unavailable") }).strict(),
]);
export type WindowsJobObservation = z.infer<typeof windowsJobObservationSchema>;

/** A driver print that left nothing in the spooler: printing again cannot double a label. */
export const DRIVER_FAILED_CODES = [
  "queue_unavailable",
  "geometry_mismatch",
  "driver_not_started",
] as const;
export type DriverFailedCode = (typeof DRIVER_FAILED_CODES)[number];

/** Every code a send can end with: the RAW codes, the driver's, and its unknown outcome. */
export type PrintResultCode = PrintFailureCode | DriverFailedCode | "driver_unknown";

/** The office may request direct label delivery, never supply arbitrary printer commands. */
export const rawLabelSchema = z.strictObject({
  language: z.enum(["zpl", "tspl"]),
  outputMode: z.enum(PRINTER_OUTPUT_MODES),
});
export type RawLabel = z.infer<typeof rawLabelSchema>;

export interface WindowsPrinting {
  /** `true` exactly on Windows; `false` when the shell cannot be asked. */
  supportsWindowsPrinting: () => Promise<boolean>;
  /**
   * One `mono-raster-v1` page to the queue, as the document `documentName`; never throws.
   * "a4" asks the driver for a 300 dpi sheet. Labels use the driver unless a direct
   * language and output mode were explicitly selected for this queue.
   */
  printWindowsRaster: (
    queue: string,
    bytes: Uint8Array,
    documentName: string,
    paper?: "a4",
    raw?: RawLabel,
  ) => Promise<PrintResult>;
  /** The spooler's word on the job; never throws (`unavailable`). */
  getWindowsPrintJob: (receipt: WindowsPrintReceipt) => Promise<WindowsJobObservation>;
}

function sameJob(
  receipt: WindowsPrintReceipt | undefined,
  queue: string,
  documentName: string,
): receipt is WindowsPrintReceipt {
  return receipt !== undefined && receipt.queue === queue && receipt.documentName === documentName;
}

/**
 * The shell's answer to one driver print, as a send's result. Only
 * `before_start` is a code that makes printing again safe; a delivery in
 * doubt, an answer of no known shape and a receipt naming another queue or
 * document (dropped) read as `driver_unknown` — never as a send that left
 * nothing. Every code of `WINDOWS_DRIVER_CODES` maps to exactly one result:
 * the switch is exhaustive, and a code added there without a mapping here
 * does not compile.
 */
export function windowsPrintResult(raw: unknown, queue: string, documentName: string): PrintResult {
  const parsed = windowsPrintOutcomeSchema.safeParse(raw);
  if (!parsed.success) return { sent: false, code: "driver_unknown" };
  const outcome = parsed.data;
  if (outcome.ok) {
    return sameJob(outcome.receipt, queue, documentName)
      ? {
          sent: true,
          receipt: outcome.receipt,
          ...(outcome.adjusted === undefined ? {} : { adjusted: outcome.adjusted }),
        }
      : { sent: false, code: "driver_unknown" };
  }
  const { error } = outcome;
  if (error.receipt !== undefined && !sameJob(error.receipt, queue, documentName)) {
    return { sent: false, code: "driver_unknown" };
  }
  if (error.phase === "delivery_unknown") {
    return error.receipt !== undefined
      ? { sent: false, code: "driver_unknown", receipt: error.receipt }
      : { sent: false, code: "driver_unknown" };
  }
  switch (error.code) {
    case "unsupported_platform":
      return { sent: false, code: "unsupported" };
    case "invalid_artifact":
      return { sent: false, code: "invalid_payload" };
    case "queue_unavailable":
      return { sent: false, code: "queue_unavailable" };
    case "geometry_mismatch":
      return {
        sent: false,
        code: "geometry_mismatch",
        ...(error.diagnostic === undefined ? {} : { diagnostic: error.diagnostic }),
      };
    case "driver_failure":
      return { sent: false, code: "driver_not_started" };
    default: {
      // Unreachable while every code is mapped above (a new code in
      // `WINDOWS_DRIVER_CODES` fails to compile here). If the schema ever
      // let one through, it reads as a delivery in doubt: the reading that
      // cannot double a label.
      const unmapped: never = error.code;
      void unmapped;
      return { sent: false, code: "driver_unknown" };
    }
  }
}

type DriverInvoke = (
  command: string,
  args: Record<string, unknown> | Uint8Array,
  options?: InvokeOptions,
) => Promise<unknown>;

// Match the shell's markiro_document check, including the canonical hyphens.
const driverDocument = z.templateLiteral(["Markiro:", z.guid()]);

/** The driver commands of `src-tauri/src/printer/driver_commands.rs`. */
export function createTauriWindowsPrinting(call: DriverInvoke = invoke): WindowsPrinting {
  return {
    supportsWindowsPrinting: async () => {
      try {
        return (await call("supports_windows_printing", {})) === true;
      } catch {
        return false;
      }
    },
    printWindowsRaster: async (queue, bytes, documentName, paper, raw) => {
      let metadata: string;
      try {
        if (bytes.byteLength === 0 || bytes.byteLength > MONO_RASTER_MAX_BYTES) {
          return { sent: false, code: "invalid_payload" };
        }
        const encoder = new TextEncoder();
        if (
          queue.length > 1024 ||
          !queue.trim() ||
          /\p{Cc}/u.test(queue) ||
          encoder.encode(queue).length > 1024
        ) {
          return { sent: false, code: "queue_unavailable" };
        }
        if (
          !driverDocument.safeParse(documentName).success ||
          (paper !== undefined && paper !== "a4") ||
          (raw !== undefined && (paper !== undefined || !rawLabelSchema.safeParse(raw).success))
        ) {
          return { sent: false, code: "invalid_payload" };
        }
        // HTTP headers must be ASCII. Encode only the small UTF-8 envelope,
        // never the raster or bytes outside this Uint8Array view.
        metadata = bytesToBase64(
          encoder.encode(JSON.stringify({ queue, documentName, paper, raw })),
        );
        if (metadata.length > 4096) return { sent: false, code: "invalid_payload" };
      } catch {
        // Nothing was asked of the shell, so nothing was sent.
        return { sent: false, code: "invalid_payload" };
      }
      try {
        const reply = await call("print_windows_raster_binary", bytes, {
          headers: { "x-markiro-print": metadata },
        });
        return windowsPrintResult(reply, queue, documentName);
      } catch {
        // The call may have reached the shell: a label may come out.
        return { sent: false, code: "driver_unknown" };
      }
    },
    getWindowsPrintJob: async (receipt) => {
      try {
        const parsed = windowsJobObservationSchema.safeParse(
          await call("get_windows_print_job", { receipt }),
        );
        return parsed.success ? parsed.data : { state: "unavailable" };
      } catch {
        return { state: "unavailable" };
      }
    },
  };
}
