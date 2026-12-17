import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router";
import { Alert, SectionHeader, StatusChip, Input, Select, Spinner } from "@markiro/ui";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listInvoices, type Invoice } from "./api.js";
import { invoiceStatusPhase } from "./invoice-status.js";
import { Registry, useRegistry } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";

const statuses = ["draft", "issued", "partially_paid", "paid", "cancelled"] as const;
export function BillingPage() {
  const { t } = useTranslation();
  const { money, date } = useCommerceFormat();
  const principal = usePlatformPrincipal();
  const invoices = useQuery({ queryKey: ["platform", "invoices"], queryFn: listInvoices });
  const location = useLocation();
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const page = useRegistry(
    (invoices.data?.items ?? []).filter(
      (i) =>
        (!status || i.status === status) &&
        [i.number, i.tenantName].some((value) => value.toLowerCase().includes(needle)),
    ),
  );
  return (
    <section className="registry-page invoices-registry">
      <SectionHeader
        title={t("billing.title")}
        description={t("billing.description")}
        actionsLabel={t("billing.actionsLabel")}
        actions={
          <span className="billing-header-actions">
            <Link to="/payments">{t("payments.open")}</Link>
            {principal.capabilities.includes("billing.write") && (
              <Link className="commerce-primary" to="/invoices/new">
                {t("billing.create")}
              </Link>
            )}
          </span>
        }
      />
      {(location.state as { createdDocument?: unknown } | null)?.createdDocument === "invoice" && (
        <Alert tone="ok">{t("billing.created")}</Alert>
      )}
      <div className="registry-filters" role="group" aria-label={t("agreements.filters.label")}>
        <Input
          label={t("agreements.filters.search")}
          value={search}
          placeholder={t("commerce.findInvoice")}
          onChange={(e) => {
            setSearch(e.target.value);
            page.setIndex(0);
          }}
        />
        <Select
          label={t("billing.status")}
          value={status}
          options={[
            { value: "", label: t("commerce.all") },
            ...statuses.map((value) => ({ value, label: t("billing.statuses." + value) })),
          ]}
          onValueChange={(v) => {
            setStatus(v);
            page.setIndex(0);
          }}
        />
      </div>
      <section aria-label={t("billing.registryTitle")} aria-busy={invoices.isPending}>
        {invoices.isPending ? (
          <Spinner label={t("billing.loading")} />
        ) : invoices.error ? (
          <Alert tone="error">{t("billing.loadError")}</Alert>
        ) : (
          <Registry<Invoice>
            page={page}
            name={t("billing.title")}
            empty={t("billing.empty")}
            reset={
              needle || status
                ? () => {
                    setStatus("");
                    setSearch("");
                    page.setIndex(0);
                  }
                : undefined
            }
            columns={[
              {
                key: "number",
                width: 154,
                title: t("billing.number"),
                mono: true,
                render: (i) => <Link to={"/invoices/" + i.id}>{i.number}</Link>,
              },
              {
                key: "company",
                title: t("commerce.company"),
                render: (i) => <Link to={"/tenants/" + i.tenantId}>{i.tenantName}</Link>,
              },
              {
                key: "date",
                width: 125,
                title: t("commerce.issueDate"),
                mono: true,
                render: (i) => date(i.issueDate),
              },
              {
                key: "due",
                width: 120,
                title: t("billing.dueDate"),
                mono: true,
                render: (i) => date(i.dueDate),
              },
              {
                key: "total",
                width: 138,
                title: t("billing.total"),
                mono: true,
                align: "right",
                render: (i) => money(i.total),
              },
              {
                key: "status",
                width: 148,
                title: t("billing.status"),
                render: (i) => (
                  <StatusChip
                    phase={invoiceStatusPhase(i.status)}
                    label={t("billing.statuses." + i.status)}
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
