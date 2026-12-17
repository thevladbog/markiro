import type { ImportCard, ImportResult } from "../../host/catalog-import.js";
import {
  chzCertificateSchema,
  chzProductionSchema,
  type OfficeProduct,
  type ProductGroup,
  type SetItem,
} from "../../host/protocol.js";
import { productCreate } from "../../host/requests.js";
import { civilToday, isCivilDate } from "../../lib/civil-date.js";
import { gtinRule, productNameRule, shelfLifeDaysRule, toGtin14 } from "../../lib/rules.js";
import type { EncodedPhoto } from "./photo-encode.js";
import {
  documentFields,
  productFields,
  toProductInput,
  validDocumentDate,
} from "./product-form.js";

export const COSMETICS_GROUP = 35;
export const MAX_SET_ITEMS = 1000;

export function recipeLabel(
  lines: readonly { productName: string; gtin14: string; quantity: string | number }[],
) {
  return lines
    .map((item) => item.productName + " (" + item.gtin14 + ") × " + item.quantity)
    .join(", ");
}

type InputIssue = "invalid" | "repeated" | "existing" | "archived";
export type InputRow = { gtin: string; issue?: InputIssue };

export function parseList(text: string, products: readonly OfficeProduct[]): InputRow[] {
  const active = new Set(products.filter((p) => !p.archived).map((p) => p.gtin14));
  const archived = new Set(products.filter((p) => p.archived).map((p) => p.gtin14));
  const seen = new Set<string>();
  return text
    .split(/[\s,;]+/u)
    .filter(Boolean)
    .map((raw) => {
      const checked = gtinRule.safeParse(raw);
      if (!checked.success) return { gtin: raw, issue: "invalid" };
      const gtin = toGtin14(checked.data);
      if (seen.has(gtin)) return { gtin, issue: "repeated" };
      seen.add(gtin);
      if (active.has(gtin)) return { gtin, issue: "existing" };
      if (archived.has(gtin)) return { gtin, issue: "archived" };
      return { gtin };
    });
}

function resolveRecipe(
  card: ImportCard,
  gtin: string,
  products: readonly OfficeProduct[],
): SetItem[] | null {
  const components = new Map(
    products
      .filter(
        (p) =>
          !p.archived &&
          !p.demo &&
          p.status === "active" &&
          p.chzProductGroupCode === COSMETICS_GROUP &&
          p.setItems === undefined,
      )
      .map((p) => [p.gtin14, p.name]),
  );
  const items: SetItem[] = [];
  const seen = new Set([gtin]);
  let total = 0;
  for (const part of card.composition) {
    const checked = gtinRule.safeParse(part.gtin);
    if (!checked.success || part.quantity < 1) return null;
    const gtin14 = toGtin14(checked.data);
    const productName = components.get(gtin14);
    total += part.quantity;
    if (!productName || seen.has(gtin14) || total > MAX_SET_ITEMS) return null;
    seen.add(gtin14);
    items.push({ gtin14, productName, quantity: part.quantity });
  }
  return items.length ? items : null;
}

export type CatalogDetails = {
  tnved?: string;
  alcoholVolume?: string;
  shelfLifeDays?: string;
  certificate?: NonNullable<OfficeProduct["chzCertificate"]>;
};
export const detailKeys = ["tnved", "alcoholVolume", "shelfLifeDays", "certificate"] as const;

export function detailText(
  details: CatalogDetails,
  key: keyof CatalogDetails,
  t: (key: string) => string,
) {
  const value = details[key];
  return typeof value === "string"
    ? value
    : value
      ? [
          t("office.chzDirect.certificateKind." + value.kind),
          value.number,
          value.date.split("-").reverse().join("."),
        ].join(" · ")
      : "";
}

// True API §10, good_attrs. Never infer units, choose between documents, or
// silently select the first value of a repeated classification.
function readDetails(card: ImportCard, group: ProductGroup | undefined): CatalogDetails {
  const result: CatalogDetails = {};
  if (!group || card.isSet) return result;
  const { keys, certificate } = documentFields(String(group.code));
  const attrs = (card.attributesTruncated ? [] : card.attributes).map((a) => ({
    ...a,
    name: a.name.trim().toLowerCase().replaceAll("ё", "е").replace(/\s+/gu, " "),
    value: a.value.trim(),
    unit: a.unit?.trim().toLowerCase() ?? "",
  }));
  const codes = new Set(
    attrs
      .filter((a) => a.id === 13933 || /^(?:код )?тн ?вэд(?: еаэс)?$/u.test(a.name))
      .map((a) => a.value.replace(/\s/gu, "")),
  );
  if (card.tnved) codes.add(card.tnved);
  const [code] = codes;
  if (
    keys.includes("tnved") &&
    codes.size === 1 &&
    code &&
    chzProductionSchema.shape.tnved.safeParse(code).success
  )
    result.tnved = code;
  const spirits = attrs.filter((a) =>
    /^(?:объемная доля этилового спирта|крепость)(?:,? %)?$/u.test(a.name),
  );
  const spirit = spirits[0];
  if (
    keys.includes("alcoholVolume") &&
    spirits.length === 1 &&
    spirit &&
    (spirit.unit === "%" ||
      (!spirit.unit && (spirit.name.endsWith("%") || spirit.value.endsWith("%"))))
  ) {
    const value = spirit.value.replace(/\s*%$/u, "").replace(",", ".");
    if (chzProductionSchema.shape.alcoholVolume.safeParse(value).success)
      result.alcoholVolume = value;
  }
  const limits = attrs.filter((a) => /^срок годности(?:,? (?:сутки|суток|дней))?$/u.test(a.name));
  const limit = limits[0];
  if (limits.length === 1 && limit) {
    const days = /^(\d+)\s*(сут\.?|суток|сутки|дней|день|дня|дн\.?)?$/u.exec(limit.value);
    const unit = limit.unit || days?.[2] || limit.name.split(" ")[2];
    if (
      days?.[1] &&
      unit &&
      /^(сут\.?|суток|сутки|дней|день|дня|дн\.?)$/u.test(unit) &&
      shelfLifeDaysRule.safeParse(days[1]).success
    )
      result.shelfLifeDays = days[1];
  }
  if (!certificate) return result;
  // A scoped product/info response knows whether documents are active.
  if (card.permits !== undefined) {
    const today = civilToday("Europe/Moscow");
    const active = card.permits.filter(
      (doc) => doc.dateTo == null || (isCivilDate(doc.dateTo) && doc.dateTo >= today),
    );
    if (active.length === 1 && active[0]) {
      const { kind, number, date } = active[0];
      const parsed = chzCertificateSchema.safeParse({ kind, number, date });
      if (parsed.success && validDocumentDate(kind, date)) result.certificate = parsed.data;
    }
    return result;
  }
  // 23555 and 23890 are registration credentials, not state registration certificates.
  const permits = attrs.filter(
    (a) =>
      a.id === 23557 ||
      a.id === 23561 ||
      (a.id !== 23555 &&
        a.id !== 23890 &&
        a.name === "свидетельство о государственной регистрации"),
  );
  const permit = permits[0];
  if (permits.length === 1 && permit) {
    const parts = permit.value.split(":::");
    const parsed = chzCertificateSchema.safeParse({
      kind:
        permit.id === 23557
          ? "CONFORMITY_DECLARATION"
          : permit.id === 23561
            ? "CONFORMITY_CERTIFICATE"
            : "STATE_REGISTRATION_CERTIFICATE",
      number: parts[0],
      date: parts[1],
    });
    if (
      parts.length === 2 &&
      parsed.success &&
      validDocumentDate(parsed.data.kind, parsed.data.date)
    )
      result.certificate = parsed.data;
  }
  return result;
}

export function proposal(
  row: ImportResult,
  groups: readonly ProductGroup[],
  products: readonly OfficeProduct[],
) {
  if ("issue" in row) return { issue: row.issue } as const;
  const { card, gtin } = row;
  const group = groups.find((g) => g.code === card.group);
  const name = productNameRule.safeParse(card.name).data;
  if (card.isKit) return { issue: "kit" } as const;
  const recipe = card.isSet ? resolveRecipe(card, gtin, products) : null;
  if (card.isSet && (group?.code !== COSMETICS_GROUP || !recipe))
    return { issue: "recipe" } as const;
  const details = readDetails(card, group);
  const { shelfLifeDays, certificate, ...production } = details;
  const create = name
    ? productCreate({
        ...toProductInput({
          ...productFields(null),
          shelfLifeDays: shelfLifeDays ?? "",
          production,
          certificateKind: certificate?.kind ?? "",
          certificateNumber: certificate?.number ?? "",
          certificateDate: certificate?.date ?? "",
          gtin14: gtin,
          name,
          chzProductGroupCode: String(group?.code ?? ""),
        }),
        ...(recipe ? { setItems: recipe } : {}),
      })
    : null;
  return { card, group, name, recipe, create, details };
}

export type Proposal = Extract<ReturnType<typeof proposal>, { card: ImportCard }>;
export type CatalogChange = {
  details?: CatalogDetails;
  name?: string;
  group?: number;
  recipe?: SetItem[];
  photo?: EncodedPhoto;
};
