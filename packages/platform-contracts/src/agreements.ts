import { z } from "zod";

import {
  platformTenantIdSchema,
  platformTimestampSchema,
  platformUuidSchema,
} from "./primitives.js";

export const agreementStatusSchema = z.enum(["draft", "in_review", "sent", "signed", "terminated"]);
export type AgreementStatus = z.infer<typeof agreementStatusSchema>;

/**
 * Sent records still accept attachments. The API locks the terms until
 * withdrawal and refuses to withdraw an order with recorded payments.
 * Signed and terminated records keep the captured evidence.
 */
export const AGREEMENT_TRANSITIONS = {
  draft: ["in_review", "sent"],
  in_review: ["draft", "sent"],
  sent: ["draft", "in_review", "signed"],
  signed: ["terminated"],
  terminated: [],
} as const satisfies Record<AgreementStatus, readonly AgreementStatus[]>;

export const AGREEMENT_EDITABLE_STATUSES = ["draft", "in_review", "sent"] as const;

export function isAgreementTransitionAllowed(from: AgreementStatus, to: AgreementStatus): boolean {
  return (AGREEMENT_TRANSITIONS[from] as readonly AgreementStatus[]).includes(to);
}

export function isAgreementEditable(status: AgreementStatus): boolean {
  return (AGREEMENT_EDITABLE_STATUSES as readonly AgreementStatus[]).includes(status);
}

const commonRequisites = {
  name: z.string().trim().min(1).max(500),
  address: z.string().trim().min(1).max(1_000).nullable(),
  email: z.email().max(254).nullable(),
  phone: z.string().trim().min(1).max(64).nullable(),
  bankName: z.string().trim().min(1).max(300).nullable(),
  bic: z
    .string()
    .regex(/^\d{9}$/)
    .nullable(),
  settlementAccount: z
    .string()
    .regex(/^\d{20}$/)
    .nullable(),
  correspondentAccount: z
    .string()
    .regex(/^\d{20}$/)
    .nullable(),
};

const individualRequisites = z
  .object({
    ...commonRequisites,
    kind: z.literal("individual"),
    inn: z
      .string()
      .regex(/^\d{12}$/)
      .nullable(),
  })
  .strict();
const selfEmployedRequisites = z
  .object({
    ...commonRequisites,
    kind: z.literal("self_employed"),
    inn: z.string().regex(/^\d{12}$/),
  })
  .strict();
const soleProprietorRequisites = z
  .object({
    ...commonRequisites,
    kind: z.literal("sole_proprietor"),
    inn: z.string().regex(/^\d{12}$/),
    ogrnip: z.string().regex(/^\d{15}$/),
  })
  .strict();
const legalEntityRequisites = z
  .object({
    ...commonRequisites,
    kind: z.literal("legal_entity"),
    inn: z.string().regex(/^\d{10}$/),
    kpp: z.string().regex(/^\d{9}$/),
    ogrn: z.string().regex(/^\d{13}$/),
  })
  .strict();

export const agreementRequisitesSchema = z.discriminatedUnion("kind", [
  individualRequisites,
  selfEmployedRequisites,
  soleProprietorRequisites,
  legalEntityRequisites,
]);
export type AgreementRequisitesInput = z.infer<typeof agreementRequisitesSchema>;

export const agreementSignatorySchema = z
  .object({
    position: z.string().trim().min(1).max(300).nullable(),
    fullName: z.string().trim().min(1).max(300).nullable(),
    authorityBasis: z.string().trim().min(1).max(500).nullable(),
  })
  .strict();

const requiredText = z.string().trim().min(1).max(500);
const orderAmount = z.string().regex(/^\d{1,12}([.,]\d{1,2})?$/);
const quota = z.number().int().positive().max(100000);
export const agreementOrderSchema = z
  .object({
    tenantId: platformTenantIdSchema,
    invoiceId: platformUuidSchema,
    site: requiredText,
    contact: requiredText,
    email: z.email().max(254),
    handheld: z.boolean(),
    plan: z.enum(["start", "line", "shop", "factory"]),
    factory: z
      .object({ lines: quota, stations: quota, office: quota, price: orderAmount })
      .strict()
      .optional(),
    extraStations: z.number().int().min(0).max(10000).optional(),
    extraLines: z.number().int().min(0).max(10000).optional(),
    extras: requiredText,
    adjustments: requiredText,
    discount: orderAmount.optional(),
    services: requiredText,
  })
  .strict()
  .refine(
    (v) =>
      (v.plan === "factory") === Boolean(v.factory) &&
      (v.plan === "line" || v.plan === "shop" || (!v.extraStations && !v.extraLines)),
  );
export type AgreementOrder = z.infer<typeof agreementOrderSchema>;

export const orderSnapshotSchema = z
  .object({
    order: agreementOrderSchema,
    number: requiredText,
    issued: z.iso.date(),
    due: z.iso.date(),
    total: requiredText,
    lines: z
      .array(
        z
          .object({ name: z.string(), amount: z.string(), quantity: z.number().int().positive() })
          .strict(),
      )
      .min(1),
    offer: z
      .object({
        code: requiredText,
        revision: requiredText,
        url: z.url(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  })
  .strict();
export type OrderSnapshot = z.infer<typeof orderSnapshotSchema>;

export const agreementProofSchema = z
  .object({
    documentId: platformUuidSchema,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type AgreementProof = z.infer<typeof agreementProofSchema>;
const channelSchema = z.enum(["email", "edo", "paper"]);
export type AgreementChannel = z.infer<typeof channelSchema>;
export const agreementDispatchSchema = agreementProofSchema.extend({
  at: platformTimestampSchema,
  channel: channelSchema,
});

export const individualOrderSchema = z
  .object({
    site: requiredText,
    plan: requiredText,
    limits: requiredText,
    period: requiredText,
    price: requiredText,
    activation: requiredText,
    services: requiredText,
  })
  .strict();
export type IndividualOrder = z.infer<typeof individualOrderSchema>;

export const agreementTermsSchema = z
  .object({
    scope: individualOrderSchema.optional(),
    disputeVenue: z.string().trim().min(1).max(500).nullable(),
    penaltyRatePercent: z
      .string()
      .regex(/^\d{1,2}(,\d{1,3})?$/)
      .nullable(),
    penaltyCapPercent: z
      .string()
      .regex(/^\d{1,3}(,\d{1,2})?$/)
      .nullable(),
  })
  .strict();

/**
 * The editable project is Russian or bilingual. The operator separately
 * records the agreed and signed PDF files.
 */
export const agreementDocumentFormSchema = z.enum(["ru", "ru_en"]);
export type AgreementDocumentForm = z.infer<typeof agreementDocumentFormSchema>;

const agreementSummarySchema = z
  .object({
    scenario: z.enum(["individual", "offer"]).optional(),
    id: platformUuidSchema,
    number: z.string(),
    status: agreementStatusSchema,
    documentForm: agreementDocumentFormSchema,
    counterpartyName: z.string(),
    counterpartyInn: z.string().nullable(),
    conclusionDate: z.string().nullable(),
    tenantId: platformTenantIdSchema.nullable(),
    signedAt: platformTimestampSchema.nullable(),
    createdAt: platformTimestampSchema,
  })
  .strict();
export type AgreementSummary = z.infer<typeof agreementSummarySchema>;

export const agreementDocumentKindSchema = z.enum(["draft", "generated", "attachment"]);

const agreementDocumentSchema = z
  .object({
    id: platformUuidSchema,
    kind: agreementDocumentKindSchema,
    filename: z.string(),
    mediaType: z.string(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    byteSize: z.number().int().positive(),
    /** The rendered or uploaded copy belongs to an earlier revision. */
    stale: z.boolean(),
    createdAt: platformTimestampSchema,
  })
  .strict();
export type AgreementDocument = z.infer<typeof agreementDocumentSchema>;

const agreementDetailSchema = agreementSummarySchema
  .extend({
    orderSnapshot: orderSnapshotSchema.optional(),
    dispatch: agreementDispatchSchema.optional(),
    evidence: agreementProofSchema.optional(),
    city: z.string().nullable(),
    counterparty: agreementRequisitesSchema,
    contractor: agreementRequisitesSchema,
    signatory: agreementSignatorySchema,
    terms: agreementTermsSchema,
    terminatedAt: platformTimestampSchema.nullable(),
    terminationReason: z.string().nullable(),
    editable: z.boolean(),
    documents: z.array(agreementDocumentSchema).readonly(),
  })
  .strict();
export type AgreementDetail = z.infer<typeof agreementDetailSchema>;

const individualBody = z
  .object({
    number: z.string().trim().min(1).max(120).optional(),
    conclusionDate: z.iso
      .date()
      .refine((date) => date >= "1980-01-01" && date <= "2107-12-31")
      .optional(),
    city: z.string().trim().min(1).max(200).optional(),
    documentForm: agreementDocumentFormSchema.optional(),
    counterparty: agreementRequisitesSchema,
    signatory: agreementSignatorySchema.optional(),
    terms: agreementTermsSchema.optional(),
  })
  .strict();
export type CreateAgreementInput = z.infer<typeof individualBody>;
const createBody = z.union([individualBody, z.object({ order: agreementOrderSchema }).strict()]);
export type CreateDealInput = z.infer<typeof createBody>;

const updateBody = z
  .object({
    order: agreementOrderSchema.optional(),
    number: z.string().trim().min(1).max(120).optional(),
    conclusionDate: z.iso
      .date()
      .refine((date) => date >= "1980-01-01" && date <= "2107-12-31")
      .nullable()
      .optional(),
    city: z.string().trim().min(1).max(200).nullable().optional(),
    documentForm: agreementDocumentFormSchema.optional(),
    counterparty: agreementRequisitesSchema.optional(),
    signatory: agreementSignatorySchema.optional(),
    terms: agreementTermsSchema.optional(),
  })
  .strict();
export type UpdateAgreementInput = z.infer<typeof updateBody>;

const transitionBody = z
  .object({
    status: agreementStatusSchema,
    proof: agreementProofSchema.optional(),
    channel: channelSchema.optional(),
    terminationReason: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.status === "sent") !== Boolean(value.channel))
      context.addIssue({
        code: "custom",
        path: ["channel"],
        message: "Only dispatch requires a delivery channel",
      });
    if ((value.status === "signed" || value.status === "sent") !== Boolean(value.proof)) {
      context.addIssue({
        code: "custom",
        path: ["proof"],
        message: "Dispatch and signature require the reviewed document",
      });
    }
    if (value.status === "terminated" && !value.terminationReason) {
      context.addIssue({
        code: "custom",
        path: ["terminationReason"],
        message: "Termination requires a reason",
      });
    }
    if (value.status !== "terminated" && value.terminationReason) {
      context.addIssue({
        code: "custom",
        path: ["terminationReason"],
        message: "Only termination accepts a reason",
      });
    }
  });

const listQuery = z
  .object({
    status: agreementStatusSchema.optional(),
    // Not z.coerce.boolean(): that maps every non-empty string to true, so
    // ?withoutTenant=false would filter as if it were true.
    withoutTenant: z
      .union([z.boolean(), z.literal("true"), z.literal("false")])
      .transform((value) => value === true || value === "true")
      .optional(),
    search: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type AgreementListQuery = z.infer<typeof listQuery>;

const detailResponse = z.object({ agreement: agreementDetailSchema }).strict();

// There is no `documents.list`: the detail response already embeds the
// document rows, and a second endpoint would be a second source of truth.
export const platformAgreementContracts = {
  list: {
    query: listQuery,
    response: z.object({ agreements: z.array(agreementSummarySchema).readonly() }).strict(),
  },
  detail: { params: platformUuidSchema, response: detailResponse },
  create: { body: createBody, response: detailResponse },
  update: { params: platformUuidSchema, body: updateBody, response: detailResponse },
  transition: { params: platformUuidSchema, body: transitionBody, response: detailResponse },
  linkTenant: {
    params: platformUuidSchema,
    body: z.object({ tenantId: platformTenantIdSchema }).strict(),
    response: detailResponse,
  },
  unlinkTenant: { params: platformUuidSchema, response: detailResponse },
  tenantCandidates: {
    params: platformUuidSchema,
    response: z
      .object({
        candidates: z
          .array(
            z
              .object({
                tenantId: platformTenantIdSchema,
                name: z.string(),
                inn: z.string().nullable(),
              })
              .strict(),
          )
          .readonly(),
      })
      .strict(),
  },
  documents: {
    render: {
      params: platformUuidSchema,
      response: z.object({ document: agreementDocumentSchema }).strict(),
    },
    download: {
      params: z.object({ id: platformUuidSchema, documentId: platformUuidSchema }).strict(),
      response: z.object({ url: z.url() }).strict(),
    },
  },
  attachments: {
    upload: {
      params: platformUuidSchema,
      response: z.object({ document: agreementDocumentSchema }).strict(),
    },
    delete: {
      params: z.object({ id: platformUuidSchema, documentId: platformUuidSchema }).strict(),
      response: z.object({ deleted: z.literal(true) }).strict(),
    },
  },
} as const;
