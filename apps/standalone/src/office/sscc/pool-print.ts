import {
  boxLabelFields,
  palletLabelFields,
  type MonoBitmap,
  type LabelFieldData,
  encodeMonoRaster,
  labelTemplateSpecStrictSchema,
  renderMonoLabel,
  rotateMonoRasterClockwise,
  SSCC_BARCODE_MODULES,
  ssccModuleWidthMm,
  withPrinterDpi,
  type LabelTemplateSpec,
  type RollPosition,
} from "@markiro/domain";
import type { WindowsPrinting } from "../../hardware/hardware.js";
import { rasterizeDriverText } from "../../labels/rasterizer.js";
import { labelLogo, logoFromWire } from "../../labels/logo.js";
import type { PoolDetail, PoolShiftLabel } from "../../host/pools.js";

// Older hosts filled an id-only template reference from the current plan.
// The first hosts to save roll labels included the frozen box layout, before
// the list also exposed hasShiftLabel. A shift id by itself proves neither.
export function savedPoolLabel(pool: PoolDetail): PoolShiftLabel | null {
  if (!pool.shiftId || !pool.shiftLabel) return null;
  const saved = pool.hasShiftLabel ?? !!pool.shiftLabel.boxTemplate;
  return saved ? pool.shiftLabel : null;
}

export function sameRoll(pool: PoolDetail, fresh: PoolDetail) {
  return (
    fresh.id === pool.id &&
    fresh.shiftId === pool.shiftId &&
    !!savedPoolLabel(fresh) === !!savedPoolLabel(pool) &&
    JSON.stringify(fresh.shiftLabel) === JSON.stringify(pool.shiftLabel) &&
    fresh.printed === pool.printed &&
    fresh.copies === pool.copies &&
    fresh.items.length === pool.items.length &&
    fresh.items.every((item, index) => {
      const expected = pool.items[index];
      return (
        item.sscc === expected?.sscc &&
        item.status === expected.status &&
        item.kind === expected.kind &&
        item.deviceId === expected.deviceId &&
        item.position === expected.position
      );
    })
  );
}

// A roll can be issued before the product, production date and package contents are known.
export function poolTemplate(
  input: unknown,
  kind?: Kind,
  shift?: PoolShiftLabel | null,
): LabelTemplateSpec | null {
  const result = labelTemplateSpecStrictSchema.safeParse(input);
  if (!result.success) return null;
  const { elements } = result.data;
  if (!elements.some((e) => e.kind === "barcode")) return null;
  return elements.every((e) => {
    if (!shift && (e.kind === "text" || e.kind === "field") && e.when) return false;
    switch (e.kind) {
      case "barcode":
        return e.format === "code128" && e.data === "sscc";
      case "field":
        if (e.field === "sscc") return true;
        if (!shift || e.field === "km.code" || e.field === "operator") return false;
        return e.field !== "qty.boxes" || kind === "pallet";
      case "line":
      case "box":
      case "text":
        return true;
      case "organization_logo":
        return !!shift;
    }
  })
    ? result.data
    : null;
}

// Landscape is drawn across the length of the roll and turned as a whole after rendering.
const simpleSizes = {
  compact: {
    widthMm: 58,
    heightMm: 40,
    moduleWidthMm: 0.25,
    top: 5,
    bars: 22,
    digits: 29,
    font: 10,
  },
  wide: { widthMm: 100, heightMm: 60, moduleWidthMm: 0.5, top: 8, bars: 34, digits: 45, font: 15 },
  portrait75: {
    widthMm: 75,
    heightMm: 120,
    moduleWidthMm: null,
    top: 35,
    bars: 39,
    digits: 79,
    font: 14,
  },
  landscape75: {
    widthMm: 120,
    heightMm: 75,
    moduleWidthMm: null,
    top: 10,
    bars: 43,
    digits: 57,
    font: 18,
  },
};

export function isSimpleSscc(value: string): value is keyof typeof simpleSizes {
  return Object.hasOwn(simpleSizes, value);
}

export function simpleSscc(
  size: keyof typeof simpleSizes,
  dpi: 203 | 300 = 203,
): LabelTemplateSpec {
  const { widthMm, heightMm, moduleWidthMm: fixed, top, bars, digits, font } = simpleSizes[size];
  // Keep the original presets unchanged. On the 75 mm roll reserve 4 mm per edge
  // outside the quiet zones and fit the widest whole-dot modules at the actual dpi.
  const moduleWidthMm = fixed ?? ssccModuleWidthMm(widthMm - 8, dpi);
  return {
    widthMm,
    heightMm,
    dpi,
    language: "zpl",
    elements: [
      {
        kind: "barcode",
        id: "bars",
        format: "code128",
        data: "sscc",
        xMm: (widthMm - SSCC_BARCODE_MODULES * moduleWidthMm) / 2,
        yMm: top,
        sizeMm: bars,
        moduleWidthMm,
      },
      {
        kind: "field",
        id: "digits",
        field: "sscc",
        xMm: 2,
        yMm: digits,
        fontSizePt: font,
        align: "center",
        fontFamily: "monospace",
        maxWidthMm: widthMm - 4,
      },
    ],
  };
}

export type Kind = RollPosition["kind"];
export interface PoolLayout {
  spec: LabelTemplateSpec;
  rotate: boolean;
  fields: LabelFieldData;
  logo: MonoBitmap | null;
}

export function poolFields(shift: PoolShiftLabel | null, kind: Kind, sscc: string): LabelFieldData {
  if (!shift)
    return {
      sscc,
      "product.name": "",
      "product.printName": "",
      "product.gtin": "",
      "product.egais": "",
      "km.code": "",
      "shift.no": "",
      date: "",
      expiry: "",
      qty: "",
      "qty.boxes": "",
      operator: "",
      "counterparty.name": "",
    };
  const { product } = shift;
  const fields = {
    sscc,
    productName: product.name,
    productPrintName: product.printName,
    gtin14: product.gtin14,
    egaisCode: product.egaisCode ?? null,
    shelfLifeDays: product.shelfLifeDays,
    operatorName: null,
    counterpartyName: shift.counterpartyName,
    // Preprinted packaging has no close time. Only the declared date applies.
    closedAt: "",
    productionDate: shift.productionDate,
    shiftNumber: shift.number,
    lotNumber: shift.lotNumber ?? null,
  };
  if (kind === "box") return boxLabelFields({ ...fields, itemCount: shift.boxCapacity });
  const boxCount = shift.palletBoxCapacity;
  if (!boxCount) throw new Error("Missing pallet capacity");
  return palletLabelFields({ ...fields, boxCount, itemCount: boxCount * shift.boxCapacity });
}

export async function prepareLayout(
  spec: LabelTemplateSpec,
  shift: PoolShiftLabel | null,
  sample: RollPosition,
  rotate = false,
): Promise<PoolLayout> {
  const logo = spec.elements.some((e) => e.kind === "organization_logo")
    ? await labelLogo(shift?.logo ? logoFromWire(shift.logo) : null)
    : null;
  return { spec, fields: poolFields(shift, sample.kind, sample.sscc), logo, rotate };
}

export async function renderPoolLabel(layout: PoolLayout, dpi: 203 | 300, sscc: string) {
  const page = await renderMonoLabel(
    withPrinterDpi(layout.spec, dpi),
    { ...layout.fields, sscc },
    rasterizeDriverText,
    { logo: layout.logo },
  );
  return layout.rotate ? rotateMonoRasterClockwise(page) : page;
}

export type RollDelivery = { sent: number; stoppedAt?: number; uncertain?: boolean };
/** A queue receipt never confirms paper. In particular, never retry an ambiguous send. */
export async function sendRoll(
  labels: RollPosition[],
  queue: string,
  layouts: Record<Kind, PoolLayout | undefined>,
  dpi: 203 | 300,
  send: WindowsPrinting["printWindowsRaster"],
  progress: (count: number) => void,
  stop: () => boolean,
): Promise<RollDelivery> {
  let sent = 0;
  for (const label of labels) {
    if (stop()) return { sent, stoppedAt: label.position };
    let page: Uint8Array;
    try {
      const layout = layouts[label.kind];
      if (!layout) return { sent, stoppedAt: label.position };
      page = encodeMonoRaster(await renderPoolLabel(layout, dpi, label.sscc));
    } catch {
      return { sent, stoppedAt: label.position };
    }
    if (stop()) return { sent, stoppedAt: label.position };
    const result = await send(queue, page, "Markiro:" + crypto.randomUUID());
    if (!result.sent)
      return { sent, stoppedAt: label.position, uncertain: result.code === "driver_unknown" };
    progress(++sent);
  }
  return { sent };
}
