import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import i18n from "../src/i18n/index.js";

import { ACCOUNTANT_ME, jsonResponse, renderSaasApp } from "./render.js";
import {
  DEGRADED_PLATFORM,
  installOperationsApi,
  OPERATIONS_OVERVIEW,
} from "./operationsFixtures.js";

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("ru");
});

describe("operational overview", () => {
  it("renders server-defined metrics and exact decision destinations", async () => {
    installOperationsApi();
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByRole("heading", { name: "Обзор" })).toBeDefined();
    const metrics = await screen.findByRole("group", { name: "Ключевые показатели" });
    expect(metrics.textContent).toContain("12");
    expect(metrics.textContent).toContain("3");
    expect(metrics.textContent).toContain("2");
    expect(screen.getByRole("link", { name: /MK-42/ }).getAttribute("href")).toBe(
      "/invoices/11111111-1111-4111-8111-111111111111",
    );
    expect(
      screen
        .getByRole("link", { name: /Первый завод.*Подписка.*Открыть подписку/ })
        .getAttribute("href"),
    ).toBe("/tenants/21111111-1111-4111-8111-111111111111#tenant-subscription");
    expect(
      screen.getByRole("link", { name: /Первый завод.*реквизиты.*Проверить/ }).getAttribute("href"),
    ).toBe("/tenants/21111111-1111-4111-8111-111111111111?tab=legal");
    expect(
      screen
        .getByRole("link", { name: /Наша организация.*основной счёт.*Проверить/ })
        .getAttribute("href"),
    ).toBe("/settings/organization");
    expect(screen.getByText("tenant.created")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Требуют решения" })).toBeDefined();
    expect(screen.getByText(/Счёт MK-42 просрочен/)).toBeDefined();
    expect(screen.getByText("18.08.2026").getAttribute("datetime")).toBe(
      "2026-08-18T00:00:00.000Z",
    );
    expect(screen.getByText("26.08.2026").getAttribute("datetime")).toBe(
      "2026-08-26T00:00:00.000Z",
    );
    expect(screen.getByText(/12:30 МСК/).closest("time")?.dateTime).toBe(
      OPERATIONS_OVERVIEW.generatedAt,
    );
  });

  it("refreshes only permitted data and keeps the last snapshot clearly marked on a failed refresh", async () => {
    const api = installOperationsApi({ me: ACCOUNTANT_ME });
    renderSaasApp({ initialEntry: "/" });
    await screen.findByText("tenant.created");
    const mock = vi.mocked(fetch);
    const original = mock.getMockImplementation();
    mock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/operations/overview"))
        return new Response(null, { status: 503 });
      if (!original) throw new Error("Missing mock");
      return original(input, init);
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Обновить обзор" }));
    expect(await screen.findByText(/Показаны данные последней успешной загрузки/)).toBeDefined();
    expect(screen.getByText("tenant.created")).toBeDefined();
    expect(api.requests.some((url) => url.endsWith("/operations/monitoring"))).toBe(false);
    if (!original) throw new Error("Missing mock");
    mock.mockImplementation(original);
    await user.click(screen.getByRole("button", { name: "Обновить обзор" }));
    await waitFor(() =>
      expect(screen.queryByText(/Показаны данные последней успешной загрузки/)).toBeNull(),
    );
    expect(api.requests.filter((url) => url.endsWith("/operations/overview"))).toHaveLength(2);
  });

  it("removes the previous snapshot on access loss during refresh", async () => {
    installOperationsApi({ me: ACCOUNTANT_ME });
    renderSaasApp({ initialEntry: "/" });
    await screen.findByText("tenant.created");
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(403, { code: "platform_forbidden" }));
    await userEvent.click(screen.getByRole("button", { name: "Обновить обзор" }));
    expect(await screen.findByText("Недостаточно прав")).toBeDefined();
    expect(screen.queryByText("tenant.created")).toBeNull();
    expect(screen.queryByText("Активные тенанты")).toBeNull();
    expect(screen.queryByText(/Обновлено/)).toBeNull();
  });

  it("limits the initial queue and reveals the remaining decisions in server order", async () => {
    const decision = OPERATIONS_OVERVIEW.decisionQueue[0];
    if (!decision) throw new Error("Missing decision");
    const decisionQueue = Array.from({ length: 8 }, (_, i) => ({
      ...decision,
      id: String(i),
      tenantName: "Завод " + i,
    }));
    installOperationsApi({ overview: { ...OPERATIONS_OVERVIEW, decisionQueue } });
    renderSaasApp({ initialEntry: "/" });
    const next = await screen.findByRole("button", { name: /Показать ещё/ });
    expect(screen.queryByText("Завод 7")).toBeNull();
    await userEvent.click(next);
    expect(screen.getByText("Завод 7")).toBeDefined();
    expect(document.activeElement).toBe(screen.getByText("Завод 6").closest("a"));
    expect(screen.queryByRole("button", { name: /Показать ещё/ })).toBeNull();
  });

  it.each([
    ["failure", "Ошибка"],
    ["rejected", "Отклонено"],
    ["duplicate", "Повтор"],
  ])("renders persisted %s activity without losing the overview", async (outcome, label) => {
    installOperationsApi({
      overview: {
        ...OPERATIONS_OVERVIEW,
        recentActivity: OPERATIONS_OVERVIEW.recentActivity.map((event) => ({ ...event, outcome })),
      },
    });
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByText("tenant.created")).toBeDefined();
    expect(screen.getByText(label)).toBeDefined();
  });

  it("keeps health visible when the overview contract is invalid", async () => {
    installOperationsApi({ overview: { activeTenants: "not-a-number" } });
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByText("Формат ответа платформы изменился")).toBeDefined();
    expect(screen.getByText("Все системы работают штатно")).toBeDefined();
  });

  it("shows degraded components without turning configuration into an outage", async () => {
    installOperationsApi({ monitoring: DEGRADED_PLATFORM });
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByText("Есть отклонения")).toBeDefined();
    expect(screen.getByText("SMTP").parentElement?.textContent).toContain("Задержка ответа");
    expect(screen.getByText("DaData").parentElement?.textContent).toContain("Подключена");
  });

  it("renders an empty decision queue as a confirmed state", async () => {
    installOperationsApi({ overview: { ...OPERATIONS_OVERVIEW, decisionQueue: [] } });
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByText("Решений, требующих внимания, нет")).toBeDefined();
  });

  it("can retry an unavailable overview independently", async () => {
    const user = userEvent.setup();
    let overviewCalls = 0;
    installOperationsApi();
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/api/platform/operations/overview")) {
        overviewCalls += 1;
        if (overviewCalls === 1) return new Response(null, { status: 503 });
      }
      if (!original) throw new Error("Missing fixture implementation");
      return original(input, init);
    });
    renderSaasApp({ initialEntry: "/" });

    await user.click(await screen.findByRole("button", { name: "Повторить" }));
    expect(await screen.findByText("tenant.created")).toBeDefined();
    expect(overviewCalls).toBe(2);
  });

  it("does not request diagnostics for a role without the capability", async () => {
    const api = installOperationsApi({ me: ACCOUNTANT_ME });
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByText("tenant.created")).toBeDefined();
    expect(api.requests.some((url) => url.endsWith("/operations/monitoring"))).toBe(false);
    expect(screen.queryByRole("heading", { name: "Состояние платформы" })).toBeNull();
  });

  it("formats activity timestamps with the active interface language", async () => {
    await i18n.changeLanguage("en");
    const format = vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("localized-time");
    installOperationsApi();
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByText("localized-time")).toBeDefined();
    expect(format).toHaveBeenCalledWith("en-GB", { timeZone: "Europe/Moscow" });
    expect(screen.getByText("18/08/2026")).toBeDefined();
    expect(await screen.findByText(/12:30:00 MSK/)).toBeDefined();
  });

  it("renders a supplied overview without billing metrics or decisions", async () => {
    installOperationsApi({
      overview: {
        ...OPERATIONS_OVERVIEW,
        overdueInvoices: null,
        decisionQueue: OPERATIONS_OVERVIEW.decisionQueue.filter(
          (item) => item.kind === "subscription_ending",
        ),
      },
    });
    renderSaasApp({ initialEntry: "/" });

    const metrics = await screen.findByRole("group", { name: "Ключевые показатели" });
    expect(metrics.textContent).not.toContain("Просроченные счета");
    expect(screen.queryByRole("link", { name: /MK-42/ })).toBeNull();
    expect(screen.queryByText(/Юридические данные/)).toBeNull();
  });
});

describe("platform monitoring", () => {
  it("shows each check's own time, puts failures first and separates integration settings", async () => {
    const checkedAt = "2026-08-22T09:29:53.000Z";
    installOperationsApi({
      monitoring: {
        ...DEGRADED_PLATFORM,
        checks: {
          ...DEGRADED_PLATFORM.checks,
          smtp: { ...DEGRADED_PLATFORM.checks.smtp, checkedAt },
        },
        integrations: { dadata: { status: "unconfigured" } },
      },
    });
    renderSaasApp({ initialEntry: "/monitoring" });
    const table = await screen.findByRole("table", { name: "Проверки сервисов" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(5);
    const smtp = within(table).getByRole("row", { name: /SMTP/ });
    expect(rows[1]).toBe(smtp);
    expect(within(smtp).getByText("Задержка ответа")).toBeDefined();
    expect(
      within(smtp)
        .getByText(/12:29:53/)
        .closest("time")?.dateTime,
    ).toBe(checkedAt);
    expect(within(table).queryByText("DaData")).toBeNull();
    const integrations = screen.getByRole("region", { name: "Интеграции" });
    expect(within(integrations).getByText("Не настроена")).toBeDefined();
  });
  it("marks the last checks stale on network failure, but hides them on access denial", async () => {
    const user = userEvent.setup();
    installOperationsApi();
    renderSaasApp({ initialEntry: "/monitoring" });
    await screen.findByText("База данных");
    const check = screen.getByRole("button", { name: "Проверить снова" });
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(503, {}));
    await user.click(check);
    await screen.findByText(/Не удалось обновить результаты проверок/);
    expect(screen.getByText("База данных")).toBeDefined();
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(403, { code: "platform_forbidden" }));
    await user.click(check);
    await screen.findByText("Недостаточно прав");
    expect(screen.queryByText("База данных")).toBeNull();
  });
  it("does not fetch monitoring on direct entry without diagnostics.read", async () => {
    const api = installOperationsApi({ me: ACCOUNTANT_ME });
    renderSaasApp({ initialEntry: "/monitoring" });
    await screen.findByText("Недостаточно прав");
    expect(api.requests.some((url) => url.endsWith("/operations/monitoring"))).toBe(false);
    expect(screen.queryByRole("button", { name: "Проверить снова" })).toBeNull();
  });
});
