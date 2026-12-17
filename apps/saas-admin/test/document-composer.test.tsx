import { readFileSync } from "node:fs";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "@markiro/ui";
import {
  platformCatalogV3Contracts,
  type CatalogVersionV3 as CatalogVersion,
  type OperatorBankAccount,
} from "@markiro/platform-contracts";

import i18n from "../src/i18n/index.js";
import { NavigationGuardProvider } from "../src/layout/NavigationGuard.js";
import { DocumentComposer } from "../src/pages/documents/DocumentComposer.js";
import { DocumentSummary } from "../src/pages/documents/DocumentSummary.js";
import { createLineFromCatalog } from "../src/pages/documents/documentDraft.js";
import type { TenantListItem } from "../src/pages/tenants/api.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tenant = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Завод Север",
  slug: "sever-factory",
  createdAt: "2026-08-01T00:00:00.000Z",
  cabinetAccess: "enabled",
  subscriptionStatus: "unmanaged",
} satisfies TenantListItem;

const plan = {
  id: "21111111-1111-4111-8111-111111111111",
  catalogItemId: "31111111-1111-4111-8111-111111111111",
  catalogItemCode: "plan-basic",
  offlineAvailable: false,
  documentNameRu: null,
  documentNameEn: null,
  subject: null,
  sellerPolicyRevision: null,
  lifecyclePolicyId: null,
  kind: "plan",
  version: 3,
  status: "published",
  nameRu: "Базовый тариф",
  nameEn: "Basic plan",
  descriptionRu: null,
  descriptionEn: null,
  unit: "месяц",
  billingMode: "recurring",
  billingPeriod: "month",
  unitPrice: "120.00",
  vatRateBps: 2000,
  vatIncluded: true,
  publishedAt: "2026-08-01T00:00:00.000Z",
  publishedByPlatformUserId: "41111111-1111-4111-8111-111111111111",
  plan: {
    maxLines: null,
    maxStations: null,
    maxKiosks: null,
    maxCabinetUsers: null,
    labelEditorEnabled: false,
    publicApiEnabled: false,
    palletsEnabled: false,
    chzIntegrationEnabled: null,
    inventoryEnabled: null,
    commerceMlEnabled: null,
    handheldEnabled: null,
    customLogoEnabled: null,
    demoDurationDays: null,
  },
} satisfies CatalogVersion;

const { plan: ignoredPlan, ...catalogBase } = plan;
void ignoredPlan;

const addon = {
  ...catalogBase,
  id: "22222222-1111-4111-8111-111111111111",
  catalogItemId: "32222222-1111-4111-8111-111111111111",
  catalogItemCode: "addon-lines",
  offlineAvailable: false,
  kind: "addon",
  nameRu: "Дополнительные линии",
  nameEn: "Extra lines",
  unit: "линия",
  unitPrice: "100.00",
  vatIncluded: false,
  addon: { effects: [{ key: "lines", quotaIncrement: 10 }] },
} satisfies CatalogVersion;

const service = {
  ...catalogBase,
  id: "23333333-1111-4111-8111-111111111111",
  catalogItemId: "33333333-1111-4111-8111-111111111111",
  catalogItemCode: "service-launch",
  offlineAvailable: false,
  kind: "service",
  nameRu: "Запуск",
  nameEn: "Launch",
  unit: "час",
  billingMode: "one_time",
  billingPeriod: null,
  unitPrice: "0.10",
  vatRateBps: null,
  vatIncluded: false,
  service: {},
} satisfies CatalogVersion;

const sellerAccounts = [
  {
    id: "71111111-1111-4111-8111-111111111111",
    label: "Основной",
    settlementAccount: "40702810900000000001",
    bic: "044525225",
    bankName: "Банк основной",
    correspondentAccount: "30101810400000000001",
    currency: "RUB",
    status: "active",
    isDefault: true,
    migrationSourceProfileId: null,
    createdByPlatformUserId: "41111111-1111-4111-8111-111111111111",
    archivedByPlatformUserId: null,
    archivedAt: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  },
  {
    id: "72222222-1111-4111-8111-111111111111",
    label: "Резервный",
    settlementAccount: "40702810900000000002",
    bic: "044525225",
    bankName: "Банк резервный",
    correspondentAccount: "30101810400000000002",
    currency: "RUB",
    status: "active",
    isDefault: false,
    migrationSourceProfileId: null,
    createdByPlatformUserId: "41111111-1111-4111-8111-111111111111",
    archivedByPlatformUserId: null,
    archivedAt: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
  },
] satisfies OperatorBankAccount[];

function renderComposer(overrides: Partial<React.ComponentProps<typeof DocumentComposer>> = {}) {
  const props = {
    kind: "invoice" as const,
    tenants: [tenant],
    catalog: [plan, addon, service],
    loadingSources: false,
    submitting: false,
    onSubmit: vi.fn(async () => undefined),
    onCancel: vi.fn(),
    ...overrides,
  };
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <NavigationGuardProvider>
            <DocumentComposer {...props} />
          </NavigationGuardProvider>
        ),
      },
    ],
    { initialEntries: ["/"] },
  );
  return {
    ...render(
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>,
    ),
    props,
  };
}

async function selectCombobox(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  search: string,
  option: string,
) {
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.type(screen.getByRole("searchbox"), search);
  await user.click(screen.getByRole("option", { name: new RegExp(`^${option}`) }));
}

describe("DocumentComposer", () => {
  it("gives a locked customer and a named line their own space with visible, short field labels", async () => {
    await i18n.changeLanguage("ru");
    const { container } = renderComposer({
      kind: "offer",
      editing: true,
      lockedTenantName: "Молочная мастерская",
      lockedTenantId: tenant.id,
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [createLineFromCatalog(plan, "existing")],
      },
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Редактирование предложения" }),
    ).toBeDefined();
    expect(screen.getByText("Клиент · Молочная мастерская")).toBeDefined();
    expect(screen.getByText("Причина изменения цены")).toBeDefined();
    expect(
      screen.getByRole("textbox", { name: "Причина изменения цены Базовый тариф" }),
    ).toBeDefined();
    expect(screen.getByText("Комментарий")).toBeDefined();
    expect(screen.getByText("Количество")).toBeDefined();
    expect(screen.getByText("Активация")).toBeDefined();
    expect(container.querySelector('input[type="date"]')).toBeNull();
  });

  it("closes the date picker and blocks date changes when submission starts", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const onDateChange = vi.fn();
    const summary = (submitting: boolean) => (
      <ThemeProvider>
        <DocumentSummary
          kind="offer"
          draft={{
            tenantId: tenant.id,
            applicationMode: "automatic",
            date: "2026-09-12",
            lines: [],
          }}
          totals={{ subtotal: "0.00", vatTotal: "0.00", total: "0.00" }}
          errors={{}}
          submitting={submitting}
          onApplicationModeChange={vi.fn()}
          onDateChange={onDateChange}
          onCancel={vi.fn()}
        />
      </ThemeProvider>
    );
    const view = render(summary(false));
    const trigger = screen.getByRole("button", { name: i18n.t("documents.date.offer") });
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeDefined();
    view.rerender(summary(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger.hasAttribute("disabled")).toBe(true);
    await user.click(trigger);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDateChange).not.toHaveBeenCalled();
  });

  it("localizes structured license units while preserving literal legacy and service units", async () => {
    await i18n.changeLanguage("ru");
    const current = createLineFromCatalog(
      {
        ...plan,
        unit: "year",
        billingPeriod: "year",
        subject: "software_license",
        documentNameRu: "Лицензия",
        sellerPolicyRevision: 2,
      },
      "annual",
    );
    renderComposer({
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [
          current,
          { ...createLineFromCatalog(plan, "legacy"), unit: "legacy-unit" },
          { ...createLineFromCatalog(service, "service"), unit: "service-unit" },
        ],
      },
    });
    expect(screen.getByText("plan-basic · v3 · Год")).toBeDefined();
    expect(screen.getByText("plan-basic · v3 · legacy-unit")).toBeDefined();
    expect(screen.getByText("service-launch · v3 · service-unit")).toBeDefined();
  });

  it("offers a tenant without a cabinet services and offline-flagged items only", async () => {
    await i18n.changeLanguage("ru");
    const offlineTenant = { ...tenant, cabinetAccess: "none" } satisfies TenantListItem;
    const flaggedPlan = {
      ...plan,
      id: "24444444-1111-4111-8111-111111111111",
      catalogItemCode: "plan-standalone",
      nameRu: "Автоном",
      offlineAvailable: true,
    } satisfies CatalogVersion;
    const user = userEvent.setup();
    renderComposer({
      tenants: [offlineTenant],
      catalog: [plan, flaggedPlan, addon, service],
      initialDraft: {
        tenantId: offlineTenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [],
      },
    });
    await user.click(screen.getByRole("combobox", { name: "Добавить позицию" }));
    expect(screen.getByRole("option", { name: /Автоном · plan-standalone/ })).toBeDefined();
    expect(screen.getByRole("option", { name: /service-launch/ })).toBeDefined();
    expect(screen.queryByRole("option", { name: /plan-basic/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /addon-lines/ })).toBeNull();
  });

  it("keeps the whole catalog for a tenant with a cabinet", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    renderComposer({
      initialDraft: { tenantId: tenant.id, applicationMode: "automatic", date: "", lines: [] },
    });
    await user.click(screen.getByRole("combobox", { name: "Добавить позицию" }));
    expect(screen.getByRole("option", { name: /plan-basic/ })).toBeDefined();
    expect(screen.getByRole("option", { name: /addon-lines/ })).toBeDefined();
  });

  it("keeps frozen offer VAT in an invoice preview and disables source line editing", async () => {
    await i18n.changeLanguage("ru");
    renderComposer({
      initialDraft: {
        tenantId: tenant.id,
        sourceOfferId: "51111111-1111-4111-8111-111111111111",
        sourceTotal: "0.03",
        applicationMode: "automatic",
        date: "",
        lines: [{ ...createLineFromCatalog(plan, "frozen"), agreedUnitPrice: "0.03" }],
      },
    });
    expect((await screen.findByText(`Клиент · ${tenant.name}`)).title).toBe(tenant.id);
    expect(screen.getByText("0,02 ₽")).toBeDefined();
    expect(screen.getByText("0,01 ₽")).toBeDefined();
    expect(screen.getByText("0,03 ₽")).toBeDefined();
    expect((screen.getByLabelText("Цена Базовый тариф") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Добавить позицию" })).toBeNull();
  });

  it("preselects the default seller account and submits an explicit replacement", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const { props } = renderComposer({
      sellerAccounts,
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [],
      },
    });

    expect(
      screen.getByText("Реквизиты и выбранный счёт фиксируются при выпуске документа."),
    ).toBeDefined();
    const account = screen.getByRole("combobox", { name: "Расчётный счёт продавца" });
    expect(account.textContent).toBe("•••• 0001 · Основной");
    await selectCombobox(
      user,
      "Расчётный счёт продавца",
      "Банк резервный",
      "•••• 0002 · Резервный\\s*Банк резервный$",
    );
    expect(account.textContent).toBe("•••• 0002 · Резервный");
    await selectCombobox(user, "Добавить позицию", "v3", "Базовый тариф · plan-basic · v3");
    await user.click(screen.getByRole("button", { name: "Создать черновик счёта" }));

    expect(props.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ sellerBankAccountId: sellerAccounts[1]!.id }),
    );
  });

  it("uses the shared catalog parser without inventing omitted financial terms", () => {
    const {
      unitPrice: _unitPrice,
      vatRateBps: _vatRateBps,
      vatIncluded: _vatIncluded,
      ...redacted
    } = plan;
    void _unitPrice;
    void _vatRateBps;
    void _vatIncluded;
    const parsed = platformCatalogV3Contracts.list.response.parse({ items: [redacted] });

    expect(parsed.items[0]?.descriptionRu).toBeNull();
    expect(parsed.items[0]).not.toHaveProperty("unitPrice");
  });

  it("keeps a multi-line invoice editable and submits its visible order", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const { props, container } = renderComposer();

    await selectCombobox(user, "Тенант", "sever", "Завод Север · sever-factory");
    vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
    await user.click(screen.getByRole("button", { name: "Срок оплаты" }));
    await user.click(screen.getByRole("button", { name: /^1 сентября 2026/ }));
    await selectCombobox(user, "Добавить позицию", "v3", "Базовый тариф · plan-basic · v3");
    await selectCombobox(user, "Добавить позицию", "plan-basic", "Базовый тариф · plan-basic · v3");
    expect((screen.getByLabelText("Количество Базовый тариф") as HTMLInputElement).value).toBe("1");

    await user.click(screen.getByRole("button", { name: "Добавить отдельной строкой" }));
    await selectCombobox(user, "Добавить позицию", "plan-basic", "Базовый тариф · plan-basic · v3");
    await selectCombobox(
      user,
      "Добавить позицию",
      "Дополнительные",
      "Дополнительные линии · addon-lines · v3",
    );
    await selectCombobox(user, "Добавить позицию", "Запуск", "Запуск · service-launch · v3");

    expect(container.querySelector("select:not([aria-hidden])")).toBeNull();
    expect(screen.getByRole("list", { name: "Позиции документа" })).toBeDefined();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getAllByRole("heading", { name: "Базовый тариф" })).toHaveLength(2);
    expect(container.querySelector("table")).toBeNull();
    expect(screen.getAllByRole("combobox", { name: /Политика активации/ })).toHaveLength(3);
    expect(screen.getByText("300,10 ₽")).toBeDefined();
    expect(screen.getByText("60,00 ₽")).toBeDefined();
    expect(screen.getByText("360,10 ₽")).toBeDefined();

    await user.click(
      screen.getAllByRole("combobox", { name: "Политика активации Базовый тариф" })[1]!,
    );
    await user.click(screen.getByRole("option", { name: "Вручную" }));
    await user.clear(screen.getAllByLabelText("Цена Базовый тариф")[1]!);
    await user.type(screen.getAllByLabelText("Цена Базовый тариф")[1]!, "60.00");
    await user.clear(screen.getByLabelText("Количество Запуск"));
    await user.type(screen.getByLabelText("Количество Запуск"), "3");
    await user.clear(screen.getByLabelText("Цена Запуск"));
    await user.type(screen.getByLabelText("Цена Запуск"), "1.00");

    await user.click(screen.getAllByRole("button", { name: "Удалить Базовый тариф" })[0]!);
    await user.click(screen.getByRole("button", { name: "Переместить Запуск вверх" }));
    expect(screen.getByText("153,00 ₽")).toBeDefined();
    expect(screen.getByText("30,00 ₽")).toBeDefined();
    expect(screen.getByText("183,00 ₽")).toBeDefined();
    expect(
      (screen.getByRole("button", { name: "Переместить Базовый тариф вверх" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Переместить Дополнительные линии вниз",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: "Создать черновик счёта" }));
    expect(props.onSubmit).toHaveBeenCalledWith({
      tenantId: tenant.id,
      applicationMode: "automatic",
      date: "2026-09-01",
      lines: [
        expect.objectContaining({
          nameRu: "Базовый тариф",
          quantity: 1,
          activationPolicy: "manual",
        }),
        expect.objectContaining({
          nameRu: "Запуск",
          quantity: 3,
          agreedUnitPrice: "1.00",
          activationPolicy: null,
        }),
        expect.objectContaining({ nameRu: "Дополнительные линии", activationPolicy: "immediate" }),
      ],
    });
  });

  it("protects an edited document from an unload", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    renderComposer();

    await selectCombobox(user, "Добавить позицию", "v3", "Базовый тариф · plan-basic · v3");

    const unload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unload);

    expect(unload.defaultPrevented).toBe(true);
  });

  it("limits offer policies and preserves every initial value after a submission error", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const { props } = renderComposer({
      kind: "offer",
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "manual",
        date: "2026-09-01",
        lines: [
          {
            id: "plan-line",
            kind: "plan",
            catalogVersionId: plan.id,
            catalogItemCode: plan.catalogItemCode,
            version: plan.version,
            nameRu: plan.nameRu,
            nameEn: plan.nameEn,
            quantity: 1,
            unit: plan.unit,
            agreedUnitPrice: "120.00",
            vatRateBps: 2000,
            vatIncluded: true,
            activationPolicy: "after_current",
          },
          {
            id: "addon-line",
            kind: "addon",
            catalogVersionId: addon.id,
            catalogItemCode: addon.catalogItemCode,
            version: addon.version,
            nameRu: addon.nameRu,
            nameEn: addon.nameEn,
            quantity: 1,
            unit: addon.unit,
            agreedUnitPrice: "100.00",
            vatRateBps: 2000,
            vatIncluded: false,
            activationPolicy: "immediate",
          },
          {
            id: "service-line",
            kind: "service",
            catalogVersionId: service.id,
            catalogItemCode: service.catalogItemCode,
            version: service.version,
            nameRu: service.nameRu,
            nameEn: service.nameEn,
            quantity: 1,
            unit: service.unit,
            agreedUnitPrice: "0.10",
            vatRateBps: null,
            vatIncluded: false,
            activationPolicy: null,
          },
        ],
      },
      submitError: "Черновик не сохранён",
    });

    expect(screen.getByText("Черновик не сохранён")).toBeDefined();
    expect(
      screen.getByRole("combobox", { name: "Политика активации Базовый тариф" }).textContent,
    ).toContain("После текущего");
    await user.click(screen.getByRole("combobox", { name: "Политика активации Базовый тариф" }));
    expect(screen.getByRole("option", { name: "При применении оплаты" })).toBeDefined();
    expect(screen.getByRole("option", { name: "После текущего" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Вручную" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Политика активации Запуск" })).toBeNull();
    expect((screen.getByLabelText("Количество Базовый тариф") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("Цена Дополнительные линии") as HTMLInputElement).value).toBe(
      "100.00",
    );
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { version: plan, activationPolicy: "manual" as const },
    { version: addon, activationPolicy: "after_current" as const },
  ])(
    "blocks an offer submit when an initial $version.kind uses $activationPolicy",
    async ({ version, activationPolicy }) => {
      await i18n.changeLanguage("ru");
      const user = userEvent.setup();
      const { props } = renderComposer({
        kind: "offer",
        initialDraft: {
          tenantId: tenant.id,
          applicationMode: "manual",
          date: "",
          lines: [
            {
              id: `invalid-${version.kind}`,
              kind: version.kind,
              catalogVersionId: version.id,
              catalogItemCode: version.catalogItemCode,
              version: version.version,
              nameRu: version.nameRu,
              nameEn: version.nameEn,
              quantity: 1,
              unit: version.unit,
              agreedUnitPrice: "120.00",
              vatRateBps: 2000,
              vatIncluded: true,
              activationPolicy,
            },
          ],
        },
      });

      await user.click(screen.getByRole("button", { name: "Создать черновик предложения" }));

      expect(props.onSubmit).not.toHaveBeenCalled();
      expect(screen.getAllByText("Политика активации недоступна").length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText("activation_policy_unsupported")).toBeNull();
    },
  );

  it("keeps every line action at the 44px touch target", async () => {
    await i18n.changeLanguage("ru");
    renderComposer({
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [
          {
            id: "action-plan",
            kind: "plan",
            catalogVersionId: plan.id,
            catalogItemCode: plan.catalogItemCode,
            version: plan.version,
            nameRu: plan.nameRu,
            nameEn: plan.nameEn,
            quantity: 1,
            unit: plan.unit,
            agreedUnitPrice: "120.00",
            vatRateBps: 2000,
            vatIncluded: true,
            activationPolicy: "immediate",
          },
        ],
      },
    });

    expect(screen.queryByRole("button", { name: /Переместить/ })).toBeNull();
    const action = screen.getByRole("button", { name: "Удалить Базовый тариф" });

    expect(action.classList.contains("draft-line__action")).toBe(true);
    const editorCss = readFileSync("src/pages/documents/document-editor.css", "utf8");
    expect(editorCss).toMatch(/\.draft-line__action\s*\{[^}]*width:\s*44px;/);
    expect(editorCss).toMatch(/\.draft-line__action\s*\{[^}]*min-width:\s*44px;/);
  });

  it("sells a plan for an explicit date term at a whole-term price", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const { props } = renderComposer({
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [
          createLineFromCatalog(
            {
              ...plan,
              subject: "software_license",
              documentNameRu: "Лицензия",
              documentNameEn: "License",
              sellerPolicyRevision: 2,
            },
            "term-plan",
          ),
        ],
      },
    });
    expect((screen.getByLabelText("Количество Лицензия") as HTMLInputElement).disabled).toBe(true);
    vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
    await user.click(screen.getByRole("button", { name: "Действует с, Лицензия" }));
    await user.click(screen.getByRole("button", { name: /^1 ноября 2026/ }));
    vi.setSystemTime(new Date("2027-05-27T12:00:00Z"));
    await user.click(screen.getByRole("button", { name: "Действует по (включительно), Лицензия" }));
    await user.click(screen.getByRole("button", { name: /^27 мая 2027/ }));
    const price = screen.getByLabelText("Цена Лицензия") as HTMLInputElement;
    await user.clear(price);
    await user.type(price, "70000");
    expect(screen.getByText("plan-basic · v3 · Период")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Создать черновик счёта" }));

    expect(props.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            quantity: 1,
            agreedUnitPrice: "70000.00",
            commercialTerms: expect.objectContaining({
              version: 3,
              termStart: "2026-11-01",
              termEnd: "2027-05-27",
            }),
          }),
        ],
      }),
    );
  });

  it("blocks submission while only one term date is entered", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const { props } = renderComposer({
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [
          createLineFromCatalog(
            {
              ...plan,
              subject: "software_license",
              documentNameRu: "Лицензия",
              documentNameEn: "License",
              sellerPolicyRevision: 2,
            },
            "term-plan",
          ),
        ],
      },
    });
    vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
    await user.click(screen.getByRole("button", { name: "Действует с, Лицензия" }));
    await user.click(screen.getByRole("button", { name: /^1 ноября 2026/ }));
    await user.click(screen.getByRole("button", { name: "Создать черновик счёта" }));
    expect(props.onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByText("Укажите обе даты срока или очистите обе").length).toBeGreaterThan(
      0,
    );
  });

  it("normalizes the price on blur and submits the optional line comment", async () => {
    await i18n.changeLanguage("ru");
    const user = userEvent.setup();
    const { props } = renderComposer({
      initialDraft: {
        tenantId: tenant.id,
        applicationMode: "automatic",
        date: "",
        lines: [createLineFromCatalog(service, "commented-service")],
      },
    });
    const price = screen.getByLabelText("Цена Запуск") as HTMLInputElement;

    await user.clear(price);
    expect(screen.getByText("Итого").nextElementSibling?.textContent).toBe("—");
    await user.type(price, "125,5");
    expect(price.value).toBe("125,5");
    expect(screen.getByText("Итого").nextElementSibling?.textContent).toMatch(/^125,50\s₽$/);
    await user.type(screen.getByLabelText("Комментарий Запуск"), "Расширенная настройка линии");

    expect(price.value).toBe("125.50");
    expect(screen.queryByText("Цена Запуск")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Создать черновик счёта" }));

    expect(props.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            agreedUnitPrice: "125.50",
            descriptionRu: "Расширенная настройка линии",
          }),
        ],
      }),
    );
  });
});
