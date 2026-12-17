import { WrappingInput } from "../../components/WrappingInput.js";
import { useTranslation } from "react-i18next";
import { Field, Input, DatePicker, Textarea } from "@markiro/ui";
import {
  type AgreementDetail,
  type IndividualOrder,
  type UpdateAgreementInput,
  platformAgreementContracts,
} from "@markiro/platform-contracts";
import { AgreementDocumentFormField } from "./AgreementDocumentFormField.js";

const scopeKeys = ["site", "plan", "period", "activation", "limits", "price", "services"] as const;
export function conditionsOf(a?: AgreementDetail) {
  return {
    city: a?.city ?? "",
    conclusionDate: a?.conclusionDate ?? "",
    documentForm: a?.documentForm ?? "ru",
    position: a?.signatory.position ?? "",
    fullName: a?.signatory.fullName ?? "",
    authorityBasis: a?.signatory.authorityBasis ?? "",
    disputeVenue: a?.terms.disputeVenue ?? "",
    penaltyRatePercent: a?.terms.penaltyRatePercent ?? "",
    penaltyCapPercent: a?.terms.penaltyCapPercent ?? "",
    scope: a?.terms.scope ?? {
      site: "",
      plan: "",
      period: "",
      activation: "",
      limits: "",
      price: "",
      services: "",
    },
  };
}
export type Conditions = ReturnType<typeof conditionsOf>;
export function conditionPayload(v: Conditions) {
  const nullable = (s: string) => s.trim() || null;
  return {
    city: nullable(v.city),
    conclusionDate: nullable(v.conclusionDate),
    documentForm: v.documentForm,
    signatory: {
      position: nullable(v.position),
      fullName: nullable(v.fullName),
      authorityBasis: nullable(v.authorityBasis),
    },
    terms: {
      disputeVenue: nullable(v.disputeVenue),
      penaltyRatePercent: nullable(v.penaltyRatePercent),
      penaltyCapPercent: nullable(v.penaltyCapPercent),
      ...(scopeKeys.some((k) => v.scope[k].trim()) ? { scope: v.scope } : {}),
    },
  };
}

export function invalidField(v: UpdateAgreementInput) {
  const parsed = platformAgreementContracts.update.body.safeParse(v);
  if (parsed.success) return null;
  const field = String(parsed.error.issues[0]?.path.at(-1));
  const ids: Record<string, string> = {
    settlementAccount: "rs",
    correspondentAccount: "ks",
    bankName: "bank",
    conclusionDate: "date",
  };
  const element = document.getElementById("agreement-" + (ids[field] ?? field));
  element?.focus();
  return (
    document.querySelector('label[for="agreement-' + (ids[field] ?? field) + '"]')?.textContent ??
    field
  );
}

export function AgreementConditions({
  value: v,
  onChange,
}: {
  value: Conditions;
  onChange: (c: Conditions) => void;
}) {
  const { t, i18n } = useTranslation();
  const fields = [
    ["position", "signatoryPosition"],
    ["fullName", "signatoryName"],
    ["authorityBasis", "authorityBasis"],
    ["disputeVenue", "disputeVenue"],
    ["penaltyRatePercent", "penaltyRate"],
    ["penaltyCapPercent", "penaltyCap"],
  ] as const;
  return (
    <>
      <div className="agreement-group__grid agreement-group__grid--three">
        <AgreementDocumentFormField
          value={v.documentForm}
          onChange={(documentForm) => onChange({ ...v, documentForm })}
        />
        <Field label={t("agreements.fields.city")} htmlFor="agreement-city">
          <Input
            id="agreement-city"
            value={v.city}
            onChange={(e) => onChange({ ...v, city: e.target.value })}
          />
        </Field>
        <DatePicker
          id="agreement-date"
          label={t("agreements.fields.conclusionDate")}
          locale={i18n.language}
          placeholder={t("reports.calendar.placeholder")}
          clearLabel={t("reports.calendar.clear")}
          calendarLabel={t("reports.calendar.title")}
          previousMonthLabel={t("reports.calendar.previousMonth")}
          nextMonthLabel={t("reports.calendar.nextMonth")}
          value={v.conclusionDate}
          onValueChange={(value) => onChange({ ...v, conclusionDate: value ?? "" })}
        />
      </div>
      <h3 className="agreement-group__title">{t("agreements.deal.negotiation")}</h3>
      <div className="agreement-group__grid">
        {fields.map(([key, label]) => (
          <Field key={key} label={t("agreements.fields." + label)} htmlFor={"agreement-" + key}>
            {key === "penaltyRatePercent" || key === "penaltyCapPercent" ? (
              <Input
                id={"agreement-" + key}
                value={v[key]}
                onChange={(e) => onChange({ ...v, [key]: e.target.value })}
              />
            ) : (
              <WrappingInput
                id={"agreement-" + key}
                value={v[key]}
                onChange={(e) => onChange({ ...v, [key]: e.target.value })}
              />
            )}
          </Field>
        ))}
      </div>
      <h3 className="agreement-group__title">{t("agreements.deal.appendix")}</h3>
      <p className="agreement-panel__note">{t("agreements.deal.appendixHint")}</p>
      <ScopeFields scope={v.scope} onChange={(scope) => onChange({ ...v, scope })} />
    </>
  );
}

function ScopeFields({
  scope,
  onChange,
}: {
  scope: IndividualOrder;
  onChange: (v: IndividualOrder) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="agreement-group__grid">
      {scopeKeys.map((key) => (
        <Field
          key={key}
          className={key === "services" ? "agreement-group__wide" : ""}
          label={t("agreements.deal." + key)}
          htmlFor={"agreement-" + key}
        >
          <Textarea
            rows={2}
            maxLength={500}
            id={"agreement-" + key}
            value={scope[key]}
            onChange={(e) => onChange({ ...scope, [key]: e.target.value })}
          />
        </Field>
      ))}
    </div>
  );
}
