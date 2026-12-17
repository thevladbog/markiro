import {
  Alert,
  Button,
  Card,
  DefinitionGrid,
  DataTabs,
  Input,
  PageHeader,
  RadioGroup,
  Table,
  type DefinitionGridItem,
} from "@markiro/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useParams } from "react-router";
import { z } from "zod";

import type { PrintResult } from "../../../host/chz-order-print.js";
import { ChzError } from "../../../host/chz-aggregation.js";
import { civilToday } from "../../../lib/civil-date.js";
import {
  chzOrderDeadline,
  type ChzDocumentRow,
  type ChzOrder,
} from "../../../host/chz-documents.js";
import { useOfficeFiles } from "../../exports/office-files-context.js";
import type { SavedFolder } from "../../exports/office-files.js";
import { FormDialog } from "../../FormDialog.js";
import { OfficeIcon } from "../../OfficeIcon.js";
import { useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { LoadError, PageLoading } from "../../page-state.js";
import { orderErrorText, readChzOrderConnection, useChzConnectionKey } from "../connection.js";
import { useChzAccess } from "../access.js";
import { ChzOrderPrintForm, printHistoryKey } from "./ChzOrderPrintForm.js";
import {
  ChzOrderPrintHistory,
  type PrintHistoryView,
  type PrintPreset,
} from "./ChzOrderPrintHistory.js";
import { codeDeadline, documentNumber, type CodeDeadline } from "./model.js";
import {
  ChzState,
  Contour,
  DOCUMENTS_PATH,
  DOCUMENTS_QUERY,
  History,
  NewOrderLink,
  RegistryBack,
  codeOrderKey,
  count,
  describeDeadline,
  formatDate,
  formatUpdated,
} from "./shared.js";

type Operation = "submit" | "refresh" | "receive" | "recoverReceipt" | "replay";
type OrderNotice = { tone: "error" | "ok"; text: string };

function useOrderClock(expiresAt: string | null): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const nextLocalDay = new Date(now);
    nextLocalDay.setHours(24, 0, 0, 0);
    const moscowToday = civilToday("Europe/Moscow", now);
    const nextMoscowDay = Date.parse(`${moscowToday}T00:00:00+03:00`) + 86_400_000;
    const expiry = expiresAt === null ? Number.NaN : Date.parse(expiresAt);
    const next = Math.min(
      nextLocalDay.getTime(),
      nextMoscowDay,
      expiry > now.getTime() ? expiry : Infinity,
    );
    const advance = () => setNow(new Date());
    const timer = window.setTimeout(advance, Math.max(0, next - Date.now()));
    document.addEventListener("visibilitychange", advance);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", advance);
    };
  }, [expiresAt, now]);
  return now;
}

function needsReceiptRecovery(order: ChzOrder): boolean {
  return order.receiveNeedsReconciliation || order.receiveAttemptId !== null;
}

function orderUiState(order: ChzOrder): ChzDocumentRow["state"] {
  if (order.status === "sending" || order.status === "unknown" || needsReceiptRecovery(order))
    return "reconcile";
  if (order.status === "complete") return "registered";
  if (order.status === "cancelled") return "cancelled";
  if (order.status === "rejected" || order.bufferStatus === "REJECTED") return "rejected";
  if (order.bufferStatus === "ACTIVE" || order.receivedCount > 0) return "ready";
  return "pending";
}

function DeadlineAlert({ deadline }: { deadline: CodeDeadline }) {
  const { t } = useTranslation();
  if (deadline.kind === "expired") {
    return (
      <Alert tone="error" title={t("office.chzDocuments.deadline.expired")}>
        {t("office.chzDocuments.deadline.expiredHint")}
      </Alert>
    );
  }
  if (!("remainingDays" in deadline)) return null;
  const closing = deadline.remainingDays <= 3;
  return (
    <Alert
      tone={closing ? "warn" : "info"}
      title={t(`office.chzDocuments.deadline.${deadline.kind}Title`, {
        date: formatDate(deadline.date),
      })}
    >
      {t(`office.chzDocuments.deadline.${deadline.kind}Hint`)}
      {closing && (
        <div>
          {t(
            `office.chzDocuments.deadline.${deadline.remainingDays < 0 ? "past" : deadline.remainingDays === 0 ? "today" : "remaining"}`,
            { count: deadline.remainingDays },
          )}
        </div>
      )}
    </Alert>
  );
}

function OrderExportDialog({
  order,
  onClose,
  onSaved,
}: {
  order: ChzOrder;
  onClose: () => void;
  onSaved: (folder: SavedFolder) => void;
}) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const [format, setFormat] = useState<"txt" | "csv">("txt");
  const [full, setFull] = useState(true);
  const [error, setError] = useState<string>();
  async function save() {
    setError(undefined);
    try {
      const folder = await session.call((token) =>
        session.api.exportChzOrder(token, order.id, format, full),
      );
      onSaved(folder);
    } catch (failure) {
      setError(orderErrorText(t, failure));
      return;
    }
  }
  return (
    <FormDialog
      title={t("office.chzDocuments.export.title")}
      submitLabel={t("office.chzDocuments.export.save")}
      onClose={onClose}
      onSubmit={save}
      alert={error === undefined ? undefined : <Alert tone="error">{error}</Alert>}
    >
      <p className="chz-documents__summary-text">
        {t("office.chzDocuments.export.count", {
          received: count(order.receivedCount),
          total: count(order.quantity),
        })}
      </p>
      <RadioGroup
        className="chz-documents__choices"
        label={t("office.chzDocuments.export.format")}
        value={format}
        options={[
          { value: "txt", label: "TXT" },
          { value: "csv", label: "CSV" },
        ]}
        onValueChange={(value) => setFormat(value === "csv" ? "csv" : "txt")}
      />
      <RadioGroup
        className="chz-documents__choices"
        label={t("office.chzDocuments.export.content")}
        value={full ? "full" : "without"}
        options={[
          { value: "full", label: t("office.chzDocuments.export.full") },
          { value: "without", label: t("office.chzDocuments.export.without") },
        ]}
        onValueChange={(value) => setFull(value === "full")}
      />
      <p className="chz-documents__summary-text">
        {t(`office.chzDocuments.export.${full ? "fullHint" : "withoutHint"}`)}
      </p>
    </FormDialog>
  );
}

function ReceiptDeadlines({ order, now }: { order: ChzOrder; now: Date }) {
  const { t } = useTranslation();
  if (
    order.paymentType === 1 ||
    new Set(order.receiptDeadlines.map((block) => block.reportDueAt)).size < 2
  ) {
    return null;
  }

  const title = t("office.chzDocuments.deadline.blockDeadlines");
  return (
    <details className="chz-documents__technical chz-documents__block-deadlines">
      <summary>{title}</summary>
      <Table
        rows={order.receiptDeadlines}
        getRowKey={(block) => block.blockId}
        tableLabel={title}
        scrollLabel={title}
        columns={[
          {
            key: "block",
            title: t("office.chzDocuments.deadline.block"),
            mono: true,
            render: (block) => <span title={block.blockId}>{block.blockId.slice(0, 8)}</span>,
          },
          {
            key: "count",
            title: t("office.chzDocuments.detail.metrics.received"),
            align: "right",
            render: (block) => count(block.count),
          },
          {
            key: "deadline",
            title: t("office.chzDocuments.deadline.applicationLabel"),
            render: (block) => {
              const deadline = codeDeadline(
                "registered",
                "application",
                block.reportDueAt,
                null,
                now,
              );
              return "remainingDays" in deadline
                ? formatDate(deadline.date)
                : describeDeadline(t, deadline);
            },
          },
        ]}
      />
    </details>
  );
}

interface OrderNavigation {
  submitNotice?: string | undefined;
  remoteOrderId?: string | undefined;
}

function readOrderNavigation(value: unknown): OrderNavigation {
  return (
    z
      .object({ submitNotice: z.string().optional(), remoteOrderId: z.uuid().optional() })
      .safeParse(value).data ?? {}
  );
}

function OrderDetails({ order, navigation }: { order: ChzOrder; navigation: OrderNavigation }) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const client = useQueryClient();
  const settingsKey = useChzConnectionKey();
  const access = useChzAccess();
  const candidateConnection = access.allowed
    ? readChzOrderConnection(settingsKey, order.environment)
    : null;
  const connection = candidateConnection?.omsId === order.omsId ? candidateConnection : null;
  const [operation, setOperation] = useState<Operation>();
  const [notice, setNotice] = useState<OrderNotice | undefined>(() =>
    navigation.submitNotice === undefined
      ? undefined
      : { tone: "error", text: navigation.submitNotice },
  );
  const [remoteId, setRemoteId] = useState(navigation.remoteOrderId ?? "");
  const files = useOfficeFiles();
  const [exportOpen, setExportOpen] = useState(false);
  const [tab, setTab] = useState<"info" | "print" | "technical">("info");
  const [printing, setPrinting] = useState<{ preset?: PrintPreset }>();
  const [printView, setPrintView] = useState<PrintHistoryView>("codes");
  const [printResult, setPrintResult] = useState<PrintResult>();
  const panelId = useId();
  const [savedFolder, setSavedFolder] = useState<SavedFolder>();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string>();
  const inFlight = useRef(false);

  const historyKey = [...codeOrderKey(order.id), "history"];
  const history = useOfficeQuery(historyKey, (api, token) =>
    api.getChzOrderHistory(token, order.id),
  );
  const orderState = orderUiState(order);
  const rejectionCode = order.rejectionReason;
  const rejectionReason =
    rejectionCode !== null &&
    ["authentication_refused", "chz_rate_limit", "chz_order_rejected"].includes(rejectionCode)
      ? orderErrorText(t, new ChzError(rejectionCode))
      : (rejectionCode ?? t("office.chzDocuments.detail.reasonUnavailable"));
  const { kind, expiresAt } = chzOrderDeadline(order);
  const now = useOrderClock(order.expiresAt);
  const deadline = codeDeadline(orderState, kind, expiresAt, order.bufferStatus, now);
  const receiptDeadline =
    order.receivedCount < order.quantity && order.expiresAt !== null
      ? codeDeadline(orderState, "receive", order.expiresAt, order.bufferStatus, now)
      : null;
  const needsRemoteId =
    (order.status === "sending" || order.status === "unknown") && order.orderId === null;
  const settledRemoteId = z.uuid().safeParse(remoteId.trim()).data;
  const canRefresh =
    access.allowed &&
    orderState !== "rejected" &&
    (order.status === "submitted" ||
      ((order.status === "sending" || order.status === "unknown") && !needsRemoteId));
  const canReceive =
    access.allowed &&
    order.status === "submitted" &&
    order.bufferStatus === "ACTIVE" &&
    order.availableCount !== 0 &&
    order.receivedCount < order.quantity &&
    receiptDeadline?.kind !== "expired" &&
    !needsReceiptRecovery(order);

  const needsRecovery = needsReceiptRecovery(order);
  const canRecover = access.allowed && needsRecovery && order.orderId !== null;
  const canReplay =
    needsRemoteId && !access.pending && !connection && session.user.role === "admin";

  async function run(next: Operation) {
    if (inFlight.current || (next === "replay" ? !canReplay : connection === null)) return;
    inFlight.current = true;
    setOperation(next);
    setNotice(undefined);
    try {
      const updated = await session.call((token) => {
        if (next === "replay") return session.api.replayChzOrder(token, order.id);
        if (connection === null) throw new ChzError("feature_disabled");
        if (next === "submit") return session.api.submitChzOrder(token, order.id, connection);

        if (next === "receive") return session.api.receiveChzOrder(token, order.id, connection);
        if (next === "recoverReceipt")
          return session.api.receiveChzOrder(token, order.id, connection, true);
        return session.api.refreshChzOrder(
          token,
          order.id,
          connection,
          needsRemoteId ? settledRemoteId : undefined,
        );
      });
      client.setQueryData(codeOrderKey(order.id), updated);
      if (next === "replay") {
        setNotice({ tone: "ok", text: t("office.chzDocuments.detail.replayed") });
      }
      if (
        next === "recoverReceipt" &&
        updated.receivedCount === order.receivedCount &&
        !needsReceiptRecovery(updated)
      ) {
        setNotice({ tone: "ok", text: t("office.chzDocuments.detail.receiptRecovered") });
      }
      if (
        (next === "receive" || next === "recoverReceipt") &&
        updated.receivedCount > order.receivedCount
      ) {
        setNotice({
          tone: "ok",
          text: t("office.chzDocuments.detail.receivedNotice", {
            count: count(updated.receivedCount - order.receivedCount),
          }),
        });
      }
    } catch (failure) {
      if (failure instanceof ChzError && failure.remoteOrderId !== undefined)
        setRemoteId(failure.remoteOrderId);
      setNotice({ tone: "error", text: orderErrorText(t, failure) });
      // Submission and receipt may have reached СУЗ despite a missing final answer.
      void client.invalidateQueries({ queryKey: codeOrderKey(order.id) });
    } finally {
      void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
      void client.invalidateQueries({ queryKey: historyKey });
      inFlight.current = false;
      setOperation(undefined);
    }
  }

  async function cancelOrder() {
    setCancelError(undefined);
    try {
      const updated = await session.call((token) => session.api.cancelChzOrder(token, order.id));
      client.setQueryData(codeOrderKey(order.id), updated);
    } catch (failure) {
      setCancelError(orderErrorText(t, failure));
      void client.invalidateQueries({ queryKey: codeOrderKey(order.id) });
      return;
    }
    void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
    void client.invalidateQueries({ queryKey: historyKey });
    setCancelOpen(false);
  }

  const busy = operation !== undefined;
  const hasHeaderActions =
    canRefresh || order.status === "reserved" || canReceive || order.receivedCount > 0;
  const noConnection =
    access.allowed &&
    !connection &&
    (canReceive || canRecover || canRefresh || needsRemoteId || order.status === "reserved");
  const productLabel = order.productName || order.gtin;
  const fields: DefinitionGridItem[] = [
    {
      id: "type",
      term: t("office.chzDocuments.form.codeType"),
      description: t("office.chzDocuments.unit"),
    },
    {
      id: "release",
      term: t("office.chzDocuments.form.release"),
      description: t(`office.chzDocuments.release.${order.releaseMethod}`),
    },
    {
      id: "serials",
      term: t("office.chzDocuments.form.serials"),
      description: t(
        `office.chzDocuments.serials.${order.serialNumbers.length > 0 ? "own" : "operator"}`,
      ),
    },
    {
      id: "payment",
      term: t("office.chzDocuments.form.payment"),
      description:
        order.paymentType === null
          ? t("office.chzDocuments.form.noPaymentChoice")
          : t(`office.chzDocuments.payment.${order.paymentType}`),
    },
    {
      id: "deadline",
      term: t("office.chzDocuments.deadline.label"),
      description: describeDeadline(t, deadline),
    },
    {
      id: "inn",
      term: t("office.chzDocuments.inn"),
      description: order.participantInn,
      mono: true,
    },
  ];
  if (order.reportDueAt !== null && kind === "receive") {
    const application = codeDeadline(orderState, "application", order.reportDueAt, null, now);
    fields.push({
      id: "application",
      term: t("office.chzDocuments.deadline.applicationLabel"),
      description: describeDeadline(t, application),
    });
  }
  if (kind === "application" && receiptDeadline !== null) {
    fields.push({
      id: "receive-deadline",
      term: t("office.chzDocuments.deadline.receiveLabel"),
      description: describeDeadline(t, receiptDeadline),
    });
  }
  const metrics = [
    { id: "requested", value: count(order.quantity) },
    {
      id: "issued",
      value: order.availableCount === null ? t("office.common.none") : count(order.availableCount),
    },
    { id: "received", value: count(order.receivedCount) },
  ];
  if (printing !== undefined) {
    return (
      <ChzOrderPrintForm
        order={order}
        preset={printing.preset}
        onClose={() => {
          setPrinting(undefined);
          void client.invalidateQueries({ queryKey: printHistoryKey(order) });
        }}
        onResult={(result) => {
          setPrinting(undefined);
          setPrintResult(result);
          setTab("print");
          setPrintView("jobs");
          void client.invalidateQueries({ queryKey: printHistoryKey(order) });
        }}
      />
    );
  }
  return (
    <>
      <RegistryBack fallbackTab="order" />
      <PageHeader
        title={t("office.chzDocuments.detail.orderTitle", {
          number: documentNumber(order.id, "order"),
        })}
        actions={
          hasHeaderActions ? (
            <div className="chz-documents__actions">
              {canRefresh && (
                <Button
                  variant={canReceive || order.receivedCount > 0 ? "secondary" : "primary"}
                  onClick={() => void run("refresh")}
                  loading={operation === "refresh"}
                  disabled={busy || !connection}
                >
                  {t("office.chzDocuments.detail.refresh")}
                </Button>
              )}
              {order.status === "reserved" && (
                <>
                  <Button
                    variant="destructive-outline"
                    onClick={() => {
                      setNotice(undefined);
                      setCancelError(undefined);
                      setCancelOpen(true);
                    }}
                    disabled={busy}
                  >
                    {t("office.chzDocuments.detail.cancelDraft")}
                  </Button>
                  {access.allowed && (
                    <Button
                      onClick={() => void run("submit")}
                      loading={operation === "submit"}
                      disabled={busy || !connection}
                    >
                      {t("office.chzDocuments.form.submit")}
                    </Button>
                  )}
                </>
              )}
              {canReceive && (
                <Button
                  onClick={() => void run("receive")}
                  loading={operation === "receive"}
                  disabled={busy || !connection}
                >
                  {t("office.chzDocuments.detail.receive")}
                </Button>
              )}
              {order.receivedCount > 0 && (
                <Button
                  variant="secondary"
                  icon={<OfficeIcon name="download" size={18} />}
                  disabled={busy}
                  onClick={() => {
                    setNotice(undefined);
                    setSavedFolder(undefined);
                    setExportOpen(true);
                  }}
                >
                  {t("office.chzDocuments.export.title")}
                </Button>
              )}
              {order.receivedCount > 0 && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setPrintResult(undefined);
                    setPrinting({});
                  }}
                >
                  {t("office.chzDocuments.print.title")}
                </Button>
              )}
            </div>
          ) : undefined
        }
      />
      <div className="chz-documents__meta">
        <ChzState
          type="order"
          state={orderState}
          partial={orderState === "ready" && order.receivedCount > 0}
          reserved={order.status === "reserved"}
        />
        <Contour environment={order.environment} />
        <span className="chz-documents__muted">
          {t("office.chzDocuments.detail.created", { date: formatUpdated(order.createdAt) })}
        </span>
      </div>
      {notice !== undefined && (orderState !== "rejected" || notice.text !== rejectionReason) && (
        <Alert tone={notice.tone}>{notice.text}</Alert>
      )}
      {savedFolder !== undefined && (
        <Alert tone="ok" title={t("office.chzDocuments.export.saved")}>
          <div className="chz-documents__actions">
            <span className="chz-documents__saved-path">{savedFolder.path}</span>
            <Button
              variant="secondary"
              size="compact"
              onClick={() => {
                void files.open(savedFolder.segments).catch(() =>
                  setNotice({
                    tone: "error",
                    text: t("office.exports.files.folder_unavailable"),
                  }),
                );
              }}
            >
              {t("office.exports.openFolder")}
            </Button>
          </div>
        </Alert>
      )}
      {orderState === "rejected" && (
        <Alert tone="error" title={t("office.chzDocuments.detail.rejectedTitle")}>
          {rejectionReason}
        </Alert>
      )}
      {access.notice}
      {noConnection && (
        <Alert tone="warn">
          {t("office.chzDocuments.detail.connectionForOrder")}{" "}
          <Link to="/chz">{t("office.chzDocuments.configure")}</Link>
        </Alert>
      )}
      {needsRecovery && (
        <Alert
          tone="warn"
          action={
            canRecover ? (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => void run("recoverReceipt")}
                loading={operation === "recoverReceipt"}
                disabled={busy || !connection}
              >
                {t("office.chzDocuments.detail.recoverReceipt")}
              </Button>
            ) : undefined
          }
        >
          {t("office.chzDocuments.detail.receiveReconcile")}
        </Alert>
      )}
      {canReplay && (
        <Alert
          tone="warn"
          title={t("office.chzDocuments.detail.reconcileTitle")}
          action={
            <Button
              variant="secondary"
              disabled={busy}
              loading={operation === "replay"}
              onClick={() => void run("replay")}
            >
              {t("office.chzDocuments.detail.replay")}
            </Button>
          }
        >
          {t("office.chzDocuments.detail.replayHint")}
          {remoteId && (
            <div>
              {t("office.chzDocuments.detail.orderId")} {remoteId}
            </div>
          )}
        </Alert>
      )}
      {needsRemoteId && access.allowed && connection && (
        <Alert tone="warn" title={t("office.chzDocuments.detail.reconcileTitle")}>
          <div className="chz-documents__form-block">
            <span>{t("office.chzDocuments.detail.reconcileHint")}</span>
            <div className="chz-documents__actions">
              <Input
                label={t("office.chzDocuments.detail.orderId")}
                value={remoteId}
                onChange={(event) => setRemoteId(event.target.value)}
                maxLength={70}
                mono
              />
              <Button
                variant="secondary"
                disabled={
                  !connection || (remoteId.trim() !== "" && settledRemoteId === undefined) || busy
                }
                loading={operation === "refresh"}
                onClick={() => void run("refresh")}
              >
                {t("office.chzDocuments.detail.reconcile")}
              </Button>
            </div>
          </div>
        </Alert>
      )}
      <DataTabs
        label={t("office.chzDocuments.detail.orderInfo")}
        activeId={tab}
        items={[
          { id: "info", label: t("office.chzDocuments.print.info"), panelId },
          ...(order.receivedCount > 0
            ? [{ id: "print" as const, label: t("office.chzDocuments.print.tab"), panelId }]
            : []),
          { id: "technical", label: t("office.chzDocuments.technical"), panelId },
        ]}
        onChange={setTab}
      />
      <div id={panelId} role="tabpanel" className="chz-print__history">
        {tab === "print" && (
          <>
            {printResult !== undefined && (
              <Alert
                tone={printResult.error !== null || printResult.state === "unknown" ? "warn" : "ok"}
                title={t(`office.chzDocuments.print.states.${printResult.state}`)}
              >
                {printResult.error !== null && (
                  <p>
                    {t(`office.chzDocuments.print.errors.${printResult.error}`, {
                      defaultValue: t("office.chzDocuments.print.errors.generic"),
                    })}
                  </p>
                )}
                {printResult.savedFolder !== null && (
                  <div className="chz-documents__actions">
                    <span className="chz-documents__saved-path">
                      {printResult.savedFolder.path}
                    </span>
                    <Button
                      variant="secondary"
                      size="compact"
                      onClick={() => {
                        const folder = printResult.savedFolder;
                        if (folder === null) return;
                        void files.open(folder.segments).catch(() =>
                          setNotice({
                            tone: "error",
                            text: t("office.exports.files.folder_unavailable"),
                          }),
                        );
                      }}
                    >
                      {t("office.exports.openFolder")}
                    </Button>
                  </div>
                )}
                {printResult.state === "queued" && (
                  <p>{t("office.chzDocuments.print.queueHint")}</p>
                )}
              </Alert>
            )}
            <ChzOrderPrintHistory
              order={order}
              view={printView}
              onChangeView={setPrintView}
              onResume={(preset) => setPrinting({ preset })}
            />
          </>
        )}
        {tab === "info" && (
          <>
            <DeadlineAlert deadline={deadline} />
            <div className="chz-documents__columns">
              <Card
                title={t("office.chzDocuments.detail.orderInfo")}
                titleAs="h2"
                className="chz-documents__card"
              >
                <div className="chz-documents__form-block">
                  <h3>{productLabel}</h3>
                  <span className="font-mono chz-documents__muted">GTIN {order.gtin}</span>
                </div>
                <dl className="chz-documents__metrics">
                  {metrics.map((metric) => (
                    <div key={metric.id}>
                      <dt>{t(`office.chzDocuments.detail.metrics.${metric.id}`)}</dt>
                      <dd>{metric.value}</dd>
                    </div>
                  ))}
                </dl>
                <DefinitionGrid layout="rows" items={fields} />
                <ReceiptDeadlines order={order} now={now} />
              </Card>
              <Card
                title={t("office.chzDocuments.detail.orderHistory")}
                titleAs="h2"
                className="chz-documents__card"
              >
                {history.isError ? (
                  <LoadError error={history.error} onRetry={() => void history.refetch()} />
                ) : history.isPending ? (
                  <PageLoading />
                ) : (
                  <History entries={history.data} />
                )}
                {access.allowed && (orderState === "rejected" || orderState === "cancelled") && (
                  <div className="chz-documents__history-action">
                    <NewOrderLink
                      to={`${DOCUMENTS_PATH}/new`}
                      state={{ chzRegistry: `${DOCUMENTS_PATH}?tab=order` }}
                    >
                      {t("office.chzDocuments.detail.newOrder")}
                    </NewOrderLink>
                  </div>
                )}
              </Card>
            </div>
          </>
        )}
        {tab === "technical" && (
          <Card className="chz-documents__card">
            <DefinitionGrid
              layout="rows"
              items={[
                {
                  id: "local",
                  term: t("office.chzDocuments.localId"),
                  description: order.id,
                  mono: true,
                },
                {
                  id: "attempt",
                  term: t("office.chzDocuments.detail.attemptId"),
                  description: order.attemptId ?? t("office.common.none"),
                  mono: true,
                },
                {
                  id: "blocks",
                  term: t("office.chzDocuments.detail.blockCount"),
                  description: count(order.blockIds.length),
                  mono: true,
                },
                {
                  id: "external",
                  term: t("office.chzDocuments.detail.orderId"),
                  description: order.orderId ?? t("office.common.none"),
                  mono: true,
                },
                {
                  id: "status",
                  term: t("office.chzDocuments.detail.localStatus"),
                  description: order.status,
                  mono: true,
                },
                {
                  id: "buffer",
                  term: t("office.chzDocuments.detail.bufferStatus"),
                  description: order.bufferStatus ?? t("office.common.none"),
                  mono: true,
                },
                {
                  id: "templateId",
                  term: t("office.chzDocuments.detail.templateId"),
                  description: order.templateId,
                  mono: true,
                },
                {
                  id: "productGroup",
                  term: t("office.chzDocuments.productGroup"),
                  description: order.productGroup,
                  mono: true,
                },
                ...(order.rejectionReason === null
                  ? []
                  : [
                      {
                        id: "reason",
                        term: t("office.chzDocuments.detail.reason"),
                        description: order.rejectionReason,
                      },
                    ]),
              ]}
            />
          </Card>
        )}
      </div>
      {cancelOpen && (
        <FormDialog
          title={t("office.chzDocuments.detail.cancelTitle")}
          submitLabel={t("office.chzDocuments.detail.cancelConfirm")}
          submitVariant="destructive"
          onClose={() => setCancelOpen(false)}
          onSubmit={cancelOrder}
          submitDisabled={order.status !== "reserved"}
          alert={cancelError === undefined ? undefined : <Alert tone="error">{cancelError}</Alert>}
        >
          <p className="chz-documents__summary-text">
            {t("office.chzDocuments.detail.cancelHint")}
          </p>
        </FormDialog>
      )}
      {exportOpen && (
        <OrderExportDialog
          order={order}
          onClose={() => setExportOpen(false)}
          onSaved={(folder) => {
            setExportOpen(false);
            setSavedFolder(folder);
          }}
        />
      )}
    </>
  );
}

export function ChzOrderPage() {
  const { id = "" } = useParams();
  const navigationState: unknown = useLocation().state;
  const { t } = useTranslation();
  const order = useOfficeQuery(codeOrderKey(id), (api, token) => api.getChzOrder(token, id), {
    refetchInterval: (data) => (data?.status === "sending" ? 5_000 : false),
  });
  return (
    <div className="chz-documents">
      {order.data === undefined && <RegistryBack fallbackTab="order" />}
      {order.isPending ? (
        <PageLoading />
      ) : order.data === undefined ? (
        <>
          <PageHeader title={t("office.chzDocuments.type.order")} />
          <LoadError error={order.error} onRetry={() => void order.refetch()} />
        </>
      ) : (
        <>
          {order.isError && <LoadError error={order.error} onRetry={() => void order.refetch()} />}
          <OrderDetails
            key={id}
            order={order.data}
            navigation={readOrderNavigation(navigationState)}
          />
        </>
      )}
    </div>
  );
}
