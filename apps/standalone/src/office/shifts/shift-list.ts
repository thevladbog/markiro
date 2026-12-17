import type { TFunction } from "i18next";

import type { CloudShiftCard } from "../../host/cloud-history-read.js";
import type { HostApi, ShiftPeriod } from "../../host/api.js";
import type {
  CounterpartyRecord,
  LabelTemplateSummary,
  OfficeLine,
  OfficeProduct,
  OfficeShift,
  ShiftStatus,
} from "../../host/protocol.js";
import { civilDaysBetween, isCivilDate } from "../../lib/civil-date.js";
import { shiftProductTitle } from "../../lib/shift-product.js";
import { templateFitsSlot } from "../../lib/template-eligibility.js";

// A snapshot is never a writable OfficeShift, even if its UUID matches a local one.
export type ImportedShift = CloudShiftCard["shift"] & {
  cloud: CloudShiftCard;
  status: "closed";
  lotNumber?: never;
};
export type ShiftRow = OfficeShift | ImportedShift;

export async function importedShifts(
  api: HostApi,
  token: string,
  period: ShiftPeriod | null,
): Promise<ImportedShift[]> {
  const rows: ImportedShift[] = [];
  const production = period?.from && period.to ? { from: period.from, to: period.to } : {};
  // A local page, search and sort must operate on the whole imported window.
  for (let page = 1; ; page++) {
    const result = await api.listCloudShifts(token, { ...production, page });
    if (result.page !== page) throw new Error("Unexpected cloud history page");
    for (const cloud of result.items) {
      const date = cloud.shift.plannedDate;
      if (
        period?.plannedFrom &&
        period.plannedTo &&
        (!date || date < period.plannedFrom || date > period.plannedTo)
      )
        continue;
      rows.push({ ...cloud.shift, status: "closed", cloud });
    }
    if (page >= result.pageCount) return rows;
  }
}

/** What the status filter keeps. */
export type ShiftStatusFilter = "all" | ShiftStatus;

/** The longest period the list asks the host for, in days with both ends. */
export const MAX_PERIOD_DAYS = 366;

/** A civil date as the list writes it: `08.10.2026`. */
export function civilDateLabel(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day ?? ""}.${month ?? ""}.${year ?? ""}`;
}

/** The kinds of record a shift names by id. */
type NamedKind = "product" | "line" | "counterparty";

/**
 * How the list names a record a shift points to: its name (a product's print
 * name when it has one), marked when it is
 * archived; while its list is not loaded, or when the list lacks it, the first
 * eight characters of its id.
 */
export function recordLabel(
  kind: NamedKind,
  records: readonly (OfficeProduct | OfficeLine | CounterpartyRecord)[] | undefined,
  id: string,
  t: TFunction,
): string {
  const record = records?.find((each) => each.id === id);
  if (record === undefined) return t(`office.shifts.unknown.${kind}`, { id: id.slice(0, 8) });
  // A product is named as a shift shows it: by its print name, else its name (`shiftProductTitle`).
  const name =
    kind === "product" && "printName" in record ? shiftProductTitle(record) : record.name;
  return record.archived ? t("office.common.archivedName", { name }) : name;
}

/** Why a planned shift will not open on a station (`shift.open` refuses it). */
export type OpenBlocker =
  | "product_archived"
  | "product_draft"
  | "template_unfit"
  | "pallet_template_unfit"
  | "duplicate_template_unfit";

/**
 * Why a planned shift would be refused when a station opens it, by the lists
 * the office read: its product archived or a draft (`product_inactive`), its
 * box template switched off, narrowed or no longer of the product's group
 * (`template_not_fit`), its pallet template so too (`pallet_template_not_fit`,
 * plan О-Ф), the template of the duplicate it prints so too
 * (`duplicate_template_not_fit`, plan РЕЖ part B), in the host's order.
 * `null` when it opens, or while a list it needs is not loaded or lacks the
 * record: then nothing is claimed.
 */
export function openBlocker(
  shift: Pick<
    OfficeShift,
    "status" | "productId" | "boxTemplateId" | "palletTemplateId" | "validationPrint"
  >,
  products: readonly OfficeProduct[] | undefined,
  templates: readonly LabelTemplateSummary[] | undefined,
): OpenBlocker | null {
  if (shift.status !== "planned") return null;
  const product = products?.find((each) => each.id === shift.productId);
  if (product === undefined) return null;
  if (product.archived) return "product_archived";
  if (product.status !== "active") return "product_draft";
  const template = templates?.find((each) => each.id === shift.boxTemplateId);
  if (template === undefined) return null;
  const fits = templateFitsSlot(template, {
    purpose: "box",
    chzProductGroupCode: product.chzProductGroupCode,
  });
  if (!fits) return "template_unfit";
  const pallet = templates?.find((each) => each.id === shift.palletTemplateId);
  if (
    pallet !== undefined &&
    !templateFitsSlot(pallet, {
      purpose: "pallet",
      chzProductGroupCode: product.chzProductGroupCode,
    })
  ) {
    return "pallet_template_unfit";
  }
  const print = shift.validationPrint;
  if (print?.mode !== "duplicate_dm") return null;
  const duplicate = templates?.find((each) => each.id === print.templateId);
  if (duplicate === undefined) return null;
  const duplicateFits = templateFitsSlot(duplicate, {
    purpose: "product_duplicate",
    chzProductGroupCode: product.chzProductGroupCode,
  });
  return duplicateFits ? null : "duplicate_template_unfit";
}

/** What the filters of the list hold. */
export interface ShiftFilters {
  status: ShiftStatusFilter;
  /** `""` for every line. */
  lineId: string;
  search: string;
}

/**
 * The shifts the filters keep, in the host's order: the status, the line, and
 * a search for the text in the shift or lot number or the product's name, without case.
 * `productName` is the product's own name for the search: not the start of
 * its id or a mark that the list shows when the name is missing or archived.
 */
export function findShifts<T extends ShiftRow>(
  shifts: readonly T[],
  filters: ShiftFilters,
  productName: (shift: T) => string,
): T[] {
  const text = filters.search.trim().toLocaleLowerCase("ru");
  return shifts.filter(
    (shift) =>
      (filters.status === "all" || shift.status === filters.status) &&
      (filters.lineId === "" || shift.lineId === filters.lineId) &&
      (text === "" ||
        shift.number.toLocaleLowerCase("ru").includes(text) ||
        shift.lotNumber?.toLocaleLowerCase("ru").includes(text) ||
        productName(shift).toLocaleLowerCase("ru").includes(text)),
  );
}

/** A period the list can ask for, or why it cannot. */
export type PeriodState =
  | { kind: "none" }
  | { kind: "partial" }
  | { kind: "reversed" }
  | { kind: "too_long" }
  | { kind: "ready"; from: string; to: string };

/**
 * The period of production dates the two date fields give: none while both
 * are empty (the host's own list), `partial` while one is empty, `reversed`
 * when it ends before it starts, `too_long` beyond `MAX_PERIOD_DAYS` days
 * with both ends, otherwise ready to send.
 */
export function periodState(from: string, to: string): PeriodState {
  if (from === "" && to === "") return { kind: "none" };
  if (!isCivilDate(from) || !isCivilDate(to)) return { kind: "partial" };
  const days = civilDaysBetween(from, to);
  if (days < 0) return { kind: "reversed" };
  if (days + 1 > MAX_PERIOD_DAYS) return { kind: "too_long" };
  return { kind: "ready", from, to };
}

/** The columns of the list the office sorts by; the others (mode, marks, actions) have no order worth keeping. */
export type ShiftSortKey =
  | "number"
  | "productionDate"
  | "plannedDate"
  | "line"
  | "product"
  | "plannedQty"
  | "status"
  | "output";
export type ShiftSortDir = "asc" | "desc";

const STATUS_ORDER: Record<ShiftStatus, number> = { planned: 0, active: 1, closed: 2 };

/** What a shift output (boxes aside): a validation shift's accepted codes, else the codes in closed boxes. */
export function shiftUnits(shift: Pick<OfficeShift, "mode" | "totals">): number {
  return shift.mode === "validation" ? shift.totals.acceptedUnits : shift.totals.unitsInClosedBoxes;
}

/**
 * The shifts in the order of a column: a copy, stable (equal keys keep the host's order).
 * `names` gives the line's and the product's own names; numbers compare as numbers
 * («OCT26-010» after «OCT26-004»), a missing plan sorts last in both directions.
 */
export function sortShifts<T extends ShiftRow>(
  shifts: readonly T[],
  key: ShiftSortKey,
  dir: ShiftSortDir,
  names: { line: (shift: T) => string; product: (shift: T) => string },
): T[] {
  const sign = dir === "asc" ? 1 : -1;
  const text = (a: string, b: string) => a.localeCompare(b, "ru", { numeric: true });
  const number = (a: number, b: number) => a - b;
  const date = (a: string | null, b: string | null) =>
    a === null || b === null ? (a === b ? 0 : a === null ? 1 : -1) : sign * text(a, b);
  const units = (row: ShiftRow) => ("cloud" in row ? row.cloud.codeCount : shiftUnits(row));
  const compare = (a: T, b: T): number => {
    switch (key) {
      case "number":
        return sign * text(a.number, b.number);
      case "productionDate":
        return date(a.productionDate, b.productionDate);
      case "plannedDate":
        return date(a.plannedDate, b.plannedDate);
      case "line":
        return sign * text(names.line(a), names.line(b));
      case "product":
        return sign * text(names.product(a), names.product(b));
      case "status":
        return sign * number(STATUS_ORDER[a.status], STATUS_ORDER[b.status]);
      case "output":
        return sign * number(units(a), units(b));
      case "plannedQty": {
        // A shift without a plan goes last whichever way the column runs.
        if (a.plannedQty === null || b.plannedQty === null) {
          return a.plannedQty === b.plannedQty ? 0 : a.plannedQty === null ? 1 : -1;
        }
        return sign * number(a.plannedQty, b.plannedQty);
      }
    }
  };
  return shifts
    .map((shift, index) => ({ shift, index }))
    .sort((a, b) => compare(a.shift, b.shift) || a.index - b.index)
    .map(({ shift }) => shift);
}

/** How far back the host's list without a period keeps closed shifts (`RECENT_DAYS`), by production date. */
export const RECENT_DAYS = 31;

/**
 * Whether the host listed `shift` only because it owes a close reason (plan 2b, spec §12.9): the
 * host adds every such shift to the list whatever its period, so the request for the reason never
 * drops out of a window. Outside `asked` (both ends included, the two periods narrowing each
 * other), or for the list without a period produced more than `RECENT_DAYS` before the host's day
 * `hostToday` (the host's clock is UTC: this PC's UTC day stands in, so a shift at the window's
 * edge may be told apart a day early or late).
 */
export function beyondPeriod(
  shift: OfficeShift,
  asked: ShiftPeriod | null,
  hostToday: string,
): boolean {
  if (shift.closeReasonMissing !== true) return false;
  if (asked === null) return civilDaysBetween(shift.productionDate, hostToday) > RECENT_DAYS;
  const within = (date: string, from: string | undefined, to: string | undefined) =>
    (from === undefined || date >= from) && (to === undefined || date <= to);
  return !(
    within(shift.productionDate, asked.from, asked.to) &&
    within(shift.plannedDate, asked.plannedFrom, asked.plannedTo)
  );
}

/** The totals row of the list: what the shifts it keeps put in closed boxes and on closed pallets. */
export interface ShiftListTotals {
  shifts: number;
  units: number;
  boxes: number;
  pallets: number;
}

export function totalShifts(shifts: readonly OfficeShift[]): ShiftListTotals {
  const sum: ShiftListTotals = { shifts: shifts.length, units: 0, boxes: 0, pallets: 0 };
  for (const shift of shifts) {
    if (shift.status === "planned") continue;
    sum.units += shiftUnits(shift);
    sum.boxes += shift.totals.closedBoxes;
    sum.pallets += shift.totals.closedPallets;
  }
  return sum;
}
