import type { ImportCard, ImportResult } from "../../host/catalog-import.js";
import type { OfficeProduct, ProductGroup, SetItem } from "../../host/protocol.js";
import { productCreate } from "../../host/requests.js";
import { gtinRule, productNameRule, toGtin14 } from "../../lib/rules.js";
import type { EncodedPhoto } from "./photo-encode.js";
import { productFields, toProductInput } from "./product-form.js";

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
  const create = name
    ? productCreate({
        ...toProductInput({
          ...productFields(null),
          gtin14: gtin,
          name,
          chzProductGroupCode: String(group?.code ?? ""),
        }),
        ...(recipe ? { setItems: recipe } : {}),
      })
    : null;
  return { card, group, name, recipe, create };
}

export type Proposal = Extract<ReturnType<typeof proposal>, { card: ImportCard }>;
export type CatalogChange = {
  name?: string;
  group?: number;
  recipe?: SetItem[];
  photo?: EncodedPhoto;
};
