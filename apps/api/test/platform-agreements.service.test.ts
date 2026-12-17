import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

import { ConflictException, NotFoundException } from "@nestjs/common";
import { createDb, schema } from "@markiro/db";
import {
  platformCapabilitiesForRole,
  type CreateAgreementInput,
} from "@markiro/platform-contracts";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AgreementDocumentsService } from "../src/modules/platform-agreements/agreement-documents.service";
import { PlatformAgreementsService } from "../src/modules/platform-agreements/platform-agreements.service";
import type { PlatformPrincipal } from "../src/platform-auth/platform-access-policy";
import { PlatformAuditService } from "../src/platform-auth/platform-audit.service";
import { createOrganization, createPublishedPlan } from "./support/subscription-fixtures";

const databaseUrl = process.env.DATABASE_URL;

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

const COUNTERPARTY: CreateAgreementInput["counterparty"] = {
  kind: "legal_entity",
  name: "ООО «Пример»",
  inn: "7701234567",
  kpp: "770101001",
  ogrn: "1027700000000",
  address: "101000, Москва, ул. Примерная, д. 1",
  email: "buh@example.invalid",
  phone: "+7 495 000-00-00",
  bankName: "АО «Банк»",
  bic: "044525000",
  settlementAccount: "40702810000000000001",
  correspondentAccount: "30101810000000000002",
};

describe.skipIf(!databaseUrl)("platform agreements on isolated Postgres", () => {
  const databaseName = `markiro_agreements_${randomUUID().replaceAll("-", "_")}`;
  const scratchUrl = new URL(databaseUrl ?? "postgres://invalid");
  scratchUrl.pathname = `/${databaseName}`;
  scratchUrl.search = "";
  const maintenance = createDb(databaseUrl ?? "postgres://invalid");
  const connection = createDb(scratchUrl.toString());
  const actorId = `agreement-actor-${randomUUID()}`;
  const actor: PlatformPrincipal = {
    userId: actorId,
    role: "accountant",
    capabilities: platformCapabilitiesForRole.accountant,
    twoFactorReady: true,
  };
  const stored = new Map<string, Buffer>();
  const metadata = new Map<string, string>();
  let db: typeof connection.db;
  let service: PlatformAgreementsService;
  let documents: AgreementDocumentsService;
  let tenantId = "";

  const storageStub = {
    putVerified: async (key: string, body: Buffer) => {
      stored.set(key, body);
      metadata.set(key, createHash("sha256").update(body).digest("hex"));
      return { byteSize: body.byteLength, sha256: "" };
    },
    get: async (key: string, options: { maxBytes: number }) => {
      const body = stored.get(key);
      if (!body || body.byteLength > options.maxBytes)
        throw new Error("Missing or oversized object");
      return { body, contentType: null };
    },
    verifyObject: async (key: string, size: number, hash: string) => {
      const data = stored.get(key);
      return data?.length === size && metadata.get(key) === hash ? "verified" : "mismatch";
    },
    presignRead: async (key: string) => `https://storage.invalid/${encodeURIComponent(key)}?sig=x`,
    deleteConfirmed: async (key: string) => {
      stored.delete(key);
    },
  };

  beforeAll(async () => {
    await maintenance.pool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    await migrate(connection.db, {
      migrationsFolder: join(__dirname, "../../../packages/db/migrations"),
    });
    db = connection.db;
    await db.insert(schema.platformUsers).values({
      id: actorId,
      name: "Agreement actor",
      email: `${actorId}@example.invalid`,
      role: actor.role,
      status: "active",
    });
    tenantId = await createOrganization(db);
    await db.insert(schema.tenantBillingProfiles).values({
      tenantId,
      revision: 1,
      isCurrent: true,
      kind: "legal_entity",
      fullName: "ООО «Пример»",
      displayName: "ООО «Пример»",
      inn: COUNTERPARTY.inn,
      kpp: "770101001",
      ogrn: "1027700000000",
      addressRaw: "101000, Москва",
      legalAddressRaw: "101000, Москва",
      createdByPlatformUserId: actorId,
    });
    await db.insert(schema.operatorBillingProfiles).values({
      revision: 1,
      isCurrent: true,
      kind: "sole_proprietor",
      fullName: "Богатырев Владислав Сергеевич",
      displayName: "ИП Богатырев Владислав Сергеевич",
      inn: "234106228141",
      taxPolicy: { kind: "without_vat", regime: "npd" },
      ogrnip: "326237500395950",
      addressRaw: "353745, Краснодарский край",
      legalAddressRaw: "353745, Краснодарский край",
      bankDetails: { bankName: "АО «Тинькофф Банк»", bic: "044525974" },
      contact: { email: "hello@v-b.tech", phone: "+7 934 355-14-90" },
      createdByPlatformUserId: actorId,
    });

    await db.insert(schema.operatorBankAccounts).values({
      label: "Для теста",
      settlementAccount: "40702810000000000001",
      correspondentAccount: "30101810000000000002",
      bankName: "Тестовый банк",
      bic: "044525000",
      createdByPlatformUserId: actorId,
      isDefault: true,
    });
    const audit = new PlatformAuditService();
    documents = new AgreementDocumentsService(connection.db, storageStub as never, audit);
    service = new PlatformAgreementsService(connection.db, audit, documents);
  }, 120_000);

  afterAll(async () => {
    await connection.pool.end();
    await maintenance.pool.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`);
    await maintenance.pool.end();
  });

  it("pins the exact public PDF from the landing registry", async () => {
    const { readFile } = await import("node:fs/promises");
    const { PUBLIC_LICENSE } = await import("../src/modules/platform-agreements/agreement-order");
    const file = await readFile(
      join(__dirname, "../../landing/public", new URL(PUBLIC_LICENSE.url).pathname),
    );
    expect(createHash("sha256").update(file).digest("hex")).toBe(PUBLIC_LICENSE.sha256);
  });

  it("allocates the first number of the year and starts editable", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    expect(agreement.number).toMatch(/^МКР-\d{4}-0001$/);
    expect(agreement.status).toBe("draft");
    expect(agreement.editable).toBe(true);
    expect(agreement.counterpartyInn).toBe("7701234567");
    // The seller side is taken from the operator profile, never from input.
    expect(agreement.contractor.settlementAccount).toBe("40702810000000000001");
    expect(agreement.contractor.name).toBe("ИП Богатырев Владислав Сергеевич");
  });

  it("continues the sequence on the next create", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    expect(agreement.number).toMatch(/^МКР-\d{4}-0002$/);
  });

  const scope = {
    plan: "Старт",
    site: "Казань",
    period: "12 месяцев",
    price: "60 000 руб.",
    limits: "1 линия",
    activation: "После оплаты",
    services: "Нет",
  };
  const complete = {
    city: "Казань",
    conclusionDate: "2026-12-17",
    signatory: { fullName: "Иванов Иван Иванович", position: "Директор", authorityBasis: "Устав" },
    terms: { scope, penaltyRatePercent: null, penaltyCapPercent: null, disputeVenue: null },
  };
  async function pdf(id: string, text: string) {
    const doc = await documents.uploadAttachment(actor, await service.requireAgreement(id), {
      originalname: text + ".pdf",
      mimetype: "application/pdf",
      buffer: Buffer.from("%PDF-1.7 " + text),
    });
    return { documentId: doc.id, sha256: doc.sha256 };
  }
  async function sendAndReceive(id: string) {
    await service.update(actor, id, complete);
    const dispatch = await pdf(id, "agreed");
    await service.transition(actor, id, "sent", undefined, dispatch, "email");
    return pdf(id, "signed");
  }

  it("refuses other agreements, old revisions, unchanged and corrupted copies", async () => {
    const {
      agreement: { id },
    } = await service.create(actor, { counterparty: COUNTERPARTY, ...complete });
    const old = await pdf(id, "first");
    await service.update(actor, id, { city: "Москва" });
    await expect(
      service.transition(actor, id, "sent", undefined, old, "email"),
    ).rejects.toBeInstanceOf(ConflictException);
    const sent = await pdf(id, "second");
    await service.transition(actor, id, "sent", undefined, sent, "email");
    await expect(service.update(actor, id, { city: "Сочи" })).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(documents.deleteAttachment(actor, id, sent.documentId)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const copy = await pdf(id, "second");
    await expect(service.transition(actor, id, "signed", undefined, copy)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const unrelated = await service.create(actor, { counterparty: COUNTERPARTY });
    await expect(
      service.transition(
        actor,
        id,
        "signed",
        undefined,
        await pdf(unrelated.agreement.id, "signed"),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const proof = await pdf(id, "signed");
    await expect(
      service.transition(actor, id, "signed", undefined, { ...proof, sha256: "f".repeat(64) }),
    ).rejects.toBeInstanceOf(ConflictException);
    const [file] = await db
      .select()
      .from(schema.platformAgreementDocuments)
      .where(eq(schema.platformAgreementDocuments.id, proof.documentId));
    if (!file) throw new Error("Missing file");
    stored.delete(file.objectKey);
    await expect(service.transition(actor, id, "signed", undefined, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("rejects altered PDF bytes even if storage metadata and size still match", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const proof = await sendAndReceive(agreement.id);
    const [file] = await db
      .select()
      .from(schema.platformAgreementDocuments)
      .where(eq(schema.platformAgreementDocuments.id, proof.documentId));
    if (!file) throw new Error("Missing document");
    const bytes = stored.get(file.objectKey);
    if (!bytes) throw new Error("Missing PDF");
    const modified = Buffer.from(bytes);
    modified[modified.length - 1] = modified.at(-1) === 48 ? 49 : 48;
    stored.set(file.objectKey, modified);
    await expect(
      service.transition(actor, agreement.id, "signed", undefined, proof),
    ).rejects.toBeInstanceOf(ConflictException);
    expect((await service.requireAgreement(agreement.id)).status).toBe("sent");
  });

  it("uses the registered name even when the seller has a short display label", async () => {
    const current = eq(schema.operatorBillingProfiles.isCurrent, true);
    await db.update(schema.operatorBillingProfiles).set({ displayName: "Маркиро" }).where(current);
    try {
      const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
      expect(agreement.contractor.name).toBe("ИП Богатырев Владислав Сергеевич");
      const row = await service.requireAgreement(agreement.id);
      expect(row.terms.sellerTaxPolicy).toEqual({ kind: "without_vat", regime: "npd" });
      await db
        .update(schema.operatorBillingProfiles)
        .set({ displayName: "ИП Богатырев Владислав Сергеевич", fullName: "Другой Исполнитель" })
        .where(current);
      await expect(service.create(actor, { counterparty: COUNTERPARTY })).rejects.toBeInstanceOf(
        ConflictException,
      );
    } finally {
      await db
        .update(schema.operatorBillingProfiles)
        .set({
          displayName: "ИП Богатырев Владислав Сергеевич",
          fullName: "Богатырев Владислав Сергеевич",
        })
        .where(current);
    }
  });

  it("blocks generation for an incompatible tax policy", async () => {
    await db
      .update(schema.operatorBillingProfiles)
      .set({ taxPolicy: { kind: "without_vat", regime: "other" } })
      .where(eq(schema.operatorBillingProfiles.isCurrent, true));
    try {
      await expect(service.create(actor, { counterparty: COUNTERPARTY })).rejects.toBeInstanceOf(
        ConflictException,
      );
    } finally {
      await db
        .update(schema.operatorBillingProfiles)
        .set({ taxPolicy: { kind: "without_vat", regime: "npd" } })
        .where(eq(schema.operatorBillingProfiles.isCurrent, true));
    }
  });

  it("binds the offer to one issued invoice, its tenant and full timely credit", async () => {
    const [invoice] = await db
      .insert(schema.invoices)
      .values({
        tenantId,
        number: "С-842",
        issueDate: new Date(),
        dueDate: new Date(Date.now() + 86400000),
        status: "issued",
        buyerSnapshot: { ...COUNTERPARTY, fullName: COUNTERPARTY.name },
        sellerSnapshot: {
          kind: "sole_proprietor",
          fullName: "ИП Богатырев Владислав Сергеевич",
          inn: "234106228141",
          ogrnip: "326237500395950",
          legalAddressRaw: "Краснодарский край",
          taxPolicy: { kind: "without_vat", regime: "npd" },
        },
        sellerBankAccountSnapshot: {
          bankName: "Банк",
          settlementAccount: "40702810000000000001",
          correspondentAccount: "30101810000000000002",
          bic: "044525000",
        },
        total: "60000",
        subtotal: "60000",
        createdByPlatformUserId: actorId,
      })
      .returning();
    if (!invoice) throw new Error("Missing invoice");
    const planId = await createPublishedPlan(db, {
      maxLines: 1,
      maxStations: 1,
      maxKiosks: 0,
      maxCabinetUsers: 2,
    });
    await db.insert(schema.invoiceLines).values({
      tenantId,
      invoiceId: invoice.id,
      position: 1,
      kind: "plan",
      catalogKind: "plan",
      catalogVersionId: planId,
      activationPolicy: "manual",
      commercialTerms: {
        version: 1,
        subject: "software_license",
        documentNameRu: "Маркиро Автоном",
        documentNameEn: null,
        sellerPolicyRevision: 1,
        billingPeriod: "year",
        billingTimezone: "Europe/Moscow",
        activationRule: "on_application",
      },
      nameRu: "Маркиро Автоном",
      nameEn: "Markiro",
      unit: "год",
      quantity: 1,
      agreedUnitPrice: "60000",
      lineSubtotal: "60000",
      lineTotal: "60000",
      lineVat: "0",
      vatIncluded: false,
    });
    const order = {
      invoiceId: invoice.id,
      tenantId,
      plan: "start" as const,
      handheld: true,
      site: "Казань",
      contact: "Директор",
      email: "test@example.org",
      extras: "Нет",
      adjustments: "Нет",
      services: "Нет",
    };
    await expect(
      service.create(actor, { order: { ...order, tenantId: "wrong" } }),
    ).rejects.toBeInstanceOf(ConflictException);
    await db
      .update(schema.invoices)
      .set({ applicationMode: "automatic" })
      .where(eq(schema.invoices.id, invoice.id));
    await expect(service.create(actor, { order })).rejects.toBeInstanceOf(ConflictException);
    await db
      .update(schema.invoices)
      .set({ applicationMode: "manual" })
      .where(eq(schema.invoices.id, invoice.id));
    await expect(
      service.create(actor, { order: { ...order, plan: "shop" } }),
    ).rejects.toBeInstanceOf(ConflictException);
    const { agreement: a } = await service.create(actor, { order });
    expect(a.number).toBe(invoice.number);
    await expect(service.unlinkTenant(actor, a.id)).rejects.toBeInstanceOf(ConflictException);
    await service.update(actor, a.id, { order: { ...order, site: "Казань, цех 2" } });
    const doc = await documents.renderDraft(actor, await service.requireAgreement(a.id));
    const bytes = stored.get(`agreements/${a.id}/draft-${doc.sha256}.docx`);
    if (!bytes) throw new Error("Missing order");
    const { unzipSync } = await import("fflate");
    const xml = new TextDecoder().decode(unzipSync(bytes)["word/document.xml"]);
    for (const text of [
      "MKR-LIC-01",
      "2026.10/01",
      "60000.00",
      "Казань",
      "ТСД",
      "test@example.org",
      "п. 6.2",
      "С-842",
    ])
      expect(xml).toContain(text);
    expect(xml).not.toContain("ПРОЕКТ");
    const proof = { documentId: doc.id, sha256: doc.sha256 };
    await service.transition(actor, a.id, "sent", undefined, proof, "email");
    const accept = () => service.transition(actor, a.id, "signed", undefined, proof);
    await expect(accept()).rejects.toBeInstanceOf(ConflictException);
    const payment = {
      tenantId,
      invoiceId: invoice.id,
      source: "manual" as const,
      platformUserId: actorId,
      bankReference: "test",
      amount: "30000",
    };
    await db
      .insert(schema.billingPayments)
      .values({ ...payment, idempotencyKey: randomUUID(), paidAt: new Date() });
    await expect(accept()).rejects.toBeInstanceOf(ConflictException);
    const paidAt = new Date();
    const [last] = await db
      .insert(schema.billingPayments)
      .values({
        ...payment,
        idempotencyKey: randomUUID(),
        paidAt: new Date(Date.now() + 3 * 86400000),
      })
      .returning();
    if (!last) throw new Error("Missing payment");
    await db
      .update(schema.invoices)
      .set({ status: "paid", paidAt })
      .where(eq(schema.invoices.id, invoice.id));
    await expect(accept()).rejects.toBeInstanceOf(ConflictException);
    await db
      .update(schema.billingPayments)
      .set({ paidAt })
      .where(eq(schema.billingPayments.id, last.id));
    // A later click on “back to draft” must not detach a paid order from its evidence.
    await expect(service.transition(actor, a.id, "draft", undefined)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const result = await accept();
    expect(result.agreement.dispatch?.channel).toBe("email");
    const events = await db
      .select()
      .from(schema.platformAuditEvents)
      .where(eq(schema.platformAuditEvents.targetId, a.id));
    expect(
      events.find(
        (e) =>
          e.action === "platform.agreement.status_changed" &&
          typeof e.after === "object" &&
          e.after !== null &&
          "status" in e.after &&
          e.after.status === "signed",
      ),
    ).toMatchObject({
      actorPlatformUserId: actorId,
      actorRole: actor.role,
      tenantId,
      action: "platform.agreement.status_changed",
      targetType: "platform_agreement",
      targetId: a.id,
      outcome: "success",
      before: { status: "sent" },
      after: {
        status: "signed",
        proof,
        invoiceId: invoice.id,
        paymentIds: expect.arrayContaining([last.id]),
      },
    });
    expect(result.agreement.signedAt).toBe(paidAt.toISOString());
    expect(result.agreement.evidence).toEqual(proof);
    expect(result.agreement.documents[0]?.stale).toBe(false);
  });

  it("never substitutes a newly rendered project for evidence", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    await expect(service.transition(actor, agreement.id, "sent", undefined)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("rejects an update after signing and refuses to walk back", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const proof = await sendAndReceive(agreement.id);
    const signed = await service.transition(actor, agreement.id, "signed", undefined, proof);
    expect(signed.agreement.editable).toBe(false);
    expect(signed.agreement.signedAt).not.toBeNull();

    await expect(service.update(actor, agreement.id, { city: "Москва" })).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      service.transition(actor, agreement.id, "draft", undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("writes an audit row naming the exact actor, target and status move", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    await service.transition(actor, agreement.id, "in_review", undefined);
    const rows = await db
      .select()
      .from(schema.platformAuditEvents)
      .where(eq(schema.platformAuditEvents.targetId, agreement.id));
    const move = rows.find((row) => row.action === "platform.agreement.status_changed");
    expect(move).toBeDefined();
    expect(move?.actorPlatformUserId).toBe(actorId);
    expect(move?.targetType).toBe("platform_agreement");
    expect(move?.outcome).toBe("success");
    expect(move?.before).toMatchObject({ status: "draft" });
    expect(move?.after).toMatchObject({ status: "in_review" });
  });

  it("suggests only tenants whose current profile INN matches", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const { candidates } = await service.tenantCandidates(agreement.id);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.tenantId).toBe(tenantId);

    const other = await service.create(actor, {
      counterparty: { ...COUNTERPARTY, inn: "7709999999" },
    });
    expect((await service.tenantCandidates(other.agreement.id)).candidates).toHaveLength(0);
  });

  it("links a tenant after signing without touching the frozen snapshot", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const proof = await sendAndReceive(agreement.id);
    await service.transition(actor, agreement.id, "signed", undefined, proof);
    const [before] = await db
      .select({ snapshot: schema.platformAgreements.signedSnapshot })
      .from(schema.platformAgreements)
      .where(eq(schema.platformAgreements.id, agreement.id));

    const linked = await service.linkTenant(actor, agreement.id, tenantId);
    expect(linked.agreement.tenantId).toBe(tenantId);

    const [after] = await db
      .select({ snapshot: schema.platformAgreements.signedSnapshot })
      .from(schema.platformAgreements)
      .where(eq(schema.platformAgreements.id, agreement.id));
    expect(after?.snapshot).toEqual(before?.snapshot);

    await expect(service.linkTenant(actor, agreement.id, "missing-tenant")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("keeps one draft document per agreement and a separate signed one", async () => {
    const { agreement } = await service.create(actor, {
      counterparty: COUNTERPARTY,
      city: "Краснодар",
      conclusionDate: "2026-09-11",
    });
    const row = await service.requireAgreement(agreement.id);
    const first = await documents.renderDraft(actor, row);
    const second = await documents.renderDraft(actor, row);
    expect(first.id).toBe(second.id);
    expect(second.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(second.byteSize).toBeGreaterThan(0);

    const proof = await sendAndReceive(agreement.id);
    const signed = await service.transition(actor, agreement.id, "signed", undefined, proof);
    const kinds = signed.agreement.documents.map((document) => document.kind).sort();
    expect(kinds).toEqual(["attachment", "attachment", "draft"]);

    expect(signed.agreement.evidence).toEqual(proof);
    expect(proof.sha256).not.toBe(first.sha256);
    await expect(pdf(agreement.id, "changed after signing")).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      documents.deleteAttachment(actor, agreement.id, proof.documentId),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      documents.renderDraft(actor, await service.requireAgreement(agreement.id)),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("puts the agreement number into the rendered DOCX", async () => {
    const { agreement } = await service.create(actor, {
      counterparty: COUNTERPARTY,
      city: "Краснодар",
    });
    const row = await service.requireAgreement(agreement.id);
    const document = await documents.renderDraft(actor, row);
    const bytes = stored.get(`agreements/${agreement.id}/draft-${document.sha256}.docx`);
    expect(bytes).toBeDefined();
    const { unzipSync } = await import("fflate");
    const xml = new TextDecoder().decode(unzipSync(new Uint8Array(bytes!))["word/document.xml"]!);
    // Proves the fields reached the file rather than rendering blank.
    expect(xml).toContain(agreement.number);
    expect(xml).toContain("ООО «Пример»");
    expect(xml).toContain("Краснодар");
  });

  it("renders the bilingual form when the record asks for it", async () => {
    const { agreement } = await service.create(actor, {
      counterparty: COUNTERPARTY,
      city: "Краснодар",
      documentForm: "ru_en",
    });
    expect(agreement.documentForm).toBe("ru_en");
    const row = await service.requireAgreement(agreement.id);
    const document = await documents.renderDraft(actor, row);
    expect(document.filename).toContain("_ru-en");

    const bytes = stored.get(`agreements/${agreement.id}/draft-${document.sha256}.docx`);
    const { unzipSync } = await import("fflate");
    const xml = new TextDecoder().decode(unzipSync(new Uint8Array(bytes!))["word/document.xml"]!);
    // Both columns carry the number; the Russian accounting form appears once.
    expect(xml.split(agreement.number).length - 1).toBeGreaterThanOrEqual(2);
    expect(xml.split("Форма счёта на оплату").length - 1).toBe(1);
  });

  it("defaults to the Russian form and names the file without a suffix", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    expect(agreement.documentForm).toBe("ru");
    const row = await service.requireAgreement(agreement.id);
    const document = await documents.renderDraft(actor, row);
    expect(document.filename).not.toContain("_ru-en");
  });

  it("replaces the generated document when the form changes", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const before = await documents.renderDraft(actor, await service.requireAgreement(agreement.id));
    expect(before.stale).toBe(false);

    const updated = await service.update(actor, agreement.id, { documentForm: "ru_en" });
    // The edit does not re-render, so the stored file now contradicts the
    // record — and says so instead of looking clean.
    expect(updated.agreement.documents.find((doc) => doc.kind === "draft")?.stale).toBe(true);

    const after = await documents.renderDraft(actor, await service.requireAgreement(agreement.id));
    // One agreement, one draft original: the row is reused, the bytes are not.
    expect(after.id).toBe(before.id);
    expect(after.sha256).not.toBe(before.sha256);
    expect(after.stale).toBe(false);
  });

  it("marks the draft stale after any edit that changes the printed document", async () => {
    for (const edit of [
      { number: "МКР-2026-9001" },
      { city: "Сочи" },
      { conclusionDate: "2026-10-01" },
      { documentForm: "ru_en" as const },
      { counterparty: { ...COUNTERPARTY, name: "ООО «Другое»" } },
    ]) {
      const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
      await documents.renderDraft(actor, await service.requireAgreement(agreement.id));
      const updated = await service.update(actor, agreement.id, edit);
      const draft = updated.agreement.documents.find((doc) => doc.kind === "draft");
      // A rule that covered only the field added last would be worse than no
      // rule: four fields of five would quietly disagree with the record.
      expect(draft?.stale, `editing ${Object.keys(edit)[0]} left the draft looking clean`).toBe(
        true,
      );
    }
  });

  it("leaves the draft clean when an edit cannot change the printed document", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    await documents.renderDraft(actor, await service.requireAgreement(agreement.id));
    // Re-submitting the same values must not invent staleness; neither must a
    // tenant link, which the renderer never reads.
    const same = await service.update(actor, agreement.id, { counterparty: COUNTERPARTY });
    expect(same.agreement.documents.find((doc) => doc.kind === "draft")?.stale).toBe(false);
  });

  it("marks a previously uploaded copy stale after an edit", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const uploaded = await documents.uploadAttachment(
      actor,
      await service.requireAgreement(agreement.id),
      {
        originalname: "scan.pdf",
        mimetype: "application/pdf",
        buffer: Buffer.from("%PDF-1.4 scan"),
      },
    );
    expect(uploaded.stale).toBe(false);
    await service.update(actor, agreement.id, { city: "Сочи" });
    const detail = await service.detail(agreement.id);
    expect(detail.agreement.documents.find((doc) => doc.kind === "attachment")?.stale).toBe(true);
  });

  it("requires a reason to terminate and records it", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const proof = await sendAndReceive(agreement.id);
    await service.transition(actor, agreement.id, "signed", undefined, proof);
    const terminated = await service.transition(
      actor,
      agreement.id,
      "terminated",
      "Соглашение сторон",
    );
    expect(terminated.agreement.status).toBe("terminated");
    expect(terminated.agreement.terminationReason).toBe("Соглашение сторон");
    expect(terminated.agreement.terminatedAt).not.toBeNull();
  });

  it("rejects a duplicate manual number", async () => {
    await service.create(actor, { counterparty: COUNTERPARTY, number: "РУЧНОЙ-1" });
    await expect(
      service.create(actor, { counterparty: COUNTERPARTY, number: "РУЧНОЙ-1" }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("stores an attachment under a generated key and deletes only attachments", async () => {
    const { agreement } = await service.create(actor, { counterparty: COUNTERPARTY });
    const row = await service.requireAgreement(agreement.id);
    const rendered = await documents.renderDraft(actor, row);

    const attachment = await documents.uploadAttachment(actor, row, {
      originalname: "../../подписанный скан.pdf",
      mimetype: "application/pdf",
      buffer: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]),
    });
    expect(attachment.kind).toBe("attachment");
    expect(attachment.sha256).toMatch(/^[0-9a-f]{64}$/);

    const [stored_] = await db
      .select({ objectKey: schema.platformAgreementDocuments.objectKey })
      .from(schema.platformAgreementDocuments)
      .where(eq(schema.platformAgreementDocuments.id, attachment.id));
    // The traversal in the client filename never reaches the bucket path.
    expect(stored_?.objectKey).toMatch(
      new RegExp(`^agreements/${agreement.id}/attachments/[0-9a-f-]{36}$`),
    );

    const { url } = await documents.download(agreement.id, attachment.id);
    expect(url).toContain("https://storage.invalid/");
    expect(url).not.toContain("подписанный");

    await expect(documents.deleteAttachment(actor, agreement.id, rendered.id)).rejects.toThrow(
      /Only an uploaded attachment/,
    );
    await expect(documents.deleteAttachment(actor, agreement.id, attachment.id)).resolves.toEqual({
      deleted: true,
    });
  });

  it("filters the list by status, missing tenant and search", async () => {
    const all = await service.list({});
    expect(all.agreements.length).toBeGreaterThan(0);

    const signedOnly = await service.list({ status: "signed" });
    expect(signedOnly.agreements.every((row) => row.status === "signed")).toBe(true);

    const unlinked = await service.list({ withoutTenant: true });
    expect(unlinked.agreements.every((row) => row.tenantId === null)).toBe(true);

    const byInn = await service.list({ search: "7709999999" });
    expect(byInn.agreements.every((row) => row.counterpartyInn === "7709999999")).toBe(true);
    expect(byInn.agreements.length).toBeGreaterThan(0);
  });
});
