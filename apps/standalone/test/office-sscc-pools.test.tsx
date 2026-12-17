import { buildSscc } from "@markiro/domain";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PoolDetail } from "../src/host/pools.js";
import { HostError } from "../src/host/client.js";
import type { OfficeShift } from "../src/host/protocol.js";
import { shiftCreate, shiftUpdate } from "../src/host/requests.js";
import {
  shiftFields,
  shiftFieldsSchema,
  toShiftChange,
  toShiftInput,
} from "../src/office/shifts/shift-form.js";
import { poolError } from "../src/office/sscc/pool-model.js";
import * as rolls from "../src/office/exports/sscc-roll.js";
import { renderOffice, SSCC_STATE, TECHNOLOGIST } from "./support/office.js";
import { exportRows } from "./support/export-rows.js";
import { chooseValue, optionPairsOn, chooseValueOn } from "./support/select.js";
import { ACTIVE, PLANNED, HANDHELD_ID, NORTH, shiftsSession } from "./support/shifts.js";

const prefix = SSCC_STATE.currentIssuerPrefix;
const box = buildSscc(0, prefix, 1);
const pallet = buildSscc(1, prefix, 0);
const shift: OfficeShift = {
  ...PLANNED,
  ssccPool: { source: "shift", order: "BM" },
  plannedQty: 1440,
  boxCapacity: 12,
};
const pool: PoolDetail = {
  id: "de51a487-2650-4043-97ac-f014941ca12f",
  createdAt: "2026-10-15T12:34:56Z",
  counterpartyId: null,
  shiftId: null,
  issuerPrefix: prefix,
  boxExtension: 0,
  palletExtension: 1,
  boxes: 1,
  pallets: 1,
  copies: 2,
  printed: 0,
  freeBoxes: 1,
  freePallets: 1,
  used: 0,
  items: [
    { sscc: pallet, kind: "pallet", position: 1, status: "free", deviceId: null },
    { sscc: box, kind: "box", position: 3, status: "free", deviceId: null },
  ],
};
const device = { id: HANDHELD_ID, name: "ТСД 1", kind: "handheld" as const, lineId: shift.lineId };
const saved = { segments: ["SSCC"], path: "/SSCC", files: ["SSCC.pdf"] };
function setup(current = shift, existing: PoolDetail[] = []) {
  const session = shiftsSession([current], TECHNOLOGIST);
  session.api.listPools.mockResolvedValue({ pools: existing, devices: [device] });
  session.api.getPool.mockResolvedValue(pool);
  session.api.getSscc.mockResolvedValue(SSCC_STATE);
  session.api.issuePool.mockResolvedValue(pool);
  session.api.changePool.mockResolvedValue(pool);
  return session;
}
async function press(name: string | RegExp) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
}
function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
async function openRoll() {
  const session = setup(shift, [pool]);
  renderOffice(session, { initialPath: "/sscc?tab=pools" });
  await press(/Открыть пул/);
  await screen.findByText(box);
  return session;
}
describe("office preprinted SSCC", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("replenishes an active dedicated roll by the missing 20 boxes, excluding general stock", async () => {
    const current = { ...shift, status: "active" as const };
    const session = setup(current, [
      pool,
      {
        ...pool,
        id: HANDHELD_ID,
        shiftId: current.id,
        boxes: 100,
        pallets: 0,
        copies: 0,
        used: 100,
        freeBoxes: 0,
        freePallets: 0,
      },
    ]);
    renderOffice(session, { initialPath: "/shifts?shift=" + current.id + "&tab=pools" });
    await press("Выпустить ещё");
    expect(await screen.findByLabelText("Количество коробов")).toHaveProperty("value", "20");
    expect(screen.queryByLabelText("Копий на палету")).toBeNull();
    await press("Проверить выпуск");
    await press("Выпустить 20 SSCC");
    await waitFor(() =>
      expect(session.api.issuePool).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ shiftId: current.id, boxes: 20, pallets: 0, copies: 0 }),
      ),
    );
  });
  it("checks physical and unique limits independently and can issue only pallet copies", async () => {
    const session = setup();
    renderOffice(session, { initialPath: "/sscc?tab=pools" });
    await press("Создать общий пул");
    fireEvent.click(await screen.findByRole("radio", { name: "Только палеты" }));
    expect(screen.queryByLabelText("Коробов на палете")).toBeNull();
    change("Копий на палету", "10");
    change("Палет", "10001");
    expect(screen.getByRole("button", { name: "Проверить выпуск" })).toHaveProperty(
      "disabled",
      true,
    );
    change("Палет", "10000");
    expect(screen.getByRole("button", { name: "Проверить выпуск" })).toHaveProperty(
      "disabled",
      false,
    );
    change("Копий на палету", "1");
    change("Палет", "50001");
    expect(screen.getByRole("button", { name: "Проверить выпуск" })).toHaveProperty(
      "disabled",
      true,
    );
    change("Копий на палету", "2");
    change("Палет", "3");
    await press("Проверить выпуск");
    const confirmation = screen.getByRole("dialog", { name: "Выпустить 3 SSCC?" });
    expect(confirmation.classList.contains("mk-side-panel")).toBe(true);
    expect(screen.queryByRole("button", { name: "Проверить выпуск" })).toBeNull();
    expect(session.api.issuePool).not.toHaveBeenCalled();
    await press("К параметрам");
    expect(screen.getByLabelText("Палет")).toHaveProperty("value", "3");
    await press("Проверить выпуск");
    await press("Выпустить 3 SSCC");
    await waitFor(() =>
      expect(session.api.issuePool).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ shiftId: null, boxes: 0, pallets: 3, copies: 2 }),
      ),
    );
  });
  it("allocates only compatible boxes of a mixed general roll to a planned box-only shift", async () => {
    const current: OfficeShift = { ...shift, ssccPool: { source: "general", order: "BM" } };
    const session = setup(current, [pool]);
    renderOffice(session, { initialPath: "/shifts?shift=" + current.id + "&tab=pools" });
    await press(/Открыть пул/);
    await press("Выделить для устройства");
    await screen.findByLabelText("Первая позиция");
    chooseValue("Устройство", HANDHELD_ID);
    change("Последняя позиция", "3");
    expect(screen.getByRole("button", { name: "Выделить диапазон" })).toHaveProperty(
      "disabled",
      true,
    );
    change("Первая позиция", "3");
    await press("Выделить диапазон");
    await waitFor(() =>
      expect(session.api.changePool).toHaveBeenCalledWith(expect.anything(), pool.id, {
        action: "assign",
        deviceId: HANDHELD_ID,
        from: 3,
        to: 3,
        shiftId: current.id,
      }),
    );
  });
  it.each([
    ["restore_pending", "restorePending"],
    ["sscc_exhausted", "notEnough"],
    ["sscc_pool_stale", "stale"],
    ["sscc_pool_mismatch", "mismatch"],
    ["sscc_pool_taken", "taken"],
    ["sscc_pool_spoiled", "spoiled"],
  ])("explains the host refusal %s", (code, key) => {
    const error = new HostError({ kind: "api", code, status: 409, message: "", details: {} });
    expect(poolError(error)).toBe("office.pools." + key);
  });
  it.each([true, false])(
    "exports only a closed shift's factual labels, pallets=%s",
    async (withPallets) => {
      const save = vi.spyOn(rolls, "saveActualRoll").mockResolvedValue(saved);
      const rows = exportRows();
      rows.shift.palletsEnabled = withPallets;
      rows.boxes = rows.boxes
        .filter((b) => b.closedAt !== null)
        .map((b, index) => ({
          ...b,
          sscc: buildSscc(0, prefix, index + 1),
          palletId: withPallets ? b.palletId : null,
        }));
      rows.pallets = withPallets ? rows.pallets.map((p) => ({ ...p, sscc: pallet })) : [];
      const closed = {
        ...ACTIVE,
        id: rows.shift.id,
        status: "closed" as const,
        palletsEnabled: withPallets,
        totals: {
          ...ACTIVE.totals,
          openBoxes: 0,
          openPallets: 0,
          closedBoxes: 2,
          acceptedUnits: 3,
          unitsInClosedBoxes: 3,
        },
      };
      const session = setup(closed);
      session.api.getShiftExportSource.mockResolvedValue(rows);
      session.api.listShiftPallets.mockResolvedValue([]);
      renderOffice(session, { initialPath: "/shifts?shift=" + closed.id });
      await press("Выгрузка");
      await press("Этикетки по факту сборки");
      await screen.findByText("Страниц в PDF · " + (withPallets ? 4 : 2));
      if (!withPallets) expect(screen.queryByLabelText("Копий на палету")).toBeNull();
      await press("Сохранить PDF");
      await screen.findByText(/Файлы сохранены в/);
      expect(save).toHaveBeenCalledWith(expect.anything(), rows, withPallets ? 2 : 0);
      expect(session.api.getShiftExportSource).toHaveBeenCalledTimes(2);
      expect(session.api.getPool).not.toHaveBeenCalled();
    },
  );
  it("refuses a late conflict when saving actual labels", async () => {
    const rows = exportRows();
    rows.boxes = rows.boxes
      .filter((b) => b.closedAt !== null)
      .map((b, index) => ({ ...b, sscc: buildSscc(0, prefix, index + 1), palletId: null }));
    rows.pallets = [];
    rows.shift.palletsEnabled = false;
    const closed = {
      ...ACTIVE,
      id: rows.shift.id,
      status: "closed" as const,
      totals: {
        ...ACTIVE.totals,
        openBoxes: 0,
        openPallets: 0,
        closedBoxes: 2,
        acceptedUnits: 3,
        unitsInClosedBoxes: 3,
      },
    };
    const session = setup(closed);
    session.api.getShiftExportSource.mockResolvedValue(rows);
    const save = vi.spyOn(rolls, "saveActualRoll").mockResolvedValue(saved);
    renderOffice(session, { initialPath: "/shifts?shift=" + closed.id });
    await press("Выгрузка");
    await press("Этикетки по факту сборки");
    await screen.findByText("Страниц в PDF · 2");
    session.api.listConflicts.mockResolvedValue({ items: [], total: 1, page: 1, pageCount: 1 });
    await press("Сохранить PDF");
    await screen.findByText(/разберите конфликты/);
    expect(save).not.toHaveBeenCalled();
  });
  it("retains planned policy, limits it to aggregation and explicitly clears it on edit", () => {
    const fields = shiftFieldsSchema.parse(shiftFields(shift));
    expect(shiftCreate(toShiftInput(fields)).ssccPool).toEqual(shift.ssccPool);
    expect(shiftCreate(toShiftInput({ ...fields, palletsEnabled: true })).ssccPool?.order).toBe(
      "PBM",
    );
    expect(shiftUpdate(shift, toShiftChange({ ...fields, ssccPool: null }))).toEqual({
      expectedRev: shift.rev,
      ssccPool: null,
    });
    expect(toShiftChange(fields, "active")).not.toHaveProperty("ssccPool");
    for (const hidden of [
      { ...fields, mode: "validation" as const },
      { ...fields, setAssembly: true },
    ]) {
      expect(shiftCreate(toShiftInput(hidden))).not.toHaveProperty("ssccPool");
      expect(shiftUpdate(shift, toShiftChange(hidden)).ssccPool).toBeNull();
    }
  });
  it("offers a box-only shift its two scan orders and saves the changed order", async () => {
    const session = setup();
    session.api.updateShift.mockResolvedValue(shift);
    renderOffice(session, { initialPath: "/shifts?shift=" + shift.id });
    await press("Изменить смену " + shift.number);
    const order = await screen.findByLabelText("Порядок смены");
    expect(optionPairsOn(order)).toHaveLength(2);
    chooseValueOn(order, "MB");
    await press("Сохранить");
    await waitFor(() =>
      expect(session.api.updateShift).toHaveBeenCalledWith(expect.anything(), shift.id, {
        expectedRev: shift.rev,
        ssccPool: { source: "shift", order: "MB" },
      }),
    );
  });
  it("previews dedicated boxes from a rounded-up plan, no pallet fields, retries a lost reply with the same id", async () => {
    const session = setup({ ...shift, plannedQty: 1439 });
    session.api.issuePool.mockRejectedValueOnce(new Error("lost"));
    renderOffice(session, { initialPath: "/shifts?shift=" + shift.id + "&tab=pools" });
    await press("Создать пул смены");
    expect(await screen.findByLabelText("Количество коробов")).toHaveProperty("value", "120");
    expect(screen.queryByLabelText("Копий на палету")).toBeNull();
    await press("Проверить выпуск");
    const confirmation = screen.getByRole("dialog", { name: "Выпустить 120 SSCC?" });
    expect(confirmation.classList.contains("mk-side-panel")).toBe(true);
    expect(screen.queryByRole("button", { name: "Проверить выпуск" })).toBeNull();
    expect(session.api.issuePool).not.toHaveBeenCalled();
    await press("К параметрам");
    expect(screen.getByLabelText("Количество коробов")).toHaveProperty("value", "120");
    await press("Проверить выпуск");
    await press("Выпустить 120 SSCC");
    await screen.findByText(/Проверьте историю/);
    await press("Выпустить 120 SSCC");
    await waitFor(() => expect(session.api.issuePool).toHaveBeenCalledTimes(2));
    const first = session.api.issuePool.mock.calls[0]?.[1];
    expect(first).toMatchObject({
      shiftId: shift.id,
      boxes: 120,
      pallets: 0,
      copies: 0,
      boxStart: 1,
      issuerPrefix: prefix,
    });
    expect(session.api.issuePool.mock.calls[1]?.[1]).toEqual(first);
  });
  it("uses general pools without letting a shift operator issue into one", async () => {
    const session = setup({ ...shift, ssccPool: { source: "general", order: "MB" } }, [pool]);
    renderOffice(session, { initialPath: "/shifts?shift=" + shift.id + "&tab=pools" });
    expect(await screen.findByRole("link", { name: "Общие пулы" })).toHaveProperty(
      "href",
      expect.stringContaining("/shifts/pools"),
    );
    expect(screen.queryByRole("button", { name: "Создать пул смены" })).toBeNull();
    expect(await screen.findByRole("button", { name: /Открыть пул/ })).toBeTruthy();
  });
  it("previews two whole kits from enabled customer counters and rejects stale previews", async () => {
    const session = setup();
    const issuerPrefix = "4601234";
    session.api.listCounterparties.mockResolvedValue([
      { ...NORTH, sscc: { issuerPrefix, box: 2, pallet: 3 } },
    ]);
    session.api.getSscc.mockResolvedValue({
      ...SSCC_STATE,
      counters: [
        ...SSCC_STATE.counters,
        { issuerPrefix, extension: 2, nextSerial: 260, maxSerial: 371, rev: 1 },
        { issuerPrefix, extension: 3, nextSerial: 0, maxSerial: 1, rev: 1 },
      ],
    });
    session.api.issuePool.mockRejectedValue(
      new HostError({
        kind: "api",
        code: "sscc_pool_stale",
        status: 409,
        message: "stale",
        details: {},
      }),
    );
    renderOffice(session, { initialPath: "/shifts" });
    expect(screen.queryByRole("link", { name: "Облачная история" })).toBeNull();
    expect(await screen.findByRole("link", { name: "Список смен", current: "page" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("link", { name: "Пулы SSCC" }));
    expect(await screen.findByRole("link", { name: "Пулы SSCC", current: "page" })).toBeTruthy();
    await press("Создать общий пул");
    await screen.findByLabelText("Палет");
    chooseValueOn(
      within(screen.getByRole("dialog")).getByRole("combobox", { name: "Владелец SSCC" }),
      NORTH.id,
    );
    change("Палет", "3");
    expect(screen.getByRole("button", { name: "Проверить выпуск" })).toHaveProperty(
      "disabled",
      true,
    );
    change("Палет", "2");
    expect(await screen.findByText(/Этикеток в рулоне · 116/)).toBeTruthy();
    await press("Проверить выпуск");
    expect(screen.getByText(/260…371/)).toBeTruthy();
    await press("Выпустить 114 SSCC");
    await screen.findByText(/Изменились счётчики/);
    expect(session.api.issuePool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        counterpartyId: NORTH.id,
        shiftId: null,
        issuerPrefix,
        boxExtension: 2,
        palletExtension: 3,
        boxStart: 260,
        palletStart: 0,
        pallets: 2,
        boxes: 112,
        copies: 2,
      }),
    );
  });
  it("handles offline warehouse assignment, refusing a split pallet or boxes", async () => {
    const session = await openRoll();
    await press("Выделить для устройства");
    await screen.findByLabelText("Первая позиция");
    chooseValue("Устройство", HANDHELD_ID);
    change("Последняя позиция", "1");
    expect(screen.getByRole("button", { name: "Выделить диапазон" })).toHaveProperty(
      "disabled",
      true,
    );
    change("Последняя позиция", "3");
    expect(screen.getByRole("button", { name: "Выделить диапазон" })).toHaveProperty(
      "disabled",
      true,
    );
    change("Последняя позиция", "2");
    await press("Выделить диапазон");
    await waitFor(() =>
      expect(session.api.changePool).toHaveBeenCalledWith(expect.anything(), pool.id, {
        action: "assign",
        deviceId: HANDHELD_ID,
        from: 1,
        to: 2,
        shiftId: null,
      }),
    );
  });
  it("uses physical positions for progress and resumes from N+1, without issuing again", async () => {
    const save = vi.spyOn(rolls, "saveRoll").mockResolvedValue(saved);
    const session = await openRoll();
    session.api.changePool.mockResolvedValue({ ...pool, printed: 2 });
    session.api.getPool.mockResolvedValue({ ...pool, printed: 2 });
    await press("Отметить печать");
    change("Последняя напечатанная позиция", "2");
    await press("Сохранить результат");
    await press(/Продолжить с позиции 3/);
    await press("Сохранить CSV");
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ id: pool.id }),
        "csv",
        { from: 3 },
      ),
    );
    expect(session.api.changePool).toHaveBeenCalledExactlyOnceWith(expect.anything(), pool.id, {
      action: "printed",
      position: 2,
    });
    expect(session.api.issuePool).not.toHaveBeenCalled();
  });
  it("audits a single repeat with its original number, and confirms spoil separately", async () => {
    const save = vi.spyOn(rolls, "saveRoll").mockResolvedValue(saved);
    const session = await openRoll();
    await press("Повторить " + box);
    await press("Сохранить PDF");
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.anything(), pool, "pdf", { sscc: box }),
    );
    expect(session.api.changePool).toHaveBeenCalledWith(expect.anything(), pool.id, {
      action: "reprint",
      sscc: box,
    });
    await press("Списать " + box);
    await press("Списать SSCC");
    await waitFor(() =>
      expect(session.api.changePool).toHaveBeenCalledWith(expect.anything(), pool.id, {
        action: "spoil",
        sscc: box,
      }),
    );
    expect(session.api.issuePool).not.toHaveBeenCalled();
  });
});
