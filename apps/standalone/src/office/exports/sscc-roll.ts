import {
  rollFile,
  rollPages,
  rollPositions,
  type RollItem,
  type RollPosition,
} from "@markiro/domain";
import { invoke } from "@tauri-apps/api/core";
import type { PoolDetail } from "../../host/pools.js";
import type { ShiftExportRows } from "../../host/protocol.js";
import { savedFolderSchema, type OfficeFilesApi, type SavedFolder } from "./office-files.js";

async function save(
  files: OfficeFilesApi,
  id: string,
  positions: RollPosition[],
  format: "csv" | "pdf" | "xlsx",
  directory = id,
): Promise<SavedFolder> {
  if (!positions.length) throw new Error("empty_roll");
  const segments = ["Выгрузки", "SSCC", directory];
  if (format === "pdf")
    return savedFolderSchema.parse(
      await invoke("save_sscc_pdf", { segments, pages: rollPages(positions) }),
    );
  return files.save(segments, [{ name: "SSCC." + format, bytes: rollFile(id, positions, format) }]);
}

export async function saveRoll(
  files: OfficeFilesApi,
  pool: PoolDetail,
  format: "csv" | "xlsx" | "pdf",
  options: { from?: number; sscc?: string } = {},
): Promise<SavedFolder> {
  const unavailable = new Set(
    pool.items
      .filter((i) => i.status === "held" || i.status === "spoiled" || i.status === "revoked")
      .map((i) => i.sscc),
  );
  const positions = rollPositions(pool.items, pool.copies).filter(
    (p) =>
      !unavailable.has(p.sscc) &&
      (options.sscc === undefined
        ? p.position >= (options.from ?? 1)
        : p.sscc === options.sscc && p.copy === 1),
  );
  const number = pool.number ?? pool.id;
  return save(files, number, positions, format, pool.useIdForExport ? pool.id : number);
}

/** Rebuild from closed packages only. Never infer membership from roll neighbours. */
export function actualPositions(rows: ShiftExportRows, copies = 2) {
  if (rows.shift.status !== "closed") throw new Error("shift_not_closed");
  const children = new Map<string, RollItem[]>();
  const singles: RollItem[] = [];
  const filled = new Set(rows.items.map(({ boxId }) => boxId));
  for (const box of rows.boxes) {
    if (box.disassembledAt || !filled.has(box.id)) continue;
    if (!box.closedAt || !box.sscc) throw new Error("box_unclosed");
    const item: RollItem = { kind: "box", sscc: box.sscc };
    if (!box.palletId) {
      singles.push(item);
      continue;
    }
    const group = children.get(box.palletId) ?? [];
    group.push(item);
    children.set(box.palletId, group);
  }
  const items: RollItem[] = [];
  for (const pallet of rows.pallets) {
    const group = children.get(pallet.id) ?? [];
    children.delete(pallet.id);
    if (pallet.disassembledAt) {
      singles.push(...group);
      continue;
    }
    if (!group.length) continue;
    if (!pallet.sscc || !pallet.closedAt) throw new Error("pallet_unclosed");
    items.push({ kind: "pallet", sscc: pallet.sscc }, ...group);
  }
  if (children.size) throw new Error("pallet_missing");
  return [...rollPositions(items, copies), ...rollPositions(singles, 0)].map((item, i) => ({
    ...item,
    position: i + 1,
  }));
}
export function saveActualRoll(
  files: OfficeFilesApi,
  rows: ShiftExportRows,
  copies = 2,
): Promise<SavedFolder> {
  return save(files, rows.shift.id, actualPositions(rows, copies), "pdf");
}
