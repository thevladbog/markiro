import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "../src/i18n/index.js";
import {
  ACCOUNTANT_ME,
  SUPPORT_ME,
  TENANT_LIST_ITEM,
  jsonResponse,
  renderSaasApp,
} from "./render.js";

const period = {
  id: "11111111-1111-4111-8111-111111111111",
  tenantId: "tenant-a",
  orderedServiceId: "22222222-2222-4222-8222-222222222222",
  catalogItemId: "33333333-3333-4333-8333-333333333333",
  catalogVersionId: "44444444-4444-4444-8444-444444444444",
  nameRu: "Сервисное сопровождение",
  nameEn: "Service support",
  startsAt: "2026-09-01T00:00:00.000Z",
  endsAt: "2026-10-01T00:00:00.000Z",
  state: "active",
  revision: 2,
  balance: { included: 180, externallyApproved: 0, consumed: 45, remaining: 135 },
};

const work = {
  id: "88888888-8888-4888-8888-888888888888",
  kind: "usage",
  classification: "customer_service",
  originalEntryId: null,
  workReference: "SUP-42",
  description: "Настройка интеграции",
  performedAt: "2026-09-10T08:00:00.000Z",
  postedAt: "2026-09-10T10:00:00.000Z",
  actualMinutesDelta: 45,
  allowanceMinutesDelta: 45,
  billingActId: null,
  internalNote: "Проверить журнал обмена",
  actorPlatformUserId: "fixture-support",
  requestId: "99999999-9999-4999-8999-999999999999",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});

function install(
  principal: typeof SUPPORT_ME | typeof ACCOUNTANT_ME,
  entries: Array<Record<string, unknown>> = [],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, principal);
      if (url.includes("/api/platform/tenants?"))
        return jsonResponse(200, {
          items: [{ ...TENANT_LIST_ITEM, id: period.tenantId }],
          total: 1,
          page: 1,
          limit: 100,
        });
      if (url.includes("/api/platform/service-periods?"))
        return jsonResponse(200, { items: [period], nextCursor: null });
      if (url.endsWith(`/api/platform/service-periods/${period.id}`))
        return jsonResponse(200, {
          ...period,
          invoiceId: "55555555-5555-4555-8555-555555555555",
          invoiceLineId: "66666666-6666-4666-8666-666666666666",
          paymentId: "77777777-7777-4777-8777-777777777777",
          entries,
          approvals: [],
        });
      return jsonResponse(404, { code: "not_found" });
    }),
  );
}

describe("service period workspace", () => {
  it("shows tenant, consumed and remaining minutes and sends the selected tenant to the server", async () => {
    install(SUPPORT_ME);
    renderSaasApp({ initialEntry: "/service-periods" });
    const user = userEvent.setup();
    const list = within(await screen.findByRole("table", { name: "Периоды услуг" }));
    expect(await list.findByText("Первый завод")).toBeDefined();
    expect(list.getByText("135 мин")).toBeDefined();
    await user.click(screen.getByRole("combobox", { name: "Тенант" }));
    await user.click(await screen.findByRole("option", { name: /Первый завод/ }));
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([url]) =>
              String(url).includes("service-periods?") && String(url).includes("tenantId=tenant-a"),
          ),
      ).toBe(true),
    );
    await user.click(await screen.findByRole("button", { name: "Открыть" }));
    const panel = within(await screen.findByRole("dialog", { name: period.nameRu }));
    expect(panel.getByText("135 мин")).toBeDefined();
    expect(panel.getByText("Первый завод")).toBeDefined();
    expect(panel.queryByRole("link", { name: /счёт/i })).toBeNull();
  });

  it("keeps a tenant name selected beyond the first directory page without per-row lookups", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost");
        calls.push(url.pathname);
        if (url.pathname.endsWith("/me")) return jsonResponse(200, SUPPORT_ME);
        if (url.pathname.endsWith("/tenants")) {
          const page = Number(url.searchParams.get("page"));
          return jsonResponse(200, {
            items:
              page === 1
                ? [TENANT_LIST_ITEM]
                : [{ ...TENANT_LIST_ITEM, id: period.tenantId, name: "Дальний завод" }],
            page,
            total: 101,
            limit: 100,
          });
        }
        if (url.pathname.endsWith("/service-periods"))
          return jsonResponse(200, { items: [period], nextCursor: null });
        return jsonResponse(404, { code: "not_found" });
      }),
    );
    renderSaasApp({ initialEntry: "/service-periods" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Тенант" }));
    await user.click(await screen.findByRole("button", { name: "Далее" }));
    await user.click(await screen.findByRole("option", { name: /Дальний завод/ }));
    const table = within(await screen.findByRole("table", { name: "Периоды услуг" }));
    expect(await table.findByText("Дальний завод")).toBeDefined();
    expect(calls.filter((path) => path.includes("/tenants/"))).toEqual([]);
  });

  it("fetches more periods on demand and resets the cursor with the state filter", async () => {
    const queries: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname.endsWith("/me")) return jsonResponse(200, SUPPORT_ME);
        if (url.pathname.endsWith("/tenants"))
          return jsonResponse(200, { items: [], total: 0, page: 1, limit: 100 });
        if (url.pathname.endsWith("/service-periods")) {
          queries.push(url.searchParams);
          if (url.searchParams.get("state"))
            return jsonResponse(200, { items: [], nextCursor: null });
          if (url.searchParams.get("cursor") === "second")
            return jsonResponse(200, {
              items: [
                {
                  ...period,
                  id: "55555555-5555-4555-8555-555555555555",
                  nameRu: "Поддержка линий",
                },
              ],
              nextCursor: null,
            });
          return jsonResponse(200, { items: [period], nextCursor: "second" });
        }
        return jsonResponse(404, { code: "not_found" });
      }),
    );
    renderSaasApp({ initialEntry: "/service-periods" });
    const user = userEvent.setup();
    const next = await screen.findByRole("button", { name: "Показать ещё" });
    expect(queries).toHaveLength(1);
    await user.click(next);
    expect(await screen.findByText("Поддержка линий")).toBeDefined();
    expect(screen.getByText(period.nameRu)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "Состояние периода" }));
    await user.click(await screen.findByRole("option", { name: "Завершён" }));
    expect(await screen.findByRole("button", { name: "Сбросить фильтры" })).toBeDefined();
    expect(queries.at(-1)?.get("state")).toBe("expired");
    expect(queries.at(-1)?.has("cursor")).toBe(false);
  });

  it("lets support post usage without exposing allowance approval", async () => {
    install(SUPPORT_ME);
    renderSaasApp({ initialEntry: `/service-periods` });
    expect(await screen.findByRole("heading", { name: "Периоды услуг" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Услуги" })).toBeDefined();
    await screen.findByText("Сервисное сопровождение");
    screen.getByRole("button", { name: "Открыть" }).click();
    expect(await screen.findByRole("button", { name: "Списать работу" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Добавить согласование" })).toBeNull();
  });

  it("lets accounting approve allowance without posting usage", async () => {
    install(ACCOUNTANT_ME);
    renderSaasApp({ initialEntry: `/service-periods` });
    await screen.findByText("Сервисное сопровождение");
    screen.getByRole("button", { name: "Открыть" }).click();
    expect(await screen.findByRole("button", { name: "Добавить согласование" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Списать работу" })).toBeNull();
  });

  it("keeps a correction tied to its original work and protects the independent usage draft", async () => {
    install(SUPPORT_ME, [
      work,
      { ...work, id: "98888888-8888-4888-8888-888888888888", workReference: "SUP-43" },
    ]);
    renderSaasApp({ initialEntry: "/service-periods" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Открыть" }));
    await user.type(await screen.findByLabelText("Фактические минуты"), "20");
    const [first, second] = screen.getAllByRole("button", { name: "Исправить" });
    if (!first || !second) throw new Error("Missing usage entries");
    await user.click(first);
    await user.type(screen.getByLabelText("Изменение списания"), "-5");
    expect(second).toHaveProperty("disabled", true);
    expect(screen.getByRole("heading", { name: "Корректировка · SUP-42" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Отменить корректировку" }));
    await user.click(second);
    expect(screen.getByLabelText("Изменение списания")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Фактические минуты")).toHaveProperty("value", "20");
    await user.click(screen.getByRole("button", { name: "Закрыть период услуги" }));
    expect(await screen.findByRole("alertdialog")).toBeDefined();
  });

  it("shows internal work notes to platform operators", async () => {
    install(SUPPORT_ME, [work]);
    renderSaasApp({ initialEntry: "/service-periods" });
    await screen.findByText("Сервисное сопровождение");
    screen.getByRole("button", { name: "Открыть" }).click();
    expect(await screen.findByText("Внутренняя заметка: Проверить журнал обмена")).toBeDefined();
  });

  it("localizes the workspace and restores focus after closing the service drawer", async () => {
    await i18n.changeLanguage("en");
    install(SUPPORT_ME);
    renderSaasApp({ initialEntry: "/service-periods" });
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Service periods" })).toBeDefined();
    await screen.findByText("Service support");
    const open = screen.getByRole("button", { name: "Open" });
    await user.click(open);
    expect(await screen.findByRole("dialog", { name: "Service support" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Close service period" }));
    await waitFor(() => expect(document.activeElement).toBe(open));
  });

  it("retries the exact usage request after a lost response and locks edits", async () => {
    const bodies: unknown[] = [];
    let postCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, SUPPORT_ME);
        if (url.includes("/api/platform/tenants?"))
          return jsonResponse(200, { items: [], total: 0, page: 1, limit: 100 });
        if (url.includes("/api/platform/service-periods?"))
          return jsonResponse(200, { items: [period], nextCursor: null });
        if (url.endsWith(`/api/platform/service-periods/${period.id}`))
          return jsonResponse(200, {
            ...period,
            invoiceId: "55555555-5555-4555-8555-555555555555",
            invoiceLineId: "66666666-6666-4666-8666-666666666666",
            paymentId: "77777777-7777-4777-8777-777777777777",
            entries: [],
            approvals: [],
          });
        if (url.endsWith(`/api/platform/service-periods/${period.id}/usage`)) {
          bodies.push(JSON.parse(String(init.body)));
          postCount += 1;
          if (postCount === 1) throw new TypeError("response lost");
          return jsonResponse(200, { revision: 3, balance: period.balance });
        }
        return jsonResponse(404, { code: "not_found" });
      }),
    );
    renderSaasApp({ initialEntry: "/service-periods" });
    const user = userEvent.setup();
    await screen.findByText("Сервисное сопровождение");
    await user.click(screen.getByRole("button", { name: "Открыть" }));
    await user.type(await screen.findByLabelText("Фактические минуты"), "45");
    await user.type(screen.getByLabelText("Ссылка на работу"), "SUP-42");
    await user.type(screen.getByLabelText("Описание работы"), "Настройка");
    await user.click(screen.getByRole("button", { name: "Списать работу" }));
    expect(await screen.findByText(/Результат не подтверждён/)).toBeDefined();
    expect(screen.getByLabelText("Фактические минуты")).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Повторить исходный запрос" }));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });
});
