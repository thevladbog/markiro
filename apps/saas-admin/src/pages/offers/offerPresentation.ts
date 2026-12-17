import { commercialErrorKey } from "../documents/commercialError.js";
import { ApiRequestError } from "../../api/client.js";

export function offerMoney(value: string, locale: string) {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "RUB" }).format(
    Number(value),
  );
}
export function offerErrorKey(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 403) return "offerWorkspace.errors.forbidden";
    if (
      [
        "offer_draft_changed",
        "offer_not_draft",
        "offer_version_stale",
        "offer_catalog_version_invalid",
        "offer_price_override_reason_required",
      ].includes(error.code ?? "")
    )
      return `offerWorkspace.errors.${error.code}`;
    if (error.code === "offer_preview_changed") return "offerWorkspace.errors.previewChanged";
    if (
      [
        "billing_seller_profile_required",
        "billing_buyer_profile_required",
        "billing_profile_unconfirmed",
        "billing_seller_account_required",
        "billing_seller_account_inactive",
      ].includes(error.code ?? "")
    )
      return `offerWorkspace.errors.${error.code}`;
  }
  return commercialErrorKey(error, "offerWorkspace.errors.action");
}
