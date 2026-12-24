import {
  palletStep,
  type PalletCloseResult,
  type PalletContext,
  type ShiftPallets,
} from "../pallets/pallets.js";
import { boxLabelStep, readOpenJob } from "../print/print-jobs.js";
import type { SupplyResult } from "./block-supply.js";
import {
  boxIsFull,
  closeOpenBox,
  readClosedBox,
  type CloseResult,
  type CloseStep,
  type ClosingBox,
} from "./box-close.js";
import { readOpenBox } from "./work-reads.js";

const CLOSE_TRIES = 3;
const PALLET_SERIAL_TRIES = 3;

/** A stale write lost a comparison on the box, pallet or block. Re-read before each try. */
async function closeSettled<Result extends CloseResult | PalletCloseResult | null>(
  close: () => Promise<Result>,
): Promise<Result> {
  let result = await close();
  for (let attempt = 1; attempt < CLOSE_TRIES && result?.kind === "stale"; attempt += 1) {
    result = await close();
  }
  return result;
}

/** Only pallets can skip a spent bad serial automatically. Each serial has its own stale retries. */
export async function closeLosingBadSerials<Result extends PalletCloseResult | null>(
  close: () => Promise<Result>,
): Promise<Result> {
  let result = await closeSettled(close);
  for (
    let tries = 1;
    tries < PALLET_SERIAL_TRIES && result?.kind === "invalid_serial";
    tries += 1
  ) {
    result = await closeSettled(close);
  }
  return result;
}

export type BoxCloseStop =
  | { kind: "no_serials"; reason: "offline" | "exhausted" | "failed"; full: boolean }
  /** A bad serial has been spent. A write failure needs a fresh read before another close. */
  | { kind: "close_failed"; full: boolean; cause: "serial" | "write" };

type CloseOutcome =
  | { kind: "nothing" }
  | { kind: "closed"; box: ClosingBox }
  | { kind: "label_waits" }
  | { kind: "stop"; stop: BoxCloseStop };

export interface BoxCloseEnv {
  /** Read fresh values on each retry, including after a block request. */
  current: () => PalletContext & {
    closeSteps: readonly CloseStep[];
    pallets: ShiftPallets | null;
    online: boolean;
    onRecorded: () => void;
  };
  topUp: () => Promise<SupplyResult>;
  waiting: (waiting: boolean) => void;
  /** Kept between work queue turns until the uncertain write can be read back. */
  recovery: { boxId: string | null };
}

async function settleUnsure(env: BoxCloseEnv): Promise<ClosingBox | null> {
  const id = env.recovery.boxId;
  if (id === null) return null;
  const now = env.current();
  const box = await readClosedBox(now.local, now.pairing, id, now.operatorId);
  env.recovery.boxId = null;
  return box;
}

function failedWrite(full: boolean): CloseOutcome {
  return { kind: "stop", stop: { kind: "close_failed", full, cause: "write" } };
}

async function attemptClose(env: BoxCloseEnv, full: boolean): Promise<CloseOutcome> {
  const now = env.current();
  const open = await readOpenBox(now.local, now.pairing, now.shift.copy.id);
  if (open === null || open.itemCount === 0) return { kind: "nothing" };
  if (full && !boxIsFull(open.itemCount, now.shift.copy.boxCapacity)) return { kind: "nothing" };
  if ((await readOpenJob(now.local, now.pairing, now.shift.copy.id)) !== null) {
    return { kind: "label_waits" };
  }

  const close = async (): Promise<CloseResult> => {
    try {
      // The label, any extensions and the pallet join are part of the box transaction.
      const current = env.current();
      return await closeOpenBox(current, [
        ...(now.shift.snapshot.ssccPool ? [] : [boxLabelStep(now)]),
        ...current.closeSteps,
        ...(current.pallets === null ? [] : [palletStep(current, current.pallets)]),
      ]);
    } catch (error) {
      // The write may have committed even though the reply never arrived.
      env.recovery.boxId = open.id;
      throw error;
    }
  };

  let result = await closeSettled(close);
  let supplied: SupplyResult | null = null;
  if (!now.shift.snapshot.ssccPool && result.kind === "no_serials") {
    env.waiting(now.online);
    try {
      supplied = await env.topUp();
    } finally {
      env.waiting(false);
    }
    if (supplied.kind === "stored") {
      env.current().onRecorded();
      result = await closeSettled(close);
    }
  }
  switch (result.kind) {
    case "closed":
      return result;
    case "empty": {
      // A stale comparison may have hidden a committed write. Only a
      // confirmed close lets the screen proceed to the existing label.
      const box = await readClosedBox(now.local, now.pairing, open.id, now.operatorId);
      return box === null ? failedWrite(full) : { kind: "closed", box };
    }
    case "no_serials": {
      const reason =
        supplied === null || supplied.kind === "stored" || supplied.kind === "enough"
          ? "failed"
          : supplied.kind;
      return { kind: "stop", stop: { kind: "no_serials", reason, full } };
    }
    case "invalid_serial":
      return { kind: "stop", stop: { kind: "close_failed", full, cause: "serial" } };
    case "stale":
      return failedWrite(full);
  }
}

/**
 * One turn of the station's work queue. Read a previous uncertain close
 * first and keep it even if the next attempt fails. The caller can then
 * settle its stored print job without clearing the new stop.
 */
export async function attemptBoxClose(
  env: BoxCloseEnv,
  full: boolean,
): Promise<{ recovered: ClosingBox | null; outcome: CloseOutcome }> {
  let recovered: ClosingBox | null = null;
  try {
    recovered = await settleUnsure(env);
    const outcome = await attemptClose(env, full);
    return { recovered, outcome };
  } catch {
    return { recovered, outcome: failedWrite(full) };
  }
}
