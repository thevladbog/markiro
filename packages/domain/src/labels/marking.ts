import type { LabelTemplateSpec } from "./model.js";

/** Geometry of a full GS1 Data Matrix, including its quiet zone. */
export function buildMarkingLabel20(
  shape: "square" | "round",
  dpi: 203 | 300 = 203,
): LabelTemplateSpec {
  // The largest inscribed square in a 20 mm circle is about 14.14 mm.
  // Leave room for dot rounding at either supported resolution.
  const extent = shape === "round" ? 13.5 : 18;
  const inset = (20 - extent) / 2;
  return {
    widthMm: 20,
    heightMm: 20,
    dpi,
    language: "zpl",
    elements: [
      {
        id: "marking",
        kind: "barcode",
        format: "datamatrix",
        data: "km.code",
        xMm: inset,
        yMm: inset,
        sizeMm: extent,
      },
    ],
  };
}
