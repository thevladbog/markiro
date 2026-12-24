import { z } from "zod";

import type { KnownBlocksRequest, KnownBlocksResponse } from "../host/backups.js";
import { HostError } from "../host/client.js";
import { poolGrantSchema } from "../host/pools.js";
import type { LocalExecutor, LocalStatement } from "./executor.js";
import { FROM_ZERO_SQL, type Pairing } from "./reference-sync.js";

/** The most blocks one `POST /v1/device/sscc/blocks/known` carries (`known_blocks::MAX_BLOCKS`). */
export const MAX_KNOWN_BLOCKS = 64;

/**
 * How far back a reconciliation sends the acknowledged records again: the
 * station keeps them 30 days (stage 2a, decision 31), so a copy of the host
 * younger than that gets back every record it lost.
 */
export const RESEND_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The host's answer does not answer the blocks sent: nothing of it is kept, and the run fails. */
export class KnownBlocksMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KnownBlocksMismatchError";
  }
}

/**
 * The note of an epoch: a first one or another than the last is new and owes
 * everything again (`reconciled_at`, `refused` and `refused_blocks` start
 * over); the same one changes nothing. Parameters: host id, device id, epoch,
 * the instant seen.
 */
export const NOTE_SQL =
  "INSERT INTO floor_restore_epochs (host_id, device_id, epoch, seen_at) VALUES (?, ?, ?, ?) " +
  "ON CONFLICT (host_id, device_id) DO UPDATE SET epoch = excluded.epoch, " +
  "seen_at = excluded.seen_at, reconciled_at = NULL, refused = 0, refused_blocks = '[]' " +
  "WHERE floor_restore_epochs.epoch <> excluded.epoch";

/**
 * Notes the host's restore epoch for this pairing (migration `0009`): a new
 * one — the first this pairing sees, or another than the last — makes the
 * pairing owe the host its blocks again, and the outbox waits until
 * `reconcileRestore` settles it. Returns whether the epoch was new.
 */
export async function noteRestoreEpoch(
  local: LocalExecutor,
  pairing: Pairing,
  epoch: string,
  now: Date,
): Promise<boolean> {
  const [, , changed] = await local.transaction([
    {
      // Before recording a new epoch, invalidate unconfirmed holds from the old host.
      // Keep marks and the original request id. Rescanning asks the restored host
      // to replay its grant or to arbitrate competing claims again.
      sql: "UPDATE floor_pool_labels SET state='pending',block_id=NULL,payload=NULL WHERE host_id=? AND device_id=? AND state='active' AND NOT EXISTS (SELECT 1 FROM floor_restore_epochs WHERE host_id=? AND device_id=? AND epoch=?)",
      values: [pairing.hostId, pairing.deviceId, pairing.hostId, pairing.deviceId, epoch],
    },
    {
      sql: "DELETE FROM floor_pool_labels WHERE host_id=? AND device_id=? AND state='assigned' AND NOT EXISTS (SELECT 1 FROM floor_restore_epochs WHERE host_id=? AND device_id=? AND epoch=?)",
      values: [pairing.hostId, pairing.deviceId, pairing.hostId, pairing.deviceId, epoch],
    },
    {
      sql: NOTE_SQL,
      values: [pairing.hostId, pairing.deviceId, epoch, now.toISOString()],
    },
    {
      sql: "DELETE FROM pallet_registry_state WHERE host_id = ? AND device_id = ? AND restore_epoch IS NOT ?",
      values: [pairing.hostId, pairing.deviceId, epoch],
    },
  ]);
  return changed === 1;
}

const dueRow = z.object({ epoch: z.string() });

/** The epoch a pairing still owes; parameters: host id, device id. */
export const DUE_SQL =
  "SELECT epoch FROM floor_restore_epochs WHERE host_id = ? AND device_id = ? " +
  "AND reconciled_at IS NULL";

/** Whether this pairing still owes the host its blocks after a restore: the outbox waits meanwhile. */
export async function restoreDue(local: LocalExecutor, pairing: Pairing): Promise<boolean> {
  const due = await local.query(DUE_SQL, [pairing.hostId, pairing.deviceId], dueRow);
  return due.length > 0;
}

/** The status bar's read of the obligation; parameters: host id, device id. */
export const STATUS_SQL =
  "SELECT reconciled_at IS NULL AS due, refused, refused_blocks FROM floor_restore_epochs " +
  "WHERE host_id = ? AND device_id = ?";

/** A block the host refused at the last reconciliation, with the host's code (`block_overlap`, …). */
export interface RefusedBlock {
  id: string;
  code: string | null;
  /** A disputed used roll label. Avoid copying its whole code to the status bar. */
  labelSuffix?: string | undefined;
}

const refusedBlocksSchema = z.array(
  z.object({
    id: z.string(),
    code: z.string().nullable(),
    labelSuffix: z
      .string()
      .regex(/^[0-9]{6}$/u)
      .optional(),
  }),
);

const statusRow = z.object({
  due: z.number().int(),
  refused: z.number().int().nonnegative(),
  refused_blocks: z.string(),
});

/**
 * What a restore left on the station: whether blocks are owed, how many the
 * host refused (the floor's status bar distinguishes unused
 * ranges from disputed labels) and which, with the reason for support.
 */
export interface RestoreStatus {
  due: boolean;
  refused: number;
  refusedBlocks: RefusedBlock[];
}

export async function readRestoreStatus(
  local: LocalExecutor,
  pairing: Pairing,
): Promise<RestoreStatus> {
  const [row] = await local.query(STATUS_SQL, [pairing.hostId, pairing.deviceId], statusRow);
  return row === undefined
    ? { due: false, refused: 0, refusedBlocks: [] }
    : {
        due: row.due === 1,
        refused: row.refused,
        refusedBlocks: refusedBlocksSchema.parse(JSON.parse(row.refused_blocks)),
      };
}

const usedGrantRow = z.object({
  cursor: z.number().int(),
  block_id: z.uuid(),
  shift_id: z.string(),
  sscc: z.string(),
  kind: z.enum(["box", "pallet"]),
  payload: z.string(),
});
function poolPage(local: LocalExecutor, pairing: Pairing, after: number) {
  return local.query(
    "SELECT rowid AS cursor, block_id, shift_id, sscc, kind, payload FROM floor_pool_labels " +
      "WHERE host_id=? AND device_id=? AND state='used' AND rowid>? ORDER BY rowid LIMIT ?",
    [pairing.hostId, pairing.deviceId, after, MAX_KNOWN_BLOCKS + 1],
    usedGrantRow,
  );
}

function poolEvidence(row: z.infer<typeof usedGrantRow>): KnownBlocksRequest["blocks"][number] {
  const grant = poolGrantSchema.parse(JSON.parse(row.payload));
  if (
    grant.block.id !== row.block_id ||
    grant.sscc !== row.sscc ||
    grant.kind !== row.kind ||
    grant.block.fromSerial !== grant.block.toSerial
  ) {
    throw new KnownBlocksMismatchError("inconsistent stored pool grant");
  }
  return {
    ...grant.block,
    pool: {
      sscc: row.sscc,
      kind: row.kind,
      shiftId: row.shift_id === "warehouse" ? null : row.shift_id,
    },
  };
}

const blockRow = z.object({
  block_id: z.string(),
  issuer_prefix: z.string(),
  extension: z.number().int(),
  from_serial: z.number().int(),
  to_serial: z.number().int(),
});

/**
 * Every block this pairing holds, in the order they arrived: the used up
 * ones too, their serials are printed. Parameters: host id, device id.
 */
export const BLOCKS_SQL =
  "SELECT block_id, issuer_prefix, extension, from_serial, to_serial FROM floor_sscc_blocks " +
  "WHERE host_id = ? AND device_id = ? ORDER BY received_at, block_id";

/**
 * No serial of the blocks named is used again: the cursor goes past the end.
 * Parameters: host id, device id, the block ids (a JSON array).
 */
export const RETIRE_SQL =
  "UPDATE floor_sscc_blocks SET next_serial = to_serial + 1 " +
  "WHERE host_id = ? AND device_id = ? AND block_id IN (SELECT value FROM json_each(?))";

function retireStatement(pairing: Pairing, ids: string): LocalStatement {
  return { sql: RETIRE_SQL, values: [pairing.hostId, pairing.deviceId, ids] };
}

/**
 * The records the host acknowledged since an instant: waiting again, as if
 * never sent. A receipt and its outcome come and go together (a CHECK of
 * `outbox`), so `outcome IS NOT NULL` changes no row — it lets the search
 * use the pairing's settled records (`outbox_settled`) instead of reading
 * the whole table. A record a person resolved (plan ОЧ) stays settled: a
 * refusal sent again under a new id would otherwise reach the host twice, and
 * one taken off was meant never to go. Parameters: host id, device id, the
 * instant (as `Date.toISOString` writes `acked_at`).
 */
export const REOPEN_SQL =
  "UPDATE outbox SET outcome = NULL, outcome_code = NULL, outcome_details = NULL, " +
  "acked_at = NULL WHERE host_id = ? AND device_id = ? AND outcome IS NOT NULL AND acked_at >= ? " +
  "AND resolved_at IS NULL";

function reopenStatement(pairing: Pairing, since: string): LocalStatement {
  return { sql: REOPEN_SQL, values: [pairing.hostId, pairing.deviceId, since] };
}

/**
 * The warehouse reprint's records (`wh_outbox`, plan СКЛ) the host accepted
 * since an instant: waiting again, so a host restored from a copy gets back
 * the reprint trail it lost (`warehouse_reprints`). Only the accepted ones:
 * a refused record was never kept by the host and is not sent again on its
 * own. `outcome = 'accepted'` lets the search use `wh_outbox_accepted`, the
 * pairing's accepted records by their receipt, instead of reading the whole
 * table. Parameters: host id, device id, the instant (as `Date.toISOString`
 * writes `acked_at`).
 */
export const WAREHOUSE_REOPEN_SQL =
  "UPDATE wh_outbox SET outcome = NULL, outcome_code = NULL, acked_at = NULL " +
  "WHERE host_id = ? AND device_id = ? AND outcome = 'accepted' AND acked_at >= ?";

function warehouseReopenStatement(pairing: Pairing, since: string): LocalStatement {
  return { sql: WAREHOUSE_REOPEN_SQL, values: [pairing.hostId, pairing.deviceId, since] };
}

/** Replay accepted predecessors with a pallet's recent or still waiting events. */
const REPLAY_ASSEMBLY_REJECTED =
  "o.outcome = 'rejected' AND o.resolved_at IS NULL " +
  "AND o.kind IN ('warehouse_pallet_opened', 'warehouse_pallet_closed') " +
  "AND NOT EXISTS (SELECT 1 FROM pallet_assembly_outbox c WHERE c.replaces_id = o.id)";

export const PALLET_ASSEMBLY_REOPEN_SQL =
  "WITH owed AS MATERIALIZED (SELECT pallet_id FROM pallet_assembly_outbox AS o " +
  "WHERE host_id = ? AND device_id = ? AND (acked_at IS NULL OR (outcome = 'accepted' AND acked_at >= ?) " +
  `OR (${REPLAY_ASSEMBLY_REJECTED}))) ` +
  "UPDATE pallet_assembly_outbox SET outcome = NULL, outcome_code = NULL, outcome_details = NULL, acked_at = NULL " +
  "WHERE host_id = ? AND device_id = ? AND outcome = 'accepted' AND pallet_id IN (SELECT pallet_id FROM owed) " +
  "AND NOT EXISTS (SELECT 1 FROM pallet_assembly_pallets p WHERE p.id = pallet_assembly_outbox.pallet_id AND p.cancelled_at IS NOT NULL)";

/** A restored host can have lost the unresolved refusal and its Office issue. Keep the fence until a fresh receipt. */
const PALLET_ASSEMBLY_REOPEN_REJECTED_SQL =
  "UPDATE pallet_assembly_outbox AS o SET previous_receipt = json_object('outcome', outcome, 'code', outcome_code, " +
  "'details', json(outcome_details), 'ackedAt', acked_at, 'acknowledgedAt', acknowledged_at), " +
  "replay_blocked = 1, outcome = NULL, acked_at = NULL " +
  `WHERE host_id = ? AND device_id = ? AND ${REPLAY_ASSEMBLY_REJECTED} ` +
  "AND NOT EXISTS (SELECT 1 FROM pallet_assembly_pallets p WHERE p.id = o.pallet_id " +
  "AND (p.cancelled_at IS NOT NULL OR p.abandoned_at IS NOT NULL))";

/**
 * Settles the epoch the run read, once: only while it is still that epoch
 * and still owed. Parameters: the instant, the refused count, the refused
 * blocks (id, code and optional label suffix), host id, device id, the epoch.
 */
export const SETTLE_SQL =
  "UPDATE floor_restore_epochs SET reconciled_at = ?, refused = ?, refused_blocks = ? " +
  "WHERE host_id = ? AND device_id = ? AND epoch = ? AND reconciled_at IS NULL";

/** A host that was never restored lost no block (`conflict` on `no_restore`). */
function neverRestored(error: unknown): boolean {
  return (
    error instanceof HostError &&
    error.kind === "api" &&
    error.code === "conflict" &&
    error.details["constraint"] === "no_restore"
  );
}

export interface ReconcileContext {
  local: LocalExecutor;
  pairing: Pairing;
  /** `HostApi.registerKnownBlocks`. */
  register: (request: KnownBlocksRequest) => Promise<KnownBlocksResponse>;
  now: () => Date;
}

export type ReconcileResult =
  | { kind: "none" }
  | { kind: "reconciled"; epoch: string; registered: number; known: number; refused: number };

/**
 * What a pairing owes a host restored from a copy (plan РК-С, pilot spec
 * §11), once `noteRestoreEpoch` noted the new epoch:
 *
 * 1. every block it holds goes back, 64 to a request, as the host issued it;
 *    every request but the last says `more` (plan ОЧ), and a pairing without
 *    blocks sends one empty request, so the host marks the station only once
 *    all of its blocks are in; a block the host refuses (`block_overlap`, `block_mismatch`,
 *    `prefix_unknown`, `range_invalid`) is never used again — its cursor goes
 *    past its end in the transaction after that answer — so no box closes
 *    with a serial that may be another device's or that the host will refuse;
 * 2. Used roll labels follow in separate pages. They are evidence only,
 *    never reissued as ranges. If any is disputed the host's office still
 *    sees a missing confirmation. Unrelated records can replay after resume.
 * 3. then, in ONE transaction: the next sync starts from zero
 *    (`FROM_ZERO_SQL`), the records acknowledged in the last 30 days wait to
 *    go again (the host answers a record it has with the receipt it keeps,
 *    and takes one it lost) — the warehouse reprint's records the host
 *    accepted in those days too (`WAREHOUSE_REOPEN_SQL`; they go after the
 *    facts, so the boxes and codes they name are back on the host first) —
 *    and the epoch is settled with the count of the
 *    refused blocks — only if it is still the epoch this run read, or a later
 *    restore noted meanwhile fails the batch (`changes_mismatch`) and is
 *    settled by the next run. Which blocks were refused, and the host's code
 *    for each, are kept with it (`readRestoreStatus`).
 *
 * A failed request or write rejects, and the next run sends every block
 * again (the host answers `known` for one it took). A host that says it was
 * never restored owes nothing back. A pairing without blocks sends one empty
 * request (plan ХП).
 */
export async function reconcileRestore(context: ReconcileContext): Promise<ReconcileResult> {
  const { local, pairing, register, now } = context;
  const [due] = await local.query(DUE_SQL, [pairing.hostId, pairing.deviceId], dueRow);
  if (due === undefined) return { kind: "none" };
  const blocks = await local.query(BLOCKS_SQL, [pairing.hostId, pairing.deviceId], blockRow);
  let registered = 0;
  let known = 0;
  const refusedBlocks: RefusedBlock[] = [];
  // Read one extra row to decide whether another 64-record page follows.
  // Never send a pool grant without its binding, even to a legacy host.
  let page = await poolPage(local, pairing, 0);
  let offset = 0;
  let poolConflict = false;
  let more: boolean;
  do {
    const isPool = offset >= blocks.length && page.length > 0;
    const batch: KnownBlocksRequest["blocks"] = isPool
      ? page.slice(0, MAX_KNOWN_BLOCKS).map(poolEvidence)
      : blocks.slice(offset, offset + MAX_KNOWN_BLOCKS).map((block) => ({
          id: block.block_id,
          issuerPrefix: block.issuer_prefix,
          extension: block.extension,
          fromSerial: block.from_serial,
          toSerial: block.to_serial,
        }));
    more = isPool
      ? page.length > MAX_KNOWN_BLOCKS
      : offset + batch.length < blocks.length || page.length > 0;
    let answer: KnownBlocksResponse;
    try {
      answer = await register({ blocks: batch, ...(more || poolConflict ? { more: true } : {}) });
    } catch (error) {
      if (neverRestored(error)) break;
      // Earlier protocol-10 hosts reject the additional field. Keep the
      // grants visible for review and allow unrelated events to replay.
      if (
        !isPool ||
        !(error instanceof HostError) ||
        error.kind !== "api" ||
        error.code !== "validation_failed"
      )
        throw error;
      answer = {
        results: batch.map(({ id }) => ({ id, outcome: "refused", code: "block_mismatch" })),
      };
    }
    if (answer.results.length !== batch.length) {
      throw new KnownBlocksMismatchError(
        `${answer.results.length} results for ${batch.length} blocks`,
      );
    }
    const refusedHere: RefusedBlock[] = [];
    batch.forEach((block, index) => {
      const result = answer.results[index];
      if (result === undefined || result.id !== block.id) {
        throw new KnownBlocksMismatchError(`result ${index} names another block`);
      }
      if (result.outcome === "registered") {
        if (isPool)
          throw new KnownBlocksMismatchError("a pool grant cannot be registered as a range");
        registered += 1;
      } else if (result.outcome === "known") known += 1;
      else
        refusedHere.push({
          id: block.id,
          code: result.code,
          ...(block.pool ? { labelSuffix: block.pool.sscc.slice(-6) } : {}),
        });
    });
    if (refusedHere.length > 0) {
      if (isPool) poolConflict = true;
      else
        await local.transaction([
          retireStatement(pairing, JSON.stringify(refusedHere.map((b) => b.id))),
        ]);
      refusedBlocks.push(...refusedHere);
    }
    if (more && isPool) {
      const last = page[MAX_KNOWN_BLOCKS - 1];
      if (!last) throw new KnownBlocksMismatchError("missing grant cursor");
      page = await poolPage(local, pairing, last.cursor);
    } else if (!isPool) offset += batch.length;
  } while (more);
  const refused = refusedBlocks.length;
  const at = now();
  const since = new Date(at.getTime() - RESEND_WINDOW_MS).toISOString();
  await local.transaction([
    { sql: FROM_ZERO_SQL, values: [due.epoch] },
    reopenStatement(pairing, since),
    warehouseReopenStatement(pairing, since),
    {
      sql: PALLET_ASSEMBLY_REOPEN_SQL,
      values: [pairing.hostId, pairing.deviceId, since, pairing.hostId, pairing.deviceId],
    },
    {
      sql: PALLET_ASSEMBLY_REOPEN_REJECTED_SQL,
      values: [pairing.hostId, pairing.deviceId],
    },
    {
      sql: SETTLE_SQL,
      values: [
        at.toISOString(),
        refused,
        JSON.stringify(refusedBlocks),
        pairing.hostId,
        pairing.deviceId,
        due.epoch,
      ],
      expectedChanges: 1,
    },
  ]);
  return { kind: "reconciled", epoch: due.epoch, registered, known, refused };
}
