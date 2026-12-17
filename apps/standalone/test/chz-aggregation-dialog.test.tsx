import { SidePanel, ThemeProvider } from "@markiro/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import chzFixture from "../proto/fixtures/chz-aggregation.json";
import {
  ChzError,
  shiftAggregationSchema,
  type ChzDocument,
  type ChzEnvironment,
  type ChzOperationResult,
  type ShiftAggregation,
} from "../src/host/chz-aggregation.js";
import { ChzAggregationDialog } from "../src/office/chz/ChzAggregationDialog.js";
import { ChzSettingsPage } from "../src/office/chz/ChzSettingsPage.js";
import { saveChzConnection } from "../src/office/chz/connection.js";
import { createOfficeQueryClient } from "../src/office/office-query.js";
import { Office } from "../src/office/Office.js";
import { shiftCardPath } from "../src/office/shifts/shift-card.js";
import { OfficeSessionProvider } from "../src/office/office-session.js";
import {
  fakeHostApi,
  fakeOfficeSession,
  ORG_PROFILE,
  quietLabelRendering,
  renderOffice,
} from "./support/office.js";
import { WITHOUT_CHZ } from "./support/license.js";
import { chooseText, openSelect, selectTrigger } from "./support/select.js";
import { ACTIVE, shiftsSession } from "./support/shifts.js";

const shift = { ...ACTIVE, status: "closed" as const, palletsEnabled: true };
const initialView: ShiftAggregation = {
  participantInn: "7707083893",
  productGroup: "milk",
  boxesProcessed: false,
  lateDataAt: null,
  report: null,
};
const thumbprint = "CB017E101EDCBA9876543210EFABCD123456ABCD";

const documentFromHost: ChzDocument = {
  participantId: "7707083893",
  aggregationUnits: [
    {
      unitSerialNumber: "00046800899000256099",
      unitSerialNumberType: "BOX",
      aggregationType: "AGGREGATION",
      sntins: ["010460068200001021test"],
    },
  ],
};
const completed: ChzOperationResult = { httpStatus: null, errors: [], unrecordedDocumentId: null };

function mount(
  ui: React.ReactNode,
  api: ReturnType<typeof fakeHostApi>,
  environment?: ChzEnvironment,
) {
  const session = fakeOfficeSession({ api });
  if (environment !== undefined) {
    saveChzConnection("markiro.standalone.chz.local." + session.user.id, {
      environment,
      thumbprint,
      usePowerOfAttorney: false,
    });
  }
  return render(
    <MemoryRouter>
      <QueryClientProvider client={createOfficeQueryClient()}>
        <OfficeSessionProvider value={session}>{ui}</OfficeSessionProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function chzApi(view: ShiftAggregation = initialView, environment?: ChzEnvironment) {
  return fakeHostApi({
    getShiftAggregation: vi.fn(async (_token, _id, contour) =>
      contour === environment ? view : initialView,
    ),
    getChzAggregationPreview: vi.fn(async () => ({
      document: documentFromHost,
      productGroup: "milk",
      digest: "a".repeat(64),
    })),
    submitChzAggregation: vi.fn(async () => completed),
    refreshChzAggregation: vi.fn(async () => completed),
    releaseChzAggregation: vi.fn(async () => initialView),
    confirmNoRestoredChzAggregation: vi.fn(async () => initialView),
  });
}

function open(view: ShiftAggregation = initialView, environment?: ChzEnvironment) {
  const api = chzApi(view, environment);
  mount(<ChzAggregationDialog shift={shift} onClose={vi.fn()} />, api, environment);
  return api;
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("blocks certificate and connection commands even with saved settings when CHZ is disabled", async () => {
  const api = fakeHostApi({
    getLicense: vi.fn(async () => WITHOUT_CHZ),
  });
  mount(<ChzSettingsPage />, api, "sandbox");
  expect(await screen.findByText(/Обмен с Честным знаком не входит в лицензию/u)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Обновить список сертификатов" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Проверить подключение" })).toBeNull();
  expect(api.chzCertificates).not.toHaveBeenCalled();
  expect(api.chzCheckConnection).not.toHaveBeenCalled();
});

it("saves the connection in office settings and checks it without any shift", async () => {
  const api = fakeHostApi({
    getOrg: vi.fn(async () => ORG_PROFILE),
    chzCertificates: vi.fn(async () => [
      {
        thumbprint,
        subject: "ООО Тестовый сертификат",
        inn: "7707083893",
        notAfter: "2099-12-31T12:00:00Z",
        hasPrivateKey: true,
      },
    ]),
    chzCheckConnection: vi.fn(async () => null),
  });
  const first = mount(<ChzSettingsPage />, api);
  fireEvent.click(await screen.findByRole("button", { name: "Обновить список сертификатов" }));
  await waitFor(() =>
    expect(selectTrigger("Сертификат УКЭП")).not.toHaveProperty("disabled", true),
  );
  fireEvent.click(
    within(openSelect("Сертификат УКЭП")).getByRole("option", { name: /Тестовый сертификат/u }),
  );
  chooseText("Контур Честного знака", "Рабочий");
  const checkButton = screen.getByRole("button", { name: "Проверить подключение" });
  await waitFor(() => expect(checkButton).not.toHaveProperty("disabled", true));
  fireEvent.click(checkButton);
  await screen.findByText("Вход в выбранный контур выполнен.");
  expect(api.chzCheckConnection).toHaveBeenCalledWith(expect.any(String), {
    environment: "production",
    thumbprint,
    usePowerOfAttorney: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Изменения сохранены.");
  first.unmount();
  mount(<ChzSettingsPage />, api);
  await waitFor(() =>
    expect(selectTrigger("Контур Честного знака").textContent).toContain("Рабочий"),
  );
  expect(selectTrigger("Сертификат УКЭП").textContent).toContain(thumbprint.slice(-8));
});

it("offers the connection settings when this office has no saved profile", async () => {
  const api = open();
  expect(
    (await screen.findByRole("link", { name: "Настроить подключение" })).getAttribute("href"),
  ).toBe("/chz");
  expect(screen.getByRole("button", { name: "Продолжить" })).toHaveProperty("disabled", true);
  expect(api.getChzAggregationPreview).not.toHaveBeenCalled();
});

it("previews the exact report before requiring an explicit signature", async () => {
  const { submitChzAggregation: submit } = open(initialView, "production");
  expect(screen.queryByRole("combobox", { name: "Контур Честного знака" })).toBeNull();
  expect(screen.getByText("Рабочий").classList).toContain("mk-badge--steel");
  expect(screen.queryByRole("combobox", { name: "Сертификат УКЭП" })).toBeNull();
  const review = screen.getByRole("button", { name: "Продолжить" });
  await waitFor(() => expect(review).not.toHaveProperty("disabled", true));
  fireEvent.click(review);
  const confirm = await screen.findByRole("dialog", { name: "Отправить отчёт в Честный знак?" });
  expect(within(confirm).getByText("Кодов в коробах")).toBeTruthy();
  expect(within(confirm).getByText("Рабочий").classList).toContain("mk-badge--steel");
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole("button", { name: "Подписать и отправить" }));
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ environment: "production", level: "boxes", thumbprint }),
      documentFromHost,
      "milk",
    ),
  );
});

it("reconciles an unknown outcome by document ID without creating a new report", async () => {
  const persisted = shiftAggregationSchema.parse(chzFixture);
  expect(persisted).toEqual(chzFixture);
  const { submitChzAggregation: submit, refreshChzAggregation: refresh } = open(
    persisted,
    "sandbox",
  );
  await screen.findByText(/Ответ на отправку потерян/u);
  const link = screen.getByRole("button", { name: "Сверить и привязать" });
  expect(link).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("ID документа из журнала Честного знака"), {
    target: { value: "CHZ_123" },
  });
  fireEvent.click(link);
  await waitFor(() =>
    expect(refresh).toHaveBeenCalledWith(
      expect.objectContaining({ environment: "sandbox", level: "boxes", thumbprint }),
      "CHZ_123",
    ),
  );
  expect(submit).not.toHaveBeenCalled();
});

it("keeps Escape in the CHZ dialog before and during the native request", async () => {
  const api = chzApi(initialView, "sandbox");
  const closePanel = vi.fn();
  const closeDialog = vi.fn();
  let resolve: (value: typeof completed) => void = () => undefined;
  api.submitChzAggregation.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  mount(
    <SidePanel open title="Карточка смены" closeLabel="Закрыть смену" onClose={closePanel}>
      <ChzAggregationDialog shift={shift} onClose={closeDialog} />
    </SidePanel>,
    api,
    "sandbox",
  );
  const review = screen.getByRole("button", { name: "Продолжить" });
  await waitFor(() => expect(review).not.toHaveProperty("disabled", true));
  fireEvent.keyDown(review, { key: "Escape" });
  expect(closeDialog).toHaveBeenCalledTimes(1);
  expect(closePanel).not.toHaveBeenCalled();

  fireEvent.click(review);
  const confirm = await screen.findByRole("dialog", { name: "Отправить отчёт в Честный знак?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Подписать и отправить" }));
  await screen.findByText("Подписываем и отправляем отчёт…");
  fireEvent.keyDown(confirm, { key: "Escape" });
  expect(closeDialog).toHaveBeenCalledTimes(1);
  expect(closePanel).not.toHaveBeenCalled();
  resolve({ ...completed, unrecordedDocumentId: "CHZ_123" });
  await screen.findByText(/ЦРПТ вернул ID CHZ_123/u);
});

function openShiftCard() {
  const session = shiftsSession([shift]);
  const api = session.api;
  api.runChzCodeCheck.mockResolvedValue(false);
  api.getShiftAggregation.mockResolvedValue(initialView);
  api.getChzAggregationPreview.mockResolvedValue({
    document: documentFromHost,
    productGroup: "milk",
    digest: "a".repeat(64),
  });
  saveChzConnection("markiro.standalone.chz.local." + session.user.id, {
    environment: "sandbox",
    thumbprint,
    usePowerOfAttorney: false,
  });
  const initialPath = shiftCardPath(shift.id);
  const view = renderOffice(session, { initialPath, hostRevision: 1 });
  function invalidateLicense() {
    view.rerender(
      <ThemeProvider defaultTheme="dark">
        <Office
          session={session}
          labels={quietLabelRendering()}
          initialPath={initialPath}
          hostRevision={2}
        />
      </ThemeProvider>,
    );
  }
  return { api, invalidateLicense };
}

it("keeps the document ID visible when the license changes during aggregation submission", async () => {
  const { api, invalidateLicense } = openShiftCard();
  let resolve: (value: ChzOperationResult) => void = () => undefined;
  api.submitChzAggregation.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Агрегация в Честном знаке" }));
  const review = await screen.findByRole("button", { name: "Продолжить" });
  await waitFor(() => expect(review).toHaveProperty("disabled", false));
  fireEvent.click(review);
  fireEvent.click(await screen.findByRole("button", { name: "Подписать и отправить" }));
  await screen.findByText("Подписываем и отправляем отчёт…");
  api.getLicense.mockResolvedValue(WITHOUT_CHZ);
  invalidateLicense();
  const confirm = await screen.findByRole("dialog", { name: "Отправить отчёт в Честный знак?" });
  await within(confirm).findByText(/Обмен с Честным знаком не входит в лицензию/u);
  resolve({ ...completed, unrecordedDocumentId: "CHZ_123" });
  await screen.findByText(/ЦРПТ вернул ID CHZ_123/u);
  expect(screen.queryByRole("button", { name: "Продолжить" })).toBeNull();
  expect(api.submitChzAggregation).toHaveBeenCalledTimes(1);
  expect(api.refreshChzAggregation).not.toHaveBeenCalled();
});

it("lets the admin release an unsent reservation from the shift while exchange is disabled", async () => {
  const persisted = shiftAggregationSchema.parse(chzFixture);
  if (!persisted.report) throw new Error("expected a report");
  const reserved: ShiftAggregation = {
    ...persisted,
    report: { ...persisted.report, state: "sending", canRelease: true },
  };
  const { api, invalidateLicense } = openShiftCard();
  await screen.findByRole("button", { name: "Агрегация в Честном знаке" });
  api.getShiftAggregation.mockImplementation(async (_token, _id, env) =>
    env === "sandbox" ? reserved : initialView,
  );
  api.releaseChzAggregation.mockResolvedValue(initialView);
  api.getLicense.mockResolvedValue(WITHOUT_CHZ);
  invalidateLicense();
  const card = await screen.findByRole("dialog", { name: `Смена ${shift.number}` });
  await within(card).findByRole("link", { name: "Лицензия" });
  expect(within(card).queryByRole("button", { name: "Агрегация в Честном знаке" })).toBeNull();
  expect(within(card).queryByRole("button", { name: "Ввод в оборот" })).toBeNull();
  expect(within(card).queryByRole("button", { name: "Запустить проверку" })).toBeNull();
  expect(within(card).getByRole("button", { name: "Документы ЧЗ по смене" })).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Резервы агрегации" }));
  fireEvent.click(await screen.findByRole("button", { name: "Снять резерв отправки" }));
  await waitFor(() =>
    expect(api.releaseChzAggregation).toHaveBeenCalledWith(
      expect.any(String),
      shift.id,
      "sandbox",
      "boxes",
      persisted.report?.attemptId,
    ),
  );
  expect(api.getChzAggregationPreview).not.toHaveBeenCalled();
  expect(api.submitChzAggregation).not.toHaveBeenCalled();
  expect(api.refreshChzAggregation).not.toHaveBeenCalled();
});

it("shows a license retry on closed shifts and restores exchange only after a successful read", async () => {
  const { api, invalidateLicense } = openShiftCard();
  await screen.findByRole("button", { name: "Агрегация в Честном знаке" });
  api.getLicense.mockRejectedValueOnce(new Error("offline"));
  invalidateLicense();
  const card = await screen.findByRole("dialog", { name: `Смена ${shift.number}` });
  const retry = await within(card).findByRole("button", { name: "Повторить" });
  expect(within(card).queryByRole("button", { name: "Агрегация в Честном знаке" })).toBeNull();
  fireEvent.click(retry);
  expect(
    await within(card).findByRole("button", { name: "Агрегация в Честном знаке" }),
  ).toBeTruthy();
});

it("releases the correct contour without a saved connection and never starts a new exchange", async () => {
  const persisted = shiftAggregationSchema.parse(chzFixture);
  if (!persisted.report) throw new Error("expected a report");
  const api = chzApi(
    {
      ...persisted,
      report: { ...persisted.report, state: "sending", canRelease: true },
    },
    "production",
  );
  api.getLicense.mockResolvedValue(WITHOUT_CHZ);
  mount(<ChzAggregationDialog shift={shift} onClose={vi.fn()} />, api);
  fireEvent.click(await screen.findByRole("button", { name: "Снять резерв отправки · Рабочий" }));
  await waitFor(() =>
    expect(api.releaseChzAggregation).toHaveBeenCalledWith(
      expect.any(String),
      shift.id,
      "production",
      "boxes",
      persisted.report?.attemptId,
    ),
  );
  expect(api.getChzAggregationPreview).not.toHaveBeenCalled();
  expect(api.submitChzAggregation).not.toHaveBeenCalled();
  expect(api.refreshChzAggregation).not.toHaveBeenCalled();
});

it("offers release only while the host proves the POST did not start", async () => {
  const persisted = shiftAggregationSchema.parse(chzFixture);
  if (persisted.report == null) throw new Error("expected a report");
  const api = open(
    { ...persisted, report: { ...persisted.report, state: "sending", canRelease: true } },
    "sandbox",
  );
  const release = await screen.findByRole("button", { name: "Снять резерв отправки" });
  expect(screen.queryByLabelText("ID документа из журнала Честного знака")).toBeNull();
  fireEvent.click(release);
  await waitFor(() =>
    expect(api.releaseChzAggregation).toHaveBeenCalledWith(
      expect.any(String),
      shift.id,
      "sandbox",
      "boxes",
      persisted.report?.attemptId,
    ),
  );
  expect(api.refreshChzAggregation).not.toHaveBeenCalled();
});

it("requires a separate decision about the remote journal after restore", async () => {
  const api = open({ ...initialView, restoreCheckRequired: true }, "production");
  const confirm = await screen.findByRole("button", { name: "Проверил журнал: отчёта нет" });
  expect(screen.queryByRole("button", { name: "Продолжить" })).toBeNull();
  fireEvent.change(screen.getByLabelText("ID документа из журнала Честного знака"), {
    target: { value: "CHZ_123" },
  });
  expect(confirm).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Сверить и привязать" }));
  await waitFor(() => expect(api.refreshChzAggregation).toHaveBeenCalled());
  expect(api.confirmNoRestoredChzAggregation).not.toHaveBeenCalled();
});

it("shows the host's pallet composition refusal even when the box coverage flag is false", async () => {
  const api = open(initialView, "sandbox");
  api.getChzAggregationPreview.mockRejectedValueOnce(new Error("PALLET_NOT_CLOSED"));
  chooseText("Что агрегировать", "Короба на палеты");
  const review = screen.getByRole("button", { name: "Продолжить" });
  await waitFor(() => expect(review).not.toHaveProperty("disabled", true));
  fireEvent.click(review);
  await screen.findByText("В смене есть короба на незакрытых палетах.");
  expect(api.getChzAggregationPreview).toHaveBeenCalledWith(
    expect.any(String),
    shift.id,
    "sandbox",
    "pallets",
  );
});

it("confirms absence against the restored sending attempt shown in the journal", async () => {
  const persisted = shiftAggregationSchema.parse(chzFixture);
  if (persisted.report == null) throw new Error("expected a report");
  const api = open(
    { ...persisted, restoreCheckRequired: true, report: { ...persisted.report, state: "sending" } },
    "sandbox",
  );
  const confirm = await screen.findByRole("button", { name: "Проверил журнал: отчёта нет" });
  expect(screen.queryByRole("button", { name: "Снять резерв отправки" })).toBeNull();
  expect(confirm).toHaveProperty("disabled", true);
  fireEvent.click(confirm);
  expect(api.confirmNoRestoredChzAggregation).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Я закрыл Автоном на всех рабочих местах, с которых могли отправлять отчёты, и затем проверил журнал.",
    }),
  );
  expect(confirm).toHaveProperty("disabled", false);
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(api.confirmNoRestoredChzAggregation).toHaveBeenCalledWith(
      expect.any(String),
      shift.id,
      "sandbox",
      "boxes",
      persisted.report?.attemptId,
    ),
  );
  expect(api.releaseChzAggregation).not.toHaveBeenCalled();
});

it("keeps the production and sandbox OMS identifiers separate", async () => {
  const api = fakeHostApi({
    getOrg: vi.fn(async () => ORG_PROFILE),
    checkChzOrderConnection: vi.fn(async () => null),
  });
  const sandboxId = "005198de-a989-47a3-b7fc-33dae3a79b47";
  const sandboxConnection = "b9e63236-7966-4cee-8bda-8a7b41b4f307";
  const productionId = "6502a58e-f245-44f7-8c3d-8018c98c5be7";
  const productionConnection = "0e1a66ab-09ae-4a07-9cd6-546f578a01da";
  mount(<ChzSettingsPage />, api, "sandbox");
  const oms = await screen.findByRole("textbox", { name: "OMS ID" });
  const connection = screen.getByRole("textbox", { name: "Идентификатор соединения" });
  const save = screen.getByRole("button", { name: "Сохранить" });

  fireEvent.change(oms, { target: { value: sandboxId } });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.change(connection, { target: { value: sandboxConnection } });
  fireEvent.click(save);
  await screen.findByText("Изменения сохранены.");

  chooseText("Контур Честного знака", "Рабочий");
  expect(oms).toHaveProperty("value", "");
  fireEvent.change(oms, { target: { value: productionId } });
  fireEvent.change(connection, { target: { value: productionConnection } });
  fireEvent.click(save);
  await screen.findByText("Изменения сохранены.");

  chooseText("Контур Честного знака", "Тестовый");
  expect(oms).toHaveProperty("value", sandboxId);
  const check = screen.getByRole("button", { name: "Проверить СУЗ" });
  await waitFor(() => expect(check).toHaveProperty("disabled", false));
  fireEvent.click(check);
  await screen.findByText("СУЗ подтвердила подключение.");
  expect(api.checkChzOrderConnection).toHaveBeenCalledWith(expect.any(String), {
    environment: "sandbox",
    thumbprint,
    usePowerOfAttorney: false,
    omsId: sandboxId,
    omsConnection: sandboxConnection,
  });

  api.checkChzOrderConnection.mockRejectedValueOnce(
    new ChzError("chz_order_certificate_inn_mismatch"),
  );
  fireEvent.click(check);
  await screen.findByText("ИНН в сертификате не совпадает с ИНН участника заказа.");
});
