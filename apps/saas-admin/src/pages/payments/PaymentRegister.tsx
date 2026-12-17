import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { Input, Select, StatusChip } from "@markiro/ui";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listInvoices } from "../billing/api.js";
import { useCommerceFormat } from "../commerce/format.js";
import { Registry, useRegistry, Facts, RecordHeader } from "../commerce/Registry.js";
import type { BillingPayment, PaymentMatch } from "./api.js";

const sources = ["manual", "bank_import"] as const;

export function PaymentRegister({
  payments,
  matches,
}: {
  payments: BillingPayment[];
  matches: PaymentMatch[];
}) {
  const { t } = useTranslation();
  const { money, date, time } = useCommerceFormat();
  const { capabilities } = usePlatformPrincipal();
  const invoices = useQuery({
    queryKey: ["platform", "invoices"],
    queryFn: listInvoices,
    enabled: capabilities.includes("billing.read"),
  });
  const byId = new Map(invoices.data?.items.map((i) => [i.id, i]));
  const byRow = new Map(
    matches.filter((m) => m.status === "matched").map((m) => [m.importRowId, m]),
  );
  const [params, setParams] = useSearchParams();
  const id = params.get("payment");
  const scope = params.get("invoice");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const needle = search.trim().toLowerCase();
  const rows = payments.map((p) => {
    const linked = byId.get(p.invoiceId);
    const invoice = linked?.tenantId === p.tenantId ? linked : undefined;
    const candidate = p.importRowId ? byRow.get(p.importRowId) : undefined;
    const match =
      candidate?.tenantId === p.tenantId && candidate.invoiceId === p.invoiceId
        ? candidate
        : undefined;
    const number = invoice?.number ?? match?.invoiceNumber;
    const company = invoice?.tenantName ?? match?.payerName;
    return { ...p, company, match, number };
  });
  const page = useRegistry(
    rows.filter(
      (p) =>
        (!scope || p.invoiceId === scope) &&
        (!source || p.source === source) &&
        [p.bankReference, p.number, p.company].some((v) => v?.toLowerCase().includes(needle)),
    ),
  );
  const back = {
    to: "/payments?tab=recorded" + (scope ? "&invoice=" + encodeURIComponent(scope) : ""),
    label: t("payments.open"),
  };
  if (id) {
    const row = rows.find((p) => p.id === id && (!scope || scope === p.invoiceId));
    if (!row)
      return (
        <div className="registry-empty">
          <p>{t("commerce.missingPayment")}</p>
          <Link to={back.to}>{back.label}</Link>
        </div>
      );
    return (
      <article className="payment-detail">
        <RecordHeader
          titleAs="h2"
          title={t("commerce.payment", { reference: row.bankReference })}
          subtitle={row.company}
          status={<StatusChip phase="done" label={t("payments.statuses.matched")} />}
          back={back}
        />
        <div className="record-layout">
          <section className="record-main">
            <h3>{t("commerce.paymentInfo")}</h3>
            <Facts
              rows={[
                [
                  t("payments.columns.date"),
                  date(row.paidAt) + " · " + time(row.paidAt) + " " + t("agreements.deal.msk"),
                ],
                [t("payments.columns.source"), t("commerce." + row.source)],
                [t("commerce.reference"), row.bankReference],
                [
                  t("payments.columns.invoice"),
                  <Link to={"/invoices/" + row.invoiceId}>
                    {row.number ?? t("commerce.openInvoice")}
                  </Link>,
                ],
                [
                  t("commerce.company"),
                  <Link to={"/tenants/" + row.tenantId}>
                    {row.company ?? t("payments.review.legalData")}
                  </Link>,
                ],
              ]}
            />
            {row.match?.paymentPurpose && <p>{row.match.paymentPurpose}</p>}
          </section>
          <aside className="record-side">
            <section className="record-task">
              <span className="commerce-kicker">{t("commerce.confirmed")}</span>
              <strong className="receipt-sum">{money(row.amount)}</strong>
              {row.match?.reason && <p>{row.match.reason}</p>}
              <Link className="commerce-primary" to={back.to}>
                {back.label}
              </Link>
            </section>
          </aside>
        </div>
      </article>
    );
  }
  const reset = () => {
    setSearch("");
    setSource("");
    page.setIndex(0);
    setParams({ tab: "recorded" });
  };
  return (
    <section className="recorded-registry" aria-label={t("payments.recorded.title")}>
      {scope && <Link to="/payments?tab=recorded">← {t("commerce.allPayments")}</Link>}
      <div className="registry-filters">
        <Input
          label={t("agreements.filters.search")}
          value={search}
          placeholder={t("commerce.findPayment")}
          onChange={(event) => {
            setSearch(event.target.value);
            page.setIndex(0);
          }}
        />
        <Select
          native
          label={t("payments.columns.source")}
          options={[
            { value: "", label: t("commerce.all") },
            ...sources.map((value) => ({ value, label: t("commerce." + value) })),
          ]}
          value={source}
          onValueChange={(value) => {
            setSource(value);
            page.setIndex(0);
          }}
        />
      </div>
      <Registry
        page={page}
        name={t("payments.recorded.title")}
        empty={t("payments.recorded.empty")}
        reset={needle || source || scope ? reset : undefined}
        columns={[
          {
            key: "number",
            width: "20%",
            title: t("commerce.reference"),
            mono: true,
            render: (p) => <Link to={back.to + "&payment=" + p.id}>{p.bankReference}</Link>,
          },
          { key: "company", title: t("commerce.company"), render: (p) => p.company ?? "—" },
          {
            key: "invoice",
            width: 149,
            title: t("payments.columns.invoice"),
            mono: true,
            render: (p) => (
              <Link to={"/invoices/" + p.invoiceId}>{p.number ?? t("commerce.openInvoice")}</Link>
            ),
          },
          {
            key: "date",
            width: 117,
            title: t("payments.columns.date"),
            mono: true,
            render: (p) => date(p.paidAt),
          },
          {
            key: "source",
            width: 109,
            title: t("payments.columns.source"),
            render: (p) => t("commerce." + p.source),
          },
          {
            key: "total",
            width: 138,
            title: t("payments.columns.amount"),
            align: "right",
            mono: true,
            render: (p) => money(p.amount),
          },
        ]}
      />
    </section>
  );
}
