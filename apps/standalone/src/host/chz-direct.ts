import { z } from "zod";
import { chzCertificateResponseSchema, chzProductionResponseSchema } from "./protocol.js";

import { chzCommand, chzEnvironmentSchema, type ChzConnection } from "./chz-aggregation.js";
import type { ChzOrderConnection } from "./chz-documents.js";

export type ChzSource = "shift" | "box" | "pallet";
export type ChzDirectKind =
  "application" | "introduction" | "disaggregation" | "add_members" | "remove_members";

export const chzDirectPreview = z.object({
  restoredShift: z.boolean().optional(),
  digest: z.string(),
  group: z.string(),
  groupName: z.string().optional(),
  flow: z.enum(["automatic", "separate", "external_application"]).optional(),
  certificate: chzCertificateResponseSchema.optional(),
  defaults: chzProductionResponseSchema.optional(),
  shelfLifeDays: z.number().int().positive().optional(),
  documents: z
    .array(
      z.object({
        id: z.uuid(),
        environment: chzEnvironmentSchema,
        documentKind: z.string(),
        status: z.string(),
        matchesSource: z.boolean(),
        productionDate: z.iso.date().optional(),
      }),
    )
    .optional(),
  inn: z.string(),
  productionDate: z.string(),
  sscc: z.string().nullable(),
  restoreRequiredFor: z.array(chzEnvironmentSchema).optional(),
  count: z.number().int().nonnegative(),
});
export type ChzDirectPreview = z.infer<typeof chzDirectPreview>;

export const chzDirectRestoreReview = z.strictObject({
  environment: chzEnvironmentSchema,
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
});

export const chzDirectAttempt = z.object({
  id: z.uuid(),
  environment: chzEnvironmentSchema,
  sourceId: z.uuid(),
  shiftId: z.uuid(),
  documentKind: z.string(),
  participantInn: z.string(),
  productGroup: z.string(),
  omsId: z.uuid().nullable(),
  status: z.string(),
  externalId: z.string().nullable(),
  payloadDigest: z.string().optional(),
  productionDate: z.iso.date().optional(),
  sourceEpoch: z.string().optional(),
  senderDeviceName: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  count: z.number().int().positive(),
  errors: z.array(z.string()),
});
export type ChzDirectAttempt = z.infer<typeof chzDirectAttempt>;

export interface ChzSubmissionParameters {
  reviewedApplicationId?: string;
  confirmedRestoredDate?: string;
  productionDate?: string;
  expirationDate?: string;
  alcoholVolume?: string;
  kpp?: string;
  fiasId?: string;
  documentNumber?: string;
  documentDate?: string;
  batchNumber?: string;
  expirationTime?: string;
  vsdNumber?: string;
  wellNumber?: string;
  licenceNumber?: string;
  licenceDate?: string;
  tnved?: string;
  certificate?: { kind: string; number: string; date: string };
  expectedMembers?: string[];
  expectedLocalMembers?: string[];
}

export function sendChzDocument(
  officeToken: string,
  request: ChzConnection & {
    sourceKind: ChzSource;
    sourceId: string;
    digest: string;
    kind: ChzDirectKind;
    parameters: ChzSubmissionParameters;
    suz: ChzOrderConnection | null;
  },
) {
  return chzCommand("chz_direct_send", { officeToken, request }, chzDirectAttempt);
}

export function refreshChzDocument(
  officeToken: string,
  id: string,
  connection: ChzConnection,
  suz: ChzOrderConnection | null,
  recoveryNumber?: string,
) {
  return chzCommand(
    "chz_direct_refresh",
    {
      officeToken,
      id,
      thumbprint: connection.thumbprint,
      usePowerOfAttorney: connection.usePowerOfAttorney,
      suz,
      recoveryNumber: recoveryNumber ?? null,
    },
    chzDirectAttempt,
  );
}

export function confirmChzDocumentAbsent(officeToken: string, id: string, senderStopped: boolean) {
  return chzCommand(
    "chz_direct_confirm_absent",
    { officeToken, id, senderStopped },
    chzDirectAttempt,
  );
}
