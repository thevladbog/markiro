import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PLATFORM_ADMIN_ME, jsonResponse, renderSaasApp } from "./render.js";

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

const CREATED = {
  agreement: {
    id: "3f2a5c9e-1d6b-4a2f-9c31-5b7e8d0a4c11",
    number: "МКР-2026-0001",
    status: "draft",
    documentForm: "ru_en",
    counterpartyName: "ООО «Пример»",
    counterpartyInn: "7701234567",
    conclusionDate: null,
    tenantId: null,
    signedAt: null,
    createdAt: "2026-09-11T10:00:00.000Z",
    city: null,
    counterparty: {
      kind: "legal_entity",
      name: "ООО «Пример»",
      inn: "7701234567",
      kpp: "770101001",
      ogrn: "1027700000000",
      address: null,
      email: null,
      phone: null,
      bankName: null,
      bic: null,
      settlementAccount: null,
      correspondentAccount: null,
    },
    contractor: {
      kind: "sole_proprietor",
      name: "ИП Богатырев Владислав Сергеевич",
      inn: "233902446763",
      ogrnip: "324237500123456",
      address: null,
      email: null,
      phone: null,
      bankName: null,
      bic: null,
      settlementAccount: null,
      correspondentAccount: null,
    },
    signatory: { position: null, fullName: null, authorityBasis: null },
    terms: { disputeVenue: null, penaltyRatePercent: null, penaltyCapPercent: null },
    terminatedAt: null,
    terminationReason: null,
    editable: true,
    documents: [],
  },
};

const DETAIL_WITH_STALE_DRAFT = {
  agreement: {
    ...CREATED.agreement,
    documents: [
      {
        id: "a1d4e0b2-1f3c-4d5e-8a6b-9c0d1e2f3a4b",
        kind: "draft",
        filename: "МКР-2026-0001-проект.docx",
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sha256: "a".repeat(64),
        byteSize: 58_000,
        stale: true,
        createdAt: "2026-09-11T10:05:00.000Z",
      },
    ],
  },
};

describe("an agreement whose draft no longer matches the record", () => {
  it("warns before the download button and marks the file", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        if (path.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (path.includes("/api/platform/agreements/") && path.endsWith("/tenant-candidates")) {
          return jsonResponse(200, { candidates: [] });
        }
        if (path.includes("/api/platform/agreements/")) {
          return jsonResponse(200, DETAIL_WITH_STALE_DRAFT);
        }
        return jsonResponse(200, {});
      }),
    );

    renderSaasApp({
      initialEntry: `/agreements/${DETAIL_WITH_STALE_DRAFT.agreement.id}`,
    });

    // The page is lazy-loaded, so wait for it to mount before asserting.
    await screen.findByText("МКР-2026-0001", {}, { timeout: 5_000 });
    expect(
      await screen.findByText(/файл больше не соответствует записи/i, {}, { timeout: 5_000 }),
    ).toBeDefined();
    expect(screen.getByText("Устарел")).toBeDefined();
  });
});

describe("creating an agreement", () => {
  it("keeps the search separate and explains invalid identifiers at the field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/api/platform/me")
          ? jsonResponse(200, PLATFORM_ADMIN_ME)
          : jsonResponse(200, {}),
      ),
    );
    renderSaasApp({ initialEntry: "/agreements/new" });
    const user = userEvent.setup();
    const company = await screen.findByLabelText("Наименование");
    expect(company).toBeInstanceOf(HTMLTextAreaElement);
    await user.click(company);
    await user.paste("Пример\nпроизводственной компании");
    expect(company).toHaveProperty("value", "Пример производственной компании");
    await user.type(screen.getByRole("combobox", { name: "Организация или ИНН" }), "Ромашка");
    for (const key of ["site", "plan", "period", "activation", "limits", "price", "services"]) {
      const field = document.getElementById("agreement-" + key);
      expect(field).toBeInstanceOf(HTMLTextAreaElement);
      expect(field?.getAttribute("maxlength")).toBe("500");
    }
    const inn = screen.getByLabelText("ИНН");
    expect((inn as HTMLInputElement).value).toBe("");
    await user.click(screen.getByRole("button", { name: "Создать договор" }));
    expect(document.activeElement).toBe(inn);
    expect(inn.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Введите 10 цифр")).toBeDefined();
  });
  it("sends a public order with the chosen invoice and no client-supplied legal snapshot", async () => {
    const bodies: unknown[] = [];
    const invoice = {
      id: CREATED.agreement.id,
      tenantId: "test",
      tenantName: "Фабрика",
      number: "С-842",
      status: "issued",
      dueDate: "2099-12-24T00:00:00Z",
      issueDate: "2026-12-17T00:00:00Z",
      issuedAt: "2026-12-17T00:00:00Z",
      createdAt: "2026-12-17T00:00:00Z",
      updatedAt: "2026-12-17T00:00:00Z",
      sellerSnapshot: {},
      buyerSnapshot: {},
      total: "60000.00",
      vatTotal: "0.00",
      subtotal: "60000.00",
      currency: "RUB",
      applicationMode: "manual",
      createdByPlatformUserId: "actor",
      issuedByPlatformUserId: "actor",
      paidAt: null,
      cancelledAt: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        if (path.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (path.endsWith("/api/platform/invoices")) return jsonResponse(200, { items: [invoice] });
        if (init.method === "POST") bodies.push(JSON.parse(String(init.body)));
        return jsonResponse(409, {});
      }),
    );
    renderSaasApp({ initialEntry: "/agreements/new" });
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText("Основание сделки"), "offer");
    const chooseInvoice = screen.getByRole("combobox", { name: "Счёт" });
    expect(chooseInvoice.tagName).toBe("BUTTON");
    await user.click(chooseInvoice);
    await user.click(await screen.findByRole("option", { name: /С-842/ }));
    expect(chooseInvoice.textContent).toContain(invoice.number);
    expect(chooseInvoice.textContent).toContain(invoice.tenantName);
    const handheld = screen.getByRole("checkbox", { name: /Маркиро ТСД/ });
    expect(handheld.getAttribute("aria-checked")).toBe("false");
    await user.click(handheld);
    for (const [key, value] of Object.entries({
      site: "Казань",
      contact: "Иванов",
      email: "a@b.ru",
      extras: "Нет",
      adjustments: "Нет",
      services: "Нет",
    })) {
      const el = document.getElementById("order-" + key);
      if (!el) throw new Error(key);
      if (["site", "extras", "adjustments", "services"].includes(key))
        expect(el).toBeInstanceOf(HTMLTextAreaElement);
      await user.type(el, value);
    }
    await user.click(screen.getByRole("button", { name: "Создать заказ" }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          order: {
            invoiceId: invoice.id,
            tenantId: "test",
            plan: "start",
            handheld: true,
            site: "Казань",
            contact: "Иванов",
            email: "a@b.ru",
            extras: "Нет",
            discount: "0",
            adjustments: "Нет",
            services: "Нет",
          },
        },
      ]),
    );
  });

  it("sends the chosen document form to the platform API", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        const method = init.method ?? "GET";
        if (path.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (path.endsWith("/api/platform/agreements") && method === "POST") {
          bodies.push(JSON.parse(String(init.body)));
          return jsonResponse(201, CREATED);
        }
        return jsonResponse(200, {});
      }),
    );

    renderSaasApp({ initialEntry: "/agreements/new" });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Наименование"), "ООО «Пример»");
    await user.type(screen.getByLabelText("ИНН"), "7701234567");
    await user.type(screen.getByLabelText("КПП"), "770101001");
    await user.type(screen.getByLabelText("ОГРН"), "1027700000000");
    await user.selectOptions(screen.getByLabelText("Форма документа"), "ru_en");
    await user.click(screen.getByRole("button", { name: /Создать договор/i }));

    // The page, not just the field: a select whose value never reaches the
    // request body would pass a component test and still ship a broken form.
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ documentForm: "ru_en" });
  });

  it("defaults to the Russian form when the operator does not choose", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        const method = init.method ?? "GET";
        if (path.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (path.endsWith("/api/platform/agreements") && method === "POST") {
          bodies.push(JSON.parse(String(init.body)));
          return jsonResponse(201, { agreement: { ...CREATED.agreement, documentForm: "ru" } });
        }
        return jsonResponse(200, {});
      }),
    );

    renderSaasApp({ initialEntry: "/agreements/new" });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Наименование"), "ООО «Пример»");
    await user.type(screen.getByLabelText("ИНН"), "7701234567");
    await user.type(screen.getByLabelText("КПП"), "770101001");
    await user.type(screen.getByLabelText("ОГРН"), "1027700000000");
    await user.click(screen.getByRole("button", { name: /Создать договор/i }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ documentForm: "ru" });
  });
});
