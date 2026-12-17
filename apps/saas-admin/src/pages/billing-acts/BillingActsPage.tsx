import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  Alert,
  SectionHeader,
  StatusChip,
  Button,
  Input,
  Select,
  Spinner,
  type TagPhase,
} from "@markiro/ui";
import type { BillingAct } from "@markiro/platform-contracts";

import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listInvoices } from "../billing/api.js";
import { listBillingActs } from "./api.js";

import { Registry, registryPage } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";

/**
 * `issued` — акт выпущен и печатная форма готова, это завершённое действие
 * (`done`), а не «идёт прямо сейчас». `cancelled` — отозван человеком,
 * запись сохранена в истории — `retired`, симметрично прекращённому
 * договору (`AGREEMENT_STATUS_TO_PHASE.terminated`).
 */
export const BILLING_ACT_STATUS_TO_PHASE: Record<BillingAct["status"], TagPhase> = {
  draft: "draft",
  issued: "done",
  cancelled: "retired",
};

const statuses = ["draft", "issued", "cancelled"] as const;

export function BillingActsPage() {
  const { t } = useTranslation();
  const { date, money } = useCommerceFormat();
  const { capabilities } = usePlatformPrincipal();
  const canRead = capabilities.includes("billing.read");
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const search = params.get("search") ?? "";
  const needle = search.trim().toLowerCase();
  const status = statuses.find((s) => s === params.get("status")) ?? "";
  const current = Number(params.get("page"));
  function change(key: "search" | "status" | "page", value: string) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("page");
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: key === "search" },
    );
  }
  const acts = useQuery({
    queryKey: ["platform", "billing", "acts"],
    queryFn: listBillingActs,
    enabled: canRead,
  });
  const invoices = useQuery({
    queryKey: ["platform", "invoices"],
    queryFn: listInvoices,
    enabled: canRead,
  });
  const byId = new Map(invoices.data?.items.map((i) => [i.id, i]));
  const rows = (acts.data?.items ?? []).map((act) => {
    const linked = act.invoiceId && !invoices.error ? byId.get(act.invoiceId) : undefined;
    const invoice = linked?.tenantId === act.tenantId ? linked : undefined;
    return { ...act, invoice };
  });
  const incomplete = !invoices.isPending && rows.some((row) => row.invoiceId && !row.invoice);
  const page = registryPage(
    rows.filter(
      (row) =>
        (!status || row.status === status) &&
        [row.number, row.invoice?.tenantName, row.invoice?.number].some((value) =>
          value?.toLowerCase().includes(needle),
        ),
    ),
    Number.isSafeInteger(current) && current > 0 ? current - 1 : 0,
    (index) => change("page", index === 0 ? "" : String(index + 1)),
  );
  if (!canRead)
    return (
      <section className="registry-page">
        <SectionHeader title={t("billingActs.registry.title")} />
        <Alert tone="error">{t("billingActs.detail.forbiddenBody")}</Alert>
      </section>
    );
  return (
    <section className="registry-page acts-registry">
      <SectionHeader
        title={t("billingActs.registry.title")}
        description={t("billingActs.registry.description")}
        actionsLabel={t("billingActs.actions")}
        actions={
          capabilities.includes("billing.write") && (
            <Link className="commerce-primary" to="/billing-acts/new">
              {t("billingActs.registry.create")}
            </Link>
          )
        }
      />
      <div className="registry-filters" role="group" aria-label={t("billingActs.registry.ledger")}>
        <Input
          label={t("agreements.filters.search")}
          value={search}
          maxLength={200}
          placeholder={t("billingActs.registry.searchHint")}
          onChange={(event) => change("search", event.target.value)}
        />
        <Select
          native
          label={t("billingActs.detail.status")}
          value={status}
          options={[
            { value: "", label: t("commerce.all") },
            ...statuses.map((value) => ({ value, label: t("billingActs.status." + value) })),
          ]}
          onValueChange={(value) => change("status", value)}
        />
      </div>
      {incomplete && (
        <Alert tone="warn">
          <strong>{t("billingActs.registry.incomplete")}</strong>{" "}
          {t("billingActs.registry.incompleteHint")}{" "}
          <Button
            variant="ghost"
            loading={invoices.isFetching}
            onClick={() => void invoices.refetch()}
          >
            {t("offerWorkspace.retry")}
          </Button>
        </Alert>
      )}
      <section
        aria-label={t("billingActs.registry.ledger")}
        aria-busy={acts.isPending || invoices.isPending}
      >
        {acts.error ? (
          <Alert tone="error">
            {t("billingActs.registry.loadError")}{" "}
            <Button variant="ghost" onClick={() => void acts.refetch()}>
              {t("offerWorkspace.retry")}
            </Button>
          </Alert>
        ) : acts.isPending ? (
          <Spinner label={t("billingActs.registry.loading")} />
        ) : (
          <Registry
            page={page}
            name={t("billingActs.registry.title")}
            empty={t("billingActs.registry.empty")}
            reset={needle || status ? () => setParams({}) : undefined}
            columns={[
              {
                key: "number",
                width: 151,
                title: t("billingActs.fields.number"),
                mono: true,
                render: (act) => (
                  <>
                    <Link
                      to={"/billing-acts/" + act.id}
                      state={{ returnTo: "/billing-acts" + location.search }}
                    >
                      {act.number}
                    </Link>
                    {act.document && (
                      <small>
                        PDF ·{" "}
                        {act.document.state === "ready"
                          ? t("billingActs.detail.revision", { revision: act.document.revision })
                          : t("billingActs.detail.documentState." + act.document.state)}
                      </small>
                    )}
                  </>
                ),
              },
              {
                key: "company",
                title: t("commerce.company"),
                render: (act) => (
                  <Link to={"/tenants/" + act.tenantId}>
                    {act.invoice?.tenantName ?? t("billingActs.detail.openTenant")}
                  </Link>
                ),
              },
              {
                key: "invoice",
                width: 147,
                title: t("billingActs.fields.invoice"),
                mono: true,
                render: (act) =>
                  act.invoice ? (
                    <Link to={"/invoices/" + act.invoice.id}>{act.invoice.number}</Link>
                  ) : act.invoiceId ? (
                    "—"
                  ) : (
                    t("billingActs.registry.withoutInvoice")
                  ),
              },
              {
                key: "period",
                width: 136,
                title: t("billingActs.registry.period"),
                mono: true,
                render: (act) => (
                  <>
                    {date(act.periodStart)}&nbsp;– {date(act.periodEnd)}
                  </>
                ),
              },
              {
                key: "total",
                width: 138,
                title: t("billingActs.registry.invoiceTotal"),
                mono: true,
                align: "right",
                render: (act) => (act.invoice ? money(act.invoice.total) : "—"),
              },
              {
                key: "status",
                width: 139,
                title: t("billingActs.detail.status"),
                render: (act) => (
                  <StatusChip
                    phase={BILLING_ACT_STATUS_TO_PHASE[act.status]}
                    label={t("billingActs.status." + act.status)}
                  />
                ),
              },
            ]}
          />
        )}
      </section>
    </section>
  );
}
