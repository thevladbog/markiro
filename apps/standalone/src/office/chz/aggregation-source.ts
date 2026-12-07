import { buildGismtTransportAggregation, STANDALONE_SHIFT_EXPORT_FORMATS } from "@markiro/domain";

import { ChzError, type ChzLevel } from "../../host/chz-aggregation.js";
import type { ShiftExportRows } from "../../host/protocol.js";
import { unfExportSnapshot } from "../exports/export-source.js";

export function aggregationReport(rows: ShiftExportRows, level: ChzLevel) {
  const inn = rows.organization.inn?.trim() ?? "";
  const format = STANDALONE_SHIFT_EXPORT_FORMATS.find(
    ({ id }) => id === (level === "boxes" ? "shift_csv_unf_box_codes" : "shift_csv_unf_all"),
  );
  if (format === undefined) throw new ChzError("invalid_report");
  const snapshot = unfExportSnapshot(rows, format);
  if (!snapshot.ok) throw new ChzError(snapshot.refusal);
  const { source, openPalletSuppressedBoxCount } = snapshot.value;
  if (level === "boxes") return buildGismtTransportAggregation(inn, source.boxes, level);
  if (openPalletSuppressedBoxCount > 0) throw new ChzError("PALLET_NOT_CLOSED");

  const reportableBoxes = new Set(source.boxes.map(({ sscc }) => sscc));
  const groups = source.pallets.map(({ sscc, boxSsccs }) => {
    if (boxSsccs.some((boxSscc) => !reportableBoxes.has(boxSscc))) {
      throw new ChzError("BOX_COVERAGE_INCOMPLETE");
    }
    return { sscc, codes: boxSsccs };
  });
  return buildGismtTransportAggregation(inn, groups, level);
}
