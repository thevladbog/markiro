import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import {
  AgreementConditions,
  conditionPayload,
  conditionsOf,
  invalidField,
  type Conditions,
} from "./AgreementConditions.js";
import { OrderForm } from "./OrderForm.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import {
  AGREEMENT_TRANSITIONS,
  type AgreementChannel,
  type AgreementProof,
  type AgreementOrder,
  type AgreementStatus,
} from "@markiro/platform-contracts";
import {
  Alert,
  Button,
  Combobox,
  ConfirmDialog,
  EmptyState,
  Textarea,
  Select,
  Spinner,
  StatusChip,
} from "@markiro/ui";

import {
  agreementTenantCandidates,
  deleteAgreementAttachment,
  downloadAgreementDocument,
  getAgreement,
  linkAgreementTenant,
  renderAgreementDraft,
  transitionAgreement,
  unlinkAgreementTenant,
  updateAgreement,
  uploadAgreementAttachment,
  type AgreementDetail as AgreementDetailData,
  type AgreementDocument,
} from "./api.js";
import { RecordHeader, Facts } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { getInvoice } from "../billing/api.js";
import { AgreementStatusChip } from "./AgreementsPage.js";

import {
  AgreementRequisitesForm,
  fromRequisites,
  toRequisitesInput,
  type RequisitesDraft,
} from "./AgreementRequisitesForm.js";
import { AgreementRequisitesSummary } from "./AgreementRequisitesSummary.js";
import { TenantLink, useTenantName } from "./tenantNames.js";

const ALLOWED_UPLOAD_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png",
  "image/jpeg",
]);
// Mirrors MAX_ATTACHMENT_BYTES in the API; the API stays the real control.
const MAX_UPLOAD_MB = 20;

type Confirming =
  | { kind: "confirm"; status: "sent" | "signed"; document: AgreementDocument }
  | { kind: "terminate" }
  | { kind: "unlink" }
  | { kind: "delete"; document: AgreementDocument }
  | null;

export function AgreementDetailPage() {
  const { id = "" } = useParams();
  const agreement = useQuery({
    queryKey: ["platform", "agreements", id],
    queryFn: () => getAgreement(id),
    enabled: id !== "",
  });
  const { t } = useTranslation();

  if (agreement.isPending) return <Spinner label={t("shell.routeLoading")} />;
  if (agreement.error || !agreement.data)
    return <Alert tone="error">{t("agreements.loadError")}</Alert>;
  // Keyed by the stored record so the edit form restarts from the saved values.
  return <AgreementDetail key={id} id={id} detail={agreement.data.agreement} />;
}

function AgreementDetail({ id, detail }: { id: string; detail: AgreementDetailData }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [terminationReason, setTerminationReason] = useState("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<string>("");
  const [draft, setDraft] = useState<RequisitesDraft>(() => fromRequisites(detail.counterparty));
  const [conditions, setConditions] = useState(() => conditionsOf(detail));
  const [invalid, setInvalid] = useState<string | null>(null);
  const [channel, setChannel] = useState<AgreementChannel>("email");
  const [selected, setSelected] = useState("");
  const [editingOrder, setEditingOrder] = useState(false);
  const snapshot = detail.orderSnapshot;
  const sent = detail.status === "sent";
  const { capabilities } = usePlatformPrincipal();
  const canWrite = capabilities.includes("agreements.write");
  const billing = capabilities.includes("billing.read");
  const invoiceId = snapshot?.order.invoiceId;
  const invoice = useQuery({
    queryKey: ["platform", "invoices", invoiceId],
    queryFn: () => getInvoice(invoiceId ?? ""),
    enabled: Boolean(invoiceId && billing && sent),
    retry: false,
  });
  const linkedInvoice =
    billing &&
    invoice.data &&
    invoice.data.id === invoiceId &&
    invoice.data.tenantId === snapshot?.order.tenantId &&
    invoice.data.total === snapshot.total &&
    !invoice.isError
      ? invoice.data
      : undefined;
  const paid =
    linkedInvoice?.status === "paid" &&
    linkedInvoice.paymentSummary?.status === "paid" &&
    linkedInvoice.paymentSummary.remainingAmount === "0.00";
  const { money, date } = useCommerceFormat();
  const canEdit = canWrite && detail.editable && !sent;
  const [downloadError, setDownloadError] = useState(false);
  const [saved, setSaved] = useState(false);

  const tenantName = useTenantName(detail.tenantId);
  const candidates = useQuery({
    queryKey: ["platform", "agreements", id, "tenant-candidates"],
    queryFn: () => agreementTenantCandidates(id),
    enabled: canWrite && detail.tenantId === null,
  });

  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ["platform", "agreements"] });
  };
  const transition = useMutation({
    mutationFn: (input: {
      status: AgreementStatus;
      reason?: string;
      proof?: AgreementProof;
      channel?: AgreementChannel;
    }) => transitionAgreement(id, input.status, input.reason, input.proof, input.channel),
    onSuccess: (result) => {
      client.setQueryData(["platform", "agreements", id], result);
      setSelected("");
      setConfirming(null);
      setTerminationReason("");
      invalidate();
    },
  });
  const link = useMutation({
    mutationFn: (tenantId: string) => linkAgreementTenant(id, tenantId),
    onSuccess: () => {
      setCandidate("");
      invalidate();
    },
  });
  const unlink = useMutation({
    mutationFn: () => unlinkAgreementTenant(id),
    onSuccess: () => {
      setConfirming(null);
      invalidate();
    },
  });
  const render = useMutation({ mutationFn: () => renderAgreementDraft(id), onSuccess: invalidate });
  const upload = useMutation({
    mutationFn: (file: File) => uploadAgreementAttachment(id, file),
    onSuccess: invalidate,
  });
  const removeAttachment = useMutation({
    mutationFn: (documentId: string) => deleteAgreementAttachment(id, documentId),
    onSuccess: () => {
      setConfirming(null);
      invalidate();
    },
  });
  const saveOrder = useMutation({
    mutationFn: (order: AgreementOrder) => updateAgreement(id, { order }),
    onSuccess: (result) => {
      client.setQueryData(["platform", "agreements", id], result);
      setEditingOrder(false);
      invalidate();
    },
  });
  const save = useMutation({
    mutationFn: (submitted: { draft: RequisitesDraft; conditions: Conditions }) =>
      updateAgreement(id, {
        ...conditionPayload(submitted.conditions),
        counterparty: toRequisitesInput(submitted.draft),
      }),
    onSuccess: (response, submitted) => {
      // Take the server-normalised values, but only into a field the operator has not
      // touched since submitting: an edit made while the request was pending stays.
      setDraft((current) =>
        current === submitted.draft ? fromRequisites(response.agreement.counterparty) : current,
      );
      setConditions((c) => (c === submitted.conditions ? conditionsOf(response.agreement) : c));
      client.setQueryData(["platform", "agreements", id], response);
      setSaved(true);
      invalidate();
    },
  });

  const nextStatuses: readonly AgreementStatus[] = canWrite
    ? AGREEMENT_TRANSITIONS[detail.status]
    : [];
  const stored = fromRequisites(detail.counterparty);
  const dirty =
    JSON.stringify(conditions) !== JSON.stringify(conditionsOf(detail)) ||
    (Object.keys(stored) as (keyof RequisitesDraft)[]).some((key) => stored[key] !== draft[key]);
  const busy =
    transition.isPending ||
    save.isPending ||
    upload.isPending ||
    removeAttachment.isPending ||
    render.isPending ||
    saveOrder.isPending;
  const blocked = busy || dirty || editingOrder;
  useNavigationGuard(detail.editable && dirty, busy);
  const eligible = detail.documents.filter(
    (file) =>
      !file.stale &&
      (snapshot
        ? file.kind === "draft"
        : file.kind === "attachment" &&
          file.mediaType === "application/pdf" &&
          file.sha256 !== detail.dispatch?.sha256),
  );
  const reviewed = snapshot
    ? sent
      ? eligible.find(
          (file) =>
            file.id === detail.dispatch?.documentId && file.sha256 === detail.dispatch.sha256,
        )
      : eligible[0]
    : eligible.find((file) => file.id === selected);
  const ready = Boolean(
    reviewed &&
    (!sent || detail.dispatch) &&
    (!snapshot || !sent || (paid && !invoice.isFetching)) &&
    (snapshot ||
      (detail.city &&
        detail.conclusionDate &&
        detail.terms.scope &&
        (detail.counterparty.kind !== "legal_entity" ||
          (detail.signatory.fullName &&
            detail.signatory.position &&
            detail.signatory.authorityBasis)))),
  );
  const titleOf = (status: "sent" | "signed") =>
    t(
      status === "sent"
        ? "agreements.deal.dispatch"
        : snapshot
          ? "agreements.deal.accept"
          : "agreements.deal.sign",
    );
  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeZone: "Europe/Moscow",
  });
  const dash = <span className="agreement-muted">—</span>;

  const openDocument = async (documentId: string) => {
    // Opened synchronously from the click: a popup blocker refuses a
    // window.open that happens after an await. `noopener` would make the
    // call return null, so the handle is kept and its opener cleared.
    setDownloadError(false);
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const { url } = await downloadAgreementDocument(id, documentId);
      if (tab) tab.location.replace(url);
      else window.location.assign(url);
    } catch {
      tab?.close();
      setDownloadError(true);
    }
  };

  const scope = detail.terms.scope;
  const taskTitle =
    !detail.editable || !canWrite
      ? t("commerce.recordState")
      : snapshot
        ? t(sent ? "commerce.checkPayment" : "commerce.sendOrder")
        : t(sent ? "commerce.checkCopy" : "commerce.prepareCopy");
  return (
    <section className="commerce-record agreement-page">
      <RecordHeader
        title={detail.number}
        subtitle={detail.counterpartyName}
        back={{ to: "/agreements", label: t("agreements.title") }}
        status={
          snapshot && sent && paid ? (
            <StatusChip phase="attention" label={t("commerce.paidReview")} />
          ) : (
            <AgreementStatusChip offer={Boolean(snapshot)} status={detail.status} />
          )
        }
      />
      {!detail.editable && (
        <Alert tone="info">
          {t(detail.evidence ? "agreements.deal.frozen" : "agreements.deal.archive")}
        </Alert>
      )}
      {detail.editable && dirty && <Alert tone="warn">{t("agreements.deal.dirty")}</Alert>}

      <div className="record-layout">
        <aside className="record-side">
          <section className="record-task">
            <span className="commerce-kicker">
              {t(
                detail.editable && canWrite ? "commerce.nextAction" : "agreements.sections.status",
              )}
            </span>
            <h2>{taskTitle}</h2>
            <div className="agreement-panel">
              {canWrite && detail.editable && (
                <>
                  <p>
                    {t(
                      snapshot
                        ? sent
                          ? "agreements.deal.paymentHint"
                          : "agreements.deal.sendOrderHint"
                        : sent
                          ? "agreements.deal.signedHint"
                          : "agreements.deal.sendHint",
                    )}
                  </p>
                  {snapshot && sent && (
                    <div className="record-balance">
                      <Facts
                        rows={[
                          [t("billing.dueDate"), date(snapshot.due)],
                          [t("commerce.toPay"), money(snapshot.total)],
                          [
                            t("commerce.confirmed"),
                            linkedInvoice?.paymentSummary
                              ? money(linkedInvoice.paymentSummary.confirmedAmount)
                              : "—",
                          ],
                        ]}
                      />
                      {billing && (
                        <Link to={"/invoices/" + snapshot.order.invoiceId}>
                          {t("commerce.openInvoice")}
                        </Link>
                      )}
                      {invoice.isPending ? (
                        <Spinner label={t("billing.loadingDetail")} />
                      ) : !linkedInvoice ? (
                        <Alert tone="warn">{t("commerce.balanceUnavailable")}</Alert>
                      ) : (
                        !paid && <p>{t("commerce.notPaid")}</p>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={invoice.isFetching || busy}
                        onClick={() => void invoice.refetch()}
                      >
                        {t("commerce.refreshPayment")}
                      </Button>
                    </div>
                  )}
                  {sent && !detail.dispatch && (
                    <Alert tone="warn">{t("agreements.deal.legacySent")}</Alert>
                  )}
                  {!snapshot && eligible.length === 0 && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={blocked}
                      onClick={() => fileInput.current?.click()}
                    >
                      {t("commerce.attachPdf")}
                    </Button>
                  )}
                  {!snapshot && eligible.length > 0 && (
                    <Select
                      native
                      id="deal-file"
                      label={t(sent ? "agreements.deal.signedFile" : "agreements.deal.file")}
                      value={selected}
                      onValueChange={setSelected}
                      options={[
                        { value: "", label: t("agreements.deal.choose") },
                        ...eligible.map((file) => ({
                          value: file.id,
                          label: file.filename + " · " + file.sha256.slice(0, 10),
                        })),
                      ]}
                    />
                  )}
                  {reviewed && (
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => void openDocument(reviewed.id)}
                    >
                      {t("agreements.deal.review")}
                    </Button>
                  )}
                  {!ready && !snapshot && !sent && (
                    <p className="agreement-panel__note">{t("agreements.deal.required")}</p>
                  )}
                </>
              )}
              {detail.dispatch && (
                <p className="agreement-panel__note">
                  {t("agreements.deal.dispatched")} ·{" "}
                  {t("agreements.deal.via_" + detail.dispatch.channel)} ·{" "}
                  {new Intl.DateTimeFormat(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Europe/Moscow",
                  }).format(new Date(detail.dispatch.at))}{" "}
                  {t("agreements.deal.msk")}
                </p>
              )}
              {detail.terminatedAt && (
                <p className="agreement-panel__note">
                  {t("agreements.detail.terminatedAt", {
                    date: format.format(new Date(detail.terminatedAt)),
                  })}
                  {detail.terminationReason ? ` · ${detail.terminationReason}` : ""}
                </p>
              )}
              {nextStatuses.length === 0 ? (
                <p className="agreement-panel__note">{t("agreements.detail.noTransitions")}</p>
              ) : (
                <div className="agreement-transitions">
                  {[...nextStatuses].reverse().map((status) => (
                    <Button
                      key={status}
                      type="button"
                      variant={
                        status === "terminated"
                          ? "destructive"
                          : status === "signed" || status === "sent"
                            ? "primary"
                            : "secondary"
                      }
                      disabled={blocked || ((status === "signed" || status === "sent") && !ready)}
                      onClick={() =>
                        status === "terminated"
                          ? setConfirming({ kind: "terminate" })
                          : status === "sent" || status === "signed"
                            ? reviewed &&
                              setConfirming({ kind: "confirm", status, document: reviewed })
                            : transition.mutate({ status })
                      }
                    >
                      {status === "sent" || status === "signed"
                        ? titleOf(status)
                        : t(`agreements.transitions.${status}`)}
                    </Button>
                  ))}
                </div>
              )}
              {transition.error && confirming === null && (
                <Alert tone="error">{t("agreements.deal.conflict")}</Alert>
              )}
            </div>
          </section>

          <section className="record-tenant">
            <h2>{t("agreements.sections.tenant")}</h2>
            <div className="agreement-panel">
              {detail.tenantId ? (
                <>
                  <p className="agreement-panel__value">
                    <TenantLink tenantId={detail.tenantId} name={tenantName.data} />
                  </p>
                  <div className="agreement-transitions">
                    <Link className="agreement-link-button" to={`/tenants/${detail.tenantId}`}>
                      {t("agreements.detail.openTenant")}
                    </Link>
                    {canWrite && !snapshot && (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={unlink.isPending}
                        onClick={() => setConfirming({ kind: "unlink" })}
                      >
                        {t("agreements.detail.unlinkTenant")}
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="agreement-panel__note">{t("agreements.list.noTenant")}</p>
                  {candidates.data?.candidates.length === 0 && (
                    <Alert tone="info">{t("agreements.detail.noCandidates")}</Alert>
                  )}
                  {candidates.data && candidates.data.candidates.length > 0 && (
                    <>
                      <Combobox
                        label={t("agreements.detail.candidateLabel")}
                        value={candidate}
                        options={candidates.data.candidates.map((entry) => ({
                          value: entry.tenantId,
                          label: entry.name,
                          ...(entry.inn ? { description: entry.inn } : {}),
                        }))}
                        placeholder={t("agreements.detail.candidatePlaceholder")}
                        searchPlaceholder={t("agreements.detail.candidateSearch")}
                        emptyText={t("agreements.detail.candidateEmpty")}
                        loadingText={t("agreements.detail.candidateLoading")}
                        onValueChange={setCandidate}
                      />
                      <Button
                        type="button"
                        disabled={candidate === "" || link.isPending}
                        onClick={() => link.mutate(candidate)}
                      >
                        {t("agreements.detail.linkSubmit")}
                      </Button>
                    </>
                  )}
                  {link.error && <Alert tone="error">{link.error.message}</Alert>}
                </>
              )}
            </div>
          </section>
        </aside>

        <div className="record-main">
          {!snapshot && (
            <section className="record-summary">
              <h2>{t("commerce.individualTerms")}</h2>
              <Facts
                rows={[
                  [
                    t("agreements.columns.documentForm"),
                    t("agreements.documentForm." + detail.documentForm),
                  ],
                  [t("agreements.fields.city"), detail.city ?? dash],
                  [t("agreements.columns.conclusionDate"), date(detail.conclusionDate)],
                  [t("agreements.sections.signatory"), detail.signatory.fullName],
                  [t("agreements.fields.signatoryPosition"), detail.signatory.position],
                  [t("agreements.fields.authorityBasis"), detail.signatory.authorityBasis],
                  [t("commerce.plan"), scope?.plan],
                ]}
              />
              {(scope ||
                detail.terms.disputeVenue ||
                detail.terms.penaltyRatePercent ||
                detail.terms.penaltyCapPercent) && (
                <details className="commerce-more">
                  <summary>{t("commerce.conditions")}</summary>
                  <Facts
                    rows={[
                      [t("commerce.site"), scope?.site],
                      [t("agreements.deal.period"), scope?.period],
                      [t("agreements.deal.price"), scope?.price],
                      [t("agreements.deal.activation"), scope?.activation],
                      [t("agreements.deal.limits"), scope?.limits],
                      [t("agreements.deal.services"), scope?.services],
                      [t("agreements.fields.disputeVenue"), detail.terms.disputeVenue],
                      [t("agreements.fields.penaltyRate"), detail.terms.penaltyRatePercent],
                      [t("agreements.fields.penaltyCap"), detail.terms.penaltyCapPercent],
                    ]}
                  />
                </details>
              )}
            </section>
          )}
          {snapshot && (
            <section className="record-summary">
              <h2>{t("agreements.deal.offer")}</h2>
              <div className="agreement-panel">
                <Facts
                  rows={[
                    [
                      t("agreements.deal.offerBadge"),
                      <a href={snapshot.offer.url} target="_blank" rel="noreferrer">
                        {snapshot.offer.code} / {snapshot.offer.revision} · PDF
                      </a>,
                    ],
                    [
                      t("agreements.deal.invoice"),
                      billing ? (
                        <Link to={"/invoices/" + snapshot.order.invoiceId}>
                          {snapshot.number} · {date(snapshot.issued)}
                        </Link>
                      ) : (
                        snapshot.number + " · " + date(snapshot.issued)
                      ),
                    ],
                    [t("commerce.site"), snapshot.order.site],
                    [
                      t("commerce.programs"),
                      snapshot.lines
                        .map(
                          (line) => line.name + " × " + line.quantity + " · " + money(line.amount),
                        )
                        .join(", "),
                    ],
                    [t("commerce.plan"), t("commerce.plans." + snapshot.order.plan)],
                    [t("billing.dueDate"), date(snapshot.due)],
                    [t("commerce.toPay"), money(snapshot.total)],
                  ]}
                />
                <details className="commerce-more">
                  <summary>{t("commerce.orderDetails")}</summary>
                  <Facts
                    rows={[
                      [t("agreements.deal.email"), snapshot.order.email],
                      [t("agreements.deal.contact"), snapshot.order.contact],
                      ...(snapshot.order.factory
                        ? ([
                            [t("agreements.deal.lines"), snapshot.order.factory.lines],
                            [t("agreements.deal.stations"), snapshot.order.factory.stations],
                            [t("agreements.deal.office"), snapshot.order.factory.office],
                          ] as const)
                        : []),
                      [
                        t("commerce.handheld"),
                        t(snapshot.order.handheld ? "commerce.included" : "commerce.notIncluded"),
                      ],
                      ...(snapshot.order.extraLines
                        ? ([[t("agreements.deal.extraLines"), snapshot.order.extraLines]] as const)
                        : []),
                      ...(snapshot.order.extraStations
                        ? ([
                            [t("agreements.deal.extraStations"), snapshot.order.extraStations],
                          ] as const)
                        : []),
                      [t("agreements.deal.extras"), snapshot.order.extras],
                      [t("agreements.deal.services"), snapshot.order.services],
                      [
                        t("agreements.deal.adjustments"),
                        money(snapshot.order.discount ?? "0") + " · " + snapshot.order.adjustments,
                      ],
                      [
                        "SHA-256",
                        <code className="agreement-digest">{snapshot.offer.sha256}</code>,
                      ],
                    ]}
                  />
                </details>
                {canEdit && (
                  <Button
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => setEditingOrder((v) => !v)}
                  >
                    {t(editingOrder ? "agreements.detail.cancel" : "agreements.deal.editOrder")}
                  </Button>
                )}
                {editingOrder && (
                  <OrderForm
                    initial={snapshot.order}
                    busy={busy}
                    onSubmit={(order) => saveOrder.mutate(order)}
                  />
                )}
                {saveOrder.error && <Alert tone="error">{t("agreements.deal.invoiceError")}</Alert>}
              </div>
            </section>
          )}
          <section className="record-documents">
            <header>
              <h2>{t("agreements.sections.documents")}</h2>
              <div className="record-tools">
                {canEdit && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={blocked}
                    onClick={() => render.mutate()}
                  >
                    {t(snapshot ? "agreements.deal.render" : "agreements.detail.renderDraft")}
                  </Button>
                )}
                {canWrite && detail.editable && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={blocked}
                    onClick={() => fileInput.current?.click()}
                  >
                    {t("agreements.detail.uploadFile")}
                  </Button>
                )}
              </div>
            </header>
            <div className="agreement-panel">
              {canWrite && detail.editable && (
                <>
                  <input
                    ref={fileInput}
                    className="agreement-file-input"
                    type="file"
                    tabIndex={-1}
                    aria-label={t("agreements.detail.attach")}
                    accept=".pdf,.docx,.png,.jpg,.jpeg"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (!file) return;
                      // Courtesy checks that save a round trip; the byte-level
                      // check in the API is the real control.
                      if (!ALLOWED_UPLOAD_TYPES.has(file.type)) {
                        setUploadError(t("agreements.detail.badAttachmentType"));
                        return;
                      }
                      if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
                        setUploadError(t("agreements.detail.tooLarge", { mb: MAX_UPLOAD_MB }));
                        return;
                      }
                      setUploadError(null);
                      upload.mutate(file);
                    }}
                  />
                  <p className="agreement-panel__note">
                    {t("agreements.detail.uploadHint", { mb: MAX_UPLOAD_MB })}
                  </p>
                </>
              )}
              {downloadError && <Alert tone="error">{t("agreements.deal.downloadError")}</Alert>}
              {uploadError && <Alert tone="error">{uploadError}</Alert>}
              {upload.error && <Alert tone="error">{t("agreements.deal.conflict")}</Alert>}
              {render.error && <Alert tone="error">{t("agreements.deal.conflict")}</Alert>}

              {detail.editable && detail.documents.some((document) => document.stale) && (
                // The record says one thing and the stored file says another.
                // Said before the download button, not after: the point is to
                // stop an operator sending a document that no longer matches.
                <Alert tone="warn">{t("agreements.detail.staleDraft")}</Alert>
              )}

              {detail.documents.length === 0 ? (
                <EmptyState
                  title={t("agreements.detail.noDocuments")}
                  hint={t("agreements.detail.noDocumentsHint")}
                />
              ) : (
                <ul className="agreement-docs" aria-label={t("agreements.sections.documents")}>
                  {detail.documents.map((row) => (
                    <li key={row.id} className="agreement-docs__item">
                      <div className="agreement-docs__main">
                        <span className="agreement-docs__name">{row.filename}</span>
                        <span className="agreement-docs__meta">
                          {detail.evidence?.documentId === row.id
                            ? t(
                                snapshot
                                  ? "agreements.deal.accepted"
                                  : "agreements.deal.signedFile",
                              )
                            : detail.dispatch?.documentId === row.id
                              ? t("agreements.deal.dispatched")
                              : snapshot && row.kind === "draft"
                                ? t("agreements.deal.order")
                                : t(`agreements.documentKinds.${row.kind}`)}
                          {" · "}
                          {t("agreements.detail.sizeKb", { count: Math.ceil(row.byteSize / 1024) })}
                          {" · "}
                          {format.format(new Date(row.createdAt))}
                        </span>
                        <details className="commerce-more">
                          <summary>SHA-256</summary>
                          <code className="agreement-digest">{row.sha256}</code>
                        </details>
                        {row.stale && (
                          <StatusChip phase="attention" label={t("agreements.detail.staleBadge")} />
                        )}
                      </div>
                      <span className="agreement-row-actions">
                        <Button
                          type="button"
                          size="compact"
                          variant="secondary"
                          onClick={() => void openDocument(row.id)}
                        >
                          {t("agreements.detail.download")}
                        </Button>
                        {canWrite &&
                          detail.editable &&
                          detail.dispatch?.documentId !== row.id &&
                          row.kind === "attachment" && (
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              disabled={blocked}
                              onClick={() => setConfirming({ kind: "delete", document: row })}
                            >
                              {t("agreements.detail.deleteAttachment")}
                            </Button>
                          )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
          <section className="record-requisites">
            <h2>{t("agreements.sections.requisites")}</h2>
            {canEdit && !snapshot ? (
              <form
                className="agreement-panel"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSaved(false);
                  const error = invalidField({
                    ...conditionPayload(conditions),
                    counterparty: toRequisitesInput(draft),
                  });
                  setInvalid(error);
                  if (!error) save.mutate({ draft, conditions });
                }}
              >
                <div
                  role="group"
                  aria-label={t("agreements.sections.contract")}
                  className="agreement-group"
                >
                  <h3 className="agreement-group__title">{t("agreements.sections.contract")}</h3>
                  <AgreementConditions
                    value={conditions}
                    onChange={(v) => {
                      setInvalid(null);
                      setConditions(v);
                      setSaved(false);
                    }}
                  />
                </div>
                <AgreementRequisitesForm
                  showErrors={Boolean(invalid)}
                  value={draft}
                  onChange={(next) => {
                    setSaved(false);
                    setInvalid(null);
                    setDraft(next);
                  }}
                />
                <p className="agreement-panel__note">{t("agreements.detail.editHint")}</p>
                {invalid && (
                  <Alert tone="error">{t("agreements.deal.invalid", { field: invalid })}</Alert>
                )}
                {save.error && <Alert tone="error">{t("agreements.deal.saveError")}</Alert>}
                {saved && !dirty && <Alert tone="ok">{t("agreements.detail.saved")}</Alert>}
                <div className="agreement-transitions">
                  <Button type="submit" disabled={!dirty || busy}>
                    {t("agreements.detail.save")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!dirty || busy}
                    onClick={() => {
                      setDraft(stored);
                      setConditions(conditionsOf(detail));
                      setInvalid(null);
                    }}
                  >
                    {t("agreements.detail.reset")}
                  </Button>
                </div>
              </form>
            ) : (
              <AgreementRequisitesSummary value={stored} />
            )}
          </section>
        </div>
      </div>

      {confirming?.kind === "confirm" && (
        <ConfirmDialog
          open
          title={titleOf(confirming.status)}
          description={
            <div className="agreement-panel">
              <p>
                {detail.number} · {detail.counterpartyName}
              </p>
              <p>{confirming.document.filename}</p>
              {confirming.status === "sent" &&
                (snapshot ? (
                  <p>
                    {t("agreements.deal.channel")} · {snapshot.order.email}
                  </p>
                ) : (
                  <Select
                    native
                    id="deal-channel"
                    label={t("agreements.deal.channel")}
                    value={channel}
                    onValueChange={(v) => setChannel(v)}
                    options={(["email", "edo", "paper"] as const).map((value) => ({
                      value,
                      label: t("agreements.deal.via_" + value),
                    }))}
                  />
                ))}

              <code className="agreement-digest">SHA-256 · {confirming.document.sha256}</code>
              <p>
                {t(
                  confirming.status === "sent"
                    ? snapshot
                      ? "agreements.deal.confirmOrder"
                      : "agreements.deal.confirmSent"
                    : snapshot
                      ? "agreements.deal.confirmPayment"
                      : "agreements.deal.confirmSigned",
                )}
              </p>
            </div>
          }
          confirmLabel={titleOf(confirming.status)}
          cancelLabel={t("agreements.detail.cancel")}
          busy={transition.isPending}
          confirmDisabled={
            blocked ||
            !ready ||
            reviewed?.sha256 !== confirming.document.sha256 ||
            reviewed.id !== confirming.document.id
          }
          error={
            transition.error
              ? t(snapshot && sent ? "agreements.deal.noPayment" : "agreements.deal.conflict")
              : undefined
          }
          onCancel={() => {
            setConfirming(null);
            transition.reset();
          }}
          onConfirm={() =>
            transition.mutate({
              status: confirming.status,
              ...(confirming.status === "sent" ? { channel } : {}),
              proof: { documentId: confirming.document.id, sha256: confirming.document.sha256 },
            })
          }
        />
      )}
      <ConfirmDialog
        open={confirming?.kind === "terminate"}
        tone="destructive"
        title={t("agreements.detail.terminateTitle")}
        description={
          <div className="agreement-panel">
            <p>{t("agreements.detail.terminateBody")}</p>
            <Textarea
              rows={2}
              id="agreement-termination"
              label={t("agreements.fields.terminationReason")}
              value={terminationReason}
              onChange={(event) => setTerminationReason(event.target.value)}
            />
          </div>
        }
        error={confirming?.kind === "terminate" ? transition.error?.message : undefined}
        confirmLabel={t("agreements.detail.terminateConfirm")}
        cancelLabel={t("agreements.detail.cancel")}
        busy={transition.isPending}
        confirmDisabled={terminationReason.trim() === ""}
        onConfirm={() =>
          transition.mutate({ status: "terminated", reason: terminationReason.trim() })
        }
        onCancel={() => {
          setConfirming(null);
          transition.reset();
        }}
      />
      <ConfirmDialog
        open={confirming?.kind === "unlink"}
        title={t("agreements.detail.unlinkConfirmTitle")}
        description={t("agreements.detail.unlinkConfirmBody", {
          number: detail.number,
          name: tenantName.data ?? detail.tenantId ?? "",
        })}
        error={confirming?.kind === "unlink" ? unlink.error?.message : undefined}
        confirmLabel={t("agreements.detail.unlinkTenant")}
        cancelLabel={t("agreements.detail.cancel")}
        busy={unlink.isPending}
        onConfirm={() => unlink.mutate()}
        onCancel={() => {
          setConfirming(null);
          unlink.reset();
        }}
      />
      <ConfirmDialog
        open={confirming?.kind === "delete"}
        tone="destructive"
        title={t("agreements.detail.deleteConfirmTitle")}
        description={t("agreements.detail.deleteConfirmBody", {
          name: confirming?.kind === "delete" ? confirming.document.filename : "",
        })}
        error={confirming?.kind === "delete" ? removeAttachment.error?.message : undefined}
        confirmLabel={t("agreements.detail.deleteAttachment")}
        cancelLabel={t("agreements.detail.cancel")}
        busy={removeAttachment.isPending}
        onConfirm={() => {
          if (confirming?.kind === "delete") removeAttachment.mutate(confirming.document.id);
        }}
        onCancel={() => {
          setConfirming(null);
          removeAttachment.reset();
        }}
      />
    </section>
  );
}
