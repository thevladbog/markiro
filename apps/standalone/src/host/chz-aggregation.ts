import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";

import { HostError } from "./client.js";
import { errorBodySchema, hostResponseSchema } from "./protocol.js";

export const chzEnvironmentSchema = z.enum(["sandbox", "production"]);
export const chzLevelSchema = z.enum(["boxes", "pallets"]);
export type ChzEnvironment = z.infer<typeof chzEnvironmentSchema>;
export type ChzLevel = z.infer<typeof chzLevelSchema>;

const aggregationDocumentSchema = z.object({
  participantId: z.string(),
  aggregationUnits: z
    .array(
      z.object({
        unitSerialNumber: z.string(),
        unitSerialNumberType: z.literal("BOX"),
        aggregationType: z.literal("AGGREGATION"),
        sntins: z.array(z.string()).min(1),
      }),
    )
    .min(1),
});
export type ChzDocument = z.infer<typeof aggregationDocumentSchema>;
const chzPreviewSchema = z.object({
  document: aggregationDocumentSchema,
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
});

export const shiftAggregationSchema = z.object({
  participantInn: z.string(),
  productGroup: z.string(),
  boxesProcessed: z.boolean(),
  restoreCheckRequired: z.boolean().optional(),
  preview: chzPreviewSchema.optional(),
  lateDataAt: z.iso.datetime({ offset: true }).nullable(),
  report: z
    .object({
      attemptId: z.uuid(),
      state: z.enum(["sending", "submitted", "unknown", "rejected"]),
      documentId: z.string().nullable(),
      canRelease: z.boolean().optional(),
      released: z.boolean().optional(),
      needsDocumentBody: z.boolean().optional(),
      status: z.string().nullable(),
      updatedAt: z.iso.datetime({ offset: true }),
      digest: z.string().regex(/^[0-9a-f]{64}$/u),
      aggregateCount: z.number().int().positive(),
      participantInn: z.string(),
      productGroup: z.string(),
    })
    .nullable(),
});

export type ShiftAggregation = z.infer<typeof shiftAggregationSchema>;

const count = z.number().int().nonnegative();
export const chzCodeCheckSummariesSchema = z.record(
  z.uuid(),
  z.object({
    state: z.enum([
      "unchecked",
      "queued",
      "running",
      "failed",
      "incomplete",
      "empty",
      "problems",
      "passed",
    ]),
    total: count,
    problems: count,
    unverified: count,
    finishedAt: z.string().nullable(),
    failure: z.string().nullable(),
  }),
);
export type ChzCodeCheckSummary = z.infer<typeof chzCodeCheckSummariesSchema>[string];

// Ten UUIDs and encoded separators fit the native host client's 512-byte URL limit.
export const CHZ_SUMMARY_BATCH_SIZE = 10;
export const CHZ_PROBLEMS_PAGE_SIZE = 50;
export const chzCodeCheckProblemsSchema = z.object({
  total: count,
  rows: z.array(
    z.object({
      hash: z.string().regex(/^[0-9a-f]{64}$/u),
      cis: z.string(),
      status: z.string().nullable(),
      expiresAt: z.string().nullable(),
      reason: z.enum(["expired", "circulation", "expired_and_circulation", "not_found"]),
    }),
  ),
});
export type ChzCodeCheckProblems = z.infer<typeof chzCodeCheckProblemsSchema>;

const certificatesSchema = z.array(
  z.object({
    thumbprint: z.string(),
    subject: z.string(),
    inn: z.string().nullable(),
    notAfter: z.string(),
    hasPrivateKey: z.boolean(),
  }),
);

const resultSchema = z.object({
  httpStatus: z.number().nullable(),
  errors: z.array(z.string()),
  unrecordedDocumentId: z.string().nullable(),
});

export type ChzOperationResult = z.infer<typeof resultSchema>;
export type ChzCertificate = z.infer<typeof certificatesSchema>[number];

export const chzConnectionSchema = z.object({
  environment: chzEnvironmentSchema,
  thumbprint: z.string().regex(/^[0-9A-F]{40}$/u),
  usePowerOfAttorney: z.boolean(),
});

export type ChzConnection = z.infer<typeof chzConnectionSchema>;

interface Target extends ChzConnection {
  shiftId: string;
  level: ChzLevel;
  officeToken: string;
}

export class ChzError extends Error {
  constructor(
    readonly code: string,
    readonly remoteOrderId?: string,
  ) {
    super(code);
    this.name = "ChzError";
  }
}

export function decodeChzError(error: unknown): ChzError | HostError {
  const native = z
    .object({ code: z.string(), remoteOrderId: z.uuid().optional() })
    .safeParse(error);
  if (native.success) return new ChzError(native.data.code, native.data.remoteOrderId);
  const host = z.object({ host: hostResponseSchema }).safeParse(error);
  if (host.success) {
    const failure = errorBodySchema.safeParse(host.data.host.body);
    if (failure.success) {
      return new HostError({
        kind: "api",
        code: failure.data.error.code,
        message: failure.data.error.message,
        status: host.data.host.status,
        details: failure.data.error.details ?? {},
      });
    }
  }
  return new ChzError("invalid_response");
}

export async function chzCommand<T>(
  name: string,
  input: Record<string, unknown>,
  schema: z.ZodType<T>,
): Promise<T> {
  const raw: unknown = await invoke(name, input).catch((error: unknown) => {
    throw decodeChzError(error);
  });
  const result = schema.safeParse(raw);
  if (!result.success) throw new ChzError("invalid_response");
  return result.data;
}

export const chz = {
  runCodeCheck: (officeToken: string, connection: ChzConnection, shiftId: string | null) =>
    chzCommand("chz_run_code_check", { officeToken, ...connection, shiftId }, z.boolean()),
  certificates: (officeToken: string) =>
    chzCommand("chz_certificates", { officeToken }, certificatesSchema),
  checkConnection: (officeToken: string, connection: ChzConnection) =>
    chzCommand("chz_check_connection", { officeToken, ...connection }, z.null()),
  submit: (target: Target, document: ChzDocument, expectedProductGroup: string) =>
    chzCommand("chz_submit", { ...target, document, expectedProductGroup }, resultSchema),
  refresh: (target: Target, documentId: string | null) =>
    chzCommand("chz_refresh", { ...target, documentId }, resultSchema),
};
