import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import chzFixture from "../proto/fixtures/chz-aggregation.json";
import exportRows from "../proto/fixtures/shift-export-rows.json";
import {
  chz,
  shiftAggregationSchema,
  type ChzEnvironment,
  type ShiftAggregation,
} from "../src/host/chz-aggregation.js";
import { shiftExportRowsSchema } from "../src/host/protocol.js";
import { aggregationReport } from "../src/office/chz/aggregation-source.js";
import { ChzAggregationDialog } from "../src/office/chz/ChzAggregationDialog.js";
import { ChzSettingsPage } from "../src/office/chz/ChzSettingsPage.js";
import { saveChzConnection } from "../src/office/chz/connection.js";
import { createOfficeQueryClient } from "../src/office/office-query.js";
import { OfficeSessionProvider } from "../src/office/office-session.js";
import { fakeHostApi, fakeOfficeSession, ORG_PROFILE } from "./support/office.js";
import { chooseText, openSelect, selectTrigger } from "./support/select.js";
import { ACTIVE } from "./support/shifts.js";

const shift = { ...ACTIVE, status: "closed" as const, palletsEnabled: true };
const initialView: ShiftAggregation = {
  participantInn: "7707083893",
  productGroup: "milk",
  boxesProcessed: false,
  lateDataAt: null,
  report: null,
};
const thumbprint = "CB017E101EDCBA9876543210EFABCD123456ABCD";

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

function open(view: ShiftAggregation = initialView, environment?: ChzEnvironment) {
  const api = fakeHostApi({
    getShiftAggregation: vi.fn(async (_token, _id, contour) =>
      contour === environment ? view : initialView,
    ),
    getShiftExportSource: vi.fn(async () => shiftExportRowsSchema.parse(exportRows)),
  });
  mount(<ChzAggregationDialog shift={shift} onClose={vi.fn()} />, api, environment);
  return api;
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("saves the connection in office settings and checks it without any shift", async () => {
  vi.spyOn(chz, "certificates").mockResolvedValue([
    {
      thumbprint,
      subject: "ООО Тестовый сертификат",
      inn: "7707083893",
      notAfter: "2099-12-31T12:00:00Z",
      hasPrivateKey: true,
    },
  ]);
  const check = vi.spyOn(chz, "checkConnection").mockResolvedValue(null);
  const api = fakeHostApi({ getOrg: vi.fn(async () => ORG_PROFILE) });
  const first = mount(<ChzSettingsPage />, api);
  fireEvent.click(screen.getByRole("button", { name: "Обновить список сертификатов" }));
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
  expect(check).toHaveBeenCalledWith(expect.any(String), {
    environment: "production",
    thumbprint,
    usePowerOfAttorney: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Изменения сохранены.");
  first.unmount();
  mount(<ChzSettingsPage />, api);
  expect(selectTrigger("Контур Честного знака").textContent).toContain("Рабочий");
  expect(selectTrigger("Сертификат УКЭП").textContent).toContain(thumbprint.slice(-8));
});

it("offers the connection settings when this office has no saved profile", async () => {
  const api = open();
  expect(screen.getByRole("link", { name: "Настроить подключение" }).getAttribute("href")).toBe(
    "/chz",
  );
  expect(screen.getByRole("button", { name: "Продолжить" })).toHaveProperty("disabled", true);
  expect(api.getShiftExportSource).not.toHaveBeenCalled();
});

it("previews the exact report before requiring an explicit signature", async () => {
  const submit = vi.spyOn(chz, "submit").mockResolvedValue({
    httpStatus: null,
    errors: [],
    unrecordedDocumentId: null,
  });
  open(initialView, "production");
  expect(screen.queryByRole("combobox", { name: "Контур Честного знака" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Сертификат УКЭП" })).toBeNull();
  const review = screen.getByRole("button", { name: "Продолжить" });
  await waitFor(() => expect(review).not.toHaveProperty("disabled", true));
  fireEvent.click(review);
  const confirm = await screen.findByRole("dialog", { name: "Отправить отчёт в Честный знак?" });
  expect(within(confirm).getByText("Кодов в коробах")).toBeTruthy();
  expect(within(confirm).getByText("Рабочий")).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole("button", { name: "Подписать и отправить" }));
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ environment: "production", level: "boxes", thumbprint }),
      aggregationReport(shiftExportRowsSchema.parse(exportRows), "boxes"),
      null,
    ),
  );
});

it("reconciles an unknown outcome by document ID without creating a new report", async () => {
  const submit = vi.spyOn(chz, "submit");
  const refresh = vi.spyOn(chz, "refresh").mockResolvedValue({
    httpStatus: null,
    errors: [],
    unrecordedDocumentId: null,
  });
  const persisted = shiftAggregationSchema.parse(chzFixture);
  expect(persisted).toEqual(chzFixture);
  open(persisted, "sandbox");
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

it("refuses a pallet that contains a box absent from the box report", () => {
  const rows = shiftExportRowsSchema.parse(exportRows);
  const pallet = rows.pallets[0];
  const box = rows.boxes[0];
  if (pallet === undefined || box === undefined) throw new Error("expected fixture pallet and box");
  rows.boxes.push({
    ...box,
    id: "c73d7cf1-e794-480e-811f-e286abc2201f",
    sscc: "00046800899000256099",
    palletId: pallet.id,
  });
  expect(() => aggregationReport(rows, "pallets")).toThrow("BOX_COVERAGE_INCOMPLETE");
});
