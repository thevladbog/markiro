import type { HostApi } from "../../host/api.js";
import { HostError } from "../../host/client.js";
import { errorMessageKey } from "../../host/errors.js";
import type { PoolDetail } from "../../host/pools.js";
import type { CounterpartyRecord, OfficeShift, SsccState } from "../../host/protocol.js";
import { OfficeFilesError } from "../exports/office-files.js";

export type PoolList = Awaited<ReturnType<HostApi["listPools"]>>;
export type Pool = PoolList["pools"][number];
// Older hosts do not allocate display numbers. Never guess a sequence from a filtered list.
export function poolName(pool: Pool): string {
  const name = pool.number ?? new Date(pool.createdAt).toLocaleString("ru-RU");
  return pool.useIdForExport ? name + " · " + pool.id.slice(0, 8) : name;
}

export function deviceName(device: Registry["devices"][number], devices: Registry["devices"]) {
  const name = [device.name, device.lineName].filter(Boolean).join(" · ");
  const same = devices.filter((d) => d.name === device.name && d.lineName === device.lineName);
  return same.length > 1 ? name + " №" + (same.indexOf(device) + 1) : name;
}
export type Item = PoolDetail["items"][number];
export interface Registry {
  state: SsccState;
  customers: CounterpartyRecord[];
  orgName: string;
  shifts: OfficeShift[];
  devices: PoolList["devices"];
}
export type Issuer = Pick<
  Pool,
  "issuerPrefix" | "boxExtension" | "palletExtension" | "counterpartyId"
>;

/** A shift may name a customer who inherits the organization's numbering. */
export function issuer({ customers, state }: Registry, id: string | null): Issuer | null {
  const customer = customers.find((c) => c.id === id);
  if (id !== null && !customer) return null;
  const digits = customer?.sscc ?? state.extensions ?? { box: 0, pallet: 1 };
  return {
    issuerPrefix: customer?.sscc?.issuerPrefix ?? state.currentIssuerPrefix,
    counterpartyId: customer?.sscc ? id : null,
    boxExtension: digits.box,
    palletExtension: digits.pallet,
  };
}
export function ownerName({ customers, orgName }: Registry, id: string | null) {
  return id === null ? orgName : (customers.find((c) => c.id === id)?.name ?? "—");
}
export function compatible(pool: Pool, shift: OfficeShift, registry: Registry, kind: Item["kind"]) {
  const owner = issuer(registry, shift.counterpartyId);
  if (
    !owner ||
    !shift.ssccPool ||
    shift.mode !== "aggregation" ||
    shift.setItems ||
    pool.shiftId !== (shift.ssccPool.source === "general" ? null : shift.id) ||
    pool.counterpartyId !== owner.counterpartyId ||
    pool.issuerPrefix !== owner.issuerPrefix
  )
    return false;
  return kind === "box"
    ? pool.boxes > 0 && pool.boxExtension === owner.boxExtension
    : shift.palletsEnabled && pool.pallets > 0 && pool.palletExtension === owner.palletExtension;
}

export function physicalCount({
  boxes,
  pallets,
  copies,
}: Pick<Pool, "boxes" | "pallets" | "copies">) {
  return boxes + pallets * copies;
}
export function fieldNumber(value: string) {
  const number = Number(value);
  return /^\d+$/u.test(value) && Number.isSafeInteger(number) && number > 0 ? number : 0;
}
export function requiredBoxes(shift: OfficeShift | null) {
  return shift?.plannedQty ? Math.ceil(shift.plannedQty / shift.boxCapacity) : 0;
}
export function poolError(error: unknown): string {
  if (error instanceof HostError) {
    switch (error.code) {
      case "restore_pending":
        return "office.pools.restorePending";
      case "sscc_exhausted":
        return "office.pools.notEnough";
      case "sscc_pool_stale":
        return "office.pools.stale";
      case "sscc_pool_mismatch":
        return "office.pools.mismatch";
      case "sscc_pool_taken":
        return "office.pools.taken";
      case "sscc_pool_spoiled":
        return "office.pools.spoiled";
      case "conflict":
        if (error.details.constraint === "sscc_pool") return "office.pools.shiftLocked";
    }
  }
  if (error instanceof OfficeFilesError) return "office.exports.files." + error.code;
  return error instanceof HostError ? errorMessageKey(error) : "office.pools.fileFailure";
}

export function printable(item: Item) {
  return item.status !== "held" && item.status !== "spoiled" && item.status !== "revoked";
}
/** Positions are physical, while grants cover one SSCC with all of its copies. */
export function portion(pool: PoolDetail, from: number, to: number) {
  if (from < 1 || to < from || to > physicalCount(pool)) return [];
  const selected = pool.items.filter((item) => item.position >= from && item.position <= to);
  const last = selected.at(-1);
  if (
    selected[0]?.position !== from ||
    !last ||
    last.position + (last.kind === "pallet" ? pool.copies : 1) - 1 !== to
  )
    return [];
  return selected;
}
