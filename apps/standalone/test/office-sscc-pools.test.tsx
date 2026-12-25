import {
  buildAutonomStockLabelTemplates,
  buildSscc,
  buildStockLotNumberLabelVariants,
  decodeMonoRaster,
  mmToDots,
} from "@markiro/domain";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { rasterizeDriverText } from "../src/labels/rasterizer.js";
import { poolFields, poolTemplate, simpleSscc } from "../src/office/sscc/pool-print.js";
import { poolDetailSchema, type PoolDetail } from "../src/host/pools.js";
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
import {
  ACTIVE,
  BOX_58,
  MILK,
  MILK_BOX,
  PALLET,
  PLANNED,
  HANDHELD_ID,
  NORTH,
  shiftsSession,
} from "./support/shifts.js";

vi.mock(import("../src/labels/rasterizer.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  rasterizeDriverText: vi.fn(async () => ({
    hex: "FF",
    totalBytes: 1,
    bytesPerRow: 1,
    width: 8,
    height: 1,
  })),
}));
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
  number: "P26001",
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
const device = {
  id: HANDHELD_ID,
  name: "ТСД 1",
  lineName: "Розлив",
  kind: "handheld" as const,
  lineId: shift.lineId,
};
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
  await act(async () => {
    fireEvent.click(button);
  });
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
    localStorage.removeItem("markiro.office.labelOutput.v1:Этикетки");
    localStorage.removeItem("markiro.office.labelOutput.v1:Склад");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it("names the roll consistently on the list, card and export, with a direct print action", async () => {
    const session = setup(shift, [pool]);
    renderOffice(session, { initialPath: "/shifts/pools" });
    await press(/Открыть пул P26001/);
    expect(await screen.findByText("Пул P26001")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Печать на принтере" })).toBeTruthy();
    await press("Выгрузить этикетки");
    expect(await screen.findByText(/Выгрузить этикетки · P26001/)).toBeTruthy();
    expect(screen.queryByText(/de51a487/)).toBeNull();
  });
  it("pairs the printed number with its folder prefix only for a year with lost history", async () => {
    const restored = { ...pool, useIdForExport: true };
    const session = setup(shift, [restored]);
    session.api.getPool.mockResolvedValue(restored);
    renderOffice(session, { initialPath: "/shifts/pools" });
    await press(/Открыть пул P26001 · de51a487/);
    expect(await screen.findByText("Пул P26001 · de51a487")).toBeTruthy();
    await press("Выгрузить этикетки");
    expect(await screen.findByText(/Выгрузить этикетки · P26001 · de51a487/)).toBeTruthy();
  });
  function printer(failAt = 0, rejectCheck = 0, dpi = 203) {
    let checked = 0;
    const pages: { queue: string; payloadBase64: string; documentName: string }[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const invoke = vi.fn(
      async (
        command: string,
        body: Uint8Array,
        options?: { headers: { "x-markiro-print": string } },
      ) => {
        if (command === "supports_windows_printing") return true;
        if (command === "list_usb_printers")
          return [
            { name: "Этикетки", port: "USB001" },
            { name: "Склад", port: "USB002" },
          ];
        if (command === "chz_order_printer_dpi") return dpi;
        if (command === "chz_order_check_print_label") {
          if (++checked === rejectCheck) throw new Error("geometry_mismatch");
          return null;
        }
        if (command === "print_windows_raster_binary" && options) {
          const args: { queue: string; documentName: string } = JSON.parse(
            Buffer.from(options.headers["x-markiro-print"], "base64").toString("utf8"),
          );
          pages.push({ ...args, payloadBase64: Buffer.from(body).toString("base64") });
          if (pages.length === failAt) throw new Error("driver timeout");
          return {
            ok: true,
            receipt: { queue: args.queue, jobId: pages.length, documentName: args.documentName },
          };
        }
        throw new Error(command);
      },
    );
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    return { pages, invoke };
  }
  it("requires a real GS1-128 and rejects layouts with missing product data", () => {
    const spec = simpleSscc("compact");
    expect(poolTemplate(spec)).toEqual(spec);
    expect(
      poolTemplate({ ...spec, elements: spec.elements.filter((e) => e.kind !== "barcode") }),
    ).toBeNull();
    expect(
      poolTemplate({
        ...spec,
        elements: spec.elements.map((e) =>
          e.kind === "field" ? { ...e, field: "product.name" } : e,
        ),
      }),
    ).toBeNull();
  });
  it("does not print a caption conditional on a lot without the shift data", () => {
    const spec = simpleSscc("compact");
    const caption = {
      kind: "text",
      id: "lot-caption",
      text: "Партия",
      xMm: 1,
      yMm: 1,
      fontSizePt: 5,
      when: { field: "shift.lotNumber", op: "present" },
    };
    const conditional = { ...spec, elements: [...spec.elements, caption] };
    expect(poolTemplate(conditional, "box", label)).not.toBeNull();
    expect(poolTemplate(conditional, "box", null)).toBeNull();
  });
  const dedicated = {
    ...shift,
    productId: MILK.id,
    boxTemplateId: MILK_BOX.id,
    palletsEnabled: true,
    palletTemplateId: PALLET.id,
    palletBoxCapacity: 40,
    lotNumber: "A123",
    counterpartyId: NORTH.id,
    ssccPool: { source: "shift", order: "PBM" },
  } satisfies OfficeShift;
  const label = {
    number: dedicated.number,
    product: { ...MILK, chzProductGroupCode: 8 },
    productionDate: dedicated.productionDate,
    boxCapacity: dedicated.boxCapacity,
    palletBoxCapacity: dedicated.palletBoxCapacity,
    boxTemplateId: MILK_BOX.id,
    palletTemplateId: PALLET.id,
    lotNumber: dedicated.lotNumber,
    counterpartyName: NORTH.name,
    logo: null,
  };
  const linked = { ...pool, shiftId: dedicated.id, shiftLabel: label, hasShiftLabel: true };
  const stock = [
    ...buildAutonomStockLabelTemplates(),
    ...buildStockLotNumberLabelVariants(),
  ].filter((template) => template.purpose !== "product_duplicate");
  it("accepts every production box and pallet layout only with saved shift data", () => {
    expect(stock).toHaveLength(38);
    for (const { purpose, spec, name } of stock) {
      if (purpose === "product_duplicate") throw new Error(name);
      expect(poolTemplate(spec, purpose, null), name).toBeNull();
      expect(poolTemplate(spec, purpose, label), name).toEqual(spec);
    }
  });
  it("distinguishes rolls with saved shift labels before opening a pool of the same shift", async () => {
    const saved = poolDetailSchema.parse(linked);
    const legacy = poolDetailSchema.parse({
      ...linked,
      id: crypto.randomUUID(),
      number: "P26002",
      shiftLabel: null,
      hasShiftLabel: false,
    });
    const session = setup(dedicated, [saved, legacy]);
    renderOffice(session, { initialPath: "/shifts?shift=" + dedicated.id + "&tab=pools" });
    await screen.findByRole("button", { name: /Открыть пул P26001/ });
    expect(screen.getByText("С данными смены").closest("tr")?.textContent).toContain("P26001");
    expect(screen.getByText("Только SSCC").closest("tr")?.textContent).toContain("P26002");
    expect(session.api.getPool).not.toHaveBeenCalled();
  });
  it("still opens a planned pool after the product category is cleared", () => {
    const product = { ...label.product, chzProductGroupCode: null };
    const roll = poolDetailSchema.parse({ ...linked, shiftLabel: { ...label, product } });
    expect(roll.shiftLabel?.product.chzProductGroupCode).toBeNull();
  });
  it("uses the declared production day, inclusive shelf life, lot and full planned capacity", () => {
    const parsed = poolDetailSchema.parse(linked);
    const shiftLabel = parsed.shiftLabel ?? null;
    expect(poolFields(shiftLabel, "box", box)).toMatchObject({
      sscc: box,
      "product.name": MILK.name,
      "product.printName": MILK.printName,
      "product.gtin": MILK.gtin14,
      "shift.no": dedicated.number,
      "shift.lotNumber": "A123",
      "counterparty.name": NORTH.name,
      date: "09.10.2026",
      expiry: "18.10.2026",
      qty: "12",
      "qty.boxes": "",
      operator: "",
      "km.code": "",
    });
    expect(poolFields(shiftLabel, "pallet", pallet)).toMatchObject({
      sscc: pallet,
      qty: "480",
      "qty.boxes": "40",
    });
    expect(poolFields(null, "box", box)).toMatchObject({
      sscc: box,
      date: "",
      qty: "",
      "product.name": "",
      "shift.no": "",
    });
  });
  it("refuses a template that needs unavailable data, including an operator or unit code", () => {
    const base = simpleSscc("compact");
    const spec = (field: string) => ({
      ...base,
      elements: base.elements.map((e) => (e.kind === "field" ? { ...e, field } : e)),
    });
    for (const field of ["qty.boxes", "operator", "km.code"])
      expect(poolTemplate(spec(field), "box", label)).toBeNull();
    expect(poolTemplate(spec("qty.boxes"), "pallet", label)).not.toBeNull();
    expect(poolTemplate(spec("product.name"), "box", null)).toBeNull();
  });
  async function openShiftRoll(roll: PoolDetail = linked) {
    const session = setup(dedicated, [roll]);
    session.api.getPool.mockResolvedValue(roll);
    session.api.getTemplate.mockImplementation(async (_token, id) => {
      const base = simpleSscc(id === PALLET.id ? "wide" : "compact");
      return {
        ...(id === PALLET.id ? PALLET : MILK_BOX),
        spec: {
          ...base,
          elements: base.elements.map((e) =>
            e.kind === "field"
              ? { ...e, field: id === PALLET.id ? "qty.boxes" : "product.printName" }
              : e,
          ),
        },
      };
    });
    renderOffice(session, { initialPath: "/shifts?shift=" + dedicated.id + "&tab=pools" });
    await press(/Открыть пул/);
    await press("Печать на принтере");
    return session;
  }
  it("uses the frozen layouts even after the templates have changed in the catalog", async () => {
    const { pages } = printer();
    // Frozen layouts also exist on versions before the list had a snapshot flag.
    const roll = poolDetailSchema.parse({
      ...pool,
      shiftId: dedicated.id,
      shiftLabel: {
        ...label,
        boxTemplate: { ...MILK_BOX, name: "Короб при выдаче", spec: simpleSscc("compact") },
        palletTemplate: { ...PALLET, name: "Палета при выдаче", spec: simpleSscc("wide") },
      },
    });
    const session = await openShiftRoll(roll);
    const boxSelect = await screen.findByRole("combobox", { name: "Шаблон короба" });
    const palletSelect = await screen.findByRole("combobox", { name: "Шаблон палеты" });
    expect(boxSelect.textContent).toContain("Короб при выдаче");
    expect(palletSelect.textContent).toContain("Палета при выдаче");
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 3/);
    expect(pages).toHaveLength(3);
    expect(session.api.getTemplate).not.toHaveBeenCalled();
  });
  it("asks the operator to choose SSCC-only printing when a legacy roll has no snapshot", async () => {
    const { pages } = printer();
    const session = await openShiftRoll({ ...linked, hasShiftLabel: false, shiftLabel: null });
    await screen.findByText(/только SSCC/);
    for (const name of ["Шаблон короба", "Шаблон палеты"]) {
      const control = screen.getByRole("combobox", { name });
      expect(control.textContent).not.toContain("58 × 40");
      expect(optionPairsOn(control)).not.toContainEqual([BOX_58.id, BOX_58.name]);
      expect(optionPairsOn(control)).not.toContainEqual([PALLET.id, PALLET.name]);
    }
    expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
      "disabled",
      true,
    );
    chooseValue("Шаблон короба", "compact");
    chooseValue("Шаблон палеты", "wide");
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 3/);
    expect(pages).toHaveLength(3);
    expect(session.api.getTemplate).not.toHaveBeenCalled();
  });
  it("does not print from current catalog data returned by old hosts without evidence of issue", async () => {
    const { pages } = printer();
    const session = await openShiftRoll({ ...pool, shiftId: dedicated.id, shiftLabel: label });
    await screen.findByText(/Обновите Автоном на компьютере с базой/);
    expect(screen.queryByText(/Плановая вместимость/)).toBeNull();
    expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(session.api.getTemplate).not.toHaveBeenCalled();
    expect(pages).toHaveLength(0);
  });
  it("rejects loss of snapshot confirmation between preview and print", async () => {
    const { pages } = printer();
    const session = await openShiftRoll();
    session.api.getPool.mockResolvedValue({ ...linked, hasShiftLabel: false });
    await press("Отправить на печать");
    await screen.findByText(/Изменились данные пула, смены или шаблона/);
    expect(pages).toHaveLength(0);
  });
  it("prints the 58×40 stock box without dates and the saved pallet using the issued product", async () => {
    const { pages } = printer();
    const layout = stock.find((s) => s.name === "Коробка 58×40 без дат");
    if (!layout) throw new Error("Missing standard box");
    const boxTemplate = { ...BOX_58, name: layout.name, spec: layout.spec };
    const frozen = {
      ...label,
      product: { ...label.product, name: "Товар при выпуске", egaisCode: "1234567890123456789" },
      boxTemplate: { ...MILK_BOX, spec: simpleSscc("wide") },
      palletTemplate: { ...PALLET, spec: simpleSscc("wide") },
    };
    const roll = poolDetailSchema.parse({ ...linked, shiftLabel: frozen });
    const session = setup(dedicated, [roll]);
    session.api.getPool.mockResolvedValue(roll);
    session.api.listTemplates.mockResolvedValue([boxTemplate, PALLET]);
    session.api.getTemplate.mockResolvedValue(boxTemplate);
    renderOffice(session, { initialPath: "/shifts?shift=" + dedicated.id + "&tab=pools" });
    await press(/Открыть пул/);
    await press("Печать на принтере");
    const select = await screen.findByRole("combobox", { name: "Шаблон короба" });
    await waitFor(() => expect(optionPairsOn(select)).toContainEqual([BOX_58.id, layout.name]));
    chooseValueOn(select, BOX_58.id);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    vi.mocked(rasterizeDriverText).mockClear();
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 3/);
    expect(pages).toHaveLength(3);
    const texts = vi.mocked(rasterizeDriverText).mock.calls.map(([text]) => text);
    expect(texts).toContain("Товар при выпуске");
    expect(texts).not.toContain(MILK.name);
    expect(texts).toContain(frozen.product.egaisCode);
  });
  it("uses the shift templates, previews both kinds and sends the planned figures in roll order", async () => {
    const { pages, invoke } = printer();
    await openShiftRoll();
    const boxSelect = await screen.findByRole("combobox", { name: "Шаблон короба" });
    const palletSelect = await screen.findByRole("combobox", { name: "Шаблон палеты" });
    await waitFor(() => expect(boxSelect.textContent).toContain(MILK_BOX.name));
    expect(palletSelect.textContent).toContain(PALLET.name);
    expect(optionPairsOn(boxSelect)).not.toContainEqual([PALLET.id, PALLET.name]);
    expect(optionPairsOn(palletSelect)).not.toContainEqual([MILK_BOX.id, MILK_BOX.name]);
    await screen.findByText(/Плановая вместимость/);
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: /Печать на принтере/ })).getAllByRole("img"),
      ).toHaveLength(2),
    );
    expect(
      invoke.mock.calls.filter(([name]) => name === "chz_order_check_print_label"),
    ).toHaveLength(2);
    vi.mocked(rasterizeDriverText).mockClear();
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 3/);
    expect(vi.mocked(rasterizeDriverText).mock.calls.map(([text]) => text)).toEqual([
      "40 кор.",
      "40 кор.",
      MILK.printName,
    ]);
    expect(pages[0]?.payloadBase64).toBe(pages[1]?.payloadBase64);
    expect(pages[2]?.payloadBase64).not.toBe(pages[0]?.payloadBase64);
  });
  it.each(["box", "pallet"] as const)(
    "checks and prints only the generated %s template",
    async (kind) => {
      const { pages, invoke } = printer();
      const isBox = kind === "box";
      const session = await openShiftRoll({
        ...linked,
        boxes: isBox ? 1 : 0,
        freeBoxes: isBox ? 1 : 0,
        pallets: isBox ? 0 : 1,
        freePallets: isBox ? 0 : 1,
        copies: isBox ? 0 : 2,
        items: pool.items
          .filter((item) => item.kind === kind)
          .map((item) => ({ ...item, position: 1 })),
      });
      const wanted = isBox ? MILK_BOX : PALLET;
      const select = await screen.findByRole("combobox", {
        name: isBox ? "Шаблон короба" : "Шаблон палеты",
      });
      await waitFor(() => expect(select.textContent).toContain(wanted.name));
      expect(
        screen.queryByRole("combobox", { name: isBox ? "Шаблон палеты" : "Шаблон короба" }),
      ).toBeNull();
      await press("Отправить на печать");
      await screen.findByText(/В очередь отправлено/);
      expect(pages).toHaveLength(isBox ? 1 : 2);
      expect(
        invoke.mock.calls.filter(([name]) => name === "chz_order_check_print_label"),
      ).toHaveLength(1);
      expect(session.api.getTemplate.mock.calls.map(([, id]) => id)).toEqual([
        wanted.id,
        wanted.id,
      ]);
    },
  );
  it("stops the entire kit if the other label does not fit the printer", async () => {
    const { pages } = printer(0, 2);
    await openShiftRoll();
    await screen.findByText(/Не удалось подготовить этикетку/);
    expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(pages).toHaveLength(0);
  });
  it("rejects a changed production date before printing either part of a kit", async () => {
    const { pages } = printer();
    const session = await openShiftRoll();
    session.api.getPool.mockResolvedValue({
      ...linked,
      shiftLabel: { ...label, productionDate: "2026-10-12" },
    });
    await press("Отправить на печать");
    await screen.findByText(/Изменились данные пула, смены или шаблона/);
    expect(pages).toHaveLength(0);
  });
  it("keeps a general pool opened from a shift free of shift data", async () => {
    printer();
    const current = {
      ...dedicated,
      ssccPool: { ...dedicated.ssccPool, source: "general" as const },
    };
    const session = setup(current, [pool]);
    renderOffice(session, { initialPath: "/shifts?shift=" + current.id + "&tab=pools" });
    await press(/Открыть пул/);
    await press("Печать на принтере");
    expect((await screen.findByRole("combobox", { name: "Шаблон короба" })).textContent).toContain(
      "58 × 40",
    );
    expect(screen.queryByText(/Плановая вместимость/)).toBeNull();
    expect(
      optionPairsOn(screen.getByRole("combobox", { name: "Шаблон короба" })),
    ).not.toContainEqual([BOX_58.id, BOX_58.name]);
    expect(
      optionPairsOn(screen.getByRole("combobox", { name: "Шаблон палеты" })),
    ).not.toContainEqual([PALLET.id, PALLET.name]);
    expect(session.api.getTemplate).not.toHaveBeenCalled();
  });
  it.each([
    ["portrait75", 203, 3],
    ["portrait75", 300, 4],
    ["landscape75", 203, 5],
    ["landscape75", 300, 7],
  ] as const)(
    "centres %s at %i dpi using %i-dot modules and both quiet zones",
    (size, dpi, dots) => {
      const spec = simpleSscc(size, dpi);
      const barcode = spec.elements.find((element) => element.kind === "barcode");
      if (!barcode?.moduleWidthMm) throw new Error("Missing GS1-128");
      expect(barcode.moduleWidthMm).toBeCloseTo((dots * 25.4) / dpi, 4);
      const left = mmToDots(barcode.xMm, dpi);
      const right = mmToDots(spec.widthMm, dpi) - left - 156 * dots;
      expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
      expect(Math.min(left, right)).toBeGreaterThanOrEqual(mmToDots(4, dpi) + 10 * dots);
    },
  );
  it.each([203, 300] as const)(
    "previews and prints both SSCC orientations on a 75 mm roll at %i dpi",
    async (dpi) => {
      const { pages, invoke } = printer(0, 0, dpi);
      await openRoll();
      await press("Печать на принтере");
      chooseValue("Шаблон короба", "portrait75");
      chooseValue("Шаблон палеты", "landscape75");
      await press("Отправить на печать");
      await screen.findByText(/В очередь отправлено: 3/);
      const proofs = invoke.mock.calls
        .filter(([cmd]) => cmd === "chz_order_check_print_label")
        .map(([, body]) => body);
      expect(pages).toHaveLength(3);
      expect(pages[0]?.payloadBase64).toBe(pages[1]?.payloadBase64);
      for (const [index, page] of pages.entries()) {
        expect(page).not.toHaveProperty("raw");
        expect(proofs).toContainEqual({ queue: page.queue, payload: page.payloadBase64 });
        const label = decodeMonoRaster(Uint8Array.from(Buffer.from(page.payloadBase64, "base64")));
        expect(label).toMatchObject({
          widthMm: 75,
          heightMm: 120,
          dpi,
          widthDots: mmToDots(75, dpi),
          heightDots: mmToDots(120, dpi),
        });
        const { left, right, top, bottom } = label.requiredBounds;
        expect(right - left > bottom - top).toBe(index === 2);
      }
    },
  );
  it("binds the output mode to the selected Windows queue and requires the printer language", async () => {
    const { pages } = printer();
    await openRoll();
    await press("Печать на принтере");
    const send = screen.getByRole("button", { name: "Отправить на печать" });
    await waitFor(() => expect(send).toHaveProperty("disabled", false));
    chooseValue("Выдача этикетки", "cutter");
    expect(send).toHaveProperty("disabled", true);
    chooseValue("Язык принтера", "tspl");
    expect(send).toHaveProperty("disabled", false);
    chooseValue("Принтер Windows", "Склад");
    expect(screen.queryByRole("combobox", { name: "Язык принтера" })).toBeNull();
    chooseValue("Выдача этикетки", "peel");
    chooseValue("Язык принтера", "zpl");
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 3/);
    expect(pages).toHaveLength(3);
    for (const page of pages)
      expect(page).toMatchObject({ queue: "Склад", raw: { language: "zpl", outputMode: "peel" } });
    await press("Печать на принтере");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(screen.queryByRole("combobox", { name: "Язык принтера" })).toBeNull();
    chooseValue("Принтер Windows", "Склад");
    expect(screen.getByRole("combobox", { name: "Выдача этикетки" }).textContent).toContain(
      "С отделителем",
    );
    expect(screen.getByRole("combobox", { name: "Язык принтера" }).textContent).toContain("ZPL");
  });
  it("sends only the chosen range with the wide label", async () => {
    const { pages } = printer();
    await openRoll();
    await press("Печать на принтере");
    change("Первая позиция", "3");
    expect(screen.queryByRole("combobox", { name: "Шаблон палеты" })).toBeNull();
    chooseValue("Шаблон короба", "wide");
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 1/);
    expect(pages).toHaveLength(1);
  });
  it("checks a saved layout revision again before sending any pages", async () => {
    const { pages } = printer();
    const session = await openRoll();
    const template = { ...MILK_BOX, spec: simpleSscc("compact") };
    session.api.getTemplate.mockResolvedValue(template);
    await press("Печать на принтере");
    const trigger = await screen.findByRole("combobox", { name: "Шаблон короба" });
    await waitFor(() =>
      expect(optionPairsOn(trigger)).toContainEqual([MILK_BOX.id, MILK_BOX.name]),
    );
    chooseValueOn(trigger, MILK_BOX.id);
    await waitFor(() =>
      expect(session.api.getTemplate).toHaveBeenCalledWith(expect.anything(), MILK_BOX.id),
    );
    session.api.getTemplate.mockResolvedValue({ ...template, rev: template.rev + 1 });
    await press("Отправить на печать");
    await screen.findByText(/Изменились данные пула, смены или шаблона/);
    expect(pages).toHaveLength(0);
  });
  it("filters copies by field dependencies while keeping a custom SSCC-only layout", async () => {
    printer();
    const session = await openRoll();
    const copy = { ...BOX_58, name: "Копия без дат", stock: false, requiresShiftData: true };
    const plain = { ...MILK_BOX, name: "Только штрихкод", requiresShiftData: false };
    session.api.listTemplates.mockResolvedValue([copy, plain]);
    await press("Печать на принтере");
    const control = await screen.findByRole("combobox", { name: "Шаблон короба" });
    await waitFor(() => expect(optionPairsOn(control)).toContainEqual([plain.id, plain.name]));
    expect(optionPairsOn(control)).not.toContainEqual([copy.id, copy.name]);
    expect(session.api.getTemplate).not.toHaveBeenCalled();
  });
  it("sends a kit in roll order to the chosen driver and waits for physical confirmation", async () => {
    const { pages, invoke } = printer();
    const session = await openRoll();
    await press("Печать на принтере");
    await waitFor(() =>
      expect(
        optionPairsOn(screen.getByRole("combobox", { name: "Принтер Windows" })),
      ).toContainEqual(["Склад", "Склад"]),
    );
    chooseValue("Принтер Windows", "Склад");
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 3/);
    expect(invoke.mock.calls.some(([cmd]) => cmd === "chz_order_check_print_label")).toBe(true);
    expect(pages.map((p) => p.queue)).toEqual(["Склад", "Склад", "Склад"]);
    expect(pages[0]?.payloadBase64).toBe(pages[1]?.payloadBase64);
    expect(pages[2]?.payloadBase64).not.toBe(pages[0]?.payloadBase64);
    expect(session.api.changePool).not.toHaveBeenCalled();
    expect(session.api.issuePool).not.toHaveBeenCalled();
  });
  it("reprints only one pallet label after an audit, even for a two-copy kit", async () => {
    const { pages } = printer();
    const session = await openRoll();
    await press("Повторить " + pallet);
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Печать на принтере" }),
    );
    expect(await screen.findByRole("combobox", { name: "Шаблон палеты" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Шаблон короба" })).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    chooseValue("Выдача этикетки", "normal");
    chooseValue("Язык принтера", "tspl");
    await press("Отправить на печать");
    await screen.findByText(/В очередь отправлено: 1/);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ raw: { language: "tspl", outputMode: "normal" } });
    expect(session.api.changePool).toHaveBeenCalledExactlyOnceWith(expect.anything(), pool.id, {
      action: "reprint",
      sscc: pallet,
    });
  });
  it("stops a roll on an uncertain driver result without resending or advancing the counter", async () => {
    const { pages } = printer(2);
    const session = await openRoll();
    await press("Печать на принтере");
    await press("Отправить на печать");
    await screen.findByText(/Проверьте позицию 2/);
    expect(pages).toHaveLength(2);
    expect(session.api.changePool).not.toHaveBeenCalled();
  });
  it("refuses a stale range when another office spoiled the code", async () => {
    const { pages } = printer();
    const session = await openRoll();
    await press("Печать на принтере");
    session.api.getPool.mockResolvedValue({
      ...pool,
      items: pool.items.map((item) => ({ ...item, status: "spoiled" as const })),
    });
    await press("Отправить на печать");
    await screen.findByText(/Изменились данные пула, смены или шаблона/);
    expect(pages).toHaveLength(0);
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
    expect(await screen.findByLabelText("Коробов на палете")).toHaveProperty("value", "56");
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
    expect(optionPairsOn(screen.getByRole("combobox", { name: "Устройство" }))).toContainEqual([
      HANDHELD_ID,
      "ТСД 1 · Розлив",
    ]);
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
