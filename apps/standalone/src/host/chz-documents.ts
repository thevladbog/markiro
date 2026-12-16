import { z } from "zod";

import { isCivilDate } from "../lib/civil-date.js";
import { savedFolderSchema } from "../office/exports/office-files.js";

import {
  chzConnectionSchema,
  chzEnvironmentSchema,
  chzLevelSchema,
  chzCommand,
} from "./chz-aggregation.js";

const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const expiryKind = z.enum(["receive", "application", "none", "unknown"]);
export const documentType = z.enum(["order", "aggregation", "production", "other"]);
export const documentState = z.enum([
  "pending",
  "ready",
  "registered",
  "rejected",
  "reconcile",
  "cancelled",
]);

export interface ChzDocumentFilters {
  type?: z.infer<typeof documentType>;
  environment?: z.infer<typeof chzEnvironmentSchema>;
  state?: z.infer<typeof documentState>;
  query?: string;
  from?: string;
  to?: string;
  page?: number;
}

export function chzDocumentsPath(filters: ChzDocumentFilters = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === "") continue;
    if (key === "from" || key === "to") {
      if (typeof value !== "string" || !isCivilDate(value)) continue;
      const boundary = new Date(`${value}T00:00:00`);
      if (key === "to") boundary.setDate(boundary.getDate() + 1);
      params.set(key, boundary.toISOString());
    } else {
      params.set(key, String(value));
    }
  }
  // IPC accepts percent escapes, while form-encoded spaces use a raw plus.
  const query = params
    .toString()
    .replaceAll("+", "%20")
    .replaceAll(".", "%2E")
    .replaceAll("*", "%2A");
  return "/v1/office/chz-documents" + (query ? "?" + query : "");
}

export const chzDocumentRowSchema = z.object({
  id: z.uuid(),
  type: documentType,
  environment: chzEnvironmentSchema,
  state: documentState,
  createdAt: timestamp,
  updatedAt: timestamp,
  externalId: z.string().nullable(),
  productName: z.string().nullable(),
  gtin: z.string().nullable(),
  shiftId: z.uuid().nullable(),
  shiftNumber: z.string().nullable(),
  level: chzLevelSchema.nullable(),
  expiresAt: timestamp.nullable(),
  expiryKind: expiryKind.nullable(),
  bufferStatus: z.string().nullable(),
  remoteKind: z.string().optional(),
  direct: z.boolean().optional(),
  receivedCount: count.nullable().optional(),
  quantity: count.nullable().optional(),
});
export type ChzDocumentRow = z.infer<typeof chzDocumentRowSchema>;

export const chzDocumentsPageSchema = z.object({
  rows: z.array(chzDocumentRowSchema),
  total: count,
  page: count,
  pageCount: count,
});
export type ChzDocumentsPage = z.infer<typeof chzDocumentsPageSchema>;

const historyEvent = z.object({
  at: timestamp,
  event: z.string(),
  actor: z.string().nullable(),
  remoteStatus: z.string().nullable().optional(),
});
export const chzDocumentHistorySchema = z.array(historyEvent);
export type ChzDocumentHistory = z.infer<typeof chzDocumentHistorySchema>;
export const chzAggregationRecordSchema = z.object({
  document: chzDocumentRowSchema,
  participantInn: z.string(),
  productGroup: z.string(),
  digest: z.string(),
  aggregateCount: count,
  remoteStatus: z.string().nullable(),
  state: z.string(),
  history: chzDocumentHistorySchema,
  errors: z.array(z.string()).optional(),
});
export type ChzAggregationRecord = z.infer<typeof chzAggregationRecordSchema>;

export const suzConnectionSchema = z.object({ omsId: z.uuid(), omsConnection: z.uuid() });
export const chzOrderConnectionSchema = chzConnectionSchema.extend(suzConnectionSchema.shape);
export type ChzOrderConnection = z.infer<typeof chzOrderConnectionSchema>;

export const chzOrderOptionsSchema = z.object({
  productId: z.uuid(),
  gtin: z.string(),
  productGroup: z.string(),
  participantInn: z.string(),
  // Hosts predating multi-length groups only return the top-level length.
  formats: z.array(
    z.object({
      templateId: z.number().int().positive(),
      name: z.string(),
      serialLength: z.number().int().positive().optional(),
    }),
  ),
  paymentSelectable: z.boolean().optional(),
  serialLength: count,
});
export type ChzOrderOptions = z.infer<typeof chzOrderOptionsSchema>;

const releaseMethod = z.enum(["PRODUCTION", "IMPORT"]);
// null means the UNIT order has no paymentType field in СУЗ.
const paymentType = z.union([z.literal(1), z.literal(2)]).nullable();
export const chzOrderParameters = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  environment: chzEnvironmentSchema,
  omsId: z.uuid(),
  quantity: z.number().int().positive(),
  templateId: z.number().int().positive(),
  releaseMethod,
  paymentType,
  serialNumbers: z.array(z.string()),
});
export type CreateChzOrder = z.infer<typeof chzOrderParameters>;

export const chzOrderSchema = chzOrderParameters.extend({
  gtin: z.string(),
  productName: z.string(),
  productGroup: z.string(),
  participantInn: z.string(),
  status: z.enum([
    "reserved",
    "sending",
    "unknown",
    "submitted",
    "rejected",
    "complete",
    "cancelled",
  ]),
  orderId: z.uuid().nullable(),
  receivedCount: count,
  bufferStatus: z.string().nullable(),
  availableCount: count.nullable(),
  receiveNeedsReconciliation: z.boolean(),
  attemptId: z.uuid().nullable(),
  receiveAttemptId: z.uuid().nullable(),
  receiveQuantity: count.nullable(),
  blockIds: z.array(z.uuid()),
  receiptDeadlines: z.array(
    z.object({ blockId: z.uuid(), count, reportDueAt: timestamp.nullable() }),
  ),
  expiresAt: timestamp.nullable(),
  reportDueAt: timestamp.nullable(),
  rejectionReason: z.string().nullable(),
  epoch: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type ChzOrder = z.infer<typeof chzOrderSchema>;

export function chzOrderDeadline(order: ChzOrder): {
  kind: z.infer<typeof expiryKind>;
  expiresAt: string | null;
} {
  const canReceive = order.receivedCount < order.quantity;
  if (
    order.reportDueAt !== null &&
    (!canReceive ||
      order.expiresAt === null ||
      Date.parse(order.reportDueAt) <= Date.parse(order.expiresAt))
  ) {
    return { kind: "application", expiresAt: order.reportDueAt };
  }
  if (canReceive && order.expiresAt !== null) {
    return { kind: "receive", expiresAt: order.expiresAt };
  }
  if (
    !canReceive &&
    order.paymentType === 1 &&
    [
      "milk",
      "chemistry",
      "beer",
      "nabeer",
      "antiseptic",
      "bio",
      "wheelchairs",
      "water",
      "petfood",
      "conserve",
      "vegetableoil",
      "vetpharma",
      "seafood",
      "softdrinks",
    ].includes(order.productGroup)
  ) {
    return { kind: "none", expiresAt: null };
  }
  return { kind: "unknown", expiresAt: null };
}

export const chzOrders = {
  checkConnection: (officeToken: string, connection: ChzOrderConnection) =>
    chzCommand("chz_order_check_connection", { officeToken, connection }, z.null()),
  submit: (officeToken: string, orderId: string, connection: ChzOrderConnection) =>
    chzCommand("chz_order_submit", { officeToken, orderId, connection }, chzOrderSchema),
  refresh: (
    officeToken: string,
    orderId: string,
    connection: ChzOrderConnection,
    remoteOrderId?: string,
  ) =>
    chzCommand(
      "chz_order_refresh",
      { officeToken, orderId, connection, remoteOrderId: remoteOrderId ?? null },
      chzOrderSchema,
    ),
  receive: (
    officeToken: string,
    orderId: string,
    connection: ChzOrderConnection,
    recoveryOnly?: boolean,
  ) =>
    chzCommand(
      "chz_order_receive",
      { officeToken, orderId, connection, ...(recoveryOnly === true ? { recoveryOnly } : {}) },
      chzOrderSchema,
    ),
  export: (officeToken: string, orderId: string, format: "txt" | "csv", full: boolean) =>
    chzCommand("chz_order_export", { officeToken, orderId, format, full }, savedFolderSchema),
};

export const chzRemoteDetails = z.object({
  externalId: z.string(),
  environment: chzEnvironmentSchema,
  productGroup: z.string(),
  kind: z.string(),
  status: z.string(),
  createdAt: timestamp,
  receivedAt: timestamp,
  errors: z.array(z.string()),
});

export type ChzRemoteDetails = z.infer<typeof chzRemoteDetails>;
const syncCursor = z.object({ id: z.string(), date: z.string() });
export type ChzSyncCursor = z.infer<typeof syncCursor>;
const syncResult = z.object({
  changed: count,
  next: syncCursor.nullable(),
  failure: z.unknown().optional(),
});

export function syncChzDocuments(
  officeToken: string,
  connection: z.infer<typeof chzConnectionSchema>,
  productGroup: string,
  direction: "outgoing" | "incoming",
  cursor: ChzSyncCursor | null,
) {
  return chzCommand(
    "chz_sync_documents",
    { officeToken, ...connection, productGroup, direction, cursor },
    syncResult,
  );
}
