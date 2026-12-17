import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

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
