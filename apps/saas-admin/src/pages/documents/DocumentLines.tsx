import { Button, DatePicker, Input, Select, Textarea, UiSymbol } from "@markiro/ui";
import { useTranslation } from "react-i18next";

import { useDocumentCalendar } from "./useDocumentCalendar.js";
import {
  explicitTermOf,
  getSupportedActivationPolicies,
  type DocumentDraft,
  type DocumentKind,
  type DocumentLineDraft,
} from "./documentDraft.js";

const VAT_OPTIONS = [
  { value: "included", labelKey: "documents.vatIncluded" },
  { value: "excluded", labelKey: "documents.vatExcluded" },
] as const;

function policyLabelKey(policy: NonNullable<DocumentLineDraft["activationPolicy"]>) {
  return `documents.policies.${policy}`;
}

export function DocumentLines({
  kind,
  submitting,
  draft,
  errors,
  onQuantityChange,
  onPriceChange,
  onPriceBlur,
  onDescriptionChange,
  onPriceOverrideReasonChange,
  onVatIncludedChange,
  onPolicyChange,
  onTermChange,
  onMove,
  onRemove,
}: {
  kind: DocumentKind;
  submitting: boolean;
  draft: DocumentDraft;
  errors: Record<string, string>;
  onQuantityChange: (line: DocumentLineDraft, quantity: number) => void;
  onPriceChange: (line: DocumentLineDraft, price: string) => void;
  onPriceBlur: (line: DocumentLineDraft, price: string) => void;
  onDescriptionChange: (line: DocumentLineDraft, description: string) => void;
  onPriceOverrideReasonChange: (line: DocumentLineDraft, reason: string) => void;
  onVatIncludedChange: (line: DocumentLineDraft, included: boolean) => void;
  onPolicyChange: (
    line: DocumentLineDraft,
    policy: NonNullable<DocumentLineDraft["activationPolicy"]>,
  ) => void;
  onTermChange: (line: DocumentLineDraft, termStart: string, termEnd: string) => void;
  onMove: (line: DocumentLineDraft, direction: -1 | 1) => void;
  onRemove: (line: DocumentLineDraft) => void;
}) {
  const { t, i18n } = useTranslation();

  const calendar = useDocumentCalendar();
  const frozen = Boolean(draft.sourceOfferId);
  return (
    <ol className="draft-lines" aria-labelledby="document-lines-title">
      {draft.lines.map((line, index) => {
        const name = i18n.language.startsWith("en") ? line.nameEn : line.nameRu;
        const prefix = `lines.${line.id}`;
        const policies = getSupportedActivationPolicies(kind, line.kind);
        const { start, end } = explicitTermOf(line);
        const terms = line.commercialTerms;
        const unit =
          terms?.subject === "software_license" && terms.billingPeriod
            ? t(`catalog.units.${terms.billingPeriod}`)
            : line.kind === "plan" && !terms
              ? t("catalog.units." + line.unit, { defaultValue: line.unit })
              : line.unit;
        return (
          <li key={line.id} className="draft-line">
            <div className="draft-line__header">
              <div>
                <h3>{name}</h3>
                <p className="draft-line__meta">
                  <span>
                    {line.catalogItemCode && line.version > 0
                      ? `${line.catalogItemCode} · v${line.version} · ${unit}`
                      : unit}
                  </span>
                  {terms?.billingPeriod && terms.activationRule ? (
                    <> · {t(`commercial.activation.${terms.activationRule}`)}</>
                  ) : null}
                  {line.vatRateBps === null && <> · {t("documents.noVat")}</>}
                  {policies.length === 0 && <> · {t("documents.noActivation")}</>}
                </p>
              </div>
              {!frozen && (
                <div className="draft-line-actions">
                  {draft.lines.length > 1 && (
                    <>
                      <Button
                        type="button"
                        variant="plain"
                        className="draft-line__action"
                        aria-label={t("documents.moveUp", { name })}
                        title={t("documents.moveUp", { name })}
                        disabled={index === 0}
                        onClick={() => onMove(line, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        type="button"
                        variant="plain"
                        className="draft-line__action"
                        aria-label={t("documents.moveDown", { name })}
                        title={t("documents.moveDown", { name })}
                        disabled={index === draft.lines.length - 1}
                        onClick={() => onMove(line, 1)}
                      >
                        ↓
                      </Button>
                    </>
                  )}
                  <Button
                    type="button"
                    variant="plain"
                    className="draft-line__action"
                    aria-label={t("documents.remove", { name })}
                    title={t("documents.remove", { name })}
                    onClick={() => onRemove(line)}
                  >
                    <UiSymbol name="close" />
                  </Button>
                </div>
              )}
            </div>
            {kind === "offer" && !terms ? (
              <p className="field-error">{t("offerWorkspace.lineTermsMissing", { name })}</p>
            ) : null}
            <div className="draft-line__prices">
              <Input
                label={t("documents.columns.quantity")}
                aria-label={t("documents.quantityFor", { name })}
                disabled={line.kind === "plan" || frozen}
                value={String(line.quantity)}
                inputMode="numeric"
                {...(errors[`${prefix}.quantity`]
                  ? { error: t(`documents.errors.${errors[`${prefix}.quantity`]}`) }
                  : {})}
                onChange={(event) => onQuantityChange(line, Number(event.target.value))}
              />

              <Input
                label={t("documents.priceRub")}
                aria-label={t("documents.priceFor", { name })}
                disabled={frozen}
                value={line.agreedUnitPrice}
                inputMode="decimal"
                mono
                {...(errors[`${prefix}.agreedUnitPrice`]
                  ? { error: t(`documents.errors.${errors[`${prefix}.agreedUnitPrice`]}`) }
                  : {})}
                onChange={(event) => onPriceChange(line, event.target.value)}
                onBlur={(event) => onPriceBlur(line, event.target.value)}
              />

              {line.vatRateBps !== null && (
                <Select<"included" | "excluded">
                  label={t("documents.columns.vat")}
                  aria-label={t("documents.vatFor", { name })}
                  options={VAT_OPTIONS.map((option) => ({
                    value: option.value,
                    label: t(option.labelKey),
                  }))}
                  disabled={frozen}
                  value={line.vatIncluded ? "included" : "excluded"}
                  onValueChange={(value) => onVatIncludedChange(line, value === "included")}
                />
              )}

              {policies.length > 0 && (
                <Select<NonNullable<DocumentLineDraft["activationPolicy"]>>
                  label={t("documents.columns.policy")}
                  aria-label={t("documents.policyFor", { name })}
                  disabled={frozen}
                  options={policies.map((policy) => ({
                    value: policy,
                    label: t(policyLabelKey(policy)),
                  }))}
                  {...(line.activationPolicy ? { value: line.activationPolicy } : {})}
                  {...(errors[`${prefix}.activationPolicy`]
                    ? {
                        error: t(`documents.errors.${errors[`${prefix}.activationPolicy`]}`),
                      }
                    : {})}
                  onValueChange={(policy) => onPolicyChange(line, policy)}
                />
              )}
            </div>
            {line.kind === "plan" ? (
              <div className="draft-line__term">
                <div className="draft-line__dates">
                  <DatePicker
                    {...calendar}
                    label={t("documents.termStart")}
                    aria-label={t("documents.termStartFor", { name })}
                    disabled={frozen || submitting}
                    value={start}
                    onValueChange={(date) => onTermChange(line, date ?? "", end)}
                  />
                  <DatePicker
                    {...calendar}
                    label={t("documents.termEnd")}
                    aria-label={t("documents.termEndFor", { name })}
                    disabled={frozen || submitting}
                    value={end}
                    {...(errors[`${prefix}.term`]
                      ? { error: t(`documents.errors.${errors[`${prefix}.term`]}`) }
                      : {})}
                    onValueChange={(date) => onTermChange(line, start, date ?? "")}
                  />
                </div>
                {!frozen && <p>{t("documents.termHint")}</p>}
              </div>
            ) : null}
            <div className="draft-line__notes">
              {kind === "offer" ? (
                <Textarea
                  rows={2}
                  label={t("documents.reason")}
                  aria-label={t("documents.priceOverrideReasonFor", { name })}
                  disabled={frozen}
                  value={line.priceOverrideReason ?? ""}
                  onChange={(event) => onPriceOverrideReasonChange(line, event.target.value)}
                />
              ) : null}
              <Textarea
                label={t("documents.comment")}
                aria-label={t("documents.commentFor", { name })}
                disabled={frozen}
                value={line.descriptionRu ?? ""}
                rows={2}
                maxLength={10_000}
                onChange={(event) => onDescriptionChange(line, event.target.value)}
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
