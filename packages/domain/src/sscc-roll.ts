import bwipjs from "bwip-js/generic";
import { formatSsccWithAi, isValidSscc } from "./gs1/sscc.js";
import { registryWorkbook } from "./standalone-exports.js";

export interface RollItem {
  kind: "pallet" | "box";
  sscc: string;
}
export interface RollPosition extends RollItem {
  position: number;
  kit: number;
  copy: number;
  withPallets: boolean;
}
/** The print kit has no authority over the eventual packaging hierarchy. */
export function rollPositions(items: readonly RollItem[], copies: number): RollPosition[] {
  const withPallets = items.some((i) => i.kind === "pallet");
  if (!Number.isInteger(copies) || copies < 0 || copies > 10 || (withPallets && copies === 0))
    throw new Error("Invalid pallet copies");
  let kit = 0;
  const seen = new Set<string>();
  const result: RollPosition[] = [];
  for (const item of items) {
    if (!isValidSscc(item.sscc) || seen.has(item.sscc))
      throw new Error("Invalid or duplicate roll item");
    seen.add(item.sscc);
    if (item.kind === "pallet") kit++;
    const n = item.kind === "pallet" ? copies : 1;
    for (let copy = 1; copy <= n; copy++)
      result.push({
        kind: item.kind,
        sscc: item.sscc,
        copy,
        kit,
        position: result.length + 1,
        withPallets,
      });
  }
  return result;
}
export function rollFile(
  batchId: string,
  positions: readonly RollPosition[],
  format: "xlsx" | "csv",
): Uint8Array {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/u.test(batchId) || !positions.length)
    throw new Error("Invalid roll");
  const kits = positions.some((p) => p.withPallets);
  const rows = [
    [
      "print_order",
      "batch_id",
      ...(kits ? ["kit_no", "kind", "copy_no"] : []),
      "sscc18",
      "ai00_sscc",
    ],
  ];
  for (const p of positions) {
    if (!isValidSscc(p.sscc)) throw new Error("Invalid roll SSCC");
    rows.push([
      String(p.position),
      batchId,
      ...(kits ? [String(p.kit), p.kind, String(p.copy)] : []),
      p.sscc,
      formatSsccWithAi(p.sscc),
    ]);
  }
  return format === "xlsx"
    ? registryWorkbook(rows, "SSCC")
    : new TextEncoder().encode("\uFEFF" + rows.map((row) => row.join(";")).join("\r\n") + "\r\n");
}
/** Alternating black and white runs in modules. The shell can only draw a fixed
 * 58 by 40 mm page from geometry and validated digits, never an arbitrary PDF. */
export function rollPages(positions: readonly RollPosition[]) {
  return positions.map(({ sscc }) => {
    if (!isValidSscc(sscc)) throw new Error("Invalid roll SSCC");
    const symbol = bwipjs.raw({ bcid: "gs1-128", text: "(00)" + sscc })[0];
    if (!symbol || !("sbs" in symbol) || !Array.isArray(symbol.sbs))
      throw new Error("Missing GS1-128 geometry");
    const widths: number[] = symbol.sbs.map(Number);
    if (widths.length !== 85 || widths.reduce((sum, n) => sum + n, 0) !== 156)
      throw new Error("Unexpected GS1-128 geometry");
    return { sscc, widths };
  });
}
