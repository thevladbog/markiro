import { cleanup, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  jsonResponse,
  PLATFORM_ADMIN_ME,
  renderSaasApp,
  TENANT_ID,
  TENANT_LIST_ITEM,
  SUPPORT_ME,
} from "./render.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("platform audit page", () => {
  it.each([
    ["success", "Успешно"],
    ["failed", "Ошибка"],
    ["denied", "Отказано"],
    ["failure", "Ошибка"],
    ["rejected", "Отклонено"],
    ["duplicate", "Повтор"],
  ])("presents %s audit events as a named operational register", async (outcome, label) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.includes("/api/platform/tenants?"))
          return jsonResponse(200, { items: [TENANT_LIST_ITEM], page: 1, limit: 100, total: 1 });
        if (url.includes("/api/platform/audit?")) {
          return jsonResponse(200, {
            items: [
              {
                id: "81111111-1111-4111-8111-111111111111",
                actorPlatformUserId: "platform-admin",
                actorRole: "platform_admin",
                action: "tenant.created",
                outcome,
                tenantId: TENANT_ID,
                targetType: "tenant",
                targetId: TENANT_ID,
                reason: null,
                before: null,
                after: { name: "Первый завод" },
                requestId: null,
                createdAt: "2026-08-21T10:00:00.000Z",
              },
            ],
            nextOffset: null,
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: "/audit" });

    expect(await screen.findByRole("heading", { name: "Аудит платформы" })).toBeDefined();
    expect(screen.getByText("Неизменяемая история действий и результатов.")).toBeDefined();
    expect(await screen.findByText("Неизменяемый журнал событий")).toBeDefined();
    expect(await screen.findByRole("region", { name: "Журнал аудита" })).toBeDefined();
    expect(screen.getByRole("region", { name: "Аудит платформы" }).tabIndex).toBe(0);
    expect(screen.getByText("tenant.created")).toBeDefined();
    expect(
      within(screen.getByRole("table", { name: "Журнал аудита" })).getByText(label),
    ).toBeDefined();
  });
});

function auditFixture() {
  const queries: URLSearchParams[] = [];
  const event = {
    id: "82111111-1111-4111-8111-111111111111",
    actorPlatformUserId: "worker-4",
    actorRole: "support",
    action: "platform.tenant.updated",
    outcome: "failure",
    tenantId: TENANT_ID,
    targetType: "tenant",
    targetId: TENANT_ID,
    reason: "Ошибка проверки",
    before: { state: "before-value" },
    after: { state: "after-value" },
    requestId: "req-112",
    createdAt: "2026-08-21T22:04:05.000Z",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://test.invalid");
      if (url.pathname === "/api/platform/me") return jsonResponse(200, SUPPORT_ME);
      if (url.pathname === "/api/platform/tenants")
        return jsonResponse(200, { items: [TENANT_LIST_ITEM], page: 1, limit: 100, total: 1 });
      if (url.pathname === "/api/platform/audit") {
        queries.push(url.searchParams);
        const first = url.searchParams.get("offset") === "0";
        return jsonResponse(200, {
          items: first ? [event] : [],
          nextOffset: first ? Number(url.searchParams.get("limit")) : null,
        });
      }
      throw new Error("Unexpected request");
    }),
  );
  renderSaasApp({ initialEntry: "/audit" });
  return queries;
}
describe("audit investigation", () => {
  it("shows a read-only event with actor, target, request and the returned evidence in Moscow time", async () => {
    const user = userEvent.setup();
    const queries = auditFixture();
    const entry = await screen.findByRole("button", { name: "platform.tenant.updated" });
    expect(screen.getByText("01:04:05").closest("time")?.dateTime).toBe("2026-08-21T22:04:05.000Z");
    entry.focus();
    await user.keyboard("{Enter}");
    const dialog = within(await screen.findByRole("dialog", { name: "Событие аудита" }));
    for (const text of ["worker-4", "req-112", "Ошибка проверки", "failure"])
      expect(dialog.getByText(text)).toBeDefined();
    expect(dialog.getByText(/before-value/)).toBeDefined();
    expect(dialog.getByText(/after-value/)).toBeDefined();
    await user.click(dialog.getByRole("button", { name: "Скопировать ID события" }));
    expect(await navigator.clipboard.readText()).toBe("82111111-1111-4111-8111-111111111111");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(entry));
    expect(queries).toHaveLength(1);
  });
  it("applies exact server filters and retains them on the next page, including empty results", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-22T12:00:00Z"));
    const user = userEvent.setup();
    const queries = auditFixture();
    await screen.findByText("platform.tenant.updated");
    const filters = within(screen.getByRole("form", { name: "Фильтры аудита" }));
    await user.type(filters.getByLabelText("Код операции"), "platform.tenant.updated");
    await user.type(filters.getByLabelText("ID автора"), "worker-4");
    await user.click(filters.getByRole("combobox", { name: "Результат" }));
    await user.click(await screen.findByRole("option", { name: "Ошибка (failure)" }));
    await user.click(filters.getByRole("combobox", { name: "Тенант" }));
    await user.click(await screen.findByRole("option", { name: /Первый завод/ }));
    for (const name of ["Дата с", "Дата по"]) {
      await user.click(filters.getByRole("button", { name }));
      await user.click(await screen.findByRole("button", { name: /22 августа 2026/ }));
    }
    expect(queries).toHaveLength(1);
    await user.click(filters.getByRole("button", { name: "Применить" }));
    const params = {
      action: "platform.tenant.updated",
      actorId: "worker-4",
      tenantId: TENANT_ID,
      outcome: "failure",
      from: "2026-08-21T21:00:00.000Z",
      to: "2026-08-22T20:59:59.999Z",
      offset: "0",
    };
    await waitFor(() => expect(Object.fromEntries(queries.at(-1) ?? [])).toMatchObject(params));
    await user.click(await screen.findByRole("button", { name: "Далее" }));
    await screen.findByText("На этой странице нет записей");
    expect(Object.fromEntries(queries.at(-1) ?? [])).toMatchObject({
      ...params,
      offset: queries[0]?.get("limit"),
    });
    await user.click(screen.getByRole("button", { name: "Назад" }));
    await screen.findByText("platform.tenant.updated");
    await user.click(filters.getByRole("button", { name: "Сбросить" }));
    await waitFor(() => expect(queries.at(-1)?.has("action")).toBe(false));
    expect(queries.at(-1)?.get("offset")).toBe("0");
  });
  it("rejects malformed action filters before issuing the request", async () => {
    const user = userEvent.setup();
    const queries = auditFixture();
    await screen.findByText("platform.tenant.updated");
    await user.type(screen.getByLabelText("Код операции"), "bad action");
    await user.click(screen.getByRole("button", { name: "Применить" }));
    await screen.findByText(/Проверьте код операции/);
    expect(queries).toHaveLength(1);
  });
});
