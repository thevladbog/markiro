import {
  boxLabelFields,
  palletLabelFields,
  type MonoBitmap,
  type LabelFieldData,
  encodeMonoRaster,
  labelTemplateSpecStrictSchema,
  renderMonoLabel,
  withPrinterDpi,
  type LabelTemplateSpec,
  type RollPosition,
} from "@markiro/domain";
import type { WindowsPrinting } from "../../hardware/hardware.js";
import { rasterizeDriverText } from "../../labels/rasterizer.js";
import { labelLogo, logoFromWire } from "../../labels/logo.js";
import type { PoolDetail, PoolShiftLabel } from "../../host/pools.js";

export function sameRoll(pool: PoolDetail, fresh: PoolDetail) {
  return (
    fresh.id === pool.id &&
    fresh.shiftId === pool.shiftId &&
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

export function simpleSscc(wide: boolean): LabelTemplateSpec {
  const widthMm = wide ? 100 : 58;
  const heightMm = wide ? 60 : 40;
  const moduleWidthMm = wide ? 0.5 : 0.25;
  return {
    widthMm,
    heightMm,
    dpi: 203,
    language: "zpl",
    elements: [
      {
        kind: "barcode",
        id: "bars",
        format: "code128",
        data: "sscc",
        xMm: (widthMm - 156 * moduleWidthMm) / 2,
        yMm: wide ? 8 : 5,
        sizeMm: wide ? 34 : 22,
        moduleWidthMm,
      },
      {
        kind: "field",
        id: "digits",
        field: "sscc",
        xMm: 2,
        yMm: wide ? 45 : 29,
        fontSizePt: wide ? 15 : 10,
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
): Promise<PoolLayout> {
  const logo = spec.elements.some((e) => e.kind === "organization_logo")
    ? await labelLogo(shift?.logo ? logoFromWire(shift.logo) : null)
    : null;
  return { spec, fields: poolFields(shift, sample.kind, sample.sscc), logo };
}

export function renderPoolLabel(layout: PoolLayout, dpi: 203 | 300, sscc: string) {
  return renderMonoLabel(
    withPrinterDpi(layout.spec, dpi),
    { ...layout.fields, sscc },
    rasterizeDriverText,
    { logo: layout.logo },
  );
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
