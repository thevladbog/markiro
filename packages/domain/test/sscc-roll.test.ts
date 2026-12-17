import { unzipSync, strFromU8 } from "fflate";
import { describe, it, expect } from "vitest";
import { buildSscc, rollFile, rollPages, rollPositions } from "../src/index.js";
describe("SSCC physical roll", () => {
  const id = "de51a487-2650-4043-97ac-f014941ca12f";
  const pallet = (i: number) => buildSscc(3, "4601234", i);
  const box = (i: number) => buildSscc(2, "4601234", i);
  const items = [0, 1].flatMap((k) => [
    { kind: "pallet" as const, sscc: pallet(k) },
    ...Array.from({ length: 56 }, (_, i) => ({ kind: "box" as const, sscc: box(k * 56 + i) })),
  ]);
  it("exports two identical pallet labels, then 56 boxes, preserving AI and serial text", () => {
    const pos = rollPositions(items, 2);
    expect(pos).toHaveLength(116);
    expect(new Set(pos.map((p) => p.sscc)).size).toBe(114);
    expect(pos[58]?.sscc).toBe(pallet(1));
    const text = strFromU8(rollFile(id, pos, "csv"));
    expect(text.split("\r\n").slice(1, 3)).toEqual(
      [1, 2].map((n) => [n, id, 1, "pallet", n, pallet(0), "00" + pallet(0)].join(";")),
    );
    const sheet = unzipSync(rollFile(id, pos, "xlsx"))["xl/worksheets/sheet1.xml"];
    if (!sheet) throw new Error("Missing worksheet");
    expect(strFromU8(sheet)).toContain('<c r="G2" t="inlineStr"><is><t>00' + pallet(0) + "</t>");
    expect(rollPages(pos.slice(58))).toHaveLength(58);
    expect(rollPages(pos.slice(0, 1))[0]?.widths.reduce((x, y) => x + y, 0)).toEqual(156);
  });
  it("boxes-only export has four fields, no parent and one position per SSCC", () => {
    const pos = rollPositions(
      items.filter((i) => i.kind === "box"),
      0,
    );
    expect(
      strFromU8(rollFile(id, pos, "csv"))
        .replace(/^\uFEFF/u, "")
        .split("\r\n")[0],
    ).toBe("print_order;batch_id;sscc18;ai00_sscc");
    expect(pos).toHaveLength(112);
    expect(() => rollPositions([{ kind: "box", sscc: "123" }], 0)).toThrow();
  });
});
