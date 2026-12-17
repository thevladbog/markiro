import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import * as direct from "../src/host/chz-direct.js";
import fixture from "../proto/fixtures/chz-code-checks.json";
import {
  chzCodeCheckProblemsSchema,
  chzCodeCheckSummariesSchema,
} from "../src/host/chz-aggregation.js";
import { saveChzConnection } from "../src/office/chz/connection.js";
import { renderOffice } from "./support/office.js";
import { WITHOUT_CHZ } from "./support/license.js";
import { CLOSED, freezeToday, openShifts, shiftRow, shiftsSession } from "./support/shifts.js";

const connection = {
  environment: "sandbox",
  thumbprint: "A".repeat(40),
  usePowerOfAttorney: false,
} as const;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("keeps a saved connection idle without the CHZ license and hides manual checks", async () => {
  freezeToday();
  const session = shiftsSession([CLOSED]);
  session.api.getLicense.mockResolvedValue(WITHOUT_CHZ);
  saveChzConnection("markiro.standalone.chz.local." + session.user.id, connection);
  await openShifts(session);
  const badge = await within(shiftRow(CLOSED.number)).findByRole("button", {
    name: "ЧЗ · не проверено",
  });
  fireEvent.mouseEnter(badge);
  const popover = await screen.findByRole("dialog", { name: "Проверка кодов в Честном знаке" });
  expect(session.api.getLicense).toHaveBeenCalled();
  expect(session.api.runChzCodeCheck).not.toHaveBeenCalled();
  expect(within(popover).queryByRole("button", { name: "Запустить проверку" })).toBeNull();
  expect(within(popover).getByRole("link", { name: "Лицензия" }).getAttribute("href")).toBe(
    "/about#license",
  );
});

it("starts from the configured office and lists only the problem codes of the selected shift", async () => {
  freezeToday();
  const session = shiftsSession([CLOSED]);
  const summaries = chzCodeCheckSummariesSchema.parse({ [CLOSED.id]: fixture.summary });
  session.api.runChzCodeCheck.mockImplementation(
    async (_token, _connection, shiftId) => shiftId !== null,
  );
  session.api.getChzCodeCheckSummaries.mockResolvedValue(summaries);
  session.api.getChzCodeCheckProblems.mockResolvedValue(
    chzCodeCheckProblemsSchema.parse(fixture.problems),
  );
  saveChzConnection("markiro.standalone.chz.local." + session.user.id, connection);
  await openShifts(session);

  await waitFor(() =>
    expect(session.api.runChzCodeCheck).toHaveBeenCalledWith(expect.any(String), connection, null),
  );
  const badge = await within(shiftRow(CLOSED.number)).findByRole("button", {
    name: "ЧЗ · есть проблемы",
  });
  expect(badge.querySelector(".mk-badge--error")).toBeTruthy();
  fireEvent.mouseEnter(badge);
  const popover = await screen.findByRole("dialog", { name: "Проверка кодов в Честном знаке" });
  expect(within(popover).getByText("Тестовый контур").classList).toContain("mk-badge--warn");
  fireEvent.click(within(popover).getByRole("button", { name: "Запустить проверку" }));
  await waitFor(() =>
    expect(session.api.runChzCodeCheck).toHaveBeenCalledWith(
      expect.any(String),
      connection,
      CLOSED.id,
    ),
  );
  fireEvent.click(within(popover).getByRole("link", { name: "С проблемами ЧЗ" }));
  expect(
    await screen.findByRole("heading", { name: `Смена ${CLOSED.number}`, level: 2 }),
  ).toBeTruthy();
  expect(screen.getByText("Тестовый контур").classList).toContain("mk-badge--warn");
  expect(await screen.findByText("Статус связан с оборотом")).toBeTruthy();
  expect(screen.getByText("Списан")).toBeTruthy();
  expect(screen.getByRole("link", { name: "010460068200001321S000001" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Все коды смены" })).toBeTruthy();
  expect(session.api.getChzCodeCheckProblems).toHaveBeenCalledWith(
    expect.any(String),
    CLOSED.id,
    "sandbox",
    1,
  );
});

it("keeps the shift drawer closed when clicking the check popover title", async () => {
  freezeToday();
  const session = shiftsSession([CLOSED]);
  await openShifts(session);
  const row = shiftRow(CLOSED.number);
  const badge = await within(row).findByRole("button", { name: "ЧЗ · не проверено" });
  fireEvent.mouseEnter(badge);
  const popover = await screen.findByRole("dialog", { name: "Проверка кодов в Честном знаке" });
  fireEvent.click(within(popover).getByText("Проверка кодов в Честном знаке"));
  expect(screen.queryByRole("dialog", { name: /^Смена(?: |$)/ })).toBeNull();

  fireEvent.click(row);
  expect(await screen.findByRole("dialog", { name: `Смена ${CLOSED.number}` })).toBeTruthy();
});

it("returns from all codes to the linked sandbox contour with a production connection", async () => {
  const session = shiftsSession([CLOSED]);
  session.api.searchCodeRegistry.mockResolvedValue({
    items: [],
    page: 1,
    pageCount: 0,
    total: 0,
    capped: false,
  });
  session.api.getChzCodeCheckProblems.mockResolvedValue(
    chzCodeCheckProblemsSchema.parse(fixture.problems),
  );
  saveChzConnection("markiro.standalone.chz.local." + session.user.id, {
    ...connection,
    environment: "production",
  });
  renderOffice(session, {
    initialPath: `/codes?chz=problems&shiftId=${CLOSED.id}&shift=${CLOSED.number}&environment=sandbox`,
  });
  await screen.findByText("Статус связан с оборотом");
  fireEvent.click(screen.getByRole("link", { name: "Все коды смены" }));
  await screen.findByText("Ничего не найдено");
  session.api.getChzCodeCheckProblems.mockClear();
  fireEvent.click(screen.getByRole("link", { name: "С проблемами ЧЗ" }));
  await screen.findByText("Статус связан с оборотом");
  expect(screen.getByText("Тестовый контур")).toBeTruthy();
  await waitFor(() =>
    expect(session.api.getChzCodeCheckProblems).toHaveBeenCalledWith(
      expect.any(String),
      CLOSED.id,
      "sandbox",
      1,
    ),
  );
});

it("shows an unchecked result in gray and offers connection settings", async () => {
  freezeToday();
  const session = shiftsSession([CLOSED]);
  await openShifts(session);
  const badge = await screen.findByRole("button", { name: "ЧЗ · не проверено" });
  expect(badge.querySelector(".mk-badge--neutral")).toBeTruthy();
  fireEvent.click(badge);
  const popover = await screen.findByRole("dialog", { name: "Проверка кодов в Честном знаке" });
  expect(within(popover).getByRole("link", { name: "Настроить подключение" })).toBeTruthy();
  expect(session.api.runChzCodeCheck).not.toHaveBeenCalled();
});

it("shows green only for a complete check and keeps missing information gray", async () => {
  freezeToday();
  const incomplete = {
    ...CLOSED,
    id: "00000000-0000-4000-8000-000000000022",
    number: "OCT26-022",
  };
  const session = shiftsSession([CLOSED, incomplete]);
  session.api.getChzCodeCheckSummaries.mockResolvedValue({
    [CLOSED.id]: { ...fixture.summary, state: "passed", problems: 0, unverified: 0 },
    [incomplete.id]: { ...fixture.summary, state: "incomplete", problems: 0 },
  });
  await openShifts(session);

  const passed = await screen.findByRole("button", { name: "ЧЗ · проверено" });
  expect(passed.querySelector(".mk-badge--ok")).toBeTruthy();
  const partial = await screen.findByRole("button", { name: "ЧЗ · проверено не всё" });
  expect(partial.querySelector(".mk-badge--neutral")).toBeTruthy();
});

function productionShift(
  group: string,
  documents: NonNullable<direct.ChzDirectPreview["documents"]> = [],
  restoredShift = false,
) {
  freezeToday();
  const session = shiftsSession([CLOSED]);
  saveChzConnection("markiro.standalone.chz.local." + session.user.id, connection);
  session.api.runChzCodeCheck.mockResolvedValue(true);
  session.api.getChzCodeCheckSummaries.mockResolvedValue({
    [CLOSED.id]: { ...fixture.summary, state: "incomplete", problems: 0, total: 10, unverified: 2 },
  });
  session.api.getChzDirectPreview.mockResolvedValue({
    digest: "a".repeat(64),
    inn: "7707083893",
    group,
    flow: group === "beer" ? "automatic" : group === "toys" ? "external_application" : "separate",
    documents,
    restoredShift,
    productionDate: "2026-10-01",
    sscc: null,
    count: 10,
    certificate: { kind: "CONFORMITY_DECLARATION", number: "ЕАЭС № 17", date: "2024-02-29" },
  });
  renderOffice(session, { initialPath: `/shifts?shift=${CLOSED.id}` });
  return session;
}

it("explains incomplete checks and opens all shift documents by number, without forcing aggregation", async () => {
  const session = productionShift("chemistry");
  fireEvent.click(await screen.findByRole("button", { name: "Запустить проверку" }));
  await waitFor(() =>
    expect(session.api.runChzCodeCheck).toHaveBeenCalledWith(
      expect.any(String),
      connection,
      CLOSED.id,
    ),
  );
  expect(screen.getByText(/2 из 10/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Документы ЧЗ по смене" }));
  expect(await screen.findByDisplayValue(CLOSED.number)).toBeTruthy();
  await waitFor(() =>
    expect(session.api.listChzDocuments).toHaveBeenCalledWith(expect.any(String), {
      page: 1,
      shiftId: CLOSED.id,
      query: CLOSED.number,
    }),
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "another" } });
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  await waitFor(() =>
    expect(session.api.listChzDocuments).toHaveBeenCalledWith(expect.any(String), {
      page: 1,
      query: "another",
    }),
  );
});

it("offers a separate introduction with editable product defaults after external application", async () => {
  const session = productionShift("chemistry");
  const open = await screen.findByRole("button", { name: "Ввод в оборот" });
  expect(screen.queryByRole("list", { name: "Ввод в оборот" })).toBeNull();
  expect(session.api.getChzDirectPreview).not.toHaveBeenCalled();
  fireEvent.click(open);
  const steps = await screen.findByRole("list", { name: "Ввод в оборот" });
  expect(within(steps).getByText("Отчёт о нанесении")).toBeTruthy();
  fireEvent.click(within(steps).getByRole("button", { name: "Ввод в оборот" }));
  const field = await screen.findByDisplayValue("ЕАЭС № 17");
  fireEvent.change(field, { target: { value: "Замена" } });
  expect(screen.getByDisplayValue("Замена")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(screen.queryByRole("list", { name: "Ввод в оборот" })).toBeNull());
  fireEvent.click(open);
  const again = await screen.findByRole("list", { name: "Ввод в оборот" });
  fireEvent.click(within(again).getByRole("button", { name: "Ввод в оборот" }));
  expect(await screen.findByDisplayValue("ЕАЭС № 17")).toBeTruthy();
});

it("shows automatic introduction only for beer and asks for the primary accounting document", async () => {
  productionShift("beer");
  fireEvent.click(await screen.findByRole("button", { name: "Ввод в оборот" }));
  const steps = await screen.findByRole("list", { name: "Ввод в оборот" });
  expect(within(steps).getByText(/автоматически/)).toBeTruthy();
  expect(within(steps).queryByRole("button", { name: "Ввод в оборот" })).toBeNull();
  expect(
    within(steps).getByRole("button", { name: "Отчёт о нанесении" }).getAttribute("aria-current"),
  ).toBe("step");
  expect(await screen.findByLabelText("Номер первичного документа")).toBeTruthy();
  expect(screen.getByLabelText("КПП места производства")).toBeTruthy();
});

it("starts introduction from the application date for this contour and leaves the shift intact", async () => {
  const report = {
    id: CLOSED.id,
    documentKind: "UTILISATION",
    status: "SUCCESS",
    matchesSource: true,
  };
  productionShift("milk", [
    { ...report, environment: "production", productionDate: "2026-09-10" },
    { ...report, environment: "sandbox", productionDate: "2026-09-30" },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Ввод в оборот" }));
  const date = await screen.findByLabelText("Дата производства в документе");
  expect(date).toHaveProperty("value", "2026-09-30");
  fireEvent.change(date, { target: { value: "2026-09-29" } });
  expect(screen.getByText(/дата в номере партии/iu)).toBeTruthy();
  const send = vi
    .spyOn(direct, "sendChzDocument")
    .mockRejectedValue(new Error("chz_application_changed"));
  fireEvent.change(screen.getByLabelText("Код ТН ВЭД ЕАЭС"), { target: { value: "0401201100" } });
  fireEvent.click(screen.getByRole("button", { name: "Подписать и отправить ввод" }));
  expect(await screen.findByText(/Отчёт о нанесении изменился/)).toBeTruthy();
  expect(send.mock.calls[0]?.[1].parameters).toMatchObject({
    reviewedApplicationId: report.id,
    productionDate: "2026-09-29",
  });
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(screen.queryByLabelText("Дата производства в документе")).toBeNull());
});

it("requires a fresh date and confirmation after restore without an application receipt", async () => {
  productionShift("toys", [], true);
  fireEvent.click(await screen.findByRole("button", { name: "Ввод в оборот" }));
  const date = await screen.findByLabelText("Дата производства в документе");
  expect(date).toHaveProperty("value", "");
  fireEvent.change(date, { target: { value: "2026-09-29" } });
  fireEvent.change(screen.getByLabelText("Код ТН ВЭД ЕАЭС"), { target: { value: "9503001000" } });
  const sign = screen.getByRole("button", { name: "Подписать и отправить ввод" });
  expect(sign).toHaveProperty("disabled", true);
  const check = screen.getByRole("checkbox", { name: /Сверил дату производства/ });
  fireEvent.click(check);
  expect(sign).toHaveProperty("disabled", false);
  fireEvent.change(date, { target: { value: "2026-09-30" } });
  expect(check.getAttribute("aria-checked")).toBe("false");
  expect(sign).toHaveProperty("disabled", true);
  const send = vi
    .spyOn(direct, "sendChzDocument")
    .mockRejectedValue(new Error("chz_restore_date_required"));
  fireEvent.click(check);
  fireEvent.click(sign);
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0]?.[1].parameters).toMatchObject({
    confirmedRestoredDate: "2026-09-30",
    productionDate: "2026-09-30",
  });
});

it("never advances a pending or mismatched report based on a different contour", async () => {
  const report = {
    id: CLOSED.id,
    documentKind: "UTILISATION",
    status: "SUCCESS",
    matchesSource: true,
  };
  productionShift("milk", [
    { ...report, environment: "production" },
    { ...report, environment: "sandbox", status: "PARTIALLY" },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Ввод в оборот" }));
  const steps = await screen.findByRole("list", { name: "Ввод в оборот" });
  expect(
    within(steps).getByRole("link", { name: "Обработан частично" }).getAttribute("href"),
  ).toContain(CLOSED.id);
  expect(within(steps).queryByRole("button")).toBeNull();
  expect(screen.queryByLabelText("Код ТН ВЭД ЕАЭС")).toBeNull();
});

it("skips the local application form for groups that require external reporting", async () => {
  productionShift("toys");
  fireEvent.click(await screen.findByRole("button", { name: "Ввод в оборот" }));
  const steps = await screen.findByRole("list", { name: "Ввод в оборот" });
  expect(within(steps).queryByRole("button", { name: "Отчёт о нанесении" })).toBeNull();
  expect(
    within(steps).getByRole("button", { name: "Ввод в оборот" }).getAttribute("aria-current"),
  ).toBe("step");
  expect(screen.getByLabelText("Код ТН ВЭД ЕАЭС")).toBeTruthy();
});
