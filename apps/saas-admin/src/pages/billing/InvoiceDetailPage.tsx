import { getCatalogEditorContext } from "../catalog/api.js";
import { commercialErrorKey, commercialIssuanceError } from "../documents/commercialError.js";
import { openDocumentInNewTab } from "../documents/openDocumentInNewTab.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router";
import { Alert, Button, ConfirmDialog, Input, StatusChip, type TagPhase } from "@markiro/ui";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import {
  applyInvoice,
  cancelInvoice,
  deleteInvoiceDraft,
  getInvoiceDocumentDownload,
  getInvoice,
  issueInvoice,
  recordInvoicePayment,
  renderInvoice,
  type InvoiceDetail,
  type RecordInvoicePaymentInput,
} from "./api.js";
import { InvoiceFlowSteps, type FlowState } from "./InvoiceFlowSteps.js";
import { Facts, RecordHeader } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { invoiceStatusPhase } from "./invoice-status.js";

const DOCUMENT_PENDING_TIMEOUT_MS = 5 * 60 * 1000;
const DOCUMENT_REFRESH_INTERVAL_MS = 2_000;

/**
 * Фактический union — `invoiceApplicationEventSchema["status"]`
 * (`packages/platform-contracts/src/commercial.ts`): `pending` | `applied` |
 * `failed` | `skipped`, плюс синтетическое `not_started`, когда по строке
 * счёта ещё нет ни одного события. `skipped` пишется, когда предыдущая
 * попытка уже применила строку («billing-application.service.ts»): исход тот
 * же, что у `applied`, поэтому оба — `done`. Раньше три ветки схлопывали
 * `pending`, `skipped` и отсутствие события в один и тот же `warn`.
 */
function invoiceApplicationEventPhase(
  status: "pending" | "applied" | "failed" | "skipped" | "not_started",
): TagPhase {
  switch (status) {
    case "not_started":
      return "planned";
    case "pending":
      return "running";
    case "applied":
    case "skipped":
      return "done";
    case "failed":
      return "failed";
  }
}

function flowState(invoice: InvoiceDetail): FlowState {
  if (invoice.status === "draft") return "draft";
  if (invoice.status === "cancelled") return "cancelled";
  if (invoice.paymentSummary?.status !== "paid") return "waiting_payment";
  if (invoice.application.status === "applied") return "applied";
  if (invoice.application.status === "partial_failure") return "partial_failure";
  return "waiting_application";
}

export function InvoiceDetailPage() {
  const { invoiceId = "" } = useParams();
  return <InvoiceRecord key={invoiceId} invoiceId={invoiceId} />;
}
function InvoiceRecord({ invoiceId }: { invoiceId: string }) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");
  const { money, date } = useCommerceFormat();
  const principal = usePlatformPrincipal();
  const navigate = useNavigate();
  const canWrite = principal.capabilities.includes("billing.write");
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: ["platform", "invoices", invoiceId],
    queryFn: () => getInvoice(invoiceId),
    enabled: Boolean(invoiceId),
  });
  const sellerContext = useQuery({
    queryKey: ["platform", "catalog", "editor-context"],
    queryFn: getCatalogEditorContext,
    enabled: canWrite && detail.data?.status === "draft",
  });
  const [bankReference, setBankReference] = useState("");
  const [paymentKey] = useState(() => crypto.randomUUID());
  const paymentPayload = useRef<RecordInvoicePaymentInput | null>(null);
  const [reason, setReason] = useState("");
  const [decisions, setDecisions] = useState<Record<string, "immediate" | "after_current">>({});
  const [confirmDocumentRender, setConfirmDocumentRender] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [downloadBlocked, setDownloadBlocked] = useState(false);
  const [documentsNow, setDocumentsNow] = useState(() => Date.now());

  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["platform", "payments"] }),
      client.invalidateQueries({ queryKey: ["platform", "operations", "overview"] }),
      client.invalidateQueries({ queryKey: ["platform", "invoices"] }),
    ]);
  };
  const payment = useMutation({
    mutationFn: () => {
      if (!detail.data?.paymentSummary) throw new Error("Missing payment summary");
      paymentPayload.current ??= {
        amount: detail.data.paymentSummary.remainingAmount,
        paidAt: new Date().toISOString(),
        bankReference,
        idempotencyKey: paymentKey,
      };
      return recordInvoicePayment(invoiceId, paymentPayload.current);
    },
    onSuccess: refresh,
  });
  const issue = useMutation({
    mutationFn: () => issueInvoice(invoiceId),
    onSuccess: refresh,
    onError: () => {
      void sellerContext.refetch();
      void detail.refetch();
    },
  });
  const withdraw = useMutation({
    mutationFn: () => cancelInvoice(invoiceId),
    onSuccess: async () => {
      await refresh();
      setConfirmCancel(false);
    },
  });
  const deleteDraft = useMutation({
    mutationFn: () => deleteInvoiceDraft(invoiceId),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["platform", "invoices"] });
      void navigate("/invoices", { replace: true });
    },
  });
  const document = useMutation({
    mutationFn: () => renderInvoice(invoiceId),
    onSuccess: async () => {
      await refresh();
      setConfirmDocumentRender(false);
    },
  });
  const downloadDocument = useMutation({
    mutationFn: (documentId: string) => getInvoiceDocumentDownload(invoiceId, documentId),
  });

  useEffect(() => {
    const pendingDocuments =
      detail.data?.documents.filter((item) => item.status === "pending") ?? [];
    if (pendingDocuments.length === 0) return;
    const nextPendingExpiry = Math.min(
      ...pendingDocuments.map(
        (item) => new Date(item.updatedAt).getTime() + DOCUMENT_PENDING_TIMEOUT_MS,
      ),
    );
    const untilExpiry = nextPendingExpiry - Date.now();
    const delay =
      untilExpiry > 0
        ? Math.min(DOCUMENT_REFRESH_INTERVAL_MS, untilExpiry + 1)
        : DOCUMENT_REFRESH_INTERVAL_MS;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void detail.refetch().then((refreshed) => {
        if (!cancelled && refreshed.data?.documents.some((item) => item.status === "pending")) {
          setDocumentsNow(Date.now());
        }
      });
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [detail.data?.documents, detail.refetch, documentsNow]);

  const latestByLine = useMemo(
    () =>
      new Map(detail.data?.application.latestByLine.map((event) => [event.invoiceLineId, event])),
    [detail.data],
  );
  const pendingLines = useMemo(
    () =>
      detail.data?.lines.filter((line) => {
        const status = latestByLine.get(line.id)?.status;
        return status === "pending" || status === "failed";
      }) ?? [],
    [detail.data, latestByLine],
  );
  const application = useMutation({
    mutationFn: () =>
      applyInvoice(invoiceId, {
        reason,
        lines: pendingLines.map((line) => ({
          lineId: line.id,
          ...((line.kind === "plan" || line.kind === "addon") && line.activationPolicy === "manual"
            ? { activationPolicy: decisions[line.id] }
            : {}),
        })),
      }),
    onSuccess: refresh,
  });

  if (detail.isPending) {
    return (
      <section className="invoice-detail-page" aria-busy="true">
        <p>{t("billing.loadingDetail")}</p>
      </section>
    );
  }
  if (detail.error || !detail.data || detail.data.id !== invoiceId) {
    return (
      <section className="invoice-detail-page">
        <Alert tone="error">{t("billing.detailLoadError")}</Alert>
      </section>
    );
  }
  const invoice = detail.data;
  const reviewError =
    invoice.status === "draft" && sellerContext.data
      ? commercialIssuanceError(invoice.lines, sellerContext.data)
      : null;
  const state = flowState(invoice);
  const manualDecisionMissing = pendingLines.some(
    (line) =>
      (line.kind === "plan" || line.kind === "addon") &&
      line.activationPolicy === "manual" &&
      !decisions[line.id],
  );
  const revisions = [...new Set(invoice.documents.map((item) => item.revision))].sort(
    (left, right) => right - left,
  );
  const latestRevision = revisions[0] ?? 0;
  const currentDocuments = invoice.documents.filter((item) => item.revision === latestRevision);
  const htmlDocument = currentDocuments.find((item) => item.format === "html");
  const pdfDocument = currentDocuments.find((item) => item.format === "pdf");
  const stalePending = currentDocuments.some(
    (item) =>
      item.status === "pending" &&
      documentsNow - new Date(item.updatedAt).getTime() > DOCUMENT_PENDING_TIMEOUT_MS,
  );
  const documentsNeedRetry =
    !htmlDocument ||
    !pdfDocument ||
    currentDocuments.some((item) => item.status === "failed") ||
    stalePending;

  const openDocument = (documentId: string) => {
    setDownloadBlocked(false);
    const opened = openDocumentInNewTab(() =>
      downloadDocument.mutateAsync(documentId).then(({ url }) => url),
    );
    if (!opened) setDownloadBlocked(true);
  };

  return (
    <section className="commerce-record invoice-record">
      <RecordHeader
        title={t("billing.detailTitle", { number: invoice.number })}
        back={{ to: "/invoices", label: t("billing.back") }}
        subtitle={<Link to={"/tenants/" + invoice.tenantId}>{invoice.tenantName}</Link>}
        status={
          <StatusChip
            phase={invoiceStatusPhase(invoice.status)}
            label={t("billing.statuses." + invoice.status)}
          />
        }
      />
      {reviewError ? <Alert tone="error">{t(`commercial.errors.${reviewError}`)}</Alert> : null}
      {sellerContext.isError && invoice.status === "draft" ? (
        <Alert tone="error">{t("catalog.reviewError")}</Alert>
      ) : null}
      {issue.error ? (
        <Alert tone="error">
          {t(commercialErrorKey(issue.error, "billing.documents.renderError"))}
        </Alert>
      ) : null}
      <div className="record-layout">
        <aside className="record-side">
          <section className="record-task">
            <span className="commerce-kicker">
              {t(
                canWrite && !["cancelled", "applied"].includes(state)
                  ? "commerce.nextAction"
                  : "commerce.recordState",
              )}
            </span>
            <h2>
              {t(
                invoice.status === "partially_paid"
                  ? "commerce.finishPayment"
                  : "billing.states." + state + ".title",
              )}
            </h2>
            <p>{t("billing.states." + state + ".body")}</p>
            {state === "waiting_payment" && invoice.paymentSummary && (
              <div className="invoice-remaining">
                <span>{t("commerce.remaining")}</span>
                <strong>{money(invoice.paymentSummary.remainingAmount)}</strong>
              </div>
            )}
            {invoice.status === "draft" && canWrite ? (
              <section className="invoice-action-panel">
                <div>
                  <h2>{t("billing.draftActions")}</h2>
                  <p>{t("billing.draftActionsHelp")}</p>
                </div>
                <div className="invoice-action-buttons">
                  <Button
                    loading={issue.isPending}
                    disabled={issue.isPending || !sellerContext.data || Boolean(reviewError)}
                    onClick={() => issue.mutate()}
                  >
                    {t("billing.issue")}
                  </Button>
                  <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
                    {t("billing.delete.action")}
                  </Button>
                </div>
              </section>
            ) : null}

            {invoice.status === "issued" || invoice.status === "partially_paid" ? (
              <section className="invoice-action-panel" aria-labelledby="payment-title">
                <div>
                  <h2 id="payment-title">{t("billing.paymentTitle")}</h2>
                  <p>{t("billing.paymentDoesNotApply")}</p>
                </div>
                {payment.isError ? <Alert tone="error">{t("billing.paymentError")}</Alert> : null}
                {canWrite ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (bankReference.trim() && !payment.isPending && !withdraw.isPending)
                        payment.mutate();
                    }}
                    className="invoice-action-form"
                  >
                    <Input
                      label={t("billing.bankReference")}
                      value={bankReference}
                      readOnly={payment.isPending || payment.isError}
                      onChange={(event) => setBankReference(event.target.value)}
                      required
                    />
                    <Button
                      type="submit"
                      disabled={!bankReference.trim() || withdraw.isPending}
                      loading={payment.isPending}
                    >
                      {payment.isError ? t("billing.retryPayment") : t("billing.confirmPayment")}
                    </Button>
                  </form>
                ) : (
                  <p>{t("billing.readOnly")}</p>
                )}
              </section>
            ) : null}

            {invoice.paymentSummary?.status === "paid" ? (
              <section className="invoice-action-panel" aria-labelledby="application-title">
                <div>
                  <h2 id="application-title">{t("billing.applicationTitle")}</h2>
                  {state === "waiting_application" && <p>{t("billing.operatorDecision")}</p>}
                </div>
                {application.isError ? (
                  <Alert tone="error">{t("billing.applicationError")}</Alert>
                ) : null}
                {pendingLines.length > 0 && canWrite ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      application.mutate();
                    }}
                    className="invoice-application-form"
                  >
                    {pendingLines
                      .filter(
                        (line) =>
                          (line.kind === "plan" || line.kind === "addon") &&
                          line.activationPolicy === "manual",
                      )
                      .map((line) => (
                        <label className="native-field" key={line.id}>
                          <span>
                            {t("billing.applyHow", {
                              name: english ? line.nameEn || line.nameRu : line.nameRu,
                            })}
                          </span>
                          <select
                            value={decisions[line.id] ?? ""}
                            onChange={(event) =>
                              setDecisions((current) => ({
                                ...current,
                                [line.id]: event.target.value as "immediate" | "after_current",
                              }))
                            }
                            required
                          >
                            <option value="" disabled>
                              {t("billing.choosePolicy")}
                            </option>
                            <option value="immediate">{t("billing.policies.immediate")}</option>
                            <option value="after_current">
                              {t("billing.policies.after_current")}
                            </option>
                          </select>
                        </label>
                      ))}
                    <label className="native-field">
                      <span>{t("billing.applicationReason")}</span>
                      <textarea
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        required
                        rows={3}
                      />
                    </label>
                    <Button
                      type="submit"
                      loading={application.isPending}
                      disabled={manualDecisionMissing || reason.trim().length === 0}
                    >
                      {t("billing.applySelected")}
                    </Button>
                  </form>
                ) : pendingLines.length > 0 ? (
                  <p>{t("billing.readOnly")}</p>
                ) : null}
              </section>
            ) : null}
          </section>
          <Link className="commerce-link" to={"/payments?tab=recorded&invoice=" + invoice.id}>
            {t("commerce.invoicePayments")}
          </Link>
        </aside>
        <div className="record-main">
          <section className="record-summary">
            <h2>{t("commerce.invoiceSummary")}</h2>
            <Facts
              rows={[
                [t("billing.issueDate"), date(invoice.issueDate)],
                [t("billing.dueDate"), date(invoice.dueDate)],
                [t("billing.applicationMode"), t("billing.modes." + invoice.applicationMode)],
                [t("billing.total"), money(invoice.total)],
                [t("commerce.vat"), money(invoice.vatTotal)],
                [
                  t("commerce.confirmed"),
                  invoice.paymentSummary ? money(invoice.paymentSummary.confirmedAmount) : "—",
                ],
              ]}
            />
            <InvoiceFlowSteps state={state} />
          </section>
          {invoice.payments.length > 0 && (
            <section className="record-history">
              <h2>{t("commerce.paymentHistory")}</h2>
              {invoice.payments.map((row) => (
                <div key={row.id}>
                  <Link to={"/payments?tab=recorded&payment=" + row.id}>{row.bankReference}</Link>
                  <span>{date(row.paidAt)}</span>
                  <strong>{money(row.amount)}</strong>
                </div>
              ))}
            </section>
          )}
          <section className="invoice-panel" aria-labelledby="invoice-lines-title">
            <header>
              <div>
                <h2 id="invoice-lines-title">{t("billing.invoiceLines")}</h2>
              </div>
            </header>
            <div className="invoice-table-scroll" tabIndex={0}>
              <table className="invoice-lines-table">
                <thead>
                  <tr>
                    <th>{t("billing.position")}</th>
                    <th>{t("billing.item")}</th>
                    <th>{t("billing.activation")}</th>
                    <th>{t("billing.applicationStatus")}</th>
                    <th>{t("billing.total")}</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.lines.map((line) => {
                    const event = latestByLine.get(line.id);
                    const description = english
                      ? line.descriptionEn || line.descriptionRu
                      : line.descriptionRu;
                    return (
                      <tr key={line.id}>
                        <td className="mono">{String(line.position).padStart(2, "0")}</td>
                        <td>
                          <strong>{english ? line.nameEn || line.nameRu : line.nameRu}</strong>
                          {description && <small>{description}</small>}
                          <small>
                            {t("commerce.kind." + line.kind)} · {line.quantity}{" "}
                            {line.commercialTerms?.subject === "software_license" &&
                            line.commercialTerms.billingPeriod
                              ? t(`catalog.units.${line.commercialTerms.billingPeriod}`)
                              : line.unit}
                          </small>
                        </td>
                        <td className="invoice-line-fact">
                          <span aria-hidden="true" className="invoice-line-caption">
                            {t("billing.activation")}
                          </span>
                          <div>
                            {line.commercialTerms?.billingPeriod ? (
                              <>
                                <span>
                                  {t(`catalog.units.${line.commercialTerms.billingPeriod}`)}
                                </span>
                                {line.commercialTerms.version === 3 ? (
                                  <>
                                    <br />
                                    {line.commercialTerms.termStart} —{" "}
                                    {line.commercialTerms.termEnd}
                                  </>
                                ) : null}
                                <br />
                                {t(`commercial.activation.${line.commercialTerms.activationRule}`)}
                              </>
                            ) : line.activationPolicy ? (
                              t(`billing.policies.${line.activationPolicy}`)
                            ) : (
                              "—"
                            )}
                          </div>
                        </td>
                        <td className="invoice-line-fact">
                          <span aria-hidden="true" className="invoice-line-caption">
                            {t("billing.applicationStatus")}
                          </span>
                          <StatusChip
                            phase={invoiceApplicationEventPhase(event?.status ?? "not_started")}
                            label={t(
                              `billing.applicationStatuses.${event?.status ?? "not_started"}`,
                            )}
                          />
                        </td>
                        <td className="mono">{money(line.lineTotal)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section
            className="invoice-panel invoice-documents"
            aria-labelledby="invoice-documents-title"
          >
            <header>
              <div>
                <h2 id="invoice-documents-title">{t("billing.documents.title")}</h2>
                <p>{t("billing.documents.description")}</p>
              </div>
            </header>
            {document.isError && !confirmDocumentRender ? (
              <Alert tone="error">{t("billing.documents.renderError")}</Alert>
            ) : null}
            {downloadDocument.isError || downloadBlocked ? (
              <Alert tone="error">
                {downloadBlocked
                  ? t("billing.documents.popupBlocked")
                  : t("billing.documents.downloadError")}
              </Alert>
            ) : null}
            {invoice.status === "draft" ? (
              <p className="invoice-documents__draft-note">{t("billing.documents.draftNote")}</p>
            ) : (
              <div className="invoice-documents__list">
                {(revisions.length > 0 ? revisions : [0]).map((revision) => {
                  const revisionDocuments = invoice.documents.filter(
                    (item) => item.revision === revision,
                  );
                  return (
                    <section className="invoice-documents__revision" key={revision}>
                      {revision > 0 ? (
                        <h3>{t("billing.documents.revision", { revision })}</h3>
                      ) : null}
                      {(["html", "pdf"] as const).map((format) => {
                        const formatDocuments = revisionDocuments.filter(
                          (document) => document.format === format,
                        );
                        return (formatDocuments.length > 0 ? formatDocuments : [undefined]).map(
                          (item) => {
                            const pendingIsStale =
                              item?.status === "pending" &&
                              documentsNow - new Date(item.updatedAt).getTime() >
                                DOCUMENT_PENDING_TIMEOUT_MS;
                            return (
                              <div className="invoice-documents__row" key={item?.id ?? format}>
                                <div>
                                  <strong>{format.toUpperCase()}</strong>
                                  <span>
                                    {item?.status === "ready"
                                      ? t("billing.documents.ready")
                                      : item?.status === "pending"
                                        ? t(
                                            pendingIsStale
                                              ? "billing.documents.pendingStale"
                                              : "billing.documents.pending",
                                          )
                                        : t("billing.documents.failed", {
                                            format: format.toUpperCase(),
                                          })}
                                  </span>
                                  {item ? (
                                    <small>
                                      {t(`billing.documents.variant.${item.printVariant}`)}
                                    </small>
                                  ) : null}
                                </div>
                                {item?.status === "ready" ? (
                                  <Button
                                    variant="secondary"
                                    loading={
                                      downloadDocument.isPending &&
                                      downloadDocument.variables === item.id
                                    }
                                    onClick={() => openDocument(item.id)}
                                  >
                                    {t(
                                      `billing.documents.${format === "html" ? "openHtml" : "downloadPdf"}`,
                                    )}
                                  </Button>
                                ) : null}
                              </div>
                            );
                          },
                        );
                      })}
                    </section>
                  );
                })}
              </div>
            )}
            {invoice.status !== "draft" && documentsNeedRetry && canWrite ? (
              <div className="invoice-documents__actions">
                <Button loading={document.isPending} onClick={() => setConfirmDocumentRender(true)}>
                  {t("billing.documents.retry")}
                </Button>
              </div>
            ) : null}
          </section>
        </div>
      </div>
      {invoice.status === "issued" && canWrite ? (
        <section className="invoice-action-panel invoice-action-panel--danger">
          <div>
            <h2>{t("billing.withdraw.action")}</h2>
            <p>{t("billing.withdraw.help")}</p>
          </div>
          <Button
            variant="destructive-outline"
            disabled={payment.isPending}
            onClick={() => setConfirmCancel(true)}
          >
            {t("billing.withdraw.action")}
          </Button>
        </section>
      ) : null}

      <ConfirmDialog
        open={confirmDocumentRender}
        title={t("billing.documents.confirmTitle")}
        description={t("billing.documents.confirmDescription")}
        entity={t("billing.documents.nextRevision", { revision: latestRevision + 1 })}
        confirmLabel={t("billing.documents.confirm")}
        cancelLabel={t("billing.documents.cancel")}
        busy={document.isPending}
        error={document.isError ? t("billing.documents.renderError") : undefined}
        onCancel={() => setConfirmDocumentRender(false)}
        onConfirm={() => document.mutate()}
      />

      <ConfirmDialog
        open={confirmCancel}
        title={t("billing.withdraw.title")}
        description={t("billing.withdraw.description")}
        entity={invoice.number}
        confirmLabel={t("billing.withdraw.confirm")}
        cancelLabel={t("billing.withdraw.keep")}
        tone="destructive"
        busy={withdraw.isPending}
        error={withdraw.isError ? t("billing.withdraw.error") : undefined}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() => withdraw.mutate()}
      />

      <ConfirmDialog
        open={confirmDelete}
        title={t("billing.delete.title")}
        description={t("billing.delete.description")}
        entity={invoice.number}
        confirmLabel={t("billing.delete.confirm")}
        cancelLabel={t("billing.delete.keep")}
        tone="destructive"
        busy={deleteDraft.isPending}
        error={deleteDraft.isError ? t("billing.delete.error") : undefined}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => deleteDraft.mutate()}
      />
    </section>
  );
}
