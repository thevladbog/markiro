import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import {
  Alert,
  Button,
  Checkbox,
  Input,
  SectionHeader,
  Select,
  Spinner,
  StatusChip,
  type TagPhase,
} from "@markiro/ui";

import { Registry, useRegistry } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { listAgreements, type AgreementStatus, type AgreementSummary } from "./api.js";
import { TenantLink, useTenantNames } from "./tenantNames.js";

const STATUSES = ["draft", "in_review", "sent", "signed", "terminated"] as const;

/**
 * `in_review` и `sent` — предложено спекой как `attention`/`running`
 * (`docs/superpowers/specs/2026-09-19-tag-semantics-and-geometry-design.md`),
 * хотя граница между «на согласовании» и «отправлен» в продукте нечёткая:
 * обе фазы означают «ждём решения не от нас». Решение оставлено как в спеке
 * до отдельного продуктового разбора.
 */
export const AGREEMENT_STATUS_TO_PHASE: Record<AgreementStatus, TagPhase> = {
  draft: "draft",
  in_review: "attention",
  sent: "running",
  signed: "done",
  terminated: "retired",
};

export function AgreementStatusChip({
  status,
  offer,
}: {
  status: AgreementStatus;
  offer: boolean;
}) {
  const { t } = useTranslation();
  const waiting = offer && status === "sent";
  return (
    <StatusChip
      phase={waiting ? "attention" : AGREEMENT_STATUS_TO_PHASE[status]}
      label={
        waiting
          ? t("agreements.deal.waiting")
          : offer && status === "signed"
            ? t("agreements.deal.accepted")
            : t("agreements.statuses." + status)
      }
    />
  );
}

export function AgreementsPage() {
  const { t } = useTranslation();
  const { date } = useCommerceFormat();
  const navigate = useNavigate();
  const canWrite = usePlatformPrincipal().capabilities.includes("agreements.write");
  const [status, setStatus] = useState<AgreementStatus | "">("");
  const [basis, setBasis] = useState("");
  const [withoutTenant, setWithoutTenant] = useState(false);
  const [search, setSearch] = useState("");
  const query = {
    ...(status ? { status } : {}),
    ...(withoutTenant ? { withoutTenant: true } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
  };
  const agreements = useQuery({
    queryKey: ["platform", "agreements", query],
    queryFn: () => listAgreements(query),
  });
  const page = useRegistry(
    (agreements.data?.agreements ?? []).filter(
      (row) => !basis || (row.scenario ?? "individual") === basis,
    ),
  );
  const names = useTenantNames(page.visible.map((row) => row.tenantId));
  function reset() {
    setBasis("");
    setStatus("");
    setWithoutTenant(false);
    setSearch("");
    page.setIndex(0);
  }
  return (
    <section className="registry-page agreements-registry">
      <SectionHeader
        title={t("agreements.title")}
        actions={
          canWrite && (
            <Button onClick={() => void navigate("/agreements/new")}>
              {t("agreements.create")}
            </Button>
          )
        }
      />
      <div className="registry-filters" role="group" aria-label={t("agreements.filters.label")}>
        <Input
          id="agreements-search"
          label={t("agreements.filters.search")}
          value={search}
          placeholder={t("agreements.filters.searchPlaceholder")}
          maxLength={200}
          onChange={(event) => {
            setSearch(event.target.value);
            page.setIndex(0);
          }}
        />
        <Select
          native
          id="agreements-basis"
          label={t("commerce.basis")}
          value={basis}
          onValueChange={(value) => {
            setBasis(value);
            page.setIndex(0);
          }}
          options={[
            { value: "", label: t("commerce.all") },
            { value: "offer", label: t("agreements.deal.offerBadge") },
            { value: "individual", label: t("commerce.individual") },
          ]}
        />
        <Select
          id="agreements-status"
          label={t("agreements.filters.status")}
          value={status}
          options={[
            { value: "", label: t("commerce.all") },
            ...STATUSES.map((value) => ({
              value,
              label:
                value === "sent" && basis === "offer"
                  ? t("agreements.deal.waiting")
                  : value === "signed" && basis === "offer"
                    ? t("agreements.deal.accepted")
                    : t("agreements.statuses." + value),
            })),
          ]}
          onValueChange={(value) => {
            setStatus(value);
            page.setIndex(0);
          }}
        />
        <Checkbox
          checked={withoutTenant}
          onCheckedChange={(v) => {
            setWithoutTenant(v);
            page.setIndex(0);
          }}
          label={t("agreements.filters.withoutTenant")}
        />
      </div>
      {agreements.isPending ? (
        <Spinner label={t("shell.routeLoading")} />
      ) : agreements.error ? (
        <Alert tone="error">{t("agreements.loadError")}</Alert>
      ) : (
        <Registry<AgreementSummary>
          page={page}
          name={t("agreements.title")}
          empty={t("agreements.list.empty")}
          reset={basis || status || search.trim() || withoutTenant ? reset : undefined}
          columns={[
            {
              key: "number",
              width: 136,
              title: t("agreements.columns.number"),
              mono: true,
              render: (row) => <Link to={"/agreements/" + row.id}>{row.number}</Link>,
            },
            {
              key: "company",
              title: t("commerce.company"),
              render: (row) => (
                <>
                  {row.counterpartyName}
                  <small>
                    {row.counterpartyInn && (
                      <>
                        {t("agreements.columns.inn")} {row.counterpartyInn} ·{" "}
                      </>
                    )}
                    {row.tenantId ? (
                      <TenantLink tenantId={row.tenantId} name={names.get(row.tenantId)} />
                    ) : (
                      <span>{t("agreements.list.noTenant")}</span>
                    )}
                  </small>
                </>
              ),
            },
            {
              key: "basis",
              width: 164,
              title: t("commerce.basis"),
              render: (row) =>
                row.scenario === "offer" ? (
                  t("agreements.deal.offerBadge")
                ) : (
                  <>
                    {t("commerce.individual")}
                    <small>
                      {t(
                        row.documentForm === "ru_en"
                          ? "agreements.documentForm.badgeRuEn"
                          : "agreements.documentForm.badgeRu",
                      )}
                    </small>
                  </>
                ),
            },
            {
              key: "date",
              width: 115,
              title: t("commerce.date"),
              mono: true,
              render: (row) => (
                <>
                  {date(row.conclusionDate ?? row.createdAt)}
                  {!row.conclusionDate && <small>{t("commerce.created")}</small>}
                </>
              ),
            },
            {
              key: "status",
              width: 184,
              title: t("agreements.columns.status"),
              render: (row) => (
                <AgreementStatusChip offer={row.scenario === "offer"} status={row.status} />
              ),
            },
          ]}
        />
      )}
    </section>
  );
}
