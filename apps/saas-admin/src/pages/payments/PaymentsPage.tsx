import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";

import {
  Alert,
  Button,
  Combobox,
  FileDropZone,
  SectionHeader,
  StatusChip,
  Textarea,
  Select,
  Spinner,
  DataTabs,
  type TagPhase,
} from "@markiro/ui";

import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listInvoices, getInvoice } from "../billing/api.js";
import {
  importPayments,
  listPaymentMatches,
  listPayments,
  resolvePaymentMatch,
  type PaymentMatch,
  type PaymentMatchResolveInput,
} from "./api.js";

import { compareReceipt, useCommerceFormat } from "../commerce/format.js";
import { PaymentRegister } from "./PaymentRegister.js";

const PAYMENTS_KEY = ["platform", "payments"] as const;
const MATCHES_KEY = ["platform", "payment-matches"] as const;

/**
 * Фактический union — `paymentMatchSchema["status"]`
 * (`packages/platform-contracts/src/commercial.ts`): пять значений. Раньше
 * четыре ветки схлопывали `unmatched` и `suggested` в один и тот же
 * `neutral`, хотя «предложено» — рабочая гипотеза, ждущая решения
 * (`planned`), а «не сопоставлен» — кандидата ещё нет вовсе (`none`).
 * `matched` — подтверждённое соответствие (`done`), `rejected` — отклонено
 * человеком, запись цела (`retired`), `needs_review` — буквально требует
 * проверки (`attention`).
 */
export const PAYMENT_MATCH_STATUS_TO_PHASE: Record<PaymentMatch["status"], TagPhase> = {
  unmatched: "none",
  suggested: "planned",
  matched: "done",
  rejected: "retired",
  needs_review: "attention",
};

function pending(match: PaymentMatch) {
  return (
    match.status === "suggested" || match.status === "needs_review" || match.status === "unmatched"
  );
}

export function PaymentsPage() {
  const { t } = useTranslation();
  const { date, money } = useCommerceFormat();
  const { capabilities } = usePlatformPrincipal();
  const queryClient = useQueryClient();
  const canRead = capabilities.includes("billing.read");
  const canWrite = capabilities.includes("billing.write");
  const [params, setParams] = useSearchParams();
  const active = params.get("tab");
  const tab =
    (active === "recorded" && canRead) || (active === "import" && canWrite) ? active : "review";
  const payments = useQuery({
    queryKey: PAYMENTS_KEY,
    queryFn: listPayments,
    enabled: tab === "recorded",
  });
  const matches = useQuery({ queryKey: MATCHES_KEY, queryFn: listPaymentMatches });
  const rows = matches.data?.items ?? [];
  const queue = rows.filter(pending);
  const history = rows.filter((row) => !pending(row));
  const [chosen, setChosen] = useState("");
  const current = queue.find((item) => item.id === chosen) ?? queue[0];
  const [file, setFile] = useState<File | null>(null);
  const [fileRejected, setFileRejected] = useState(false);
  const importMutation = useMutation({
    mutationFn: async (selected: File) =>
      importPayments({ fileName: selected.name, content: await readBankStatementFile(selected) }),
    onSuccess: async () => {
      setFile(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PAYMENTS_KEY }),
        queryClient.invalidateQueries({ queryKey: MATCHES_KEY }),
        queryClient.invalidateQueries({ queryKey: ["platform", "invoices"] }),
        queryClient.invalidateQueries({ queryKey: ["platform", "operations", "overview"] }),
      ]);
    },
  });
  const panels = [
    {
      id: "review",
      label: t("commerce.review"),
      panelId: "payments-review",
      ...(matches.data && !matches.error ? { count: queue.length } : {}),
    },
    ...(canRead
      ? [{ id: "recorded", label: t("commerce.recorded"), panelId: "payments-recorded" }]
      : []),
    ...(canWrite
      ? [{ id: "import", label: t("commerce.import"), panelId: "payments-import" }]
      : []),
  ];
  return (
    <section className="registry-page payment-workspace">
      <SectionHeader title={t("payments.title")} description={t("payments.description")} />
      <DataTabs
        label={t("payments.description")}
        items={panels}
        activeId={tab}
        onChange={(id) => setParams(id === "review" ? {} : { tab: id })}
      />
      <div
        role="tabpanel"
        aria-label={t("commerce.review")}
        id="payments-review"
        hidden={tab !== "review"}
      >
        {matches.isPending ? (
          <Spinner label={t("payments.loading")} />
        ) : matches.error ? (
          <Alert tone="error">{t("payments.review.loadError")}</Alert>
        ) : (
          <>
            {queue.length > 1 && current && (
              <Select
                native
                label={t("commerce.chooseReceipt")}
                value={current.id}
                onValueChange={setChosen}
                options={queue.map((row) => ({
                  value: row.id,
                  label: [
                    row.bankReference ?? row.sourceRowId,
                    row.payerName,
                    date(row.operationDate),
                    row.amount &&
                      (row.currency === "RUB"
                        ? money(row.amount)
                        : row.amount + " " + (row.currency ?? "")),
                  ]
                    .filter(Boolean)
                    .join(" · "),
                }))}
              />
            )}
            {current ? (
              <PaymentMatchCard
                key={current.id}
                match={current}
                canWrite={canWrite}
                active={tab === "review"}
              />
            ) : (
              <p className="registry-empty">{t("payments.review.empty")}</p>
            )}
            {history.length > 0 && (
              <details className="commerce-more payment-history">
                <summary>
                  {t("commerce.history")} · {history.length}
                </summary>
                {history.map((item) => (
                  <div key={item.id} className="payment-history-row">
                    <div>
                      <strong>{item.bankReference ?? item.sourceRowId}</strong>
                      <p>{item.payerName}</p>
                    </div>
                    <div>
                      {date(item.decidedAt)}
                      <p>{item.reason}</p>
                    </div>
                    {canRead && item.invoiceId && item.invoiceNumber ? (
                      <Link to={"/invoices/" + item.invoiceId}>{item.invoiceNumber}</Link>
                    ) : (
                      <span>—</span>
                    )}
                    <StatusChip
                      phase={PAYMENT_MATCH_STATUS_TO_PHASE[item.status]}
                      label={t("payments.statuses." + item.status)}
                    />
                  </div>
                ))}
              </details>
            )}
          </>
        )}
      </div>
      {canRead && (
        <div
          role="tabpanel"
          aria-label={t("commerce.recorded")}
          id="payments-recorded"
          hidden={tab !== "recorded"}
        >
          {tab === "recorded" &&
            (payments.isPending ? (
              <Spinner label={t("payments.loading")} />
            ) : payments.error ? (
              <Alert tone="error">{t("payments.recorded.loadError")}</Alert>
            ) : (
              <PaymentRegister payments={payments.data?.items ?? []} matches={history} />
            ))}
        </div>
      )}
      {canWrite && (
        <div
          role="tabpanel"
          aria-label={t("commerce.import")}
          id="payments-import"
          hidden={tab !== "import"}
        >
          <section className="payment-import">
            <h2>{t("payments.import.title")}</h2>
            <p>{t("payments.import.help")}</p>
            {importMutation.error && <Alert tone="error">{t("payments.import.error")}</Alert>}
            {fileRejected && <Alert tone="error">{t("payments.import.unsupportedFile")}</Alert>}
            {importMutation.isSuccess && (
              <Alert tone="ok">
                {t("payments.import.success")}{" "}
                {t("commerce.rows", {
                  count: importMutation.data.rowCount,
                  errors: importMutation.data.errorCount,
                })}
              </Alert>
            )}
            <form
              className="payment-import-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (file && !importMutation.isPending) importMutation.mutate(file);
              }}
            >
              <FileDropZone
                className="payment-import-drop"
                ariaLabel={t("payments.import.file")}
                label={file?.name ?? t("payments.import.drop")}
                hint={t("payments.import.formats")}
                accept=".csv,.txt,text/csv,text/plain"
                busy={importMutation.isPending}
                busyLabel={t("payments.import.reading")}
                onFile={(selected) => {
                  importMutation.reset();
                  setFileRejected(false);
                  setFile(selected);
                }}
                onRejected={() => {
                  importMutation.reset();
                  setFile(null);
                  setFileRejected(true);
                }}
              />
              <Button type="submit" loading={importMutation.isPending} disabled={!file}>
                {t("payments.import.submit")}
              </Button>
            </form>
            {importMutation.isSuccess && <Link to="/payments">{t("commerce.goReview")}</Link>}
          </section>
        </div>
      )}
    </section>
  );
}

function PaymentMatchCard({
  match,
  canWrite,
  active,
}: {
  match: PaymentMatch;
  canWrite: boolean;
  active: boolean;
}) {
  const { t } = useTranslation();
  const { money, date, time } = useCommerceFormat();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [selected, setSelected] = useState("");
  const canRead = usePlatformPrincipal().capabilities.includes("billing.read");
  const manual = match.status === "unmatched";
  const list = useQuery({
    queryKey: ["platform", "invoices"],
    queryFn: listInvoices,
    enabled: active && canWrite && manual,
  });
  const options = (list.data?.items ?? []).filter(
    (row) => row.status === "issued" || row.status === "partially_paid",
  );
  const chosen = options.find((row) => row.id === selected);
  const invoiceId = manual ? chosen?.id : match.invoiceId;
  const tenantId = manual ? chosen?.tenantId : match.tenantId;
  const detail = useQuery({
    queryKey: ["platform", "invoices", invoiceId],
    queryFn: () => getInvoice(invoiceId ?? ""),
    enabled: active && canRead && Boolean(invoiceId && tenantId),
    retry: false,
  });
  const invoice =
    canRead &&
    detail.data &&
    detail.data.id === invoiceId &&
    detail.data.tenantId === tenantId &&
    !detail.error
      ? detail.data
      : undefined;
  const balance = invoice?.paymentSummary?.remainingAmount;
  const diff =
    balance && match.amount && match.amount !== "0.00" && match.currency === "RUB"
      ? compareReceipt(balance, match.amount)
      : null;
  const payable = invoice && (invoice.status === "issued" || invoice.status === "partially_paid");
  const ref = match.bankReference ?? match.sourceRowId;
  const resolve = useMutation({
    mutationFn: (input: PaymentMatchResolveInput) => resolvePaymentMatch(match.id, input),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PAYMENTS_KEY }),
        queryClient.invalidateQueries({ queryKey: MATCHES_KEY }),
        queryClient.invalidateQueries({ queryKey: ["platform", "invoices"] }),
        queryClient.invalidateQueries({ queryKey: ["platform", "operations", "overview"] }),
      ]);
    },
  });
  const canMatch = Boolean(
    payable &&
    diff &&
    diff.kind !== "excess" &&
    match.operationDate &&
    match.bankReference &&
    !detail.isFetching &&
    (!manual || !list.isError),
  );
  const unpaidPart = invoice?.status === "partially_paid" ? balance : undefined;
  const invoiceNumber = invoice?.number ?? (manual ? chosen?.number : match.invoiceNumber);
  return (
    <article className="receipt">
      <header className="receipt-heading">
        <h2>{t("commerce.receipt", { reference: ref })}</h2>
        <StatusChip
          phase={PAYMENT_MATCH_STATUS_TO_PHASE[match.status]}
          label={t("payments.statuses." + match.status)}
        />
        {match.operationDate && (
          <time dateTime={match.operationDate}>
            {date(match.operationDate)} {time(match.operationDate)} {t("agreements.deal.msk")}
          </time>
        )}
      </header>
      <div className="receipt-pair">
        <section>
          <span className="commerce-kicker">{t("commerce.statement")}</span>
          <h3>{match.payerName ?? t("payments.review.payerUnavailable")}</h3>
          <p>{accountEvidenceLabel(match, t)}</p>
          <strong className="receipt-sum">
            {match.amount
              ? match.currency === "RUB"
                ? money(match.amount)
                : [match.amount, match.currency].join(" ")
              : "—"}
          </strong>
        </section>
        <section>
          <span className="commerce-kicker">{t("payments.columns.invoice")}</span>
          {manual && canWrite ? (
            <Combobox
              label={t("payments.review.invoice", { reference: ref })}
              options={options.map((item) => ({
                value: item.id,
                label: item.number,
                description: item.tenantName + " · " + money(item.total),
              }))}
              {...(selected ? { value: selected } : {})}
              onValueChange={(value) => {
                setSelected(value);
                setReason("");
                resolve.reset();
              }}
              placeholder={t("payments.review.selectInvoice")}
              searchPlaceholder={t("payments.review.searchInvoice")}
              emptyText={t("payments.review.noInvoices")}
              loadingText={t("payments.review.loadingInvoices")}
              loading={list.isPending}
              disabled={resolve.isPending}
              {...(list.error ? { error: t("payments.review.invoicesError") } : {})}
            />
          ) : (
            <h3>
              {invoice?.tenantName ??
                match.invoiceNumber ??
                t(match.invoiceId ? "commerce.linkedInvoice" : "payments.statuses.unmatched")}
            </h3>
          )}
          {canRead && invoiceId && invoiceNumber && (
            <p>
              <Link to={"/invoices/" + invoiceId}>{invoiceNumber}</Link>
              {invoice?.issueDate && " · " + date(invoice.issueDate)}
              {unpaidPart && invoice && " · " + t("billing.total") + " " + money(invoice.total)}
            </p>
          )}
          {invoice ? (
            <div className="receipt-amount">
              {unpaidPart && <span>{t("commerce.remaining")}</span>}
              <strong className="receipt-sum">{money(unpaidPart ?? invoice.total)}</strong>
            </div>
          ) : canRead && invoiceId && tenantId && detail.isPending ? (
            <Spinner label={t("billing.loadingDetail")} />
          ) : null}
        </section>
      </div>
      {invoiceId &&
      canWrite &&
      !detail.isPending &&
      (!invoice || !payable || !diff || !match.operationDate || !match.bankReference) ? (
        <Alert tone="warn">
          {t("commerce.checkBalance")}{" "}
          <Button variant="ghost" onClick={() => void detail.refetch()}>
            {t("commerce.refreshPayment")}
          </Button>
        </Alert>
      ) : (
        diff && (
          <div className={"receipt-check receipt-check--" + diff.kind}>
            <strong>
              <span>{t("commerce." + diff.kind)}</span>
              {diff.kind !== "exact" && " " + money(diff.amount)}
            </strong>
            <p>{t("commerce." + diff.kind + "Help")}</p>
          </div>
        )
      )}
      {match.paymentPurpose && <p className="receipt-purpose">{match.paymentPurpose}</p>}
      <div className="record-tools">
        {canRead && invoiceId && (
          <Link className="commerce-link" to={"/invoices/" + invoiceId}>
            {t("commerce.openInvoice")}
          </Link>
        )}
        {tenantId && (
          <Link className="commerce-link" to={"/tenants/" + tenantId + "?tab=legal"}>
            {t("payments.review.legalData")}
          </Link>
        )}
      </div>
      {resolve.isError && <Alert tone="error">{t("payments.review.resolveError")}</Alert>}
      {canWrite && (
        <div className="receipt-decision">
          <Textarea
            rows={2}
            label={t("payments.review.reason", { reference: ref })}
            value={reason}
            maxLength={1000}
            disabled={resolve.isPending}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="record-tools">
            {invoiceId && tenantId && (
              <Button
                disabled={!canMatch || !reason.trim() || resolve.isPending}
                loading={resolve.isPending && resolve.variables?.decision === "matched"}
                onClick={() =>
                  resolve.mutate({
                    decision: "matched",
                    tenantId,
                    invoiceId,
                    tenantBankAccountId: manual ? null : match.tenantBankAccountId,
                    reason,
                  })
                }
              >
                {t(
                  match.payerAccountEvidence?.kind === "known"
                    ? "payments.review.confirm"
                    : "payments.review.confirmUnknown",
                )}
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={!reason.trim() || resolve.isPending}
              loading={resolve.isPending && resolve.variables?.decision === "rejected"}
              onClick={() => resolve.mutate({ decision: "rejected", reason })}
            >
              {t("payments.review.reject")}
            </Button>
          </div>
        </div>
      )}
      <details className="commerce-more">
        <summary>{t("commerce.reviewHelp")}</summary>
        <p>{t("payments.review.help")}</p>
      </details>
    </article>
  );
}

function accountEvidenceLabel(match: PaymentMatch, t: TFunction) {
  const evidence = match.payerAccountEvidence;
  if (!evidence || evidence.kind === "unavailable") return t("payments.accounts.unavailable");
  if (evidence.kind === "unknown") {
    return t("payments.accounts.unknown", { last4: evidence.last4 });
  }
  return t("payments.accounts.known", {
    label: evidence.label,
    last4: evidence.last4,
    status: t(`payments.accounts.statuses.${evidence.accountStatus}`),
  });
}

async function readBankStatementFile(file: File): Promise<string> {
  const bytes = await readFileBytes(file);
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  if (utf8.startsWith("1CClientBankExchange") && utf8.includes("\uFFFD")) {
    return new TextDecoder("windows-1251").decode(bytes);
  }
  return utf8;
}

function readFileBytes(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error("file_read_failed"));
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("file_read_failed")));
    reader.readAsArrayBuffer(file);
  });
}
