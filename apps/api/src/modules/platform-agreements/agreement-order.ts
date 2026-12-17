import { ConflictException } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { schema, type Db } from "@markiro/db";
import {
  sellerTaxPolicySchema,
  agreementRequisitesSchema,
  orderSnapshotSchema,
  type AgreementOrder,
  type OrderSnapshot,
  type AgreementRequisitesInput,
} from "@markiro/platform-contracts";
import { renderLegalDocxDraft, type LegalDocumentLocaleContent } from "@markiro/legal-documents";
import { toInvoicePrintModel, type BillingProfileSnapshot } from "../billing/print-document-model";

export const PUBLIC_LICENSE = {
  code: "MKR-LIC-01",
  revision: "2026.10/01",
  url: "https://markiro.app/legal/files/markiro_mkr-lic-01_2026.10-01_ru.pdf",
  sha256: "9b2ba8f2aff71ef023c7f563cea95dc2ce61bd82f30477a0903b3ffb0665665c",
} as const;

const tariffs = {
  start: { name: "Старт", lines: 1, stations: 1, office: 2, price: "60 000" },
  line: { name: "Линия", lines: 1, stations: 2, office: 3, price: "120 000" },
  shop: { name: "Цех", lines: 3, stations: 5, office: 10, price: "240 000" },
};
const moscowDay = (instant: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(instant);
const printDay = (date: string) => date.split("-").reverse().join(".");
function moneyCents(amount: string) {
  const [rubles, kopecks = ""] = amount.replaceAll(" ", "").replace(",", ".").split(".");
  return BigInt(rubles ?? "0") * 100n + BigInt(kopecks.padEnd(2, "0"));
}
type Tx = Pick<Db, "select">;

export function assertLicensor(p: AgreementRequisitesInput, tax: unknown) {
  const policy = sellerTaxPolicySchema.safeParse(tax);
  const name = p.name
    .toLowerCase()
    .replaceAll("ё", "е")
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/^(?:индивидуальный предприниматель|ип) /u, "");
  if (
    p.kind !== "sole_proprietor" ||
    p.inn !== "234106228141" ||
    p.ogrnip !== "326237500395950" ||
    name !== "богатырев владислав сергеевич" ||
    !policy.success ||
    policy.data.kind !== "without_vat" ||
    policy.data.regime !== "npd"
  )
    throw new ConflictException("agreement_licensor_mismatch");
  return policy.data;
}

function party(profile: BillingProfileSnapshot): AgreementRequisitesInput {
  const common = {
    name: profile.legalName,
    inn: profile.taxId,
    address: profile.address,
    email: profile.email ?? null,
    phone: profile.phone ?? null,
    bankName: profile.bankName ?? null,
    bic: profile.bic ?? null,
    settlementAccount: profile.bankAccount ?? null,
    correspondentAccount: profile.correspondentAccount ?? null,
  };
  const result = agreementRequisitesSchema.safeParse(
    profile.registrationKind === "ogrnip"
      ? { ...common, kind: "sole_proprietor", ogrnip: profile.registrationId }
      : { ...common, kind: "legal_entity", ogrn: profile.registrationId, kpp: profile.kpp },
  );
  if (!result.success || !result.data.address)
    throw new ConflictException("agreement_invoice_profile");
  return result.data;
}

async function invoiceFor(tx: Tx, order: AgreementOrder) {
  const [invoice] = await tx
    .select()
    .from(schema.invoices)
    .where(
      and(eq(schema.invoices.id, order.invoiceId), eq(schema.invoices.tenantId, order.tenantId)),
    )
    .for("update");
  if (
    !invoice ||
    invoice.applicationMode !== "manual" ||
    !invoice.issueDate ||
    !invoice.dueDate ||
    invoice.cancelledAt ||
    invoice.status === "cancelled" ||
    invoice.status === "draft" ||
    invoice.vatTotal !== "0.00" ||
    invoice.total === "0.00"
  )
    throw new ConflictException("agreement_invoice_invalid");
  return { ...invoice, issueDate: invoice.issueDate, dueDate: invoice.dueDate };
}

// Use the same frozen parties, bank details and commercial line names as the billing print form.
export async function orderFromInvoice(tx: Tx, order: AgreementOrder) {
  const invoice = await invoiceFor(tx, order);
  if (
    invoice.status !== "issued" ||
    moscowDay(invoice.issueDate) < "2026-10-30" ||
    moscowDay(invoice.dueDate) < moscowDay(new Date())
  )
    throw new ConflictException("agreement_invoice_invalid");
  const rows = await tx
    .select()
    .from(schema.invoiceLines)
    .where(
      and(
        eq(schema.invoiceLines.invoiceId, invoice.id),
        eq(schema.invoiceLines.tenantId, order.tenantId),
      ),
    )
    .orderBy(schema.invoiceLines.position);
  const model = toInvoicePrintModel({ ...invoice, lines: rows });
  // Catalog licences are plan/add-on lines. A service whose title contains
  // the product name is not a licence and must not trigger this workflow.
  const plans = rows.filter((row) => row.kind === "plan");
  const plan = model.lines.find((line) => line.position === plans[0]?.position);
  if (
    plans.length !== 1 ||
    !plan ||
    !/маркиро[»«“”"\s]+автоном/iu.test(plan.name) ||
    rows.some(
      (row, i) =>
        (row.kind === "plan" || row.kind === "addon") &&
        (model.lines[i]?.commercialTerms?.billingPeriod !== "year" ||
          model.lines[i]?.commercialTerms?.subject !== "software_license"),
    )
  )
    throw new ConflictException("agreement_invoice_product");
  const base = order.plan === "factory" ? order.factory?.price : tariffs[order.plan].price;
  const included =
    moneyCents(base ?? "0") +
    6000000n * BigInt(order.extraLines ?? 0) +
    3000000n * BigInt(order.extraStations ?? 0);
  const paidLicence = rows
    .filter((r) => r.kind === "plan" || r.kind === "addon")
    .reduce((sum, r) => sum + moneyCents(r.lineTotal), 0n);
  const discount = moneyCents(order.discount ?? "0");
  if (
    !base ||
    moneyCents(base) <= 0n ||
    discount >= included ||
    paidLicence + discount < included ||
    moneyCents(plan.lineTotal) > moneyCents(base) ||
    (discount > 0n && /^(нет|none|0)$/i.test(order.adjustments)) ||
    (paidLicence + discount > included && /^(нет|none|0)$/i.test(order.extras))
  )
    throw new ConflictException("agreement_invoice_amount");
  const contractor = party(model.seller);
  const sellerTaxPolicy = assertLicensor(contractor, model.seller.taxPolicy);
  if (
    !contractor.bankName ||
    !contractor.bic ||
    !contractor.settlementAccount ||
    !contractor.correspondentAccount
  )
    throw new ConflictException("agreement_invoice_profile");
  const counterparty = party(model.buyer);
  const snapshot = orderSnapshotSchema.parse({
    order,
    number: invoice.number,
    issued: moscowDay(invoice.issueDate),
    due: moscowDay(invoice.dueDate),
    total: invoice.total,
    offer: PUBLIC_LICENSE,
    lines: model.lines.map((l, i) => ({
      // Activation runs under section 6.2 of the local offer. Billing's
      // generic cloud activation sentence does not apply to a local host.
      name: [l.name, rows[i]?.descriptionRu].filter(Boolean).join(" · "),
      quantity: l.quantity,
      amount: l.lineTotal,
    })),
  });
  return { contractor, sellerTaxPolicy, counterparty, snapshot };
}

export async function checkOrderPayment(
  tx: Tx,
  snapshot: OrderSnapshot,
  dispatchAt: string | undefined,
) {
  const { order, due, total, number } = snapshot;
  const invoice = await invoiceFor(tx, order);
  if (invoice.number !== number || invoice.total !== total || moscowDay(invoice.dueDate) !== due)
    throw new ConflictException("agreement_invoice_invalid");
  const payments = await tx
    .select()
    .from(schema.billingPayments)
    .where(
      and(
        eq(schema.billingPayments.invoiceId, order.invoiceId),
        eq(schema.billingPayments.tenantId, order.tenantId),
      ),
    )
    .orderBy(schema.billingPayments.paidAt);
  if (!dispatchAt) {
    if (invoice.status !== "issued" || payments.length || moscowDay(new Date()) > due)
      throw new ConflictException("agreement_invoice_invalid");
    return null;
  }
  const last = payments.at(-1);

  if (
    invoice.status !== "paid" ||
    !last ||
    payments.some(
      (p) => p.paidAt < new Date(dispatchAt) || p.paidAt > new Date() || moscowDay(p.paidAt) > due,
    ) ||
    payments.reduce((sum, p) => sum + moneyCents(p.amount), 0n) !== moneyCents(total)
  )
    throw new ConflictException("agreement_payment_ineligible");
  return {
    paidAt: last.paidAt,
    date: moscowDay(last.paidAt),
    paymentIds: payments.map((p) => p.id),
  };
}

export async function renderOrder(
  s: OrderSnapshot,
  buyer: AgreementRequisitesInput,
  seller: AgreementRequisitesInput,
) {
  const o = s.order;
  const tariff = o.plan === "factory" ? o.factory : tariffs[o.plan];
  if (!tariff || !("ogrn" in buyer || "ogrnip" in buyer))
    throw new ConflictException("agreement_invoice_profile");
  const plan = o.plan === "factory" ? "Завод" : tariffs[o.plan].name;
  const content: LegalDocumentLocaleContent = {
    locale: "ru",
    title: "Счёт № " + s.number + " от " + printDay(s.issued),
    summary: "",
    sections: [
      {
        id: "invoice",
        heading: "Подтверждение заказа по оферте",
        blocks: [
          {
            kind: "table",
            columns: ["Реквизит", "Значение"],
            columnRatios: [1, 3],
            rows: [
              [
                "Лицензиар",
                seller.name +
                  ", ИНН " +
                  seller.inn +
                  ", ОГРНИП " +
                  ("ogrnip" in seller ? seller.ogrnip : "") +
                  ". " +
                  seller.address,
              ],
              [
                "Лицензиат",
                buyer.name +
                  ", ИНН " +
                  buyer.inn +
                  ("ogrn" in buyer
                    ? ", КПП " + buyer.kpp + ", ОГРН " + buyer.ogrn
                    : ", ОГРНИП " + buyer.ogrnip) +
                  ". " +
                  buyer.address,
              ],
              ["Контакт", o.contact + " · " + o.email],
              ["Оферта", s.offer.code + " · " + s.offer.revision + " · " + s.offer.url],
              [
                "Оплата",
                "До " +
                  printDay(s.due) +
                  " включительно по Москве. " +
                  seller.bankName +
                  ", БИК " +
                  seller.bic +
                  ", р/с " +
                  seller.settlementAccount +
                  ", к/с " +
                  seller.correspondentAccount,
              ],
            ],
          },
          {
            kind: "table",
            columns: ["Позиция счёта", "Кол-во", "Сумма, руб."],
            columnRatios: [3, 0.65, 1.1],
            rows: [
              ...s.lines.map((l) => [l.name, String(l.quantity), l.amount]),
              ["Итого без НДС (НПД)", "", s.total],
            ],
          },
          {
            kind: "paragraph",
            text: "Акцепт по п. 1.5 оферты требует зачисления полной суммы в срок. Номер договора совпадает с номером счёта. Дата заключения определяется по дате акцепта.",
          },
        ],
      },
      {
        id: "scope",
        heading: "Состав заказа к счёту № " + s.number,
        startsPage: true,
        blocks: [
          {
            kind: "table",
            columns: ["Параметр", "Условия"],
            columnRatios: [1, 2.7],
            rows: [
              ["Программы", o.handheld ? "«Маркиро Автоном» и «Маркиро ТСД»" : "«Маркиро Автоном»"],
              ["Площадка", o.site + ". Один локальный сервер."],
              ["Тариф", "«" + plan + "» · " + tariff.price + " руб. за 12 месяцев"],
              [
                "Лимиты",
                "Линии — " +
                  (tariff.lines + (o.extraLines ?? 0)) +
                  ", общий пул станций и ТСД — " +
                  (tariff.stations + (o.extraLines ?? 0) + (o.extraStations ?? 0)) +
                  ", офисные пользователи — " +
                  tariff.office +
                  ".",
              ],
              [
                "Дополнения",
                "Дополнительные линии с местом — " +
                  (o.extraLines ?? 0) +
                  ", отдельные места — " +
                  (o.extraStations ?? 0) +
                  ". " +
                  o.extras,
              ],
              ["Скидка и зачёт остатка", (o.discount ?? "0") + " руб. · " + o.adjustments],
              ["Услуги и расходы", o.services],
              [
                "Срок",
                "12 календарных месяцев по п. 6.2. Начало не ранее дня после фактической доставки пригодного комплекта. При непрерывном продлении — после последнего оплаченного дня. Обе даты и идентификатор хоста указываются в подтверждении передачи.",
              ],
              [
                "Доставка",
                "Файл лицензии и чек по электронной почте на " +
                  o.email +
                  ". Для выпуска нужны ИНН, адрес площадки и файл запроса активации.",
              ],
            ],
          },
          {
            kind: "paragraph",
            text: "PDF оферты " + s.offer.code + " · " + s.offer.revision + "\n" + s.offer.url,
          },
          { kind: "paragraph", text: "SHA-256 · " + s.offer.sha256 },
        ],
      },
    ],
  };
  return Buffer.from(
    await renderLegalDocxDraft({
      content,
      code: s.offer.code,
      revision: s.offer.revision,
      effectiveDate: s.issued,
      locale: "ru",
      verificationUrl: s.offer.url,
      classLabel: "ПОДТВЕРЖДЕНИЕ ЗАКАЗА",
      operatorProfileId: "operator-2026-10-30",
      identityLabel: s.number,
      showMetadata: false,
      showSummary: false,
    }),
  );
}
