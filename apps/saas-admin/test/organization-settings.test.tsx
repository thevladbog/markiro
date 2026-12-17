import { act, cleanup, fireEvent, screen, within, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import userEvent from "@testing-library/user-event";
import {
  SUPPORT_ME,
  ACCOUNTANT_ME,
  jsonResponse,
  PLATFORM_ADMIN_ME,
  renderSaasApp,
} from "./render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("organization settings", () => {
  it("does not request financial data or suggestions for support", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return jsonResponse(200, SUPPORT_ME);
    });
    renderSaasApp({ initialEntry: "/settings/organization" });
    await screen.findByText("Финансовые данные недоступны для вашей роли.");
    expect(calls.filter((path) => /billing|suggestions/.test(path))).toEqual([]);
  });
  it("shows masked accounts, guards drafts and lets accounting confirm an unchanged unconfirmed revision", async () => {
    const writes: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/me")) return jsonResponse(200, ACCOUNTANT_ME);
      if (url.endsWith("/operator-profile")) {
        if (init.method === "PUT") writes.push(JSON.parse(String(init.body)));
        return jsonResponse(200, {
          ...confirmedIndividualProfile,
          isConfirmed: writes.length > 0,
          confirmedAt: writes.length ? confirmedIndividualProfile.confirmedAt : null,
        });
      }
      if (url.endsWith("/operator/accounts")) return jsonResponse(200, [defaultAccount]);
      return jsonResponse(200, { status: "unconfigured" });
    });
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: "/settings/organization" });
    await screen.findByText("•••• 0001");
    expect(screen.queryByText(defaultAccount.settlementAccount)).toBeNull();
    expect(screen.getByRole("button", { name: "Архивировать" }).hasAttribute("disabled")).toBe(
      true,
    );
    await user.click(screen.getByRole("button", { name: "Добавить счёт" }));
    const name = within(screen.getByRole("dialog")).getByLabelText("Название счёта");
    await user.type(name, "Новый");
    await act(async () => {
      fireEvent.keyDown(name, { key: "Escape", code: "Escape" });
    });
    const confirm = within(await screen.findByRole("alertdialog"));
    expect(document.activeElement).toBe(
      confirm.getByRole("button", { name: "Продолжить редактирование" }),
    );
    await user.click(confirm.getByRole("button", { name: "Отменить изменения" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Изменить реквизиты" }));
    const form = within(screen.getByRole("dialog"));
    expect(form.queryByText(/подтверждено /i)).toBeNull();
    await user.click(form.getByLabelText("Реквизиты проверены по документам"));
    await user.click(form.getByRole("button", { name: "Сохранить и подтвердить" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      fullName: confirmedIndividualProfile.fullName,
      taxPolicy: null,
    });
    expect(await screen.findByText("Реквизиты готовы")).toBeDefined();
  });
  it("confirms the new default, retries a rejected archive and sends the selected replacement", async () => {
    const reserve = {
      ...defaultAccount,
      id: "31111111-1111-4111-8111-111111111111",
      settlementAccount: "40702810900000000002",
      isDefault: false,
      label: "Второй",
    };
    const third = {
      ...reserve,
      id: "41111111-1111-4111-8111-111111111111",
      settlementAccount: "40702810900000000003",
      label: "Третий",
    };
    const writes: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
      if (url.endsWith("/operator-profile")) return jsonResponse(200, confirmedIndividualProfile);
      if (url.endsWith("/operator/accounts"))
        return jsonResponse(200, [defaultAccount, reserve, third]);
      if (url.endsWith("/archive")) {
        writes.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        if (writes.length === 1) return jsonResponse(409, { code: "conflict" });
        return jsonResponse(200, {
          ...defaultAccount,
          status: "archived",
          isDefault: false,
          archivedByPlatformUserId: "user-1",
          archivedAt: defaultAccount.createdAt,
        });
      }
      if (url.endsWith("/default")) {
        writes.push({ url, method: init.method });
        return jsonResponse(200, { ...reserve, isDefault: true });
      }
      return jsonResponse(200, { status: "unconfigured" });
    });
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: "/settings/organization" });
    const base = "/api/platform/billing/operator/accounts/";
    const main = within(await screen.findByRole("article", { name: "Основной" }));
    await user.click(main.getByRole("button", { name: "Архивировать" }));
    const modal = within(screen.getByRole("alertdialog"));
    await user.click(modal.getByRole("combobox", { name: "Новый основной счёт" }));
    await user.click(screen.getByRole("option", { name: /Третий/ }));
    expect(writes).toEqual([]);
    const commit = modal.getByRole("button", { name: "Подтвердить архивирование" });
    await user.click(commit);
    await modal.findByText(/Не удалось изменить счёт/);
    await user.click(commit);
    await screen.findByText("Счёт перенесён в архив.");
    const archive = {
      method: "POST",
      url: base + defaultAccount.id + "/archive",
      body: { replacementAccountId: third.id },
    };
    expect(writes).toEqual([archive, archive]);
    await user.click(
      within(screen.getByRole("article", { name: "Второй" })).getByRole("button", {
        name: "Сделать основным",
      }),
    );
    expect(writes).toHaveLength(2);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Сделать основным" }),
    );
    await screen.findByText("Основной счёт изменён.");
    expect(writes[2]).toEqual({ method: "PATCH", url: base + reserve.id + "/default" });
  });
  it("does not treat an unconfirmed seller profile as document-ready even with a default account", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith("/api/platform/billing/operator-profile")) {
          return jsonResponse(200, { ...confirmedIndividualProfile, isConfirmed: false });
        }
        if (url.endsWith("/api/platform/billing/operator/accounts")) {
          return jsonResponse(200, [defaultAccount]);
        }
        if (url.endsWith("/api/platform/suggestions/status")) {
          return jsonResponse(200, { status: "unconfigured" });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: "/settings/organization" });

    expect(await screen.findByText("Нужно заполнить данные")).toBeDefined();
    expect(screen.getByText("Основной расчётный счёт")).toBeDefined();
  });

  it("requires a default seller account for operator document readiness", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith("/api/platform/billing/operator-profile")) {
          return jsonResponse(200, confirmedIndividualProfile);
        }
        if (url.endsWith("/api/platform/billing/operator/accounts")) return jsonResponse(200, []);
        if (url.endsWith("/api/platform/suggestions/status")) {
          return jsonResponse(200, { status: "unconfigured" });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: "/settings/organization" });

    expect(await screen.findByText("Нужно заполнить данные")).toBeDefined();
    expect(screen.getByText("Основной расчётный счёт")).toBeDefined();
  });

  it("loads our legal profile, multiple accounts, and DaData health independently", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith("/api/platform/billing/operator-profile")) return jsonResponse(200, null);
        if (url.endsWith("/api/platform/billing/operator/accounts")) return jsonResponse(200, []);
        if (url.endsWith("/api/platform/suggestions/status")) {
          return jsonResponse(200, { status: "unconfigured" });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: "/settings/organization" });

    expect(await screen.findByRole("heading", { name: "Наша организация" })).toBeDefined();
    expect(
      screen.getByText("Юридические данные продавца и расчётные счета для документов"),
    ).toBeDefined();
    expect(await screen.findByText("Реквизиты продавца")).toBeDefined();
    expect(await screen.findByText("Расчётные счета")).toBeDefined();
    expect(await screen.findByText("DaData не настроена — ручной ввод доступен")).toBeDefined();
    expect(screen.getByText("Платформа / Наша организация")).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Наша организация" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("keeps legal and bank settings usable when optional DaData health is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith("/api/platform/billing/operator-profile")) return jsonResponse(200, null);
        if (url.endsWith("/api/platform/billing/operator/accounts")) return jsonResponse(200, []);
        if (url.endsWith("/api/platform/suggestions/status")) {
          return jsonResponse(503, { code: "dadata_unavailable" });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: "/settings/organization" });

    expect(await screen.findByText("Реквизиты продавца")).toBeDefined();
    expect(await screen.findByText("Расчётные счета")).toBeDefined();
    expect(
      await screen.findByText("DaData временно недоступна — ручной ввод доступен"),
    ).toBeDefined();
  });
});

const confirmedIndividualProfile = {
  taxPolicy: null,
  id: "11111111-1111-4111-8111-111111111111",
  kind: "individual",
  fullName: "Иванов Иван Иванович",
  displayName: "Иванов И. И.",
  inn: null,
  kpp: null,
  ogrn: null,
  ogrnip: null,
  legalAddressRaw: "Москва, Тверская, 1",
  legalAddress: null,
  actualSameAsLegal: true,
  actualAddressRaw: null,
  actualAddress: null,
  postalSameAsLegal: true,
  postalAddressRaw: null,
  postalAddress: null,
  contact: { name: null, email: null, phone: null },
  revision: 1,
  isCurrent: true,
  isConfirmed: true,
  confirmedByPlatformUserId: "user-1",
  confirmedAt: "2026-08-23T08:00:00.000Z",
  createdByPlatformUserId: "user-1",
  createdAt: "2026-08-23T08:00:00.000Z",
};

const defaultAccount = {
  id: "21111111-1111-4111-8111-111111111111",
  label: "Основной",
  settlementAccount: "40702810900000000001",
  bic: "044525225",
  bankName: "ПАО Сбербанк",
  correspondentAccount: "30101810400000000225",
  currency: "RUB",
  status: "active",
  isDefault: true,
  migrationSourceProfileId: null,
  createdByPlatformUserId: "user-1",
  archivedByPlatformUserId: null,
  archivedAt: null,
  createdAt: "2026-08-23T08:00:00.000Z",
  updatedAt: "2026-08-23T08:00:00.000Z",
};
