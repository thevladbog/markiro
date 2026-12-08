import {
  assertDuplicateTemplate,
  buildMarkingLabel20,
  renderMonoLabel,
  sampleLabelData,
} from "@markiro/domain";
import { describe, expect, it } from "vitest";

import catalogTemplates from "../proto/fixtures/chz-marking-templates.json";

import {
  LABEL_SIZES,
  printLabelSpec,
  printRange,
} from "../src/office/chz/documents/print-label.js";

describe("marking label output", () => {
  it.each([
    ["product_v1", 203],
    ["product_v1", 300],
    ["code_v1", 203],
    ["code_v1", 300],
    ["square20_v1", 203],
    ["square20_v1", 300],
    ["round20_v1", 203],
    ["round20_v1", 300],
  ] as const)(
    "fits the full GS1 symbol and all template elements on %s at %s dpi",
    async (template, dpi) => {
      const spec = printLabelSpec(template, dpi, "5ABC12");
      const page = await renderMonoLabel(
        spec,
        {
          ...sampleLabelData(),
          "km.code":
            "0104600682000013215ABC12\u001d91EE11\u001d92eojcr6a8Nc9CJ9Oa+TCsSblj67XD5Ra7Vw8kIjWMKqY=",
        },
        (_text, { fontSizePx }) => {
          const height = Math.ceil(fontSizePx * 1.5);
          return Promise.resolve({
            hex: "80".repeat(height),
            width: 1,
            bytesPerRow: 1,
            height,
            totalBytes: height,
          });
        },
      );
      expect([page.widthMm, page.heightMm]).toEqual(LABEL_SIZES[template]);
      expect(page.requiredBounds.bottom).toBeLessThanOrEqual(page.heightDots);
      if (template === "round20_v1") {
        const radius = page.widthDots / 2;
        const { left, top, right, bottom } = page.requiredBounds;
        for (const x of [left, right]) {
          for (const y of [top, bottom]) {
            expect(Math.hypot(x - radius, y - radius)).toBeLessThan(radius);
          }
        }
      }
      expect(
        page.pixels.reduce((dotBytes, byte) => dotBytes + Number(byte !== 0), 0),
      ).toBeGreaterThan(100);
    },
  );

  it("shares the valid 20 mm catalog layouts with order printing", () => {
    const square = buildMarkingLabel20("square");
    const round = buildMarkingLabel20("round");
    expect(catalogTemplates.map(({ spec }) => spec)).toEqual([square, round]);
    assertDuplicateTemplate(square);
    assertDuplicateTemplate(round);
    expect(printLabelSpec("square20_v1", 203, "unused")).toEqual(square);
    expect(printLabelSpec("round20_v1", 203, "unused")).toEqual(round);
  });

  it("uses stable 1-based positions and rejects unreceived or overlarge ranges", () => {
    expect(printRange("1", "300", 302)).toEqual({ first: 1, quantity: 300 });
    expect(printRange("302", "1", 302)).toEqual({ first: 302, quantity: 1 });
    expect(printRange("302", "2", 302)).toBeNull();
    expect(printRange("0", "1", 302)).toBeNull();
    expect(printRange("1", "501", 1000)).toBeNull();
  });
});
