import { useTranslation } from "react-i18next";
import { calculateDocumentTotals, normalizeMoneyInput } from "../documents/documentDraft.js";
import { formatVat } from "./CatalogVatField.js";
import type { MonthlyServiceTermsDraft } from "./MonthlyServiceTermsFields.js";
import type { MonthlyServiceTerms } from "@markiro/platform-contracts";

/** One catalog unit, with both established document rounding conventions made explicit. */
export function CatalogPayablePreview({
  price,
  vatRateBps,
  vatIncluded,
}: {
  price: string;
  vatRateBps: number | null;
  vatIncluded: boolean;
}) {
  const { t } = useTranslation();
  const normalized = normalizeMoneyInput(price);
  if (!/^\d{1,12}\.\d{2}$/.test(normalized)) return null;
  const lines = [{ quantity: 1, agreedUnitPrice: normalized, vatRateBps, vatIncluded }];
  const invoice = calculateDocumentTotals("invoice", lines);
  const offer = calculateDocumentTotals("offer", lines);
  const differs = invoice.total !== offer.total || invoice.vatTotal !== offer.vatTotal;
  const amounts = (totals: typeof invoice) => (
    <>
      {t("catalog.payable.vat")}: {totals.vatTotal} RUB · {t("catalog.payable.total")}:{" "}
      {totals.total} RUB
    </>
  );
  return (
    <div className="catalog-payable-preview">
      <p>
        {t("catalog.payable.price")}: {normalized} RUB ·{" "}
        {formatVat(vatRateBps, vatIncluded, (key, options) => t(key, options ?? {}))}
      </p>
      {differs ? (
        <>
          <p>
            {t("catalog.payable.invoice")}: {amounts(invoice)}
          </p>
          <p>
            {t("catalog.payable.offer")}: {amounts(offer)}
          </p>
        </>
      ) : (
        <p>{amounts(invoice)}</p>
      )}
    </div>
  );
}

export function MonthlyServicePreview({
  terms,
}: {
  terms: MonthlyServiceTerms | MonthlyServiceTermsDraft;
}) {
  const { t, i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const scope = (en && terms.scopeEn) || terms.scopeRu;
  const hours = (en && terms.operatingHoursEn) || terms.operatingHoursRu;
  const schedule = (en && terms.schedulingTermsEn) || terms.schedulingTermsRu;
  return (
    <div className="catalog-payable-preview">
      <strong>{t("catalog.monthlyService.recurring")}</strong>
      <dl>
        <div>
          <dt>{t("catalog.monthlyService.includedMinutes")}</dt>
          <dd>
            {/^[1-9]\d*$/.test(String(terms.includedMinutes))
              ? t("catalog.monthlyService.minutesPreview", { count: Number(terms.includedMinutes) })
              : "—"}
          </dd>
        </div>
        <div>
          <dt>
            {t(
              en && terms.scopeEn
                ? "catalog.monthlyService.scopeEn"
                : "catalog.monthlyService.scopeRu",
            )}
          </dt>
          <dd>{scope || "—"}</dd>
        </div>
        {hours && (
          <div>
            <dt>
              {t(
                en && terms.operatingHoursEn
                  ? "catalog.monthlyService.operatingHoursEn"
                  : "catalog.monthlyService.operatingHoursRu",
              )}
            </dt>
            <dd>{hours}</dd>
          </div>
        )}
        {schedule && (
          <div>
            <dt>
              {t(
                en && terms.schedulingTermsEn
                  ? "catalog.monthlyService.schedulingTermsEn"
                  : "catalog.monthlyService.schedulingTermsRu",
              )}
            </dt>
            <dd>{schedule}</dd>
          </div>
        )}
        <div>
          <dt>{t("catalog.monthlyService.policy")}</dt>
          <dd>{t("catalog.monthlyService.noCarryover")}</dd>
        </div>
        <div>
          <dt>{t("catalog.monthlyService.excess")}</dt>
          <dd>{t("catalog.monthlyService.externalApproval")}</dd>
        </div>
      </dl>
    </div>
  );
}
