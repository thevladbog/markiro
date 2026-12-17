import fixture from "../proto/fixtures/cloud-history-read.json";
import { cloudHistoryImportRequestSchema } from "../src/host/cloud-history.js";
import { shiftsSession, PLANNED } from "./support/shifts.js";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeOfficeSession, ORG_PROFILE, renderOffice } from "./support/office.js";
import { freezeToday, pickDate } from "./support/shifts.js";
import "../src/i18n/index.js";

function setup() {
  const session = fakeOfficeSession();
  session.api.getOrg.mockResolvedValue(ORG_PROFILE);
  session.api.listCloudShifts.mockImplementation(async (_token, query) => ({
    items: [],
    total: 0,
    page: query?.page ?? 1,
    pageCount: 1,
  }));
  renderOffice(session, { initialPath: "/cloud-shifts" });
  return session;
}

describe("imported shift list", () => {
  afterEach(() => vi.useRealTimers());
  it("keeps source choices as named route links with exactly one current source", async () => {
    setup();
    await screen.findByText("Облачных смен нет");
    const navigation = screen.getByRole("navigation", { name: "Источник смен" });
    expect(within(navigation).getByRole("link", { name: "Список смен" }).getAttribute("href")).toBe(
      "/shifts",
    );
    expect(
      within(navigation)
        .getByRole("link", { name: "Облачная история", current: "page" })
        .getAttribute("href"),
    ).toBe("/cloud-shifts");
    expect(within(navigation).getAllByRole("link", { current: "page" })).toHaveLength(1);
  });

  it("distinguishes a filtered empty result and resets the date criteria", async () => {
    freezeToday();
    const session = setup();
    await screen.findByText("Облачных смен нет");
    pickDate("Дата производства с", "1 октября 2026");
    await waitFor(() =>
      expect(session.api.listCloudShifts).toHaveBeenLastCalledWith(expect.any(String), {
        page: 1,
        from: "2026-10-01",
      }),
    );
    expect(await screen.findByText("Ничего не найдено.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Сбросить отбор" }));
    await waitFor(() =>
      expect(session.api.listCloudShifts).toHaveBeenLastCalledWith(expect.any(String), { page: 1 }),
    );
    expect(await screen.findByText("Облачных смен нет")).toBeTruthy();
  });
});

it("merges imported pages into the shift list, keeping identity, search and actions separate", async () => {
  const session = shiftsSession([PLANNED]);
  const source = cloudHistoryImportRequestSchema.parse(fixture.request).part.payload.shifts[0];
  if (!source) throw new Error("Missing cloud shift");
  const card = {
    shift: {
      ...source,
      id: PLANNED.id,
      number: "CLOUD-005",
      lineName: "Старая линия",
      productName: "Молоко из архива",
      plannedDate: null,
    },
    codeCount: 7,
    boxCount: 2,
    palletCount: 1,
    lateDataAt: null,
    sourceTimeZone: "UTC",
  };
  session.api.listCloudShifts.mockImplementation(async (_token, { page = 1 } = {}) => ({
    page,
    total: 2,
    pageCount: 2,
    items: [
      page === 1 ? { ...card, shift: { ...card.shift, id: source.id, number: "CLOUD-003" } } : card,
    ],
  }));
  renderOffice(session, { initialPath: "/shifts" });
  const link = await screen.findByRole("link", { name: /CLOUD-005/ });
  expect(link.getAttribute("href")).toBe("/cloud-shifts/" + PLANNED.id);
  const row = link.closest("tr");
  if (!row) throw new Error("Expected shift row");
  expect(within(row).getByText("Из облака")).toBeTruthy();
  const notes = document.querySelector(".office-list-notes");
  if (!notes) throw new Error("Missing period and totals");
  expect(notes.textContent).not.toMatch(/облак|импортирован|по местным сменам/iu);
  expect(screen.getByText(/Автоном · смен 1 · выпуск 0/)).toBeTruthy();
  expect(within(row).queryAllByRole("button")).toHaveLength(0);
  expect(screen.getByText(PLANNED.number)).toBeTruthy();
  expect(screen.getByText("CLOUD-003")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "из архива" } });
  expect(screen.queryByText(PLANNED.number)).toBeNull();
  expect(screen.getByText("CLOUD-005")).toBeTruthy();
});

it("keeps local work available and retries a failed archive read separately", async () => {
  const session = shiftsSession([PLANNED]);
  session.api.listCloudShifts.mockRejectedValueOnce(new Error("offline"));
  renderOffice(session, { initialPath: "/shifts" });
  expect(await screen.findByText(/Не удалось загрузить часть смен/)).toBeTruthy();
  expect(await screen.findByText(PLANNED.number)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(screen.queryByText(/Не удалось загрузить часть смен/)).toBeNull());
  expect(session.api.listCloudShifts).toHaveBeenCalledTimes(2);
  expect(session.api.listShifts).toHaveBeenCalledTimes(1);
});
