import { buildAutonomStockLabelTemplates, buildSscc } from "@markiro/domain";
import shift from "../../../proto/fixtures/device-shift-entered-pallets.json";

export function poolPrintResponses() {
  const stock = buildAutonomStockLabelTemplates();
  function template(id: string, name: string) {
    const layout = stock.find((t) => t.name === name);
    if (!layout) throw new Error(`Missing production template ${name}`);
    return { id, name, rev: 1, spec: layout.spec };
  }

  const pool = {
    id: "c10e1a96-4236-4076-a470-eaa2014ff666",
    number: "P26003",
    createdAt: shift.openedAt,
    shiftId: shift.id,
    hasShiftLabel: true,
    counterpartyId: null,
    issuerPrefix: shift.snapshot.issuerPrefix,
    boxExtension: 0,
    palletExtension: 1,
    boxes: 2,
    pallets: 1,
    copies: 2,
    printed: 0,
    freeBoxes: 2,
    freePallets: 1,
    used: 0,
  };
  const shiftLabel = {
    ...shift,
    product: shift.snapshot.product,
    logo: null,
    boxTemplate: template(shift.boxTemplateId, "Коробка 58×40 без дат [Назв. для печати]"),
    palletTemplate: template(shift.palletTemplateId, "Палета 58×40"),
  };
  const items = ["pallet", "box", "box"].map((kind, index) => ({
    kind,
    sscc: buildSscc(kind === "box" ? 0 : 1, pool.issuerPrefix, index + 1),
    status: "free",
    deviceId: null,
    position: index === 0 ? 1 : index + 2,
  }));

  return {
    "/v1/office/sscc/pools": { pools: [pool], devices: [] },
    [`/v1/office/sscc/pools/${pool.id}`]: { ...pool, shiftLabel, items },
  };
}
