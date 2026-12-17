import { WrappingInput } from "../../components/WrappingInput.js";
import { useState } from "react";
import type { AgreementRequisitesInput } from "@markiro/platform-contracts";
import { Field, Input, Select } from "@markiro/ui";
import { useTranslation } from "react-i18next";

import { AddressSuggestField } from "../legal/AddressSuggestField.js";
import { BankSuggestField } from "../legal/BankSuggestField.js";
import { OrganizationSuggestField } from "../legal/OrganizationSuggestField.js";

export type RequisitesDraft = {
  kind: AgreementRequisitesInput["kind"];
  name: string;
  inn: string;
  kpp: string;
  ogrn: string;
  ogrnip: string;
  address: string;
  email: string;
  phone: string;
  bankName: string;
  bic: string;
  settlementAccount: string;
  correspondentAccount: string;
};

export const EMPTY_REQUISITES: RequisitesDraft = {
  kind: "legal_entity",
  name: "",
  inn: "",
  kpp: "",
  ogrn: "",
  ogrnip: "",
  address: "",
  email: "",
  phone: "",
  bankName: "",
  bic: "",
  settlementAccount: "",
  correspondentAccount: "",
};

const KINDS = [
  "legal_entity",
  "sole_proprietor",
  "self_employed",
  "individual",
] as const satisfies readonly AgreementRequisitesInput["kind"][];

const nullable = (value: string): string | null => (value.trim() === "" ? null : value.trim());

/** Throws nothing: the contract schema is the validator, this only shapes. */
export function toRequisitesInput(draft: RequisitesDraft): AgreementRequisitesInput {
  const base = {
    name: draft.name.trim(),
    address: nullable(draft.address),
    email: nullable(draft.email),
    phone: nullable(draft.phone),
    bankName: nullable(draft.bankName),
    bic: nullable(draft.bic),
    settlementAccount: nullable(draft.settlementAccount),
    correspondentAccount: nullable(draft.correspondentAccount),
  };
  if (draft.kind === "legal_entity") {
    return { ...base, kind: draft.kind, inn: draft.inn, kpp: draft.kpp, ogrn: draft.ogrn };
  }
  if (draft.kind === "sole_proprietor") {
    return { ...base, kind: draft.kind, inn: draft.inn, ogrnip: draft.ogrnip };
  }
  if (draft.kind === "self_employed") {
    return { ...base, kind: draft.kind, inn: draft.inn };
  }
  return { ...base, kind: draft.kind, inn: nullable(draft.inn) };
}

export function fromRequisites(value: AgreementRequisitesInput): RequisitesDraft {
  return {
    ...EMPTY_REQUISITES,
    kind: value.kind,
    name: value.name,
    inn: value.inn ?? "",
    kpp: "kpp" in value ? value.kpp : "",
    ogrn: "ogrn" in value ? value.ogrn : "",
    ogrnip: "ogrnip" in value ? value.ogrnip : "",
    address: value.address ?? "",
    email: value.email ?? "",
    phone: value.phone ?? "",
    bankName: value.bankName ?? "",
    bic: value.bic ?? "",
    settlementAccount: value.settlementAccount ?? "",
    correspondentAccount: value.correspondentAccount ?? "",
  };
}

export function AgreementRequisitesForm({
  value,
  onChange,
  disabled = false,
  showErrors = false,
}: {
  value: RequisitesDraft;
  onChange: (next: RequisitesDraft) => void;
  disabled?: boolean;
  showErrors?: boolean;
}) {
  const { t } = useTranslation();
  const digitError = (text: string, length: number, optional = false) =>
    showErrors && !(optional && !text.trim()) && (text.length !== length || !/^\d+$/.test(text))
      ? { error: t("agreements.deal.digits", { length }) }
      : {};
  const [query, setQuery] = useState("");
  const set = <K extends keyof RequisitesDraft>(key: K, next: RequisitesDraft[K]) =>
    onChange({ ...value, [key]: next });

  return (
    <div className="agreement-requisites">
      <div
        role="group"
        aria-label={t("agreements.sections.counterparty")}
        className="agreement-group"
      >
        <h3 className="agreement-group__title">{t("agreements.sections.counterparty")}</h3>
        <div className="agreement-group__grid">
          <Select
            id="agreement-kind"
            label={t("agreements.fields.kind")}
            value={value.kind}
            disabled={disabled}
            options={KINDS.map((kind) => ({ value: kind, label: t(`agreements.kinds.${kind}`) }))}
            onValueChange={(next) => set("kind", next)}
          />

          {!disabled && (
            <div>
              <OrganizationSuggestField
                value={query}
                onValueChange={setQuery}
                onSelect={(suggestion) =>
                  onChange({
                    ...value,
                    // A suggestion fills; every field below stays editable, so a
                    // later manual correction simply wins.
                    kind: suggestion.kind,
                    name: suggestion.displayName,
                    inn: suggestion.inn,
                    kpp: suggestion.kpp ?? "",
                    ogrn: suggestion.ogrn ?? "",
                    ogrnip: suggestion.ogrnip ?? "",
                    address: suggestion.legalAddress?.value ?? value.address,
                  })
                }
              />
            </div>
          )}

          <div className="agreement-group__wide">
            <Field label={t("agreements.fields.name")} htmlFor="agreement-name">
              <WrappingInput
                id="agreement-name"
                value={value.name}
                disabled={disabled}
                onChange={(event) => set("name", event.target.value)}
              />
            </Field>
          </div>
        </div>
        <div className="agreement-group__grid agreement-group__grid--three">
          <Field
            label={t("agreements.fields.inn")}
            htmlFor="agreement-inn"
            {...digitError(
              value.inn,
              value.kind === "legal_entity" ? 10 : 12,
              value.kind === "individual",
            )}
          >
            <Input
              id="agreement-inn"
              value={value.inn}
              inputMode="numeric"
              disabled={disabled}
              onChange={(event) => set("inn", event.target.value)}
            />
          </Field>

          {value.kind === "legal_entity" && (
            <>
              <Field
                label={t("agreements.fields.kpp")}
                htmlFor="agreement-kpp"
                {...digitError(value.kpp, 9)}
              >
                <Input
                  id="agreement-kpp"
                  value={value.kpp}
                  inputMode="numeric"
                  disabled={disabled}
                  onChange={(event) => set("kpp", event.target.value)}
                />
              </Field>
              <Field
                label={t("agreements.fields.ogrn")}
                htmlFor="agreement-ogrn"
                {...digitError(value.ogrn, 13)}
              >
                <Input
                  id="agreement-ogrn"
                  value={value.ogrn}
                  inputMode="numeric"
                  disabled={disabled}
                  onChange={(event) => set("ogrn", event.target.value)}
                />
              </Field>
            </>
          )}

          {value.kind === "sole_proprietor" && (
            <Field
              label={t("agreements.fields.ogrnip")}
              htmlFor="agreement-ogrnip"
              {...digitError(value.ogrnip, 15)}
            >
              <Input
                id="agreement-ogrnip"
                value={value.ogrnip}
                inputMode="numeric"
                disabled={disabled}
                onChange={(event) => set("ogrnip", event.target.value)}
              />
            </Field>
          )}
        </div>
      </div>

      <div role="group" aria-label={t("agreements.sections.address")} className="agreement-group">
        <h3 className="agreement-group__title">{t("agreements.sections.address")}</h3>
        <div className="agreement-group__grid">
          <div className="agreement-group__wide">
            {disabled ? (
              <Field label={t("agreements.fields.address")} htmlFor="agreement-address">
                <WrappingInput id="agreement-address" value={value.address} disabled />
              </Field>
            ) : (
              <AddressSuggestField
                label={t("agreements.fields.address")}
                value={value.address}
                onValueChange={(next) => set("address", next)}
                onSelect={(suggestion) => set("address", suggestion.value)}
              />
            )}
          </div>

          <Field label={t("agreements.fields.email")} htmlFor="agreement-email">
            <Input
              id="agreement-email"
              type="email"
              value={value.email}
              disabled={disabled}
              onChange={(event) => set("email", event.target.value)}
            />
          </Field>

          <Field label={t("agreements.fields.phone")} htmlFor="agreement-phone">
            <Input
              id="agreement-phone"
              value={value.phone}
              disabled={disabled}
              onChange={(event) => set("phone", event.target.value)}
            />
          </Field>
        </div>
      </div>

      <div role="group" aria-label={t("agreements.sections.bank")} className="agreement-group">
        <h3 className="agreement-group__title">{t("agreements.sections.bank")}</h3>
        <div className="agreement-group__grid">
          {!disabled && (
            <div className="agreement-group__wide">
              <BankSuggestField
                value={value.bic}
                onValueChange={(next) => set("bic", next)}
                onSelect={(suggestion) =>
                  onChange({
                    ...value,
                    bic: suggestion.bic,
                    bankName: suggestion.bankName,
                    correspondentAccount:
                      suggestion.correspondentAccount ?? value.correspondentAccount,
                  })
                }
              />
            </div>
          )}

          <div className="agreement-group__wide">
            <Field label={t("agreements.fields.bankName")} htmlFor="agreement-bank">
              <WrappingInput
                id="agreement-bank"
                value={value.bankName}
                disabled={disabled}
                onChange={(event) => set("bankName", event.target.value)}
              />
            </Field>
          </div>
        </div>
        <div className="agreement-group__grid agreement-group__grid--three">
          <Field
            label={t("agreements.fields.bic")}
            htmlFor="agreement-bic"
            {...digitError(value.bic, 9, true)}
          >
            <Input
              id="agreement-bic"
              value={value.bic}
              inputMode="numeric"
              disabled={disabled}
              onChange={(event) => set("bic", event.target.value)}
            />
          </Field>

          <Field
            label={t("agreements.fields.settlementAccount")}
            htmlFor="agreement-rs"
            {...digitError(value.settlementAccount, 20, true)}
          >
            <Input
              id="agreement-rs"
              value={value.settlementAccount}
              inputMode="numeric"
              disabled={disabled}
              onChange={(event) => set("settlementAccount", event.target.value)}
            />
          </Field>

          <Field
            label={t("agreements.fields.correspondentAccount")}
            htmlFor="agreement-ks"
            {...digitError(value.correspondentAccount, 20, true)}
          >
            <Input
              id="agreement-ks"
              value={value.correspondentAccount}
              inputMode="numeric"
              disabled={disabled}
              onChange={(event) => set("correspondentAccount", event.target.value)}
            />
          </Field>
        </div>
      </div>
    </div>
  );
}
