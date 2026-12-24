import { z } from "zod";

import type { RawLabel } from "../hardware/hardware.js";
import { savedFolderSchema } from "../office/exports/office-files.js";
import { chzCommand } from "./chz-aggregation.js";

export const MAX_PRINT_CODES = 500;
export const PRINT_HISTORY_PAGE = 50;
const int = z.number().int().nonnegative();
export const printTemplateSchema = z.enum(["product_v1", "code_v1", "square20_v1", "round20_v1"]);
export type PrintTemplate = z.infer<typeof printTemplateSchema>;
const timestamp = z.iso.datetime({ offset: true });
const code = z.object({ raw: z.string(), cis: z.string() });
export type PrintCode = z.infer<typeof code>;
export const printCodesSchema = z.object({ codes: z.array(code), nextAfter: int.nullable() });
export const printJobSchema = z.object({
  id: z.uuid(),
  first: int.positive(),
  quantity: int.positive(),
  template: printTemplateSchema,
  queue: z.string().nullable(),
  state: z.enum(["preparing", "queued", "unknown", "failed", "saved", "confirmed"]),
  spoolerId: int.positive().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  actor: z.string(),
  confirmedCount: int,
  nextFirst: int.positive().nullable(),
  nextQuantity: int.positive().nullable(),
});
export type PrintJob = z.infer<typeof printJobSchema>;
export const printHistorySchema = z.object({
  codes: z.array(
    z.object({
      n: int.positive(),
      cis: z.string(),
      firstPrintedAt: timestamp.nullable(),
      firstJobId: z.uuid().nullable(),
      actor: z.string().nullable(),
    }),
  ),
  jobs: z.array(printJobSchema),
  confirmedCount: int,
  rangeConfirmedCount: int,
  firstPrintedAt: timestamp.nullable(),
  moreCodes: z.boolean(),
  moreJobs: z.boolean(),
});
export type PrintHistory = z.infer<typeof printHistorySchema>;
export const printConfirmationSchema = z.object({ allowed: z.boolean(), job: printJobSchema });
export interface PrintRange {
  first: number;
  quantity: number;
}
export interface PrintHistoryFilters extends Partial<PrintRange> {
  offset?: number;
  jobOffset?: number;
  search?: string;
  printed?: boolean;
}
export function printHistoryPath(orderId: string, filters: PrintHistoryFilters = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const query = params.toString().replaceAll("*", "%2A");
  return `/v1/office/chz-orders/${orderId}/print${query ? `?${query}` : ""}`;
}

const printIdentity = { id: z.uuid(), epoch: z.string() };
const printResultState = z.enum(["queued", "unknown", "failed", "saved"]);
export const confirmPrintSchema = z.strictObject({
  ...printIdentity,
  first: int.positive(),
  quantity: int.max(MAX_PRINT_CODES),
});
export type ConfirmPrint = z.infer<typeof confirmPrintSchema>;
export const printEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...printIdentity,
    kind: z.literal("begin"),
    first: int.positive(),
    quantity: int.positive().max(MAX_PRINT_CODES),
    template: printTemplateSchema,
    queue: z.string().nullable(),
  }),
  z.strictObject({
    ...printIdentity,
    kind: z.literal("finish"),
    state: printResultState,
    spoolerId: int.positive().nullable(),
  }),
]);

interface NativePrintRequest extends Omit<ConfirmPrint, "quantity"> {
  queue: string | null;
  raw?: RawLabel;
  template: PrintTemplate;
  expectedConfirmedCount: number | null;
  pages: string[];
}

const printResult = z.object({
  state: printResultState,
  error: z.string().nullable(),
  savedFolder: savedFolderSchema.nullable(),
});
export type PrintResult = z.infer<typeof printResult>;
export const chzOrderPrint = {
  recover: (officeToken: string, orderId: string, epoch: string) =>
    chzCommand("chz_order_recover_print", { officeToken, orderId, epoch }, z.null()),
  dpi: (queue: string) =>
    chzCommand("chz_order_printer_dpi", { queue }, z.union([z.literal(203), z.literal(300)])),
  checkLabel: (queue: string, payload: string) =>
    chzCommand("chz_order_check_print_label", { queue, payload }, z.null()),
  output: (officeToken: string, orderId: string, input: NativePrintRequest) =>
    chzCommand("chz_order_print", { officeToken, orderId, input }, printResult),
};
