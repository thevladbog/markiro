import { z } from "zod";

import { chzCommand, ChzError, type ChzConnection } from "./chz-aggregation.js";

const cardSchema = z.object({
  name: z.string().nullish(),
  status: z.string(),
  detailedStatuses: z.array(z.string()).default([]),
  canIssue: z.boolean().nullish(),
  canIntroduce: z.boolean().nullish(),
  group: z.number().int().positive().nullish(),
  brand: z.string().nullish(),
  producer: z.string().nullish(),
  inn: z.string().nullish(),
  categories: z.array(z.string()).default([]),
  tnved: z.string().optional(),
  permits: z
    .array(
      z.object({
        kind: z.string(),
        number: z.string(),
        date: z.string(),
        dateTo: z.string().nullish(),
      }),
    )
    .optional(),
  attributesTruncated: z.boolean().optional(),
  attributes: z
    .array(
      z.object({
        name: z.string(),
        value: z.string(),
        id: z.number().int().nullish(),
        unit: z.string().nullish(),
      }),
    )
    .default([]),
  photo: z.string().nullish(),
  isSet: z.boolean().default(false),
  isKit: z.boolean().default(false),
  composition: z.array(z.object({ gtin: z.string(), quantity: z.number().int() })).default([]),
});
const resultSchema = z.array(
  z.union([
    z.object({ gtin: z.string(), card: cardSchema }).strict(),
    z.object({ gtin: z.string(), issue: z.enum(["missing", "ambiguous", "packaging"]) }).strict(),
    z.object({ gtin: z.string(), issue: z.literal("notLoaded"), reason: z.string() }).strict(),
  ]),
);
export type ImportCard = z.infer<typeof cardSchema>;
export type ImportResult = z.infer<typeof resultSchema>[number];
// Mirrors MAX_SELECTION. The native client splits one signature into requests of 25.
export const CATALOG_BATCH = 250;

export async function lookupCatalog(
  officeToken: string,
  connection: ChzConnection,
  gtins: string[],
) {
  const rows = await chzCommand(
    "chz_catalog_import",
    { officeToken, ...connection, gtins },
    resultSchema,
  );
  // IPC returns one entry per request in the original order, including misses.
  if (rows.length !== gtins.length || rows.some((row, index) => row.gtin !== gtins[index]))
    throw new ChzError("chz_invalid_response");
  return rows;
}

export async function catalogPhoto(officeToken: string, url: string) {
  const photo = await chzCommand(
    "chz_catalog_photo",
    { officeToken, url },
    z.object({
      mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]),
      dataBase64: z.string().max(7_000_000),
    }),
  );
  return new Blob([Uint8Array.from(atob(photo.dataBase64), (char) => char.charCodeAt(0))], {
    type: photo.mediaType,
  });
}
