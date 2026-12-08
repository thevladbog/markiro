import {
  buildMarkingLabel20,
  encodeMonoRaster,
  renderMonoLabel,
  type LabelFieldData,
  type LabelTemplateSpec,
  type MonoRaster,
} from "@markiro/domain";

import { bytesToBase64 } from "../../../hardware/hardware.js";
import type { ChzOrder } from "../../../host/chz-documents.js";
import {
  MAX_PRINT_CODES,
  type PrintCode,
  type PrintRange,
  type PrintTemplate,
} from "../../../host/chz-order-print.js";
import { rasterizeDriverText } from "../../../labels/rasterizer.js";

export const LABEL_SIZES = {
  product_v1: [58, 40],
  code_v1: [30, 20],
  square20_v1: [20, 20],
  round20_v1: [20, 20],
} as const satisfies Record<PrintTemplate, readonly [number, number]>;

export function printRange(
  first: string,
  quantity: string,
  received: number,
  maximum = MAX_PRINT_CODES,
): PrintRange | null {
  if (!/^\d+$/.test(first.trim()) || !/^\d+$/.test(quantity.trim())) return null;
  const start = Number(first);
  const length = Number(quantity);
  if (!Number.isSafeInteger(start) || start < 1 || length < 1 || length > maximum) return null;
  if (start + length - 1 > received) return null;
  return { first: start, quantity: length };
}

export function printLabelSpec(
  template: PrintTemplate,
  dpi: 203 | 300,
  serial: string,
): LabelTemplateSpec {
  if (template === "square20_v1" || template === "round20_v1") {
    return buildMarkingLabel20(template === "round20_v1" ? "round" : "square", dpi);
  }
  const [widthMm, heightMm] = LABEL_SIZES[template];
  const code: LabelTemplateSpec["elements"][number] = {
    id: "marking",
    kind: "barcode",
    xMm: template === "product_v1" ? 3 : 7,
    yMm: template === "product_v1" ? 13 : 1,
    format: "datamatrix",
    data: "km.code",
    // The GS1 marking field uses the full symbol including its quiet zone.
    sizeMm: template === "product_v1" ? 22 : 16,
  };
  return {
    widthMm,
    heightMm,
    dpi,
    language: "zpl", // the mono renderer is device independent
    elements:
      template === "product_v1"
        ? [
            code,
            {
              id: "name",
              kind: "field",
              xMm: 3,
              yMm: 2,
              field: "product.name",
              fontSizePt: 8,
              maxWidthMm: 52,
              maxLines: 2,
              bold: true,
            },
            { id: "gtin-label", kind: "text", xMm: 29, yMm: 15, text: "GTIN", fontSizePt: 6 },
            {
              id: "gtin",
              kind: "field",
              xMm: 29,
              yMm: 19,
              field: "product.gtin",
              fontSizePt: 7,
              maxWidthMm: 26,
            },
            {
              id: "serial-label",
              kind: "text",
              xMm: 29,
              yMm: 25,
              text: "Серийный номер",
              fontSizePt: 6,
            },
            {
              id: "serial",
              kind: "text",
              xMm: 29,
              yMm: 29,
              text: serial,
              fontSizePt: 7,
              maxWidthMm: 26,
              maxLines: 2,
            },
          ]
        : [
            code,
            {
              id: "serial",
              kind: "text",
              xMm: 2,
              yMm: 17.1,
              align: "center",
              text: serial,
              fontSizePt: 5,
              maxWidthMm: 26,
              maxLines: 1,
            },
          ],
  };
}

export function renderOrderLabel(
  order: Pick<ChzOrder, "gtin" | "productName">,
  code: PrintCode,
  template: PrintTemplate,
  dpi: 203 | 300,
): Promise<MonoRaster> {
  const fields: LabelFieldData = {
    "km.code": code.raw,
    "product.name": order.productName,
    "product.printName": order.productName,
    "product.gtin": order.gtin,
    "product.egais": "",
    sscc: "",
    "shift.no": "",
    date: "",
    expiry: "",
    qty: "",
    "qty.boxes": "",
    operator: "",
    "counterparty.name": "",
  };
  return renderMonoLabel(
    printLabelSpec(template, dpi, code.cis.slice(18)),
    fields,
    rasterizeDriverText,
  );
}

export async function encodeOrderLabels(
  order: ChzOrder,
  codes: readonly PrintCode[],
  template: PrintTemplate,
  dpi: 203 | 300,
): Promise<string[]> {
  const pages: string[] = [];
  for (const code of codes) {
    pages.push(bytesToBase64(encodeMonoRaster(await renderOrderLabel(order, code, template, dpi))));
  }
  return pages;
}
