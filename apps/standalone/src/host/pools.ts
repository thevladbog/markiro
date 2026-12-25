import { z } from "zod";
import type { HostClient } from "./client.js";
import {
  ssccBlockSchema,
  officeShiftSchema,
  shiftSnapshotProductSchema,
  shiftSnapshotOrganizationSchema,
  shiftSnapshotTemplateSchema,
} from "./protocol.js";

const kind = z.enum(["box", "pallet"]);
const sscc = z.string().regex(/^[0-9]{18}$/u);
const count = z.int().nonnegative();
export const poolGrantSchema = z.object({
  sscc,
  kind,
  counterpartyId: z.uuid().nullable(),
  block: ssccBlockSchema,
});
export type PoolGrant = z.infer<typeof poolGrantSchema>;
export const poolStockSchema = z.object({
  boxes: count,
  pallets: count,
  assigned: z.array(poolGrantSchema),
  version: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
});
export type PoolStock = z.infer<typeof poolStockSchema>;
export type PoolClaim = {
  shiftId: string | null;
  kind: PoolGrant["kind"];
  sscc: string;
  requestId: string;
  expectedCounterpartyId?: string | null;
};
const summary = z.object({
  id: z.uuid(),
  // Paper numbers may overlap with lost history for this year.
  useIdForExport: z.boolean().optional(),
  number: z
    .string()
    .regex(/^P[0-9]{5,}$/u)
    .optional(),
  createdAt: z.string(),
  shiftId: z.uuid().nullable(),
  // List hint only. Printing always requires the label data from the detail.
  hasShiftLabel: z.boolean().optional(),
  counterpartyId: z.uuid().nullable(),
  issuerPrefix: z.string(),
  boxExtension: count,
  palletExtension: count,
  boxes: count,
  pallets: count,
  copies: count,
  printed: count,
  freeBoxes: count,
  unavailableBoxes: count.optional(),
  freePallets: count,
  used: count,
});
// Returned only for dedicated pools. Older hosts support SSCC-only printing.
export const poolShiftLabelSchema = z.object({
  number: officeShiftSchema.shape.number,
  productionDate: officeShiftSchema.shape.productionDate,
  lotNumber: officeShiftSchema.shape.lotNumber,
  boxCapacity: officeShiftSchema.shape.boxCapacity,
  palletBoxCapacity: officeShiftSchema.shape.palletBoxCapacity,
  boxTemplateId: officeShiftSchema.shape.boxTemplateId,
  palletTemplateId: officeShiftSchema.shape.palletTemplateId,
  // Older hosts sent template ids only and read planned products from the catalog.
  boxTemplate: shiftSnapshotTemplateSchema.optional(),
  palletTemplate: shiftSnapshotTemplateSchema.nullish(),
  product: shiftSnapshotProductSchema.extend({
    chzProductGroupCode: shiftSnapshotProductSchema.shape.chzProductGroupCode.nullable(),
  }),
  counterpartyName: z.string().nullable(),
  logo: shiftSnapshotOrganizationSchema.shape.logo,
});
export type PoolShiftLabel = z.infer<typeof poolShiftLabelSchema>;
export const poolDetailSchema = summary.extend({
  shiftLabel: poolShiftLabelSchema.nullish(),
  items: z.array(
    z.object({
      sscc,
      kind,
      position: count,
      status: z.enum(["free", "spoiled", "claimed", "assigned", "used", "revoked", "held"]),
      deviceId: z.uuid().nullable(),
    }),
  ),
});
export type PoolDetail = z.infer<typeof poolDetailSchema>;
export type PoolIssue = Pick<
  PoolDetail,
  | "shiftId"
  | "counterpartyId"
  | "boxes"
  | "pallets"
  | "copies"
  | "issuerPrefix"
  | "boxExtension"
  | "palletExtension"
> & { requestId: string; boxStart: number; palletStart: number };
export type PoolAction =
  | { action: "printed"; position: number }
  | { action: "spoil" | "reprint" | "verify"; sscc: string }
  | { action: "assign"; deviceId: string; shiftId: string | null; from: number; to: number };
const url = "/v1/office/sscc/pools";
export function poolApi(client: HostClient) {
  return {
    listPools: (officeToken: string) =>
      client.request("GET", url, {
        officeToken,
        schema: z.object({
          pools: z.array(summary),
          devices: z.array(
            z.object({
              id: z.uuid(),
              name: z.string(),
              kind: z.enum(["handheld", "station"]),
              lineId: z.uuid().nullable(),
              lineName: z.string().nullish(),
            }),
          ),
        }),
      }),
    getPool: (officeToken: string, id: string) =>
      client.request("GET", url + "/" + id, { officeToken, schema: poolDetailSchema }),
    issuePool: (officeToken: string, body: PoolIssue) =>
      client.request("POST", url, { officeToken, body, schema: poolDetailSchema }),
    changePool: (officeToken: string, id: string, body: PoolAction) =>
      client.request("POST", url + "/" + id, { officeToken, body, schema: poolDetailSchema }),
    claimLabel: (body: PoolClaim) =>
      client.request("POST", "/v1/device/sscc/claim", { body, schema: poolGrantSchema }),
    labelStock: (id: string) =>
      client.request("GET", "/v1/device/sscc/stock/" + id, { schema: poolStockSchema }),
    // An empty validator requests a full versioned snapshot. Older hosts
    // ignore the query and always return the complete unversioned stock.
    pollLabelStock: (id: string, version?: string) =>
      client.request(
        "GET",
        "/v1/device/sscc/stock/" + id + "?ifVersion=" + encodeURIComponent(version ?? ""),
        {
          schema:
            version === undefined
              ? poolStockSchema
              : z.union([
                  poolStockSchema,
                  z.strictObject({ unchanged: z.literal(version) }).transform(() => null),
                ]),
        },
      ),
  };
}
