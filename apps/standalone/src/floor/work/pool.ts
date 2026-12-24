import { SSCC_HELD_SQL } from "../sscc-held.js";
import { buildSscc, parseScannedSscc } from "@markiro/domain";
import { z } from "zod";
import type { HostApi } from "../../host/api.js";
import { HostError } from "../../host/client.js";
import { poolGrantSchema, type PoolGrant, type PoolStock } from "../../host/pools.js";
import type { SsccPool } from "../../host/protocol.js";
import type { LocalExecutor, LocalStatement } from "../../local/executor.js";
import type { Pairing } from "../../local/reference-sync.js";

export type PoolClient = Pick<HostApi, "claimLabel" | "labelStock"> &
  Partial<Pick<HostApi, "pollLabelStock">>;
export type PoolStockTotals = Pick<PoolStock, "boxes" | "pallets">;
export interface PoolScope {
  local: LocalExecutor;
  pairing: Pairing;
  shiftId: string;
}
export type Level = PoolGrant["kind"];
export type PoolStep = "P" | "B" | "M" | "close" | "closePallet";
export function nextPoolStep(
  order: SsccPool["order"],
  state: { box: boolean; pallet: boolean; marks: boolean; fullPallet: boolean },
): PoolStep {
  // Claiming a label and closing a pallet are separate commits. A crash or
  // failed close must not let a new box or mark join the previous pallet.
  if (state.fullPallet && order.includes("P")) return state.pallet ? "closePallet" : "P";
  for (const step of order) {
    if (step === "P" && !order.endsWith("P") && !state.pallet) return "P";
    if (step === "B" && !state.box) return "B";
    if (step === "M" && !state.marks) return "M";
  }
  return "close";
}
function key({ pairing, shiftId }: PoolScope) {
  return [pairing.hostId, pairing.deviceId, shiftId];
}
const where = "host_id=? AND device_id=? AND shift_id=?";
export const POOL_SSCC_HELD_SQL =
  "SELECT 1 AS n FROM floor_pool_labels WHERE sscc=? AND state IN ('active','used') LIMIT 1";
const stored = z.object({ payload: z.string() });
function parse(text: string) {
  return poolGrantSchema.parse(JSON.parse(text));
}
export async function activeGrant(scope: PoolScope, kind: Level) {
  const [row] = await scope.local.query(
    "SELECT payload FROM floor_pool_labels WHERE " + where + " AND kind=? AND state='active'",
    [...key(scope), kind],
    stored,
  );
  return row ? parse(row.payload) : null;
}
export async function poolSerial(scope: PoolScope, kind: Level) {
  const grant = await activeGrant(scope, kind);
  return grant ? { block_id: grant.block.id, next_serial: grant.block.fromSerial } : undefined;
}
export function consumeGrant(id: string): LocalStatement {
  return {
    sql: "UPDATE floor_pool_labels SET state='used' WHERE block_id=? AND state='active'",
    values: [id],
    expectedChanges: 1,
  };
}
export async function unresolvedLabel(scope: PoolScope, kind?: Level) {
  const [label] = await scope.local.query(
    "SELECT state,sscc FROM floor_pool_labels WHERE " +
      where +
      " AND state IN ('pending','active') AND (? IS NULL OR kind=?) ORDER BY state DESC LIMIT 1",
    [...key(scope), kind ?? null, kind ?? null],
    z.object({ state: z.enum(["pending", "active"]), sscc: z.string() }),
  );
  return label ?? null;
}
export function finishEarly(scope: PoolScope, kind: Level, quantity: number): LocalStatement {
  return {
    sql: "INSERT INTO floor_pool_early(host_id,device_id,shift_id,kind,quantity) VALUES(?,?,?,?,?) ON CONFLICT(host_id,device_id,shift_id,kind) DO UPDATE SET quantity=excluded.quantity",
    values: [...key(scope), kind, quantity],
  };
}
export function clearEarly(scope: PoolScope, kind: Level): LocalStatement {
  return {
    sql: "DELETE FROM floor_pool_early WHERE " + where + " AND kind=?",
    values: [...key(scope), kind],
  };
}
export async function earlyLevels(scope: PoolScope, counts: Partial<Record<Level, number>>) {
  const rows = await scope.local.query(
    "SELECT kind,quantity FROM floor_pool_early WHERE " + where,
    key(scope),
    z.object({ kind: z.enum(["box", "pallet"]), quantity: z.number() }),
  );
  const stale = rows.filter((r) => counts[r.kind] !== undefined && counts[r.kind] !== r.quantity);
  if (stale.length) await scope.local.transaction(stale.map((r) => clearEarly(scope, r.kind)));
  return new Set(rows.filter((r) => counts[r.kind] === r.quantity).map((r) => r.kind));
}
const stockEpochSql = "SELECT epoch FROM floor_restore_epochs WHERE host_id=? AND device_id=?";

export async function stockEpoch({ local, pairing }: PoolScope) {
  const [row] = await local.query(
    stockEpochSql,
    [pairing.hostId, pairing.deviceId],
    z.object({ epoch: z.string() }),
  );
  return row?.epoch ?? null;
}

export async function cacheStock(
  scope: PoolScope,
  stock: PoolStock,
  expectedEpoch?: string | null,
) {
  // Compare the complete grants, not just SSCCs: the block or counterparty
  // can change. SQLite builds the membership set once for the whole roll.
  // Keep both steps on the writer so a claim cannot race the replacement.
  // A restore can clear old assignments while the request is in flight.
  // Guard both writes on the same connection as the epoch note, and never
  // confirm an unapplied version if the epoch changed before the recount.
  const guard = expectedEpoch === undefined ? "" : "(" + stockEpochSql + ") IS ?";
  const epochValues =
    expectedEpoch === undefined
      ? []
      : [scope.pairing.hostId, scope.pairing.deviceId, expectedEpoch];
  const check = guard ? " AND " + guard : "";
  const values = [...key(scope), JSON.stringify(stock.assigned), ...epochValues];
  await scope.local.transaction([
    {
      sql:
        "DELETE FROM floor_pool_labels WHERE " +
        where +
        " AND state='assigned' AND (payload IS NULL OR payload NOT IN (SELECT value FROM json_each(?)))" +
        check,
      values,
    },
    {
      // Skip existing blocks via the unique index. A pending claim may have
      // no block yet, so the primary key must also win over incoming stock.
      sql:
        "INSERT OR IGNORE INTO floor_pool_labels(host_id,device_id,shift_id,kind,sscc,block_id,state,payload) " +
        "SELECT ?,?,?,value->>'kind',value->>'sscc',value->'block'->>'id','assigned',value FROM json_each(?) " +
        "WHERE NOT EXISTS (SELECT 1 FROM floor_pool_labels WHERE block_id=value->'block'->>'id')" +
        check,
      values,
    },
  ]);
  const [counts] = await scope.local.query(
    "SELECT count(*) FILTER(WHERE kind='box') AS boxes,count(*) FILTER(WHERE kind='pallet') AS pallets FROM floor_pool_labels WHERE " +
      where +
      " AND state='assigned'" +
      (guard ? " HAVING " + guard : ""),
    [...key(scope), ...epochValues],
    z.object({ boxes: z.number(), pallets: z.number() }),
  );
  if (!counts) throw new PoolError("pool.retry");
  // Assigned stock may still be awaiting acknowledgement in our outbox.
  const available = { ...stock };
  for (const grant of stock.assigned) available[grant.kind === "box" ? "boxes" : "pallets"]--;
  available.boxes = Math.max(0, available.boxes + counts.boxes);
  available.pallets = Math.max(0, available.pallets + counts.pallets);
  return available;
}
export class PoolError extends Error {}
export function poolMessage(error: unknown) {
  if (error instanceof HostError) {
    if (error.code === "sscc_pool_held") return "pool.held";
    if (error.code === "sscc_pool_taken") return "pool.taken";
    if (error.code === "sscc_pool_spoiled") return "pool.spoiled";
    if (error.code === "sscc_pool_mismatch") return "pool.mismatch";
  }
  if (error instanceof PoolError) return error.message;
  return "pool.retry";
}
export async function claimPoolLabel(
  scope: PoolScope,
  kind: Level,
  raw: string,
  claim: PoolClient["claimLabel"] | null,
  expectedCounterpartyId?: string | null,
) {
  const sscc = parseScannedSscc(raw.trim());
  if (!sscc) throw new PoolError("pool.mismatch");
  const { local } = scope;
  const held = await local.query(SSCC_HELD_SQL, [sscc, sscc, sscc], z.object({ n: z.number() }));
  const other = await local.query(POOL_SSCC_HELD_SQL, [sscc], z.object({ n: z.number() }));
  if (held.length || other.length) throw new PoolError("pool.taken");
  const pending = await unresolvedLabel(scope, kind);
  if (pending?.state === "pending" && pending.sscc !== sscc) throw new PoolError("pool.retry");
  const values = [...key(scope), kind, sscc];
  const [prior] = await local.query(
    "SELECT state,payload,request_id FROM floor_pool_labels WHERE " +
      where +
      " AND kind=? AND sscc=?",
    values,
    z.object({
      state: z.string(),
      payload: z.string().nullable(),
      request_id: z.string().nullable(),
    }),
  );
  if (prior?.state === "used" || prior?.state === "active") throw new PoolError("pool.taken");
  let grant: PoolGrant;
  let requestId = prior?.request_id ?? null;
  if (prior?.state === "assigned" && prior.payload) {
    grant = parse(prior.payload);
  } else {
    if (!claim) throw new PoolError("pool.offline");
    requestId ??= crypto.randomUUID();
    if (prior && !prior.request_id)
      await local.transaction([
        {
          sql:
            "UPDATE floor_pool_labels SET request_id=? WHERE " +
            where +
            " AND kind=? AND sscc=? AND state='pending' AND request_id IS NULL",
          values: [requestId, ...values],
          expectedChanges: 1,
        },
      ]);
    if (!prior)
      await local.transaction([
        {
          sql: "INSERT INTO floor_pool_labels(host_id,device_id,shift_id,kind,sscc,state,request_id) VALUES(?,?,?,?,?,'pending',?)",
          values: [...values, requestId],
        },
      ]);
    try {
      grant = await claim({
        shiftId: scope.shiftId === "warehouse" ? null : scope.shiftId,
        kind,
        sscc,
        requestId,
        ...(expectedCounterpartyId !== undefined ? { expectedCounterpartyId } : {}),
      });
    } catch (error) {
      if (
        error instanceof HostError &&
        error.kind === "api" &&
        error.status !== null &&
        error.status < 500
      ) {
        await local.transaction([
          {
            sql:
              "DELETE FROM floor_pool_labels WHERE " +
              where +
              " AND kind=? AND sscc=? AND state='pending' AND request_id=?",
            values: [...values, requestId],
          },
        ]);
      }
      throw error;
    }
  }
  const b = grant.block;
  if (
    grant.kind !== kind ||
    grant.sscc !== sscc ||
    b.fromSerial !== b.toSerial ||
    buildSscc(b.extension, b.issuerPrefix, b.fromSerial) !== sscc ||
    (expectedCounterpartyId !== undefined && grant.counterpartyId !== expectedCounterpartyId)
  )
    throw new PoolError("pool.mismatch");
  await local.transaction([
    {
      // A refresh may have reassigned this SSCC while the scan was in
      // flight. Activate only the exact grant or pending request we read.
      sql:
        "UPDATE floor_pool_labels SET state='active',payload=?,block_id=? WHERE " +
        where +
        " AND kind=? AND sscc=? AND state=? AND request_id IS ? AND payload IS ? " +
        "AND NOT EXISTS (" +
        POOL_SSCC_HELD_SQL +
        ")",
      values: [
        JSON.stringify(grant),
        b.id,
        ...values,
        prior?.state ?? "pending",
        requestId,
        prior?.payload ?? null,
        sscc,
      ],
      expectedChanges: 1,
    },
  ]);
  return grant;
}
