import type { ChzDocumentFilters, ChzDocumentRow } from "../../../host/chz-documents.js";
import { civilDaysBetween, civilToday, isCivilDate } from "../../../lib/civil-date.js";

export const DOCUMENT_TYPES = ["order", "production", "aggregation", "other"] as const;
export const DOCUMENT_STATES = [
  "pending",
  "ready",
  "registered",
  "rejected",
  "reconcile",
  "cancelled",
] as const;
export const ENVIRONMENTS = ["production", "sandbox"] as const;

function knownValue<T extends string>(choices: readonly T[], value: string | null): T | undefined {
  return choices.find((choice) => choice === value);
}

export function registryFilters(params: URLSearchParams): ChzDocumentFilters {
  const type = knownValue(DOCUMENT_TYPES, params.get("tab"));
  const state = knownValue(DOCUMENT_STATES, params.get("state"));
  const environment = knownValue(ENVIRONMENTS, params.get("environment"));
  const query = params.get("q")?.trim();
  const shiftId = params.get("shiftId");
  const from = params.get("from");
  const to = params.get("to");
  const page = Number(params.get("page"));
  return {
    ...(type === undefined ? {} : { type }),
    ...(state === undefined ? {} : { state }),
    ...(environment === undefined ? {} : { environment }),
    ...(query ? { query } : {}),
    ...(query && shiftId ? { shiftId } : {}),
    ...(from !== null && isCivilDate(from) ? { from } : {}),
    ...(to !== null && isCivilDate(to) ? { to } : {}),
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
  };
}

export function orderFormat(
  formats: readonly { templateId: number }[],
  chosen: number | undefined,
): number | undefined {
  if (formats.length === 1) return formats[0]?.templateId;
  return formats.find((format) => format.templateId === chosen)?.templateId;
}

export type SerialError = "count" | "format" | "duplicate";

export function serialNumbers(
  input: string,
  quantity: number,
  length: number,
): { numbers: string[] } | { error: SerialError } {
  const numbers = input
    .split(/\r?\n/u)
    .map((serial) => serial.trim())
    .filter(Boolean);
  if (numbers.length !== quantity) return { error: "count" };
  if (
    numbers.some(
      (serial) => serial.length !== length || !/^[-!"%&'()*+,./0-9:;<=>?A-Z_a-z]+$/u.test(serial),
    )
  ) {
    return { error: "format" };
  }
  if (new Set(numbers).size !== numbers.length) return { error: "duplicate" };
  return { numbers };
}

export type CodeDeadline =
  | { kind: "receive" | "application"; date: string; remainingDays: number }
  | { kind: "expired"; date?: string }
  | { kind: "none" | "pending" | "unknown" | "notIssued" };

export function codeDeadline(
  state: ChzDocumentRow["state"],
  expiryKind: ChzDocumentRow["expiryKind"],
  expiresAt: string | null,
  bufferStatus: string | null,
  now: Date,
  zone: string | null = null,
): CodeDeadline {
  if (bufferStatus === "EXPIRED" && expiryKind !== "application" && expiryKind !== "none") {
    return { kind: "expired" };
  }
  const deadlineZone = expiryKind === "application" ? "Europe/Moscow" : zone;
  const today = civilToday(deadlineZone, now);
  if (state === "rejected" || state === "cancelled") return { kind: "notIssued" };
  if (expiryKind === "none") return { kind: "none" };
  if ((expiryKind === "receive" || expiryKind === "application") && expiresAt !== null) {
    const instant = new Date(expiresAt);
    const isCalendarDate = isCivilDate(expiresAt);
    const date = isCalendarDate
      ? expiresAt
      : Number.isFinite(instant.getTime())
        ? civilToday(
            deadlineZone,
            new Date(instant.getTime() - (expiryKind === "application" ? 1 : 0)),
          )
        : null;
    if (date !== null) {
      const remainingDays = civilDaysBetween(today, date);
      if (expiryKind === "receive" && (remainingDays < 0 || (!isCalendarDate && instant <= now))) {
        return { kind: "expired", date };
      }
      return { kind: expiryKind, date, remainingDays };
    }
  }
  return { kind: state === "pending" ? "pending" : "unknown" };
}

/** The local document ID is stable even if the request has no ID in Честный знак yet. */
export function documentNumber(id: string, type: ChzDocumentRow["type"]): string {
  const prefix = type === "order" ? "ЗК-" : type === "aggregation" ? "АГ-" : "";
  return prefix + id.slice(0, 8);
}
