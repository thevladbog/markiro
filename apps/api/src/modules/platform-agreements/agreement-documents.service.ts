import { createHash, randomUUID } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { schema, type Db } from "@markiro/db";
import {
  AGREEMENT_MONOLINGUAL_SECTION_IDS,
  buildTenantAgreement,
  pairLocaleContent,
  renderLegalDocxBilingual,
  renderLegalDocxDraft,
} from "@markiro/legal-documents";
import { type AgreementDocument, type AgreementProof } from "@markiro/platform-contracts";

import { DB } from "../../auth/auth.module";
import type { PlatformPrincipal } from "../../platform-auth/platform-access-policy";
import { PlatformAuditService } from "../../platform-auth/platform-audit.service";
import { ObjectStorageService } from "../storage/object-storage.service";
import { agreementAttachmentObjectKey, agreementDraftObjectKey } from "./agreement-object-key";
import { toAgreementFields } from "./agreement-fields";
import { agreementRenderDigest } from "./agreement-render-digest";
import { assertLicensor, renderOrder } from "./agreement-order";
import { parseStoredTerms, parseRequisites, parseSignatory, parseTerms } from "./agreement-state";

export const AGREEMENT_RENDERER_VERSION = "agreement-docx-v3";
const DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// MKR-AGR-01 is not a registry release, so the Data Matrix points at the
// published registry rather than a /d/ page that would 404.
const AGREEMENT_CODE = "MKR-AGR-01";
const AGREEMENT_REVISION = "2026.09/01";

const REGISTRY_URL = "https://markiro.app/legal/";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const ATTACHMENT_SIGNATURES = new Map<string, readonly number[]>([
  ["application/pdf", [0x25, 0x50, 0x44, 0x46]],
  [DOCX_MEDIA_TYPE, [0x50, 0x4b, 0x03, 0x04]],
  ["image/png", [0x89, 0x50, 0x4e, 0x47]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
]);

type AgreementRow = typeof schema.platformAgreements.$inferSelect;
type AgreementDocumentRow = typeof schema.platformAgreementDocuments.$inferSelect;

export function assertAllowedAttachment(mediaType: string, body: Buffer): void {
  const signature = ATTACHMENT_SIGNATURES.get(mediaType);
  if (!signature) throw new BadRequestException("Unsupported attachment type");
  if (body.byteLength === 0) throw new BadRequestException("Empty attachment");
  if (body.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new PayloadTooLargeException("Attachment exceeds 20 MB");
  }
  // Declared type is a claim; the leading bytes are the evidence.
  if (!signature.every((byte, index) => body[index] === byte)) {
    throw new BadRequestException("Attachment content does not match its declared type");
  }
}

@Injectable()
export class AgreementDocumentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly storage: ObjectStorageService,
    private readonly audit: PlatformAuditService,
  ) {}

  async renderDraft(actor: PlatformPrincipal, agreement: AgreementRow): Promise<AgreementDocument> {
    if (agreement.status !== "draft" && agreement.status !== "in_review")
      throw new ConflictException("agreement_locked");
    const { orderSnapshot, sellerTaxPolicy } = parseStoredTerms(agreement.terms);
    assertLicensor(parseRequisites(agreement.contractor, "contractor"), sellerTaxPolicy);
    const bytes = orderSnapshot
      ? await renderOrder(
          orderSnapshot,
          parseRequisites(agreement.counterparty, "counterparty"),
          parseRequisites(agreement.contractor, "contractor"),
        )
      : await this.render(agreement, "ПРОЕКТ ДОГОВОРА");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    // Immutable keys keep a losing render from overwriting the reviewed bytes.
    const objectKey = agreementDraftObjectKey(agreement.id, sha256);
    await this.storage.putVerified(objectKey, bytes, DOCX_MEDIA_TYPE, sha256);
    const filename = orderSnapshot
      ? `${agreement.number}-счёт-и-заказ.docx`
      : `${agreement.number}-проект${this.formSuffix(agreement)}.docx`;
    const row = await this.db.transaction(async (tx) => {
      await lockSource(tx, agreement);
      const [existing] = await tx
        .select()
        .from(schema.platformAgreementDocuments)
        .where(
          and(
            eq(schema.platformAgreementDocuments.agreementId, agreement.id),
            eq(schema.platformAgreementDocuments.kind, "draft"),
          ),
        )
        .limit(1);

      const values = {
        agreementId: agreement.id,
        kind: "draft" as const,
        createdAt: new Date(),
        filename,
        mediaType: DOCX_MEDIA_TYPE,
        objectKey,
        sha256,
        byteSize: bytes.byteLength,
        rendererVersion: AGREEMENT_RENDERER_VERSION,
        sourceDigest: renderDigestOf(agreement),
        uploadedByPlatformUserId: null,
      };
      const [saved] = existing
        ? await tx
            .update(schema.platformAgreementDocuments)
            .set(values)
            .where(eq(schema.platformAgreementDocuments.id, existing.id))
            .returning()
        : await tx.insert(schema.platformAgreementDocuments).values(values).returning();
      if (!saved) throw new Error("Agreement draft document was not stored");

      await this.audit.record(tx, {
        actorPlatformUserId: actor.userId,
        actorRole: actor.role,
        action: "platform.agreement.draft_rendered",
        outcome: "success",
        tenantId: agreement.tenantId,
        targetType: "platform_agreement",
        targetId: agreement.id,
        reason: null,
        before: null,
        after: { sha256, byteSize: bytes.byteLength },
        requestId: null,
      });
      return saved;
    });
    return toDocument(row, agreement);
  }

  async verifyProof(agreementId: string, proof: AgreementProof) {
    const file = await this.requireDocument(agreementId, proof.documentId);
    if (
      file.sha256 !== proof.sha256 ||
      (await this.storage.verifyObject(file.objectKey, file.byteSize, file.sha256)) !== "verified"
    )
      throw new ConflictException("agreement_file_changed");
    // A HEAD response only authenticates the metadata. Check the actual copy
    // outside the transaction, then recheck its row under the agreement lock.
    const { body } = await this.storage.get(file.objectKey, {
      maxBytes: Math.min(file.byteSize, MAX_ATTACHMENT_BYTES),
    });
    if (
      body.byteLength !== file.byteSize ||
      createHash("sha256").update(body).digest("hex") !== proof.sha256
    )
      throw new ConflictException("agreement_file_changed");
  }

  async download(agreementId: string, documentId: string): Promise<{ url: string }> {
    const document = await this.requireDocument(agreementId, documentId);
    return {
      url: await this.storage.presignRead(document.objectKey, 300, {
        downloadFilename: document.filename,
      }),
    };
  }

  async uploadAttachment(
    actor: PlatformPrincipal,
    agreement: AgreementRow,
    file: { readonly originalname: string; readonly mimetype: string; readonly buffer: Buffer },
  ): Promise<AgreementDocument> {
    if (agreement.status === "signed" || agreement.status === "terminated")
      throw new ConflictException("agreement_locked");
    assertAllowedAttachment(file.mimetype, file.buffer);
    const filename = safeFilename(file.originalname);
    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    // The client filename never reaches the bucket path.
    const objectKey = agreementAttachmentObjectKey(agreement.id, randomUUID());
    await this.storage.putVerified(objectKey, file.buffer, file.mimetype, sha256);

    const row = await this.db.transaction(async (tx) => {
      await lockSource(tx, agreement);
      const [saved] = await tx
        .insert(schema.platformAgreementDocuments)
        .values({
          agreementId: agreement.id,
          kind: "attachment",
          filename,
          mediaType: file.mimetype,
          objectKey,
          sha256,
          byteSize: file.buffer.byteLength,
          rendererVersion: null,
          sourceDigest: attachmentDigest(agreement),
          uploadedByPlatformUserId: actor.userId,
        })
        .returning();
      if (!saved) throw new Error("Attachment was not stored");
      await this.audit.record(tx, {
        actorPlatformUserId: actor.userId,
        actorRole: actor.role,
        action: "platform.agreement.attachment_uploaded",
        outcome: "success",
        tenantId: agreement.tenantId,
        targetType: "platform_agreement",
        targetId: agreement.id,
        reason: null,
        before: null,
        after: { documentId: saved.id, sha256, byteSize: file.buffer.byteLength },
        requestId: null,
      });
      return saved;
    });
    return toDocument(row, agreement);
  }

  async deleteAttachment(
    actor: PlatformPrincipal,
    agreementId: string,
    documentId: string,
  ): Promise<{ deleted: true }> {
    const document = await this.requireDocument(agreementId, documentId);
    if (document.kind !== "attachment") {
      throw new BadRequestException("Only an uploaded attachment can be deleted");
    }
    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(schema.platformAgreements)
        .where(eq(schema.platformAgreements.id, agreementId))
        .for("update");
      if (
        !current ||
        current.status === "signed" ||
        current.status === "terminated" ||
        current.signedSnapshot ||
        parseStoredTerms(current.terms).dispatch?.documentId === documentId
      )
        throw new ConflictException("agreement_locked");
      const [deleted] = await tx
        .delete(schema.platformAgreementDocuments)
        .where(
          and(
            eq(schema.platformAgreementDocuments.agreementId, agreementId),
            eq(schema.platformAgreementDocuments.id, document.id),
          ),
        )
        .returning({ id: schema.platformAgreementDocuments.id });
      if (!deleted) throw new NotFoundException("Agreement document not found");
      await this.audit.record(tx, {
        actorPlatformUserId: actor.userId,
        actorRole: actor.role,
        action: "platform.agreement.attachment_deleted",
        outcome: "success",
        tenantId: current.tenantId,
        targetType: "platform_agreement",
        targetId: agreementId,
        reason: null,
        before: { documentId: document.id, filename: document.filename },
        after: null,
        requestId: null,
      });
    });
    // Only after the row is gone: a failed object delete leaves collectable
    // storage garbage, whereas the reverse order leaves a row pointing at an
    // object that no longer exists.
    await this.storage.deleteConfirmed(document.objectKey);
    return { deleted: true };
  }

  private async requireDocument(
    agreementId: string,
    documentId: string,
  ): Promise<AgreementDocumentRow> {
    const [row] = await this.db
      .select()
      .from(schema.platformAgreementDocuments)
      .where(
        and(
          eq(schema.platformAgreementDocuments.id, documentId),
          eq(schema.platformAgreementDocuments.agreementId, agreementId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException("Agreement document not found");
    return row;
  }

  private async render(agreement: AgreementRow, classLabel: string): Promise<Buffer> {
    const fields = toAgreementFields({
      number: agreement.number,
      conclusionDate: agreement.conclusionDate,
      city: agreement.city,
      counterparty: parseRequisites(agreement.counterparty, "counterparty"),
      contractor: parseRequisites(agreement.contractor, "contractor"),
      signatory: parseSignatory(agreement.terms),
      terms: parseTerms(agreement.terms),
    });
    const meta = {
      code: AGREEMENT_CODE,
      revision: AGREEMENT_REVISION,
      effectiveDate: agreement.conclusionDate ?? agreement.createdAt.toISOString().slice(0, 10),
      locale: "ru" as const,
      verificationUrl: REGISTRY_URL,
      classLabel,
      operatorProfileId: "operator-2026-10-30" as const,
      // A contract is identified by its own number. The document code, the
      // revision and the verification URL are registry concepts it does not
      // have, so the metadata table is dropped rather than filled with them.
      identityLabel: agreement.number,
      showMetadata: false,
      showSummary: false,
    };

    if (agreement.documentForm === "ru_en") {
      return Buffer.from(
        await renderLegalDocxBilingual({
          ...meta,
          content: pairLocaleContent(
            buildTenantAgreement(fields, "ru"),
            buildTenantAgreement(fields, "en"),
            AGREEMENT_MONOLINGUAL_SECTION_IDS,
          ),
        }),
      );
    }
    return Buffer.from(
      await renderLegalDocxDraft({ ...meta, content: buildTenantAgreement(fields, "ru") }),
    );
  }

  /**
   * Distinguish bilingual working copies in the download list.
   */
  private formSuffix(agreement: AgreementRow): string {
    return agreement.documentForm === "ru_en" ? "_ru-en" : "";
  }
}

function safeFilename(value: string): string {
  const trimmed = value
    .trim()
    .replace(/[\r\n\t]/g, " ")
    .slice(0, 255);
  if (!trimmed) throw new BadRequestException("Attachment needs a file name");
  return trimmed;
}

function toDocument(row: AgreementDocumentRow, agreement: AgreementRow): AgreementDocument {
  return {
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    mediaType: row.mediaType,
    sha256: row.sha256,
    byteSize: row.byteSize,
    stale: isAgreementDocumentStale(agreement, row),
    createdAt: row.createdAt.toISOString(),
  };
}

export { ConflictException };

/**
 * The fingerprint of the values a render consumed, written beside the stored
 * document so a later read can tell whether the file still matches the record.
 */
export function renderDigestOf(agreement: AgreementRow): string {
  const terms = { ...agreement.terms };
  delete terms.dispatch;
  return agreementRenderDigest({
    number: agreement.number,
    conclusionDate: terms.orderSnapshot ? null : agreement.conclusionDate,
    city: agreement.city,
    documentForm: agreement.documentForm,
    counterparty: agreement.counterparty,
    contractor: agreement.contractor,
    terms,
  });
}

function attachmentDigest(row: AgreementRow) {
  const at = parseStoredTerms(row.terms).dispatch?.at;
  return at
    ? createHash("sha256")
        .update(renderDigestOf(row) + at)
        .digest("hex")
    : renderDigestOf(row);
}

async function lockSource(tx: Pick<Db, "select">, agreement: AgreementRow) {
  const [current] = await tx
    .select()
    .from(schema.platformAgreements)
    .where(eq(schema.platformAgreements.id, agreement.id))
    .for("update");
  if (
    !current ||
    current.status !== agreement.status ||
    attachmentDigest(current) !== attachmentDigest(agreement)
  )
    throw new ConflictException("agreement_file_changed");
}

export function isAgreementDocumentStale(
  agreement: AgreementRow,
  document: AgreementDocumentRow,
): boolean {
  if (document.kind === "attachment") {
    if (parseStoredTerms(agreement.terms).dispatch?.documentId === document.id) return false;
    return document.sourceDigest !== attachmentDigest(agreement);
  }
  return document.sourceDigest !== renderDigestOf(agreement);
}
