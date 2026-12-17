import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { authState, jsonResponse, readySession, renderSaasApp, SUPPORT_ME } from "./render.js";
import { IS_PLATFORM_ONLY } from "../src/server-profile.js";
import { installOperationsApi } from "./operationsFixtures.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SaaS-admin operational shell", () => {
  const requestId = "31111111-1111-4111-8111-111111111111";

  it("opens on the operational overview with a grouped left rail and real identity", async () => {
    installOperationsApi();
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByRole("heading", { level: 1, name: "Обзор" })).toBeDefined();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.querySelector(".app-header")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Разделы платформы" })).toBeDefined();
    expect(screen.getByRole("main")).toBeDefined();
    expect(screen.getByText("Работа")).toBeDefined();
    expect(screen.getByText("Продажи")).toBeDefined();
    expect(screen.getByText("Управление")).toBeDefined();
    expect(screen.getByText("Operator")).toBeDefined();
    expect(screen.getByText("Администратор платформы")).toBeDefined();
    expect(screen.getByRole("link", { name: "Обзор" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText(/Платформа\s*\/\s*Обзор/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Обзор" }).getAttribute("href")).toBe("/");
    expect(screen.getByRole("link", { name: "Счета" }).getAttribute("href")).toBe("/invoices");
    expect(screen.getByRole("link", { name: "Акты" }).getAttribute("href")).toBe("/billing-acts");
    expect(screen.getByRole("link", { name: "Мониторинг" }).getAttribute("href")).toBe(
      "/monitoring",
    );
    if (IS_PLATFORM_ONLY) {
      expect(screen.queryByRole("link", { name: "Национальный каталог" })).toBeNull();
      expect(screen.getByRole("link", { name: "Чаты поддержки" }).getAttribute("href")).toBe(
        "/support",
      );
    } else {
      expect(screen.getByRole("link", { name: "Национальный каталог" }).getAttribute("href")).toBe(
        "/national-catalog",
      );
      expect(screen.queryByRole("link", { name: "Чаты поддержки" })).toBeNull();
    }
    expect(screen.getByRole("link", { name: "Наша организация" }).getAttribute("href")).toBe(
      "/settings/organization",
    );
    expect(
      screen.getByRole("img", { name: "Логотип Маркиро" }).querySelector("img"),
    ).not.toBeNull();
    expect(screen.queryByText("SAAS CONSOLE · 01")).toBeNull();
  });

  it("groups all visible sections in display order for the selected server profile", async () => {
    installOperationsApi();
    renderSaasApp({ initialEntry: "/" });
    await screen.findByRole("heading", { level: 1, name: "Обзор" });

    const rail = screen.getByRole("navigation", { name: "Разделы платформы" });
    const groups = Array.from(rail.querySelectorAll("li")).filter((node) =>
      node.querySelector("a[href]"),
    );
    const labels = groups.map((node) => node.querySelector("a")?.textContent ?? "");
    expect(rail.querySelector(".app-rail__index")).toBeNull();
    expect(rail.querySelectorAll("section")).toHaveLength(3);
    const names = [
      "Обзор",
      "Тенанты",
      "Заявки",
      "Заявки с сайта",
      ...(IS_PLATFORM_ONLY ? ["Чаты поддержки"] : []),
      "Договоры",
      "Предложения",
      "Счета",
      "Акты",
      "Платежи",
      "Каталог",
      "Услуги",
      "Мониторинг",
      ...(IS_PLATFORM_ONLY ? [] : ["Национальный каталог"]),
      "Выпуски автонома",
      "Отчёты",
      "Аудит",
      "Команда",
      "Наша организация",
    ];
    expect(labels).toEqual(names);
  });

  it("shows only capability-backed rail entries", async () => {
    installOperationsApi({ me: SUPPORT_ME });
    renderSaasApp({ initialEntry: "/" });

    expect(await screen.findByRole("heading", { name: "Обзор" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Мониторинг" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Каталог" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Чаты поддержки" })).toBeNull();
    expect(screen.queryAllByRole("link", { name: "Национальный каталог" })).toHaveLength(
      IS_PLATFORM_ONLY ? 0 : 1,
    );
    expect(screen.queryByRole("link", { name: "Предложения" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Счета" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Акты" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Платежи" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Наша организация" })).toBeNull();
  });

  it("moves focus into the mobile rail and restores it on Escape", async () => {
    const user = userEvent.setup();
    installOperationsApi();
    renderSaasApp({ initialEntry: "/" });

    const menu = await screen.findByRole("button", { name: /Меню/ });
    await user.click(menu);

    expect(document.querySelector(".app-workspace")?.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Обзор" }));
    screen.getByRole("link", { name: "Наша организация" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Закрыть меню" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Обзор" }));

    await user.click(screen.getByRole("link", { name: "Тенанты" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Тенанты" })).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(document.querySelector(".app-workspace")?.hasAttribute("inert")).toBe(false);

    await user.click(menu);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it("leaves the workspace operable if the viewport becomes desktop with the menu open", async () => {
    const media = new EventTarget();
    vi.stubGlobal("matchMedia", () => media);
    installOperationsApi();
    renderSaasApp({ initialEntry: "/" });
    const menu = await screen.findByRole("button", { name: "Меню" });
    await userEvent.click(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    media.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
    await waitFor(() => expect(menu.getAttribute("aria-expanded")).toBe("false"));
    expect(screen.getByRole("main").closest("[inert]")).toBeNull();
  });

  it("distinguishes loading, network, and unauthenticated states", async () => {
    const loading = renderSaasApp({ state: authState({ sessionPending: true }) });
    expect(screen.getByRole("status").textContent).toContain("Проверяем платформенный сеанс");
    loading.unmount();

    const network = renderSaasApp({ state: authState({ sessionError: new Error("offline") }) });
    expect(screen.getByRole("alert").textContent).toContain("Не удалось проверить сеанс");
    network.unmount();

    renderSaasApp({ state: authState() });
    expect(await screen.findByRole("heading", { name: "Вход в платформу" })).toBeDefined();
  });

  it.each([
    [401, "Вход в платформу"],
    [403, "Доступ ограничен"],
  ])(
    "uses authorization semantics only for a valid %s platform envelope",
    async (status, title) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(status, {
            code: status === 401 ? "platform_unauthorized" : "platform_forbidden",
          }),
        ),
      );
      renderSaasApp({ state: authState({ session: readySession(true) }) });
      expect(await screen.findByRole("heading", { name: title })).toBeDefined();
      expect(screen.queryByText("Формат ответа платформы изменился")).toBeNull();
    },
  );

  it.each([401, 403])(
    "keeps a malformed %s platform envelope on the safe contract retry path",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(
            status,
            {
              message: "raw-server-diagnostic-must-not-render",
              zod: "must-not-render",
            },
            { "x-request-id": requestId },
          ),
        ),
      );
      renderSaasApp({ state: authState({ session: readySession(true) }) });
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Формат ответа платформы изменился");
      expect(alert.textContent).toContain(requestId);
      expect(alert.textContent).not.toMatch(/raw-server-diagnostic|zod|must-not-render/i);
      expect(screen.getByRole("button", { name: "Повторить" })).toBeDefined();
      expect(screen.queryByRole("heading", { name: "Доступ ограничен" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Вход в платформу" })).toBeNull();
    },
  );
});
