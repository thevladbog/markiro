import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ACCOUNTANT_ME, jsonResponse, renderSaasApp, SUPPORT_ME, TENANT_ID } from "./render.js";

const MATCH_ID = "81111111-1111-4111-8111-111111111111";
const INVOICE_ID = "82111111-1111-4111-8111-111111111111";
const IMPORT_ID = "83111111-1111-4111-8111-111111111111";
const IMPORT_ROW_ID = "84111111-1111-4111-8111-111111111111";
const CREATED_AT = "2026-08-21T10:00:00.000Z";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("payments registry", () => {
  it("imports a file and resolves an unknown payer without exposing its full account", async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        const method = init.method ?? "GET";
        if (path.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
        if (path.endsWith("/invoices/" + INVOICE_ID))
          return invoiceResponse("issued", "INV-700003");
        if (path.endsWith("/api/platform/payments") && method === "GET") {
          return jsonResponse(200, { items: [] });
        }
        if (path.endsWith("/api/platform/payments/matches") && method === "GET") {
          return jsonResponse(200, { items: [unknownMatch()] });
        }
        if (path.endsWith("/api/platform/payments/imports") && method === "POST") {
          calls.push({ method, path, body: JSON.parse(String(init.body)) });
          return jsonResponse(201, {
            id: IMPORT_ID,
            source: "bank_import",
            sourceChecksum: "a".repeat(64),
            fileName: "bank.csv",
            parserVersion: "bank-csv-v1",
            status: "ready",
            rowCount: 1,
            errorCount: 0,
            createdByPlatformUserId: "user-1",
            createdAt: CREATED_AT,
          });
        }
        if (path.endsWith(`/api/platform/payments/matches/${MATCH_ID}`) && method === "PATCH") {
          const body = JSON.parse(String(init.body));
          calls.push({ method, path, body });
          return jsonResponse(200, {
            ...unknownMatch(),
            status: "matched",
            score: 100,
            reason: body.reason,
            decidedByPlatformUserId: "user-1",
            decidedAt: CREATED_AT,
          });
        }
        throw new Error(`Unexpected request: ${method} ${path}`);
      }),
    );
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: "/payments" });

    expect(await screen.findByRole("heading", { name: "Платежи" })).toBeDefined();
    expect(screen.getByText("Импорт, сверка и фиксация банковских оплат.")).toBeDefined();
    expect(await screen.findByText("Неизвестный счёт · •••• 9999")).toBeDefined();
    expect(document.body.textContent).not.toContain("40702810900000009999");
    expect(screen.getByRole("link", { name: "INV-700003" }).getAttribute("href")).toBe(
      `/invoices/${INVOICE_ID}`,
    );
    expect(screen.getByRole("link", { name: "Юридические данные" }).getAttribute("href")).toBe(
      `/tenants/${TENANT_ID}?tab=legal`,
    );
    expect(screen.getByRole("tab", { name: "Для сверки" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await user.click(screen.getByRole("tab", { name: "Импорт выписки" }));
    expect(screen.getByRole("button", { name: "Файл банковской выписки" }).className).toContain(
      "mk-file-drop",
    );

    const file = new File(
      ["amount,payer_account,purpose\n100.00,40702810900000009999,INV-700003"],
      "bank.csv",
      { type: "text/csv" },
    );
    await user.upload(screen.getByTestId("file-drop-input"), file);
    await user.click(screen.getByRole("button", { name: "Импортировать" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));

    await user.click(screen.getByRole("tab", { name: "Для сверки" }));
    await user.type(
      screen.getByLabelText("Причина решения REF-C"),
      "Проверено по банковской выписке",
    );
    await user.click(screen.getByRole("button", { name: "Подтвердить без добавления счёта" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: `/api/platform/payments/matches/${MATCH_ID}`,
        body: {
          decision: "matched",
          tenantId: TENANT_ID,
          invoiceId: INVOICE_ID,
          tenantBankAccountId: null,
          reason: "Проверено по банковской выписке",
        },
      }),
    );
  });

  it.each(["issued", "partially_paid"] as const)(
    "manually assigns an unmatched contract payment to a %s invoice",
    async (status) => {
      const calls = mockUnmatchedPayment(status);
      const user = userEvent.setup();
      renderSaasApp({ initialEntry: "/payments" });

      const selector = await screen.findByRole("combobox", { name: "Счёт для платежа REF-C" });
      await user.click(selector);
      const option = await screen.findByRole("option", { name: /MRK-INV-000021/ });
      expect(screen.queryByRole("option", { name: /DRAFT|CANCELLED|PAID/ })).toBeNull();
      await user.click(option);
      const confirm = screen.getByRole("button", { name: "Подтвердить без добавления счёта" });
      expect(confirm.hasAttribute("disabled")).toBe(true);
      const balance = await screen.findByText("Остаток к оплате");
      expect(balance.parentElement?.textContent?.replace(/\s/g, "")).toContain(
        status === "issued" ? "29900,00₽" : "19900,00₽",
      );
      expect(screen.getByLabelText("Причина решения REF-C")).toBeInstanceOf(HTMLTextAreaElement);
      await user.type(screen.getByLabelText("Причина решения REF-C"), "Проверено по договору");
      await user.click(confirm);
      await waitFor(() =>
        expect(calls).toContainEqual({
          decision: "matched",
          tenantId: TENANT_ID,
          invoiceId: INVOICE_ID,
          tenantBankAccountId: null,
          reason: "Проверено по договору",
        }),
      );
      await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    },
  );

  it("separates decided rows from the queue and opens the recorded payment using its own reference", async () => {
    const paid = {
      id: "93111111-1111-4111-8111-111111111111",
      tenantId: TENANT_ID,
      invoiceId: INVOICE_ID,
      source: "bank_import",
      paidAt: CREATED_AT,
      amount: "100.00",
      currency: "RUB",
      bankReference: "BANK-7",
      importRowId: IMPORT_ROW_ID,
      platformUserId: "accountant",
      idempotencyKey: "test-key",
      createdAt: CREATED_AT,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        if (path.endsWith("/me")) return jsonResponse(200, ACCOUNTANT_ME);
        if (path.endsWith("/payments/matches"))
          return jsonResponse(200, { items: [{ ...unknownMatch(), status: "matched" }] });
        if (path.endsWith("/payments")) return jsonResponse(200, { items: [paid] });
        if (path.endsWith("/invoices")) return jsonResponse(200, { items: [] });
        throw Error("Unexpected request");
      }),
    );
    renderSaasApp({ initialEntry: "/payments" });
    await screen.findByText("Платежей для сверки пока нет");
    expect(screen.queryByLabelText("Причина решения REF-C")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Распределены" }));
    await user.click(await screen.findByRole("link", { name: "BANK-7" }));
    expect(screen.getByRole("heading", { name: "Платёж BANK-7" })).toBeDefined();
    expect(screen.getByRole("link", { name: "INV-700003" }).getAttribute("href")).toBe(
      "/invoices/" + INVOICE_ID,
    );
    expect(document.body.textContent).not.toContain("test-key");
  });

  it("does not allow matching more than the remaining balance", async () => {
    const calls = mockUnmatchedPayment("partially_paid");
    const mock = vi.mocked(fetch);
    const original = mock.getMockImplementation();
    if (!original) throw Error("missing fixture");
    mock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/payments/matches"))
        return jsonResponse(200, { items: [{ ...unknownMatch(), amount: "20000.01" }] });
      return original(input, init);
    });
    renderSaasApp({ initialEntry: "/payments" });
    const user = userEvent.setup();
    const warning = await screen.findByText("Превышение остатка");
    expect(warning.parentElement?.textContent).toContain("0,01");
    await user.type(screen.getByLabelText("Причина решения REF-C"), "Сверка");
    expect(
      screen
        .getByRole("button", { name: "Подтвердить без добавления счёта" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(calls).toEqual([]);
  });

  it("compares the receipt with the unpaid portion and clears the reason between receipts", async () => {
    const calls = mockUnmatchedPayment("partially_paid");
    const mock = vi.mocked(fetch);
    const original = mock.getMockImplementation();
    if (!original) throw Error("missing fixture");
    const second = {
      ...unknownMatch(),
      id: "95111111-1111-4111-8111-111111111112",
      bankReference: "REF-D",
    };
    mock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/payments/matches"))
        return jsonResponse(200, { items: [{ ...unknownMatch(), amount: "20000.00" }, second] });
      return original(input, init);
    });
    renderSaasApp({ initialEntry: "/payments" });
    const user = userEvent.setup();
    await screen.findByText("Сумма совпадает");
    expect(
      screen
        .getByText("Осталось оплатить")
        .parentElement?.querySelector("strong")
        ?.textContent?.replace(/\s/g, ""),
    ).toBe("20000,00₽");
    await user.type(screen.getByLabelText("Причина решения REF-C"), "Сверено");
    expect(
      screen
        .getByRole("button", { name: "Подтвердить без добавления счёта" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await user.selectOptions(screen.getByRole("combobox", { name: "Поступление" }), second.id);
    expect(screen.getByLabelText("Причина решения REF-D").matches(":enabled")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Подтвердить без добавления счёта" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(calls).toEqual([]);
  });

  it("allows rejecting an unmatched own-funds transfer without choosing an invoice", async () => {
    const calls = mockUnmatchedPayment("issued");
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: "/payments" });
    await user.type(
      await screen.findByLabelText("Причина решения REF-C"),
      "Перевод собственных средств",
    );
    await user.click(screen.getByRole("button", { name: "Отклонить" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        decision: "rejected",
        reason: "Перевод собственных средств",
      }),
    );
  });

  it("keeps unmatched payments read-only for support without loading invoices", async () => {
    const calls = mockUnmatchedPayment("issued", { readOnly: true });
    renderSaasApp({ initialEntry: "/payments" });
    await screen.findByText("Оплата по договору №MRK-LLC-2026/001");
    expect(screen.queryByRole("tab", { name: "Импорт выписки" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByLabelText("Причина решения REF-C")).toBeNull();
    expect(screen.queryByRole("button", { name: "Отклонить" })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("does not fetch linked invoice data or expose actions without billing permissions", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        if (path.endsWith("/me")) return jsonResponse(200, SUPPORT_ME);
        if (path.endsWith("/leads/summary")) return jsonResponse(200, { newCount: 0 });
        if (path.endsWith("/payments/matches"))
          return jsonResponse(200, { items: [unknownMatch()] });
        calls.push(path);
        return jsonResponse(403, { code: "forbidden" });
      }),
    );
    renderSaasApp({ initialEntry: "/payments?tab=import" });
    await screen.findByText("Неизвестный счёт · •••• 9999");
    expect(screen.queryByRole("tab", { name: "Импорт выписки" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Открыть счёт" })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("shows an invoice loading error while still allowing rejection", async () => {
    mockUnmatchedPayment("issued", { invoicesFail: true });
    renderSaasApp({ initialEntry: "/payments" });
    expect(
      await screen.findByText("Не удалось загрузить счета. Обновите страницу и повторите попытку."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Подтвердить без добавления счёта" })).toBeNull();
    expect(screen.getByRole("button", { name: "Отклонить" })).toBeDefined();
  });

  it("accepts and decodes a Windows-1251 1C TXT statement before import", async () => {
    const calls: Array<{ fileName: string; content: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        const method = init.method ?? "GET";
        if (path.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
        if (path.endsWith("/api/platform/payments") && method === "GET") {
          return jsonResponse(200, { items: [] });
        }
        if (path.endsWith("/api/platform/payments/matches") && method === "GET") {
          return jsonResponse(200, { items: [] });
        }
        if (path.endsWith("/api/platform/payments/imports") && method === "POST") {
          calls.push(JSON.parse(String(init.body)) as { fileName: string; content: string });
          return jsonResponse(201, {
            id: IMPORT_ID,
            source: "bank_import",
            sourceChecksum: "b".repeat(64),
            fileName: "1c-bank.txt",
            parserVersion: "bank-1c-client-bank-exchange-v1",
            status: "ready",
            rowCount: 1,
            errorCount: 0,
            createdByPlatformUserId: "user-1",
            createdAt: CREATED_AT,
          });
        }
        throw new Error(`Unexpected request: ${method} ${path}`);
      }),
    );
    const statement = [
      "1CClientBankExchange",
      "ВерсияФормата=1.03",
      "Кодировка=Windows",
      "СекцияДокумент=Платежное поручение",
      "Номер=42",
      "Дата=29.08.2026",
      "Сумма=15000.00",
      "Плательщик=ООО Фабрика",
      "ПлательщикСчет=40702810900000000001",
      "НазначениеПлатежа=Оплата по счету INV-000021",
      "КонецДокумента",
      "КонецФайла",
    ].join("\r\n");
    const file = new File([encodeWindows1251(statement)], "1c-bank.txt", {
      type: "text/plain",
    });
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: "/payments" });

    await screen.findByRole("heading", { name: "Платежи" });
    await user.click(screen.getByRole("tab", { name: "Импорт выписки" }));
    await user.upload(screen.getByTestId("file-drop-input"), file);
    expect(screen.getByText("1c-bank.txt")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Импортировать" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ fileName: "1c-bank.txt" });
    expect(calls[0]?.content).toContain("Плательщик=ООО Фабрика");
    expect(calls[0]?.content).not.toContain("�");
  });
});

function encodeWindows1251(value: string): ArrayBuffer {
  const bytes = Uint8Array.from(
    [...value].map((character) => {
      const code = character.codePointAt(0) ?? 0x3f;
      if (code <= 0x7f) return code;
      if (code === 0x401) return 0xa8;
      if (code === 0x451) return 0xb8;
      if (code >= 0x410 && code <= 0x42f) return 0xc0 + code - 0x410;
      if (code >= 0x430 && code <= 0x44f) return 0xe0 + code - 0x430;
      return 0x3f;
    }),
  );
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function unknownMatch() {
  return {
    id: MATCH_ID,
    importId: IMPORT_ID,
    importRowId: IMPORT_ROW_ID,
    sourceRowId: "1",
    operationDate: CREATED_AT,
    amount: "100.00",
    currency: "RUB",
    payerName: "ООО Плательщик",
    paymentPurpose: "Оплата INV-700003",
    bankReference: "REF-C",
    tenantId: TENANT_ID,
    invoiceId: INVOICE_ID,
    invoiceNumber: "INV-700003",
    status: "needs_review",
    score: 80,
    reason: "unknown_payer_account",
    tenantBankAccountId: null,
    payerAccountEvidence: { kind: "unknown", last4: "9999" },
    decidedByPlatformUserId: null,
    decidedAt: null,
    createdAt: CREATED_AT,
  } as const;
}

function mockUnmatchedPayment(
  status: "issued" | "partially_paid",
  { readOnly = false, invoicesFail = false } = {},
) {
  const calls: unknown[] = [];
  let match = {
    ...unknownMatch(),
    tenantId: null,
    invoiceId: null,
    invoiceNumber: null,
    status: "unmatched",
    score: 0,
    reason: "invoice_not_found",
    paymentPurpose: "Оплата по договору №MRK-LLC-2026/001",
  };
  const invoice = {
    id: INVOICE_ID,
    tenantId: TENANT_ID,
    tenantName: "ООО Фабрика",
    number: "MRK-INV-000021",
    status,
    issueDate: CREATED_AT,
    dueDate: null,
    currency: "RUB",
    sellerSnapshot: {},
    buyerSnapshot: {},
    subtotal: "30000.00",
    vatTotal: "0.00",
    total: "30000.00",
    applicationMode: "manual",
    createdByPlatformUserId: "user-1",
    issuedByPlatformUserId: "user-1",
    issuedAt: CREATED_AT,
    paidAt: null,
    cancelledAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input);
      if (path.endsWith("/api/platform/me"))
        return jsonResponse(200, readOnly ? SUPPORT_ME : ACCOUNTANT_ME);
      if (path.endsWith("/api/platform/payments")) return jsonResponse(200, { items: [] });
      if (path.endsWith("/api/platform/payments/matches"))
        return jsonResponse(200, { items: [match] });
      if (path.endsWith("/invoices/" + INVOICE_ID)) return invoiceResponse(status, invoice.number);
      if (path.endsWith("/api/platform/invoices") && readOnly) {
        calls.push("unexpected_invoice_request");
        return jsonResponse(403, { code: "forbidden" });
      }
      if (path.endsWith("/api/platform/invoices") && invoicesFail) return jsonResponse(500, {});
      if (path.endsWith("/api/platform/invoices"))
        return jsonResponse(200, {
          items: [
            invoice,
            ...(["draft", "cancelled", "paid"] as const).map((state, index) => ({
              ...invoice,
              id: `92111111-1111-4111-8111-11111111111${index}`,
              number: state.toUpperCase(),
              status: state,
              ...(state === "draft"
                ? {
                    issueDate: null,
                    sellerSnapshot: null,
                    buyerSnapshot: null,
                    issuedByPlatformUserId: null,
                    issuedAt: null,
                  }
                : {}),
              paidAt: state === "paid" ? CREATED_AT : null,
              cancelledAt: state === "cancelled" ? CREATED_AT : null,
            })),
          ],
        });
      if (path.endsWith(`/api/platform/payments/matches/${MATCH_ID}`) && init.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        calls.push(body);
        match = { ...match, status: body.decision };
        return jsonResponse(200, match);
      }
      throw new Error(`Unexpected request: ${init.method ?? "GET"} ${path}`);
    }),
  );
  return calls;
}

function invoiceResponse(status: "issued" | "partially_paid", number: string) {
  const partial = status === "partially_paid";
  return jsonResponse(200, {
    id: INVOICE_ID,
    tenantId: TENANT_ID,
    tenantName: "ООО Фабрика",
    number,
    status,
    issueDate: CREATED_AT,
    dueDate: null,
    currency: "RUB",
    sellerSnapshot: {},
    buyerSnapshot: {},
    subtotal: "30000.00",
    vatTotal: "0.00",
    total: "30000.00",
    applicationMode: "manual",
    createdByPlatformUserId: "accountant",
    issuedByPlatformUserId: "accountant",
    issuedAt: CREATED_AT,
    paidAt: null,
    cancelledAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    lines: [
      {
        id: "92111111-1111-4111-8111-111111111111",
        tenantId: TENANT_ID,
        invoiceId: INVOICE_ID,
        position: 1,
        commercialTerms: null,
        kind: "plan",
        catalogVersionId: "11111111-1111-4111-8111-111111111111",
        catalogKind: "plan",
        nameRu: "Тариф",
        nameEn: "Plan",
        descriptionRu: null,
        descriptionEn: null,
        quantity: 1,
        unit: "год",
        catalogUnitPrice: "30000.00",
        agreedUnitPrice: "30000.00",
        vatRate: "0.00",
        vatIncluded: true,
        lineSubtotal: "30000.00",
        lineVat: "0.00",
        lineTotal: "30000.00",
        activationPolicy: "manual",
        createdAt: CREATED_AT,
      },
    ],
    documents: [],
    application: { status: "not_paid", latestByLine: [], attempts: [] },
    payments: partial
      ? [
          {
            id: "93111111-1111-4111-8111-111111111111",
            tenantId: TENANT_ID,
            invoiceId: INVOICE_ID,
            source: "manual",
            paidAt: CREATED_AT,
            amount: "10000.00",
            currency: "RUB",
            bankReference: "PAID",
            importRowId: null,
            platformUserId: "accountant",
            idempotencyKey: "previous",
            createdAt: CREATED_AT,
          },
        ]
      : [],
    paymentSummary: {
      confirmedAmount: partial ? "10000.00" : "0.00",
      remainingAmount: partial ? "20000.00" : "30000.00",
      status,
    },
  });
}
