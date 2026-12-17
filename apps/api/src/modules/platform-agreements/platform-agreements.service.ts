import { assertLicensor, checkOrderPayment, orderFromInvoice } from "./agreement-order";
import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { schema, type Db } from "@markiro/db";
import {
  isAgreementEditable,
  isAgreementTransitionAllowed,
  type AgreementDetail,
  type AgreementListQuery,
  type AgreementStatus,
  type AgreementSummary,
  type CreateDealInput,
  type AgreementChannel,
  type AgreementProof,
  agreementProofSchema,
  type UpdateAgreementInput,
} from "@markiro/platform-contracts";

import { DB } from "../../auth/auth.module";
import type { PlatformPrincipal } from "../../platform-auth/platform-access-policy";
import { PlatformAuditService } from "../../platform-auth/platform-audit.service";
import {
  AgreementDocumentsService,
  isAgreementDocumentStale,
  renderDigestOf,
} from "./agreement-documents.service";
import { nextAgreementNumber } from "./agreement-numbering";
import {
  buildStoredTerms,
  parseStoredTerms,
  isUniqueViolation,
  parseRequisites,
  parseSignatory,
  parseTerms,
} from "./agreement-state";

const NUMBER_CONSTRAINT = "platform_agreements_number_uq";

type AgreementRow = typeof schema.platformAgreements.$inferSelect;
type AgreementDocumentRow = typeof schema.platformAgreementDocuments.$inferSelect;

@Injectable()
export class PlatformAgreementsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: PlatformAuditService,
    private readonly documents: AgreementDocumentsService,
  ) {}

  async list(query: AgreementListQuery): Promise<{ agreements: readonly AgreementSummary[] }> {
    const filters = [
      query.status ? eq(schema.platformAgreements.status, query.status) : undefined,
      query.withoutTenant ? isNull(schema.platformAgreements.tenantId) : undefined,
      query.search ? searchFilter(query.search) : undefined,
    ].filter((filter) => filter !== undefined);

    const rows = await this.db
      .select()
      .from(schema.platformAgreements)
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(desc(schema.platformAgreements.createdAt));
    return { agreements: rows.map(toSummary) };
  }

  async detail(id: string): Promise<{ agreement: AgreementDetail }> {
    const agreement = await this.requireAgreement(id);
    return { agreement: await this.withDocuments(agreement) };
  }

  async create(
    actor: PlatformPrincipal,
    request: CreateDealInput,
  ): Promise<{ agreement: AgreementDetail }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const row = await this.db.transaction(async (tx) => {
          const sale = "order" in request ? await orderFromInvoice(tx, request.order) : null;
          const { contractor, sellerTaxPolicy } = sale ?? (await this.loadContractorRequisites(tx));
          const input = "order" in request ? undefined : request;
          const counterparty = sale?.counterparty ?? input?.counterparty;
          if (!counterparty) throw new ConflictException("agreement_invoice_profile");
          const number = sale?.snapshot.number ?? input?.number ?? (await allocateNumber(tx));
          const [stored] = await tx
            .insert(schema.platformAgreements)
            .values({
              number,
              status: "draft",
              conclusionDate: input?.conclusionDate ?? null,
              city: input?.city ?? null,
              documentForm: input?.documentForm ?? "ru",
              counterpartyInn: counterparty.inn,
              counterparty,
              tenantId: sale?.snapshot.order.tenantId ?? null,
              contractor,
              terms: {
                ...buildStoredTerms(input?.terms, input?.signatory),
                sellerTaxPolicy,
                ...(sale ? { orderSnapshot: sale.snapshot } : {}),
              },
              signedSnapshot: null,
              createdByPlatformUserId: actor.userId,
            })
            .returning();
          if (!stored) throw new Error("Agreement insert returned no row");

          await this.audit.record(tx, {
            actorPlatformUserId: actor.userId,
            actorRole: actor.role,
            action: "platform.agreement.created",
            outcome: "success",
            tenantId: stored.tenantId,
            targetType: "platform_agreement",
            targetId: stored.id,
            reason: null,
            before: null,
            after: {
              number: stored.number,
              status: stored.status,
              ...(sale
                ? { invoiceId: sale.snapshot.order.invoiceId, offer: sale.snapshot.offer }
                : {}),
            },
            requestId: null,
          });
          return stored;
        });
        return { agreement: await this.withDocuments(row) };
      } catch (error) {
        // Two operators creating at the same second is the only way this
        // races; the constraint decides and the loser retries once.
        if (
          attempt === 0 &&
          !("order" in request) &&
          !request.number &&
          isUniqueViolation(error, NUMBER_CONSTRAINT)
        )
          continue;
        if (isUniqueViolation(error, NUMBER_CONSTRAINT)) {
          throw new ConflictException("Agreement number is already taken");
        }
        throw error;
      }
    }
    throw new ConflictException("Could not allocate an agreement number");
  }

  async update(
    actor: PlatformPrincipal,
    id: string,
    input: UpdateAgreementInput,
  ): Promise<{ agreement: AgreementDetail }> {
    const run = async () =>
      this.db.transaction(async (tx) => {
        const existing = await lockedAgreement(tx, id);
        this.assertEditable(existing);
        const stored = parseStoredTerms(existing.terms);
        if (existing.status === "sent") throw new ConflictException("agreement_locked");
        if (stored.orderSnapshot || input.order) {
          const snapshot = stored.orderSnapshot;
          if (
            !snapshot ||
            !input.order ||
            Object.keys(input).length !== 1 ||
            input.order.invoiceId !== snapshot.order.invoiceId ||
            input.order.tenantId !== existing.tenantId
          )
            throw new ConflictException("agreement_locked");
          await checkOrderPayment(tx, snapshot, undefined);
          const revised = await orderFromInvoice(tx, input.order);
          if (revised.snapshot.offer.sha256 !== snapshot.offer.sha256)
            throw new ConflictException("agreement_file_changed");
          stored.orderSnapshot = { ...snapshot, order: input.order };
        }
        let sellerTaxPolicy = stored.sellerTaxPolicy;
        if (!sellerTaxPolicy) {
          const { contractor: currentSeller, sellerTaxPolicy: policy } =
            await this.loadContractorRequisites(tx);
          sellerTaxPolicy = policy;
          const original = parseRequisites(existing.contractor, "contractor");
          if (
            original.kind !== "sole_proprietor" ||
            currentSeller.kind !== "sole_proprietor" ||
            original.ogrnip !== currentSeller.ogrnip ||
            original.inn !== currentSeller.inn ||
            original.name !== currentSeller.name
          )
            throw new ConflictException("agreement_licensor_mismatch");
        }
        const terms = input.terms ?? parseTerms(existing.terms);
        const signatory = input.signatory ?? parseSignatory(existing.terms);
        const [updated] = await tx
          .update(schema.platformAgreements)
          .set({
            ...(input.number === undefined ? {} : { number: input.number }),
            ...(input.conclusionDate === undefined ? {} : { conclusionDate: input.conclusionDate }),
            ...(input.city === undefined ? {} : { city: input.city }),
            ...(input.documentForm === undefined ? {} : { documentForm: input.documentForm }),
            ...(input.counterparty === undefined
              ? {}
              : {
                  counterparty: input.counterparty,
                  counterpartyInn: input.counterparty.inn ?? null,
                }),
            terms: {
              ...buildStoredTerms(terms, signatory),
              sellerTaxPolicy,
              ...(stored.orderSnapshot ? { orderSnapshot: stored.orderSnapshot } : {}),
            },
            updatedAt: new Date(),
          })
          .where(eq(schema.platformAgreements.id, id))
          .returning();
        if (!updated) throw new NotFoundException("Agreement not found");

        await this.audit.record(tx, {
          actorPlatformUserId: actor.userId,
          actorRole: actor.role,
          action: "platform.agreement.updated",
          outcome: "success",
          tenantId: updated.tenantId,
          targetType: "platform_agreement",
          targetId: updated.id,
          reason: null,
          before: { number: existing.number },
          after: { number: updated.number },
          requestId: null,
        });
        return updated;
      });

    let row;
    try {
      row = await run();
    } catch (error) {
      // Same rule as create: the constraint decides who owns a number.
      if (isUniqueViolation(error, NUMBER_CONSTRAINT)) {
        throw new ConflictException("Agreement number is already taken");
      }
      throw error;
    }
    return { agreement: await this.withDocuments(row) };
  }

  async transition(
    actor: PlatformPrincipal,
    id: string,
    target: AgreementStatus,
    terminationReason: string | undefined,
    proof?: AgreementProof,
    channel?: AgreementChannel,
  ): Promise<{ agreement: AgreementDetail }> {
    if (proof) await this.documents.verifyProof(id, proof);
    const row = await this.db.transaction(async (tx) => {
      const current = await lockedAgreement(tx, id);
      const from = current.status;
      this.assertTransition(from, target);
      const now = new Date();
      const { dispatch, ...terms } = parseStoredTerms(current.terms);
      const snapshot = terms.orderSnapshot;
      if ((target === "sent") !== Boolean(channel) || (snapshot && channel && channel !== "email"))
        throw new ConflictException("agreement_channel_invalid");
      const confirming = target === "signed" || target === "sent";
      if (confirming !== Boolean(proof)) throw new ConflictException("agreement_proof_required");
      if (target === "terminated" && !terminationReason?.trim())
        throw new ConflictException("agreement_reason_required");
      if (snapshot && from === "sent" && !confirming) {
        // Withdrawal clears dispatch. Do not lose the association with an existing credit.
        await checkOrderPayment(tx, snapshot, undefined);
      }
      if (proof) {
        assertLicensor(parseRequisites(current.contractor, "contractor"), terms.sellerTaxPolicy);
        const [file] = await tx
          .select()
          .from(schema.platformAgreementDocuments)
          .where(
            and(
              eq(schema.platformAgreementDocuments.agreementId, id),
              eq(schema.platformAgreementDocuments.id, proof.documentId),
            ),
          )
          .for("update");
        if (
          !file ||
          file.sha256 !== proof.sha256 ||
          isAgreementDocumentStale(current, file) ||
          !file.sourceDigest
        )
          throw new ConflictException("agreement_file_changed");
        if (snapshot) {
          if (
            file.kind !== "draft" ||
            current.tenantId !== snapshot.order.tenantId ||
            (target === "signed" && dispatch?.sha256 !== file.sha256)
          )
            throw new ConflictException("agreement_file_changed");
        } else {
          if (
            !terms.sellerTaxPolicy ||
            !current.conclusionDate ||
            !current.city ||
            !terms.scope ||
            (parseRequisites(current.counterparty, "counterparty").kind === "legal_entity" &&
              (!terms.signatory.fullName ||
                !terms.signatory.position ||
                !terms.signatory.authorityBasis))
          )
            throw new ConflictException("agreement_incomplete");
          if (
            file.kind !== "attachment" ||
            file.mediaType !== "application/pdf" ||
            (target === "signed" && dispatch?.sha256 === file.sha256)
          )
            throw new ConflictException("agreement_signed_pdf_required");
        }
        if (target === "signed" && !dispatch)
          throw new ConflictException("agreement_dispatch_required");
      }
      const payment =
        snapshot && confirming
          ? await checkOrderPayment(tx, snapshot, target === "signed" ? dispatch?.at : undefined)
          : null;
      const conclusionDate = payment?.date ?? current.conclusionDate;
      const signing =
        target === "signed"
          ? {
              signedAt: payment?.paidAt ?? now,
              conclusionDate,
              signedSnapshot: {
                number: current.number,
                conclusionDate,
                city: current.city,
                documentForm: current.documentForm,
                counterparty: current.counterparty,
                contractor: current.contractor,
                terms: current.terms,
                evidence: proof,
                sourceDigest: renderDigestOf(current),
                ...(payment ? { paymentIds: payment.paymentIds } : {}),
              },
            }
          : {};
      const termination =
        target === "terminated"
          ? { terminatedAt: now, terminationReason: terminationReason ?? null }
          : {};
      const delivery =
        target === "sent" && proof && channel
          ? { terms: { ...terms, dispatch: { ...proof, channel, at: now.toISOString() } } }
          : from === "sent" && target !== "signed"
            ? { terms }
            : {};
      const [updated] = await tx
        .update(schema.platformAgreements)
        .set({ status: target, updatedAt: now, ...delivery, ...signing, ...termination })
        .where(eq(schema.platformAgreements.id, id))
        .returning();
      if (!updated) throw new NotFoundException("Agreement not found");

      await this.audit.record(tx, {
        actorPlatformUserId: actor.userId,
        actorRole: actor.role,
        action: "platform.agreement.status_changed",
        outcome: "success",
        tenantId: updated.tenantId,
        targetType: "platform_agreement",
        targetId: id,
        reason: terminationReason ?? null,
        before: { status: from },
        after: {
          status: target,
          ...(proof ? { proof } : {}),
          ...(channel ? { channel } : {}),
          ...(payment ? { paymentIds: payment.paymentIds, conclusionDate } : {}),
          ...(snapshot ? { invoiceId: snapshot.order.invoiceId } : {}),
        },
        requestId: null,
      });
      return updated;
    });
    return { agreement: await this.withDocuments(row) };
  }

  async linkTenant(
    actor: PlatformPrincipal,
    id: string,
    tenantId: string,
  ): Promise<{ agreement: AgreementDetail }> {
    const [tenant] = await this.db
      .select({ id: schema.organization.id })
      .from(schema.organization)
      .where(eq(schema.organization.id, tenantId))
      .limit(1);
    if (!tenant) throw new NotFoundException("Tenant not found");

    // Linking is registry bookkeeping, not contract text, so a signed
    // agreement may still be linked and its frozen snapshot is untouched.
    const row = await this.db.transaction(async (tx) => {
      const existing = await lockedAgreement(tx, id);
      if (parseStoredTerms(existing.terms).orderSnapshot)
        throw new ConflictException("agreement_invoice_tenant_locked");
      const [updated] = await tx
        .update(schema.platformAgreements)
        .set({ tenantId, updatedAt: new Date() })
        .where(eq(schema.platformAgreements.id, id))
        .returning();
      if (!updated) throw new NotFoundException("Agreement not found");
      await this.audit.record(tx, {
        actorPlatformUserId: actor.userId,
        actorRole: actor.role,
        action: "platform.agreement.tenant_linked",
        outcome: "success",
        tenantId,
        targetType: "platform_agreement",
        targetId: id,
        reason: null,
        before: { tenantId: existing.tenantId },
        after: { tenantId },
        requestId: null,
      });
      return updated;
    });
    return { agreement: await this.withDocuments(row) };
  }

  async unlinkTenant(
    actor: PlatformPrincipal,
    id: string,
  ): Promise<{ agreement: AgreementDetail }> {
    const row = await this.db.transaction(async (tx) => {
      const existing = await lockedAgreement(tx, id);
      if (parseStoredTerms(existing.terms).orderSnapshot)
        throw new ConflictException("agreement_invoice_tenant_locked");
      const [updated] = await tx
        .update(schema.platformAgreements)
        .set({ tenantId: null, updatedAt: new Date() })
        .where(eq(schema.platformAgreements.id, id))
        .returning();
      if (!updated) throw new NotFoundException("Agreement not found");
      await this.audit.record(tx, {
        actorPlatformUserId: actor.userId,
        actorRole: actor.role,
        action: "platform.agreement.tenant_unlinked",
        outcome: "success",
        tenantId: existing.tenantId,
        targetType: "platform_agreement",
        targetId: id,
        reason: null,
        before: { tenantId: existing.tenantId },
        after: { tenantId: null },
        requestId: null,
      });
      return updated;
    });
    return { agreement: await this.withDocuments(row) };
  }

  async tenantCandidates(id: string): Promise<{
    candidates: readonly { tenantId: string; name: string; inn: string | null }[];
  }> {
    const agreement = await this.requireAgreement(id);
    if (!agreement.counterpartyInn) return { candidates: [] };
    const rows = await this.db
      .select({
        tenantId: schema.tenantBillingProfiles.tenantId,
        name: schema.tenantBillingProfiles.displayName,
        inn: schema.tenantBillingProfiles.inn,
      })
      .from(schema.tenantBillingProfiles)
      .where(
        and(
          eq(schema.tenantBillingProfiles.inn, agreement.counterpartyInn),
          eq(schema.tenantBillingProfiles.isCurrent, true),
        ),
      );
    return { candidates: rows };
  }

  async requireAgreement(id: string): Promise<AgreementRow> {
    const [row] = await this.db
      .select()
      .from(schema.platformAgreements)
      .where(eq(schema.platformAgreements.id, id))
      .limit(1);
    if (!row) throw new NotFoundException("Agreement not found");
    return row;
  }

  assertEditable(row: AgreementRow): void {
    if (!isAgreementEditable(row.status)) {
      throw new ConflictException("A signed agreement cannot be edited");
    }
  }

  assertTransition(from: AgreementStatus, to: AgreementStatus): void {
    if (!isAgreementTransitionAllowed(from, to)) {
      throw new ConflictException(`Transition ${from} -> ${to} is not allowed`);
    }
  }

  async withDocuments(row: AgreementRow): Promise<AgreementDetail> {
    const documents = await this.db
      .select()
      .from(schema.platformAgreementDocuments)
      .where(eq(schema.platformAgreementDocuments.agreementId, row.id))
      .orderBy(desc(schema.platformAgreementDocuments.createdAt));
    return toDetail(row, documents);
  }

  private async loadContractorRequisites(tx: Pick<Db, "select">) {
    const [profile] = await tx
      .select()
      .from(schema.operatorBillingProfiles)
      .where(eq(schema.operatorBillingProfiles.isCurrent, true))
      .limit(1);
    if (!profile) {
      throw new ConflictException(
        "Operator billing profile is not configured; fill Настройки → Наша организация first",
      );
    }
    const [account] = await tx
      .select()
      .from(schema.operatorBankAccounts)
      .where(
        and(
          eq(schema.operatorBankAccounts.isDefault, true),
          eq(schema.operatorBankAccounts.status, "active"),
        ),
      )
      .limit(1);
    const bank = readBankDetails(account ?? profile.bankDetails);
    const contact = readContact(profile.contact);
    const base = {
      name:
        "ИП " + profile.fullName.trim().replace(/^(?:индивидуальный предприниматель|ип)\s+/iu, ""),
      address: profile.legalAddressRaw,
      email: contact.email,
      phone: contact.phone,
      bankName: bank.bankName,
      bic: bank.bic,
      settlementAccount: bank.settlementAccount,
      correspondentAccount: bank.correspondentAccount,
    };
    if (profile.kind !== "sole_proprietor")
      throw new ConflictException("agreement_licensor_mismatch");
    const contractor = {
      ...base,
      kind: profile.kind,
      inn: profile.inn ?? "",
      ogrnip: profile.ogrnip ?? "",
    };
    const sellerTaxPolicy = assertLicensor(contractor, profile.taxPolicy);
    return { contractor, sellerTaxPolicy };
  }
}

async function lockedAgreement(tx: Pick<Db, "select">, id: string) {
  const [agreement] = await tx
    .select()
    .from(schema.platformAgreements)
    .where(eq(schema.platformAgreements.id, id))
    .for("update");
  if (!agreement) throw new NotFoundException("Agreement not found");
  return agreement;
}

function searchFilter(search: string) {
  const pattern = `%${search.replace(/[%_]/g, (character) => `\\${character}`)}%`;
  return or(
    sql`${schema.platformAgreements.number} ilike ${pattern}`,
    sql`${schema.platformAgreements.counterpartyInn} ilike ${pattern}`,
    sql`${schema.platformAgreements.counterparty} ->> 'name' ilike ${pattern}`,
  );
}

async function allocateNumber(tx: Pick<Db, "select">): Promise<string> {
  const rows = await tx
    .select({ number: schema.platformAgreements.number })
    .from(schema.platformAgreements);
  return nextAgreementNumber(
    rows.map((row) => row.number),
    new Date().getUTCFullYear(),
  );
}

function readBankDetails(value: unknown): {
  bankName: string | null;
  bic: string | null;
  settlementAccount: string | null;
  correspondentAccount: string | null;
} {
  const source =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const text = (key: string): string | null =>
    typeof source[key] === "string" && source[key] !== "" ? source[key] : null;
  return {
    bankName: text("bankName") ?? text("name"),
    bic: text("bic"),
    settlementAccount: text("settlementAccount") ?? text("account"),
    correspondentAccount: text("correspondentAccount"),
  };
}

function readContact(value: unknown): { email: string | null; phone: string | null } {
  const source =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const text = (key: string): string | null =>
    typeof source[key] === "string" && source[key] !== "" ? source[key] : null;
  return { email: text("email"), phone: text("phone") };
}

function toSummary(row: AgreementRow): AgreementSummary {
  const counterparty = parseRequisites(row.counterparty, "counterparty");
  return {
    scenario: parseStoredTerms(row.terms).orderSnapshot ? "offer" : "individual",
    id: row.id,
    number: row.number,
    status: row.status,
    documentForm: row.documentForm,
    counterpartyName: counterparty.name,
    counterpartyInn: row.counterpartyInn,
    conclusionDate: row.conclusionDate,
    tenantId: row.tenantId,
    signedAt: row.signedAt ? row.signedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toDetail(row: AgreementRow, documents: readonly AgreementDocumentRow[]): AgreementDetail {
  return {
    ...toSummary(row),
    orderSnapshot: parseStoredTerms(row.terms).orderSnapshot,
    dispatch: parseStoredTerms(row.terms).dispatch,
    evidence: row.signedSnapshot?.evidence
      ? agreementProofSchema.parse(row.signedSnapshot.evidence)
      : undefined,
    city: row.city,
    counterparty: parseRequisites(row.counterparty, "counterparty"),
    contractor: parseRequisites(row.contractor, "contractor"),
    signatory: parseSignatory(row.terms),
    terms: parseTerms(row.terms),
    terminatedAt: row.terminatedAt ? row.terminatedAt.toISOString() : null,
    terminationReason: row.terminationReason,
    editable: isAgreementEditable(row.status),
    documents: documents.map((document) => ({
      id: document.id,
      kind: document.kind,
      filename: document.filename,
      mediaType: document.mediaType,
      sha256: document.sha256,
      byteSize: document.byteSize,
      stale: isAgreementDocumentStale(row, document),
      createdAt: document.createdAt.toISOString(),
    })),
  };
}
