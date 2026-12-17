import {
  encodeMonoRaster,
  labelTemplateSpecStrictSchema,
  renderMonoLabel,
  withPrinterDpi,
  type LabelTemplateSpec,
  type RollPosition,
} from "@markiro/domain";
import type { WindowsPrinting } from "../../hardware/hardware.js";
import { rasterizeDriverText } from "../../labels/rasterizer.js";
import type { PoolDetail } from "../../host/pools.js";

export function sameRoll(pool: PoolDetail, fresh: PoolDetail) {
  return (
    fresh.id === pool.id &&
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
export function poolTemplate(input: unknown): LabelTemplateSpec | null {
  const result = labelTemplateSpecStrictSchema.safeParse(input);
  if (!result.success) return null;
  const { elements } = result.data;
  if (!elements.some((e) => e.kind === "barcode")) return null;
  return elements.every((e) => {
    switch (e.kind) {
      case "barcode":
        return e.format === "code128" && e.data === "sscc";
      case "field":
        return e.field === "sscc";
      case "line":
      case "box":
      case "text":
        return true;
      case "organization_logo":
        return false;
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

export function renderPoolLabel(spec: LabelTemplateSpec, dpi: 203 | 300, sscc: string) {
  return renderMonoLabel(
    withPrinterDpi(spec, dpi),
    {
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
    },
    rasterizeDriverText,
  );
}

export type RollDelivery = { sent: number; stoppedAt?: number; uncertain?: boolean };
/** A queue receipt never confirms paper. In particular, never retry an ambiguous send. */
export async function sendRoll(
  labels: RollPosition[],
  queue: string,
  spec: LabelTemplateSpec,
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
      page = encodeMonoRaster(await renderPoolLabel(spec, dpi, label.sscc));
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
