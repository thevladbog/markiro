import { gtinMatchesPrefix, isEgaisApplicable } from "@markiro/domain";
import { z } from "zod";

import { civilToday } from "../../lib/civil-date.js";
import {
  chzCertificateSchema,
  chzProductionSchema,
  type ChzProduction,
  productionValues,
  type CounterpartyRecord,
  type OfficeProduct,
} from "../../host/protocol.js";
import type { ProductInput } from "../../host/requests.js";
import {
  boxCapacityRule,
  egaisCodeRule,
  gtinRule,
  palletBoxCapacityRule,
  printNameRule,
  productGroupRule,
  productNameRule,
  shelfLifeDaysRule,
  toCount,
  toGroupCode,
  toGtin14,
  toOptionalText,
} from "../../lib/rules.js";
import { activeFirstByName } from "../records.js";

/**
 * A product as the form holds it: text as typed, and the group, the two
 * templates, the A4 sheet and the default counterparty as their selects hold
 * them (`""` for none). The EGAIS code is kept while the field is hidden (the
 * group may come back to 15) and sent only with group 15.
 */
export const productFieldsSchema = z
  .object({
    // Checked in `superRefine`: an archived product is not checked for GTIN.
    gtin14: z.string(),
    name: productNameRule,
    printName: printNameRule,
    chzProductGroupCode: productGroupRule,
    boxCapacity: boxCapacityRule,
    palletBoxCapacity: palletBoxCapacityRule,
    shelfLifeDays: shelfLifeDaysRule,
    defaultBoxTemplateId: z.string(),
    defaultPalletTemplateId: z.string(),
    defaultPalletSheetId: z.string(),
    egaisCode: z.string(),
    certificateKind: z.string(),
    certificateNumber: z.string(),
    certificateDate: z.string(),
    hadCertificate: z.boolean(),
    production: z.partialRecord(chzProductionSchema.keyof(), z.string()),
    hadProduction: z.boolean(),
    defaultCounterpartyId: z.string(),
    archived: z.boolean(),
  })
  // The EGAIS code is checked only while it shows (ЧЗ group 15): a code left in
  // the hidden field is not sent, so it never blocks a save it cannot show.
  .superRefine((values, context) => {
    // The owner's rule: an archived product is not checked for GTIN (no check
    // digit, no shape). One that comes back from the archive is checked whole.
    if (!values.archived) {
      const gtin = gtinRule.safeParse(values.gtin14);
      if (!gtin.success) {
        for (const issue of gtin.error.issues) {
          context.addIssue({ code: "custom", path: ["gtin14"], message: issue.message });
        }
      }
    }
    const { certificate, keys } = documentFields(values.chzProductGroupCode);
    const defaults = productionDefaults(values.production, keys);
    for (const key of keys) {
      const value = defaults[key];
      const water = key === "wellNumber" || key === "licenceNumber" || key === "licenceDate";
      if (
        !value &&
        !(water && (defaults.wellNumber || defaults.licenceNumber || defaults.licenceDate))
      )
        continue;
      if (
        !value ||
        !chzProductionSchema.shape[key].safeParse(value).success ||
        (key === "licenceDate" && !validDocumentDate("STATE_REGISTRATION_CERTIFICATE", value))
      ) {
        context.addIssue({
          code: "custom",
          path: ["production", key],
          message: "office.chzDirect." + productionErrors[key],
        });
      }
    }
    if (certificate && values.certificateKind) {
      if (!chzCertificateSchema.shape.number.safeParse(values.certificateNumber).success)
        context.addIssue({
          code: "custom",
          path: ["certificateNumber"],
          message: "office.chzDirect.invalidNumber",
        });
      if (!validDocumentDate(values.certificateKind, values.certificateDate))
        context.addIssue({
          code: "custom",
          path: ["certificateDate"],
          message: "office.chzDirect.invalidDate",
        });
    }
    if (!showsEgais(values.chzProductGroupCode)) return;
    const checked = egaisCodeRule.safeParse(values.egaisCode);
    if (checked.success) return;
    for (const issue of checked.error.issues) {
      context.addIssue({ code: "custom", path: ["egaisCode"], message: issue.message });
    }
  });
const productionErrors = {
  tnved: "invalidTnved",
  alcoholVolume: "invalidVolume",
  kpp: "invalidKpp",
  fiasId: "invalidId",
  wellNumber: "invalidNumber",
  licenceNumber: "invalidNumber",
  licenceDate: "invalidDate",
};

// Codes in chz_product_groups for production_flow (proto/src/chz_direct.rs).
// Unknown groups must not inherit another category's form.
const productionGroups = new Set([
  1, 2, 4, 5, 6, 8, 9, 10, 13, 15, 17, 19, 20, 21, 22, 23, 25, 26, 27, 28, 31, 32, 33, 34, 35, 36,
  37, 39, 40, 41, 42, 43, 44, 45, 48, 49, 50, 51, 52, 53, 54, 57, 59,
]);
export function documentFields(code: string) {
  const keys: (keyof ChzProduction)[] = [];
  const supported = productionGroups.has(Number(code));
  if (supported && code !== "15") keys.push("tnved");
  if (code === "15" || code === "35") keys.push("alcoholVolume");
  if (["15", "22", "23"].includes(code)) keys.push("kpp", "fiasId");
  if (code === "13") keys.push("wellNumber", "licenceNumber", "licenceDate");
  return { keys, certificate: supported && !["15", "17", "26"].includes(code) };
}

function productionDefaults(values: ChzProduction, keys: (keyof ChzProduction)[]): ChzProduction {
  const result: ChzProduction = {};
  for (const key of keys) {
    const value = values[key]?.trim();
    if (value) result[key] = key === "alcoholVolume" ? value.replace(",", ".") : value;
  }
  return result;
}

export function validDocumentDate(kind: string, date: string) {
  return (
    chzCertificateSchema.shape.date.safeParse(date).success &&
    date >= (kind === "STATE_REGISTRATION_CERTIFICATE" ? "1900-01-01" : "2000-01-01") &&
    date <= civilToday("Europe/Moscow", new Date())
  );
}
export type ProductFields = z.input<typeof productFieldsSchema>;

/** The host names a product's fields as the form does (`routes/products.rs`). */
export const PRODUCT_FIELDS = {
  gtin14: "gtin14",
  name: "name",
  printName: "printName",
  chzProductGroupCode: "chzProductGroupCode",
  boxCapacity: "boxCapacity",
  palletBoxCapacity: "palletBoxCapacity",
  shelfLifeDays: "shelfLifeDays",
  egaisCode: "egaisCode",
  chzCertificate: "certificateKind",
  chzProduction: "chzProductGroupCode",
  defaultCounterpartyId: "defaultCounterpartyId",
} as const;

/** The EGAIS field shows only for ЧЗ group 15 (the cloud's `isEgaisApplicable`). */
export function showsEgais(groupCode: string): boolean {
  return isEgaisApplicable(toGroupCode(groupCode));
}

/**
 * Whether a typed EGAIS code would print on an A4 pallet sheet, whose renderer
 * takes only 19 digits (the domain's `pallet-sheet-render.ts`); a code of
 * another form is kept and prints on the thermal labels, and the dialog says
 * the sheet goes without it. A blank code is none.
 */
export function egaisPrintsOnSheet(code: string): boolean {
  const trimmed = code.trim();
  return trimmed === "" || /^\d{19}$/u.test(trimmed);
}

/** Another product in use has the GTIN (`products_active_gtin14`). */
export const PRODUCT_CONFLICTS = {
  gtin14: { field: "gtin14", message: "office.products.errors.gtinTaken" },
} as const;

/**
 * The template and sheet preferences: the host checks them before the
 * revision, so a form opened before its template or sheet was deleted is
 * refused on one of them, not as `stale_revision`. The dialog treats that as a
 * stale write (`writeFailure`).
 */
export const PRODUCT_STALE_FIELDS = [
  "defaultBoxTemplateId",
  "defaultPalletTemplateId",
  "defaultPalletSheetId",
] as const;

/** A number as the form holds it: blank for none. */
function numberText(value: number | null): string {
  return value === null ? "" : String(value);
}

/** The form's values for a product, or empty ones for a new product. */
export function productFields(product: OfficeProduct | null): ProductFields {
  return {
    gtin14: product?.gtin14 ?? "",
    name: product?.name ?? "",
    printName: product?.printName ?? "",
    chzProductGroupCode: numberText(product?.chzProductGroupCode ?? null),
    boxCapacity: numberText(product?.boxCapacity ?? null),
    palletBoxCapacity: numberText(product?.palletBoxCapacity ?? null),
    shelfLifeDays: numberText(product?.shelfLifeDays ?? null),
    defaultBoxTemplateId: product?.defaultBoxTemplateId ?? "",
    defaultPalletTemplateId: product?.defaultPalletTemplateId ?? "",
    defaultPalletSheetId: product?.defaultPalletSheetId ?? "",
    egaisCode: product?.egaisCode ?? "",
    certificateKind: product?.chzCertificate?.kind ?? "",
    certificateNumber: product?.chzCertificate?.number ?? "",
    certificateDate: product?.chzCertificate?.date ?? "",
    hadCertificate: product?.chzCertificate != null,
    production: productionValues(product?.chzProduction),
    hadProduction: product?.chzProduction != null,
    defaultCounterpartyId: product?.defaultCounterpartyId ?? "",
    archived: product?.archived ?? false,
  };
}

/**
 * The GTIN of an archived product as it goes to the host: not checked. Digits
 * short of 14 are zero-padded (the host keeps 14), anything else goes as
 * typed and the host answers on the field.
 */
export function storedGtin14(gtin: string): string {
  const text = gtin.trim();
  return /^[0-9]{1,14}$/u.test(text) ? text.padStart(14, "0") : text;
}

/**
 * The host's product fields for values the form accepted: trimmed, the GTIN
 * as its 14 digits, `null` for a field left blank.
 */
export function toProductInput(values: ProductFields): ProductInput {
  const { keys, certificate } = documentFields(values.chzProductGroupCode);
  const production = productionDefaults(values.production, keys);
  return {
    ...(Object.keys(production).length
      ? { chzProduction: production }
      : values.hadProduction
        ? { chzProduction: null }
        : {}),
    ...(certificate && values.certificateKind
      ? {
          chzCertificate: chzCertificateSchema.parse({
            kind: values.certificateKind,
            number: values.certificateNumber,
            date: values.certificateDate,
          }),
        }
      : values.hadCertificate
        ? { chzCertificate: null }
        : {}),
    gtin14: values.archived ? storedGtin14(values.gtin14) : toGtin14(values.gtin14),
    name: values.name.trim(),
    printName: toOptionalText(values.printName),
    chzProductGroupCode: toGroupCode(values.chzProductGroupCode),
    boxCapacity: toCount(values.boxCapacity),
    palletBoxCapacity: toCount(values.palletBoxCapacity),
    shelfLifeDays: toCount(values.shelfLifeDays),
    defaultBoxTemplateId: values.defaultBoxTemplateId === "" ? null : values.defaultBoxTemplateId,
    defaultPalletTemplateId:
      values.defaultPalletTemplateId === "" ? null : values.defaultPalletTemplateId,
    defaultPalletSheetId: values.defaultPalletSheetId === "" ? null : values.defaultPalletSheetId,
    egaisCode: showsEgais(values.chzProductGroupCode) ? toOptionalText(values.egaisCode) : null,
    defaultCounterpartyId:
      values.defaultCounterpartyId === "" ? null : values.defaultCounterpartyId,
  };
}

/**
 * Whether a product with these values stays a draft: the host makes it
 * `active` only with a product group and both capacities.
 */
export function staysDraft(
  values: Pick<ProductFields, "chzProductGroupCode" | "boxCapacity" | "palletBoxCapacity">,
): boolean {
  return (
    values.chzProductGroupCode === "" ||
    values.boxCapacity.trim() === "" ||
    values.palletBoxCapacity.trim() === ""
  );
}

/** Whose GS1 prefix a GTIN has. */
export type GtinOwner =
  | { kind: "own" }
  | { kind: "counterparty"; counterparty: CounterpartyRecord }
  | { kind: "unknown" };

/**
 * Whose prefix a GTIN of 14 digits has: the organization's when one of its GS1
 * prefixes matches (`gtinMatchesPrefix`), else the first counterparty's that
 * matches, else nobody's. It answers like the cloud's `checkGtinOwner`, except
 * that counterparties go active first, by name (the host keeps no creation
 * time). It informs and never blocks a save.
 */
export function gtinOwner(
  gtin14: string,
  orgPrefixes: readonly string[],
  counterparties: readonly CounterpartyRecord[],
): GtinOwner {
  if (orgPrefixes.some((prefix) => gtinMatchesPrefix(gtin14, prefix))) return { kind: "own" };
  const counterparty = activeFirstByName(counterparties).find((each) =>
    each.gs1Prefixes.some((prefix) => gtinMatchesPrefix(gtin14, prefix)),
  );
  return counterparty === undefined ? { kind: "unknown" } : { kind: "counterparty", counterparty };
}
