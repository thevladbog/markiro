import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, Navigate } from "react-router";
import { Alert, Button, Card, Field, Input, Select, SectionHeader } from "@markiro/ui";
import type { CreateDealInput } from "@markiro/platform-contracts";

import { createAgreement } from "./api.js";
import {
  AgreementRequisitesForm,
  EMPTY_REQUISITES,
  toRequisitesInput,
} from "./AgreementRequisitesForm.js";
import {
  AgreementConditions,
  conditionsOf,
  conditionPayload,
  invalidField,
} from "./AgreementConditions.js";
import { OrderForm } from "./OrderForm.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";

export function CreateAgreementPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canWrite = usePlatformPrincipal().capabilities.includes("agreements.write");
  const client = useQueryClient();
  const [scenario, setScenario] = useState<"individual" | "offer">("individual");
  const [number, setNumber] = useState("");
  const [party, setParty] = useState(EMPTY_REQUISITES);
  const [conditions, setConditions] = useState(() => conditionsOf());
  const [invalid, setInvalid] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: CreateDealInput) => createAgreement(body),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ["platform", "agreements"] });
      guard.allowNextNavigation();
      void navigate("/agreements/" + result.agreement.id);
    },
  });
  const guard = useNavigationGuard(
    Boolean(
      number ||
      party !== EMPTY_REQUISITES ||
      JSON.stringify(conditions) !== JSON.stringify(conditionsOf()),
    ),
    create.isPending,
  );
  if (!canWrite) return <Navigate to="/agreements" replace />;
  return (
    <section className="catalog-page agreement-editor">
      <SectionHeader title={t("agreements.createTitle")} description={t("agreements.deal.intro")} />
      <Select
        native
        id="deal-scenario"
        label={t("agreements.deal.scenario")}
        value={scenario}
        options={
          [
            { value: "individual", label: t("agreements.deal.individual") },
            { value: "offer", label: t("agreements.deal.offer") },
          ] as const
        }
        disabled={create.isPending}
        onValueChange={(next) => {
          setScenario(next);
          setInvalid(null);
          create.reset();
        }}
      />
      {scenario === "offer" ? (
        <OrderForm busy={create.isPending} onSubmit={(order) => create.mutate({ order })} />
      ) : (
        <form
          className="agreement-form"
          onSubmit={(e) => {
            e.preventDefault();
            const counterparty = toRequisitesInput(party);
            const { city, conclusionDate, ...rest } = conditionPayload(conditions);
            const body = {
              ...rest,
              counterparty,
              ...(city ? { city } : {}),
              ...(conclusionDate ? { conclusionDate } : {}),
              ...(number.trim() ? { number: number.trim() } : {}),
            };
            const error = invalidField(body);
            setInvalid(error);
            if (!error) create.mutate(body);
          }}
        >
          <Card title={t("agreements.sections.requisites")} titleAs="h2">
            <AgreementRequisitesForm
              value={party}
              showErrors={Boolean(invalid)}
              onChange={(v) => {
                setInvalid(null);
                setParty(v);
              }}
            />
          </Card>
          <Card title={t("agreements.sections.contract")} titleAs="h2">
            <div className="agreement-panel">
              <Field
                label={t("agreements.fields.number")}
                htmlFor="agreement-number"
                hint={t("agreements.fields.numberHint")}
              >
                <Input
                  id="agreement-number"
                  maxLength={120}
                  value={number}
                  placeholder={t("agreements.fields.numberAuto")}
                  onChange={(e) => setNumber(e.target.value)}
                />
              </Field>
              <AgreementConditions
                value={conditions}
                onChange={(v) => {
                  setInvalid(null);
                  setConditions(v);
                }}
              />
            </div>
          </Card>
          {invalid && (
            <Alert tone="error">{t("agreements.deal.invalid", { field: invalid })}</Alert>
          )}
          <div className="agreement-transitions">
            <Button type="submit" disabled={create.isPending || !party.name.trim()}>
              {t("agreements.createSubmit")}
            </Button>
          </div>
        </form>
      )}
      {create.error && (
        <Alert tone="error">
          {t(scenario === "offer" ? "agreements.deal.invoiceError" : "agreements.deal.createError")}
        </Alert>
      )}
    </section>
  );
}
