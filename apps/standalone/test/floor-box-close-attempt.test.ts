import { describe, expect, it, vi } from "vitest";

import { readStoredWork } from "../src/floor/shifts/shift-copies.js";
import type { SupplyResult } from "../src/floor/work/block-supply.js";
import {
  attemptBoxClose,
  closeLosingBadSerials,
  type BoxCloseEnv,
} from "../src/floor/work/box-close-attempt.js";
import { processScan } from "../src/floor/work/scan-pipeline.js";
import { LocalDbError } from "../src/local/executor.js";
import {
  ENTERED,
  enteredShift,
  holdingWrites,
  km,
  rows,
  scanContext,
  seedBlock,
} from "./support/floor-work.js";
import { openLocalDb } from "./support/local-db.js";
import { fakeRender, FIRST_SSCC, jobRows, PRINT_BLOCK, setUpPrinting } from "./support/printing.js";

const block = { blockId: PRINT_BLOCK, from: 1500, to: 1502 };
const failedWrite = { kind: "stop", stop: { kind: "close_failed", full: true, cause: "write" } };

async function station(capacity = 1) {
  const { db, executor } = openLocalDb();
  const shift = await enteredShift(executor, { ...ENTERED, boxCapacity: capacity });
  await setUpPrinting(executor);
  const scan = scanContext(executor, shift);
  const accepted = await processScan(scan, km("BOX1"));
  if (accepted.kind !== "accepted" || !accepted.boxId) throw new Error("expected an open box");
  const topUp = vi.fn<() => Promise<SupplyResult>>(async () => ({ kind: "offline" }));
  const onRecorded = vi.fn();
  const waiting = vi.fn();
  const env: BoxCloseEnv = {
    current: () => ({
      ...scan,
      operatorName: "Анна",
      render: fakeRender,
      pallets: null,
      closeSteps: [],
      online: true,
      onRecorded,
    }),
    topUp,
    waiting,
    recovery: { boxId: null },
  };
  return { db, executor, scan, boxId: accepted.boxId, env, topUp, waiting, onRecorded };
}

describe("box close decisions in a turn of the work queue", () => {
  it("closes a persisted full box on re-entry and leaves its job prepared for the screen", async () => {
    const { db, executor, env, boxId } = await station();
    seedBlock(db, block);
    const stored = await readStoredWork(executor, env.current().pairing, ENTERED.id);
    if (stored.kind !== "ready") throw new Error("expected the saved shift");
    const resumed: BoxCloseEnv = {
      ...env,
      recovery: { boxId: null },
      current: () => ({ ...env.current(), shift: stored.shift, newId: () => crypto.randomUUID() }),
    };
    expect(await attemptBoxClose(resumed, true)).toMatchObject({
      recovered: null,
      outcome: { kind: "closed", box: { boxId, sscc: FIRST_SSCC } },
    });
    expect(jobRows(db)).toEqual([
      expect.objectContaining({ state: "prepared", attempts: 0, subject_id: boxId }),
    ]);
  });

  it("tries a stale write three times in all, without spending a serial or storing a job", async () => {
    const { db, executor, env, topUp } = await station();
    seedBlock(db, block);
    const write = vi
      .spyOn(executor, "transaction")
      .mockRejectedValue(new LocalDbError("changes_mismatch", "stale"));
    expect(await attemptBoxClose(env, true)).toEqual({ recovered: null, outcome: failedWrite });
    expect(write).toHaveBeenCalledTimes(3);
    expect(topUp).not.toHaveBeenCalled();
    expect(env.recovery.boxId).toBeNull();
    expect(jobRows(db)).toEqual([]);
    expect(rows(db, "SELECT next_serial FROM floor_sscc_blocks")).toEqual([{ next_serial: 1500 }]);
  });

  it("retains a lost commit across a failed read, then reports its original box once", async () => {
    const { db, executor, env, boxId } = await station();
    seedBlock(db, block);
    const transaction = executor.transaction;
    const write = vi.spyOn(executor, "transaction").mockImplementationOnce(async (statements) => {
      await transaction(statements);
      throw new LocalDbError("statement_failed", "lost reply");
    });
    expect(await attemptBoxClose(env, true)).toEqual({ recovered: null, outcome: failedWrite });
    expect(env.recovery.boxId).toBe(boxId);
    expect(jobRows(db)).toEqual([
      expect.objectContaining({ state: "prepared", attempts: 0, subject_id: boxId }),
    ]);
    vi.spyOn(executor, "query").mockRejectedValueOnce(
      new LocalDbError("statement_failed", "read failed"),
    );
    expect(await attemptBoxClose(env, true)).toEqual({ recovered: null, outcome: failedWrite });
    expect(env.recovery.boxId).toBe(boxId);
    expect(await attemptBoxClose(env, true)).toMatchObject({
      recovered: { boxId, sscc: FIRST_SSCC },
      outcome: { kind: "nothing" },
    });
    expect(await attemptBoxClose(env, true)).toEqual({
      recovered: null,
      outcome: { kind: "nothing" },
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(rows(db, "SELECT count(*) AS n FROM outbox WHERE kind = 'box_closed'")).toEqual([
      { n: 1 },
    ]);
    expect(rows(db, "SELECT next_serial FROM floor_sscc_blocks")).toEqual([{ next_serial: 1501 }]);
  });

  it("reads back the winner of a concurrent close without creating a second fact or job", async () => {
    const { db, executor, env, boxId, scan } = await station();
    seedBlock(db, block);
    const held = holdingWrites(executor);
    const losing: BoxCloseEnv = {
      ...env,
      current: () => ({ ...env.current(), local: held.executor }),
    };
    held.holdNext();
    const pending = attemptBoxClose(losing, true);
    await held.reached();
    const winner = await attemptBoxClose(env, true);
    held.release();
    expect(winner.outcome).toMatchObject({ kind: "closed", box: { boxId, sscc: FIRST_SSCC } });
    expect(await pending).toEqual(winner);
    expect(jobRows(db)).toHaveLength(1);
    expect(rows(db, "SELECT count(*) AS n FROM outbox WHERE kind = 'box_closed'")).toEqual([
      { n: 1 },
    ]);
    await expect(processScan(scan, km("BOX1"))).resolves.toMatchObject({ kind: "duplicate" });
    expect(rows(db, "SELECT next_serial FROM floor_sscc_blocks")).toEqual([{ next_serial: 1501 }]);
  });

  it("leaves a partial box alone on automatic close, then waits for its label before the next close", async () => {
    const { db, env, scan } = await station(2);
    seedBlock(db, block);
    expect((await attemptBoxClose(env, true)).outcome).toEqual({ kind: "nothing" });
    expect((await attemptBoxClose(env, false)).outcome.kind).toBe("closed");
    await processScan(scan, km("BOX2"));
    expect((await attemptBoxClose(env, false)).outcome).toEqual({ kind: "label_waits" });
    expect(jobRows(db)).toHaveLength(1);
  });

  it.each(["offline", "exhausted", "failed", "enough"] as const)(
    "stops an early close after one %s supply result",
    async (kind) => {
      const { env, topUp, waiting, onRecorded } = await station();
      topUp.mockResolvedValue({ kind });
      expect((await attemptBoxClose(env, false)).outcome).toEqual({
        kind: "stop",
        stop: { kind: "no_serials", full: false, reason: kind === "enough" ? "failed" : kind },
      });
      expect(topUp).toHaveBeenCalledTimes(1);
      expect(waiting.mock.calls).toEqual([[true], [false]]);
      expect(onRecorded).not.toHaveBeenCalled();
    },
  );

  it("requests only one block even if the new block contains no usable serial", async () => {
    const { env, topUp, onRecorded } = await station();
    topUp.mockResolvedValue({ kind: "stored", blockId: PRINT_BLOCK });
    expect((await attemptBoxClose(env, true)).outcome).toEqual({
      kind: "stop",
      stop: { kind: "no_serials", full: true, reason: "failed" },
    });
    expect(topUp).toHaveBeenCalledTimes(1);
    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it("clears the waiting indicator after an exception while requesting a block", async () => {
    const { env, topUp, waiting } = await station();
    topUp.mockRejectedValue(new LocalDbError("statement_failed", "could not save block"));
    expect(await attemptBoxClose(env, true)).toEqual({ recovered: null, outcome: failedWrite });
    expect(env.recovery.boxId).toBeNull();
    expect(waiting.mock.calls).toEqual([[true], [false]]);
  });

  it("spends just one invalid box serial and stops for the operator", async () => {
    const { db, env, topUp } = await station();
    seedBlock(db, { blockId: PRINT_BLOCK, from: 9_999_999, to: 10_000_002, next: 10_000_000 });
    expect((await attemptBoxClose(env, true)).outcome).toEqual({
      kind: "stop",
      stop: { kind: "close_failed", full: true, cause: "serial" },
    });
    expect(rows(db, "SELECT next_serial FROM floor_sscc_blocks")).toEqual([
      { next_serial: 10_000_001 },
    ]);
    expect(topUp).not.toHaveBeenCalled();
    expect(jobRows(db)).toEqual([]);
  });

  it("uses a stored block and a fresh three-try budget, including the last attempt", async () => {
    const { db, executor, env, topUp } = await station();
    topUp.mockImplementation(async () => {
      seedBlock(db, block);
      return { kind: "stored", blockId: PRINT_BLOCK };
    });
    const stale = new LocalDbError("changes_mismatch", "stale");
    const write = vi
      .spyOn(executor, "transaction")
      .mockRejectedValueOnce(stale)
      .mockRejectedValueOnce(stale);
    expect((await attemptBoxClose(env, true)).outcome).toMatchObject({
      kind: "closed",
      box: { sscc: FIRST_SSCC },
    });
    expect(write).toHaveBeenCalledTimes(3);
    expect(topUp).toHaveBeenCalledTimes(1);
    expect(jobRows(db)).toHaveLength(1);
  });

  it("never substitutes a regular serial for a missing preprinted label", async () => {
    const { db, env, topUp } = await station();
    seedBlock(db, block);
    const context = env.current();
    env.current = () => ({
      ...context,
      shift: {
        ...context.shift,
        snapshot: { ...context.shift.snapshot, ssccPool: { source: "shift", order: "MB" } },
      },
    });
    expect((await attemptBoxClose(env, false)).outcome).toEqual({
      kind: "stop",
      stop: { kind: "no_serials", full: false, reason: "failed" },
    });
    expect(topUp).not.toHaveBeenCalled();
    expect(jobRows(db)).toEqual([]);
  });

  it("bounds each stale pallet retry separately from its three unusable serials", async () => {
    let attempts = 0;
    const outcome = await closeLosingBadSerials(async () =>
      ++attempts % 3 === 0 ? { kind: "invalid_serial" } : { kind: "stale" },
    );
    expect(outcome).toEqual({ kind: "invalid_serial" });
    expect(attempts).toBe(9);
  });
});
