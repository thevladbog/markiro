import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useParams } from "react-router";
import { Alert, Button, SectionHeader, Spinner, StatusChip } from "@markiro/ui";
import type { BillingAct } from "@markiro/platform-contracts";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { getBillingRequest } from "../billing-requests/api.js";
import { getInvoice } from "../billing/api.js";
import { DocumentLine } from "../commerce/DocumentLine.js";
import { Facts, RecordHeader } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { registryReturnTo } from "../commerce/registryReturnTo.js";
import { openDocumentInNewTab } from "../documents/openDocumentInNewTab.js";
import { getBillingAct, getBillingActDocumentDownload } from "./api.js";
import { BILLING_ACT_STATUS_TO_PHASE } from "./BillingActsPage.js";

export function BillingActDetailPage() {
  const { actId = "" } = useParams();
  const { t } = useTranslation();
  const canRead = usePlatformPrincipal().capabilities.includes("billing.read");
  const detail = useQuery({
    queryKey: ["platform", "billing", "acts", actId],
    queryFn: () => getBillingAct(actId),
    enabled: Boolean(actId) && canRead,
  });
  if (!canRead)
    return (
      <section className="registry-page">
        <SectionHeader title={t("billingActs.detail.forbiddenTitle")} />
        <Alert tone="error">{t("billingActs.detail.forbiddenBody")}</Alert>
      </section>
    );
  if (detail.isPending) return <Spinner label={t("shell.routeLoading")} />;
  if (detail.error || detail.data.id !== actId)
    return (
      <section className="registry-page">
        <SectionHeader title={t("billingActs.detail.title")} />
        <Alert tone="error">
          {t("billingActs.detail.loadError")}{" "}
          <Button variant="secondary" onClick={() => void detail.refetch()}>
            {t("offerWorkspace.retry")}
          </Button>
        </Alert>
      </section>
    );
  return <ActRecord key={actId} act={detail.data} />;
}

function ActRecord({ act }: { act: BillingAct }) {
  const { t, i18n } = useTranslation();
  const { date, time, money } = useCommerceFormat();
  const timestamp = (value: string) =>
    date(value) + " · " + time(value) + " " + t("agreements.deal.msk");
  const location = useLocation();
  const english = i18n.language.startsWith("en");
  const invoiceQuery = useQuery({
    queryKey: ["platform", "invoices", act.invoiceId],
    queryFn: () => getInvoice(act.invoiceId ?? ""),
    enabled: Boolean(act.invoiceId),
  });
  const requestQuery = useQuery({
    queryKey: ["platform", "billing", "requests", act.requestId],
    queryFn: () => getBillingRequest(act.requestId ?? ""),
    enabled: Boolean(act.requestId),
  });
  const invoice =
    !invoiceQuery.error &&
    invoiceQuery.data?.id === act.invoiceId &&
    invoiceQuery.data.tenantId === act.tenantId
      ? invoiceQuery.data
      : undefined;
  const request =
    !requestQuery.error &&
    requestQuery.data?.id === act.requestId &&
    requestQuery.data.tenantId === act.tenantId
      ? requestQuery.data
      : undefined;
  const usage = act.serviceUsageSnapshot;
  const totals = usage.reduce(
    (sum, entry) => ({
      actual: sum.actual + entry.actualMinutes,
      allowance: sum.allowance + entry.allowanceMinutes,
    }),
    { actual: 0, allowance: 0 },
  );
  return (
    <section className="commerce-record act-record">
      <RecordHeader
        title={act.number}
        back={{
          to: registryReturnTo("/billing-acts", location.state),
          label: t("billingActs.backToRegistry"),
        }}
        subtitle={
          <Link to={"/tenants/" + act.tenantId}>
            {invoice?.tenantName ?? request?.tenantName ?? t("billingActs.detail.openTenant")}
          </Link>
        }
        status={
          <StatusChip
            phase={BILLING_ACT_STATUS_TO_PHASE[act.status]}
            label={t("billingActs.status." + act.status)}
          />
        }
      />
      <div className="record-layout">
        <ActPrintForm act={act} />
        <div className="record-main">
          <section>
            <h2>{t("billingActs.detail.summary")}</h2>
            <Facts
              rows={[
                [
                  t("billingActs.registry.period"),
                  date(act.periodStart) + " – " + date(act.periodEnd),
                ],
                [
                  t("billingActs.fields.invoiceSource"),
                  invoice ? (
                    <Link to={"/invoices/" + invoice.id}>{invoice.number}</Link>
                  ) : act.invoiceId ? (
                    "—"
                  ) : (
                    t("billingActs.registry.withoutInvoice")
                  ),
                ],
                ...(act.requestId
                  ? ([
                      [
                        t("billingActs.fields.request"),
                        request ? (
                          <Link to={"/billing-requests/" + request.id}>{request.number}</Link>
                        ) : (
                          "—"
                        ),
                      ],
                    ] as const)
                  : []),
                [t("offerWorkspace.createdAt"), timestamp(act.createdAt)],
                ...(act.issuedAt
                  ? ([[t("billingActs.detail.issuedAt"), timestamp(act.issuedAt)]] as const)
                  : []),
                ...(act.cancelledAt
                  ? ([[t("billingActs.detail.cancelledAt"), timestamp(act.cancelledAt)]] as const)
                  : []),
                ...(invoice
                  ? ([
                      [t("commerce.vat"), money(invoice.vatTotal)],
                      [t("billingActs.registry.invoiceTotal"), money(invoice.total)],
                    ] as const)
                  : []),
              ]}
            />
          </section>
          {act.invoiceId && invoiceQuery.isPending && (
            <Spinner label={t("billingActs.source.loadingDetail")} />
          )}
          {act.invoiceId && !invoiceQuery.isPending && !invoice && (
            <Alert tone="error">
              <span>{t("billingActs.detail.invoiceLoadError")}</span>{" "}
              <Button
                variant="ghost"
                loading={invoiceQuery.isFetching}
                onClick={() => void invoiceQuery.refetch()}
              >
                {t("offerWorkspace.retry")}
              </Button>
            </Alert>
          )}
          {act.requestId && !requestQuery.isPending && !request && (
            <Alert tone="warn">
              {t("billingActs.detail.requestLoadError")}{" "}
              <Button
                variant="ghost"
                loading={requestQuery.isFetching}
                onClick={() => void requestQuery.refetch()}
              >
                {t("offerWorkspace.retry")}
              </Button>
            </Alert>
          )}
          {invoice && (
            <section aria-labelledby="act-lines">
              <h2 id="act-lines">{t("billingActs.detail.linesTitle")}</h2>
              <p className="document-note">{t("billingActs.detail.linesDescription")}</p>
              <ol className="document-lines">
                {invoice.lines.map((line) => {
                  const name = english
                    ? (line.commercialTerms?.documentNameEn ?? line.nameEn)
                    : (line.commercialTerms?.documentNameRu ?? line.nameRu);
                  const description = english
                    ? (line.descriptionEn ?? line.descriptionRu)
                    : line.descriptionRu;
                  const unit = line.commercialTerms?.billingPeriod
                    ? t("catalog.units." + line.commercialTerms.billingPeriod)
                    : line.unit;
                  return (
                    <DocumentLine
                      key={line.id}
                      position={line.position}
                      name={name}
                      amount={money(line.lineTotal)}
                    >
                      {description && <p>{description}</p>}
                      <span>
                        {line.quantity} {unit}
                      </span>
                    </DocumentLine>
                  );
                })}
              </ol>
            </section>
          )}
          {usage.length > 0 && (
            <section aria-labelledby="act-usage">
              <h2 id="act-usage">{t("billingActs.detail.serviceUsageTitle")}</h2>
              <p className="document-note">{t("billingActs.detail.serviceUsageDescription")}</p>
              <ol className="document-lines">
                {usage.map((entry) => (
                  <DocumentLine
                    key={entry.entryId}
                    position={entry.sequence}
                    name={entry.workReference}
                  >
                    <p>{entry.description}</p>
                    <span>
                      {entry.kind === "correction" && t("billingActs.detail.correction") + " · "}
                      <time dateTime={entry.performedAt}>{timestamp(entry.performedAt)}</time>
                    </span>
                    <span>
                      {t("billingActs.serviceUsage.entryMinutes", {
                        actual: entry.actualMinutes,
                        allowance: entry.allowanceMinutes,
                      })}
                    </span>
                  </DocumentLine>
                ))}
              </ol>
              {usage.length > 1 && (
                <p className="work-total">{t("billingActs.detail.workTotal", totals)}</p>
              )}
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

function ActPrintForm({ act }: { act: BillingAct }) {
  const { t } = useTranslation();
  const [downloadBlocked, setDownloadBlocked] = useState(false);
  const download = useMutation({
    mutationFn: (documentId: string) => getBillingActDocumentDownload(act.id, documentId),
  });
  const document = act.document;
  const openDocument = (id: string) => {
    const opened = openDocumentInNewTab(() => download.mutateAsync(id).then(({ url }) => url));
    setDownloadBlocked(!opened);
  };
  return (
    <aside className="record-side" aria-labelledby="act-document">
      <section className="record-task">
        <span className="commerce-kicker">{t("commerce.recordState")}</span>
        <h2>{t("billingActs.detail.state." + act.status + ".title")}</h2>
        <p>{t("billingActs.detail.state." + act.status + ".body")}</p>
        <h3 id="act-document">{t("billingActs.detail.documentTitle")}</h3>
        {document ? (
          <>
            <div className="act-document">
              <strong>
                PDF · {t("billingActs.detail.revision", { revision: document.revision })}
              </strong>
              <span>{t("billingActs.print.variant." + document.printVariant)}</span>
              <span>{t("billingActs.detail.documentState." + document.state)}</span>
            </div>
            {document.state === "ready" && (
              <>
                <Button
                  variant={act.status === "cancelled" ? "secondary" : "primary"}
                  disabled={download.isPending}
                  loading={download.isPending}
                  onClick={() => openDocument(document.id)}
                >
                  {t("billingActs.detail.downloadPdf")}
                </Button>
                <details className="commerce-more">
                  <summary>SHA-256</summary>
                  <code>{document.sha256}</code>
                </details>
              </>
            )}
          </>
        ) : (
          <p>{t("billingActs.detail.documentUnavailable")}</p>
        )}
        {(download.isError || downloadBlocked) && (
          <Alert tone="error">
            {t(
              downloadBlocked
                ? "billingActs.detail.popupBlocked"
                : "billingActs.detail.downloadError",
            )}
          </Alert>
        )}
      </section>
    </aside>
  );
}
