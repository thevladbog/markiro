import { describe, it, expect } from "vitest";
import { fakeOfficeFiles } from "./support/office-files.js";
import { poolDetailSchema } from "../src/host/pools.js";
import { actualPositions, saveRoll } from "../src/office/exports/sscc-roll.js";
import { exportRows, warnedExportRows } from "./support/export-rows.js";

describe("SSCC labels from the final aggregation", () => {
  it("prints closed pallet, its children and free boxes from actual links in that order", () => {
    const rows = exportRows();
    rows.boxes.reverse();
    const [free, child] = rows.boxes.filter((box) => box.closedAt);
    const pallet = rows.pallets[0];
    const result = actualPositions(rows);
    expect(result.map((r) => r.sscc)).toEqual([
      pallet?.sscc,
      pallet?.sscc,
      child?.sscc,
      free?.sscc,
    ]);
    expect(result.at(-1)?.kit).toBe(0);
  });
  it("leaves out a box and pallet emptied by displacement", () => {
    const rows = exportRows();
    rows.items = rows.items.filter((item) => item.boxId === rows.boxes[1]?.id);
    expect(actualPositions(rows)).toMatchObject([
      { sscc: rows.boxes[1]?.sscc, withPallets: false },
    ]);
  });
  it("omits unverified stock after restore without renumbering the roll", async () => {
    const files = fakeOfficeFiles();
    const rows = exportRows();
    const pool = poolDetailSchema.parse({
      id: crypto.randomUUID(),
      createdAt: "2026-10-15T12:34:56Z",
      counterpartyId: null,
      shiftId: null,
      issuerPrefix: "460068200",
      boxExtension: 0,
      palletExtension: 1,
      boxes: 2,
      pallets: 0,
      copies: 0,
      printed: 0,
      freeBoxes: 1,
      freePallets: 0,
      used: 0,
      items: rows.boxes.slice(0, 2).map((b, i) => ({
        kind: "box",
        status: i ? "free" : "held",
        position: i + 1,
        sscc: b.sscc,
        deviceId: null,
      })),
    });
    await saveRoll(files, pool, "csv");
    await saveRoll(files, { ...pool, number: "P26001" }, "csv");
    expect(files.save.mock.calls[1]?.[0]).toEqual(["Выгрузки", "SSCC", "P26001"]);
    expect(new TextDecoder().decode(files.save.mock.calls[1]?.[1][0]?.bytes)).toContain(
      "2;P26001;",
    );
    const uncertain = poolDetailSchema.parse({ ...pool, number: "P26001", useIdForExport: true });
    await saveRoll(files, uncertain, "csv");
    expect(files.save.mock.calls[2]?.[0]).toEqual(["Выгрузки", "SSCC", pool.id]);
    expect(new TextDecoder().decode(files.save.mock.calls[2]?.[1][0]?.bytes)).toContain(
      "2;P26001;",
    );
    const text = new TextDecoder().decode(files.save.mock.calls[0]?.[1][0]?.bytes);
    expect(text).toContain("2;" + pool.id + ";" + String(rows.boxes[1]?.sscc));
    expect(text).not.toContain(String(rows.boxes[0]?.sscc));
  });
  it("omits disassembled packages and does not invent a pallet for a loose box", () => {
    const rows = exportRows();
    const [child, free] = rows.boxes;
    const [pallet] = rows.pallets;
    if (!child || !free || !pallet) throw Error("fixtures");
    pallet.disassembledAt = "2026-10-08T07:00:00.000Z";
    free.disassembledAt = pallet.disassembledAt;
    expect(actualPositions(rows)).toMatchObject([
      { sscc: child.sscc, withPallets: false, kind: "box" },
    ]);
    rows.shift.status = "active";
    expect(() => actualPositions(rows)).toThrow("shift_not_closed");
    expect(() => actualPositions(warnedExportRows())).toThrow("pallet_unclosed");
  });
});
