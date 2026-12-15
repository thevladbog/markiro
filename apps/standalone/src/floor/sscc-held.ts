/** Digits may switch roles. Labels from all pairings and both pallet flows still count. */
export const SSCC_HELD_SQL =
  "SELECT 1 AS n FROM floor_boxes WHERE sscc = ? UNION ALL " +
  "SELECT 1 AS n FROM floor_pallets WHERE sscc = ? UNION ALL " +
  "SELECT 1 AS n FROM pallet_assembly_pallets WHERE sscc = ? LIMIT 1";
